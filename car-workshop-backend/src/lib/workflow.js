/**
 * workflow.js — the workshop workflow, Steps 1–7
 * (Pioneer_Complete_Workshop_Workflow_Steps_1_to_7.pdf).
 *
 * The visit is the work order (WO). Work is carried out on job cards (JC):
 * one MAIN job card per work order, opened in Step 3 — with the work order
 * for an internal customer, once the customer has acknowledged the physical
 * inspection for an external one (lib/physical-inspection.js) — plus SUB-job
 * cards when part of the approved work needs its own card (Step 6). Time
 * booking, parts requisitions, the quality check and the gate pass all hang
 * off job cards (tables from the SOW schema that nothing used to create).
 *
 * This module holds what several routes share:
 *   - who plays which part in the process (ROLE_GROUPS) and notifying them,
 *   - opening the main job card,
 *   - buildWorkflow(): where one work order stands in Steps 1–7.
 */
import { query, execute } from './database.js';
import { createInAppNotification } from './notify.js';
import { sendPushToUser } from './push.js';
import { sendFCMToUser } from './firebase.js';
import { isManagerRole } from './roles.js';
import { jobClassification, canApproveEstimates, ESTIMATE_APPROVAL_REQUIRED } from './job-card-approval.js';
import { acknowledgedVia, openJobCardIfReady } from './physical-inspection.js';
import { jobTypesOf } from './intake-rules.js';

// Step 1 as recorded on the job (the approval rules read it too).
export { jobClassification };

// ── Who does what ──────────────────────────────────────────────────────
// Groups of people to notify, by effective role (lib/roles.js: the assigned
// roles.slug, else the legacy users.role; 'dispatcher' acts as the Service
// Advisor). Permissions themselves are capabilities in lib/roles.js.
export const ROLE_GROUPS = {
  supervisor:      ['supervisor'],
  foreman:         ['workshop_foreman'],
  team_leader:     ['team_leader'],
  service_advisor: ['service_advisor', 'dispatcher'],
  storekeeper:     ['storekeeper', 'part_advisor'],
  manager:         ['admin', 'general_manager', 'workshop_manager'],
  // Client feedback, 27 Nov 2026, point 20
  quality_analyst: ['quality_analyst'],
  security:        ['security_guard'],
};

/** The floor: who is told when a request is raised or work is ready to assign. */
export const FLOOR = ['supervisor', 'foreman', 'team_leader'];

/** True if the user belongs to any of the groups. Managers and the owner always do. */
export function userInGroups(user, groups) {
  if (!user) return false;
  if (isManagerRole(user)) return true;
  const key = user.role_slug || user.role;
  return groups.some(g => (ROLE_GROUPS[g] || []).includes(key));
}

/** Active user ids in a workshop belonging to any of the groups. */
export async function usersInGroups(workshopId, groups) {
  const keys = [...new Set(groups.flatMap(g => ROLE_GROUPS[g] || []))];
  if (!keys.length) return [];
  const rows = await query(
    `SELECT DISTINCT u.id FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.workshop_id = ? AND u.is_active = 1
        AND COALESCE(r.slug, u.role) IN (?)`,
    [workshopId, keys]
  );
  return rows.map(r => r.id);
}

/**
 * In-app notification (bell + socket) to everyone in the groups. Never
 * throws — a notification must not undo the action that caused it.
 * `type` doubles as the dedup key in createInAppNotification (one per
 * user + work order + type per hour), so give each event its own type.
 */
export async function notifyGroups(workshopId, groups, { title, body, link = null, orderId = null, icon = '🔔', type = 'workflow', exceptUserId = null }) {
  try {
    const ids = await usersInGroups(workshopId, groups);
    for (const userId of ids) {
      if (userId === exceptUserId) continue;
      await createInAppNotification({ workshopId, userId, title, body, type, icon, link, orderId });
    }
    return ids.length;
  } catch (err) {
    console.error('[Workflow] notify failed:', err.message);
    return 0;
  }
}

/**
 * Where a technician's notification opens: their job card in the technician
 * app (/mechanic/jobs/{id}), never the staff work order page, which shows
 * prices and calls staff-only APIs. `jobCardId` when the caller knows the
 * card; otherwise the technician's own card on the work order, the main card
 * first; /mechanic (My Jobs) when there is none.
 */
export async function technicianJobLink({ workshopId, mechanicId, orderId = null, jobCardId = null }) {
  if (jobCardId) return `/mechanic/jobs/${jobCardId}`;
  if (orderId && mechanicId) {
    const [jc] = await query(
      `SELECT id FROM job_cards
        WHERE work_order_id = ? AND workshop_id = ? AND mechanic_id = ? AND status <> 'cancelled'
        ORDER BY parent_job_card_id IS NOT NULL, id LIMIT 1`,
      [orderId, workshopId, mechanicId]
    );
    if (jc) return `/mechanic/jobs/${jc.id}`;
  }
  return '/mechanic';
}

/**
 * Notify the technician's login (mechanics.user_id), if they have one.
 *
 * The link is always rewritten to the technician app (technicianJobLink():
 * payload.jobCardId, else their card on payload.orderId) — callers still pass
 * staff links such as /work-orders/:id, which a technician cannot use. A
 * link that already starts with /mechanic is kept.
 *
 * `push` ({ title?, body? }) also sends a phone push (Web Push + FCM) with
 * the same link, once: not when the in-app notice was a duplicate (same
 * technician, work order and type within the hour).
 *
 * @returns {Promise<boolean>} true when the technician has a login and was told.
 */
export async function notifyMechanic(workshopId, mechanicId, payload = {}) {
  try {
    const [m] = await query('SELECT user_id FROM mechanics WHERE id = ? AND workshop_id = ?', [mechanicId, workshopId]);
    if (!m?.user_id) return false;
    const { jobCardId = null, push = null, link: given = null, ...rest } = payload;
    const link = typeof given === 'string' && given.startsWith('/mechanic')
      ? given
      : await technicianJobLink({ workshopId, mechanicId, orderId: rest.orderId, jobCardId });
    const r = await createInAppNotification({ workshopId, userId: m.user_id, type: 'workflow_assigned', icon: '🔧', ...rest, link });
    if (push && r?.success && !r.deduped) {
      const pushPayload = {
        title: push.title || rest.title,
        body: push.body || rest.body,
        url: link,
        tag: `job-${rest.orderId || mechanicId}`,
        data: { orderId: rest.orderId || null, url: link },
      };
      await sendPushToUser(m.user_id, pushPayload).catch(() => {});
      await sendFCMToUser(m.user_id, pushPayload).catch(e => console.error('[Workflow] FCM (technician) error:', e.message));
    }
    return true;
  } catch (err) {
    console.error('[Workflow] mechanic notify failed:', err.message);
    return false;
  }
}

// ── Job cards ──────────────────────────────────────────────────────────

export function genJobCardNumber() {
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `JC-${stamp}-${Math.floor(Math.random() * 90000) + 10000}`;
}

/** The main job card's department follows the kind of work booked in. */
const DEPARTMENT_BY_CATEGORY = { bodywork: 'body_paint', electrical: 'electrical', tire_service: 'tyres' };
export const departmentFor = serviceCategory => DEPARTMENT_BY_CATEGORY[serviceCategory] || 'mechanical';

/** A complaint as one short line for a notification: whitespace collapsed,
 *  cut with an ellipsis, no trailing punctuation (the sentence adds its own). */
export function shortText(text, max = 120) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (raw.length > max) return raw.slice(0, max - 1).trimEnd() + '…';
  return raw.replace(/[\s.!?;:,]+$/, '');
}

/**
 * Step 3: the work order's main job card, created if it does not exist yet.
 * No rule is checked here: an external customer's card waits for the
 * physical inspection, so callers go through openJobCardIfReady()
 * (lib/physical-inspection.js), which calls this once the rule allows it.
 * The unique key on job_cards.main_for_work_order makes this safe against
 * two requests racing to open it. Opening it is also Step 4's trigger: the
 * Supervisor, Foreman and Team Leader are told a request has been raised.
 *
 * `db` is a connection with an open transaction (POST /api/work-orders opens
 * the job card in the same transaction as the work order). The card is then
 * written on that connection and nothing is announced: the caller runs
 * announceMainJobCard() once the transaction has committed.
 */
export async function ensureMainJobCard({ workOrderId, workshopId, userId = null, notify = true, db = null }) {
  const q = db ? async (sql, p = []) => (await db.query(sql, p))[0] : query;
  const existing = await getMainJobCard(workOrderId, workshopId, db);
  if (existing) return existing;

  const [wo] = await q(
    `SELECT wo.id, wo.work_order_number, wo.customer_id, wo.vehicle_id, wo.service_bay_id, wo.mechanic_id,
            wo.service_category, v.plate_number
       FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id
      WHERE wo.id = ? AND wo.workshop_id = ?`,
    [workOrderId, workshopId]
  );
  if (!wo) return null;

  for (let attempt = 0; attempt < 8; attempt++) {
    const number = genJobCardNumber();
    try {
      const r = await q(
        `INSERT INTO job_cards
           (workshop_id, job_card_number, work_order_id, title, customer_id, vehicle_id, vehicle_plate,
            service_bay_id, mechanic_id, department, status, wip_opened_at, created_by)
         VALUES (?, ?, ?, 'Inspection job card', ?, ?, ?, ?, ?, ?, 'open', NOW(), ?)`,
        [workshopId, number, wo.id, wo.customer_id, wo.vehicle_id, wo.plate_number || null,
         wo.service_bay_id, wo.mechanic_id, departmentFor(wo.service_category), userId]
      );
      await q(
        `INSERT INTO wip_ledger (workshop_id, job_card_id, work_order_id, entry_type, amount, description, posted_by)
         VALUES (?, ?, ?, 'open', 0.00, ?, ?)`,
        [workshopId, r.insertId, wo.id, `WIP opened: ${number}`, userId]
      ).catch(() => {});
      if (!db) await announceMainJobCard({ workOrderId: wo.id, workshopId, userId, notify });
      return getMainJobCard(workOrderId, workshopId, db);
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
      // Either the number collided (retry) or another request opened the
      // main job card first (return it).
      const raced = await getMainJobCard(workOrderId, workshopId, db);
      if (raced) return raced;
    }
  }
  throw new Error('Could not allocate a job card number');
}

/**
 * What follows opening the main job card: the car's open service reminders
 * are booked (CRM), and — unless `notify` is false — the floor is told a
 * request has been raised (Step 4). Never throws.
 */
export async function announceMainJobCard({ workOrderId, workshopId, userId = null, notify = true }) {
  try {
    fulfilReminders({ workshopId, workOrderId });
    if (!notify) return;
    const [wo] = await query(
      `SELECT wo.id, wo.work_order_number, wo.customer_name, wo.description, v.plate_number, jc.job_card_number
         FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id
         LEFT JOIN job_cards jc ON jc.work_order_id = wo.id AND jc.parent_job_card_id IS NULL AND jc.status <> 'cancelled'
        WHERE wo.id = ? AND wo.workshop_id = ? ORDER BY jc.id LIMIT 1`,
      [workOrderId, workshopId]
    );
    if (!wo) return;
    const vehicle = wo.plate_number ? ` · ${wo.plate_number}` : '';
    const complaint = shortText(wo.description, 120);
    await notifyGroups(workshopId, FLOOR, {
      title: `New request ${wo.work_order_number}${vehicle}`,
      body: `${wo.customer_name || 'The customer'}'s car is ready for the technical inspection${complaint ? ` — ${complaint}` : ''}${complaint.endsWith('…') ? ' ' : '. '}The job card opens when the customer approves the estimate.`,
      link: `/work-orders/${wo.id}`, orderId: wo.id, icon: '📋', type: 'workflow_request_raised',
      exceptUserId: userId,
    });
  } catch (err) {
    console.error('[Workflow] request-raised follow-up failed:', err.message);
  }
}

/**
 * The visit books the car's open service reminders (CRM): when its main job
 * card opens, or — an external customer's job, whose card waits for the
 * physical inspection — when the work order is opened. Fire and forget.
 */
export function fulfilReminders({ workshopId, workOrderId }) {
  // Loaded lazily: the reminders route imports nothing from here.
  import('../routes/crm-reminders.js')
    .then(m => m.fulfilOpenReminders({ workshopId, workOrderId }))
    .catch(e => console.error('[workflow] reminders:', e.message));
}

export async function getMainJobCard(workOrderId, workshopId, db = null) {
  const sql = `SELECT * FROM job_cards
      WHERE work_order_id = ? AND workshop_id = ? AND parent_job_card_id IS NULL AND status <> 'cancelled'
      ORDER BY id LIMIT 1`;
  const [jc] = db ? (await db.query(sql, [workOrderId, workshopId]))[0] : await query(sql, [workOrderId, workshopId]);
  return jc || null;
}

/** Job card statuses that mean "the work is done" (Step 6 JOB DONE). */
export const JC_WORK_DONE = ['qc_pending', 'qc_passed', 'qc_failed', 'ready_for_billing', 'billed'];
/** …and "the quality check passed" (Step 7). */
export const JC_QC_PASSED = ['qc_passed', 'ready_for_billing', 'billed'];

/** Step 7, quality check, including the test drive. */
export const QC_CHECKLIST = [
  // The client's post-repair quality check (2026-10-12): three points.
  // 'check' items are pass / not OK and both must pass; 'comment' is free text.
  // Client feedback (9 Dec 2026): the test drive is no longer a check point —
  // the check records its method (Test drive / Inspection, QC_METHODS) and
  // its result (Pass / Fail).
  { key: 'issue_repaired', label: 'Vehicle issue has been repaired correctly', type: 'check', required: true },
  { key: 'other_issues',   label: 'Any other issues or comments', type: 'comment' },
];
/** How a quality check is done (qc_checklists.qc_method). */
export const QC_METHODS = [['test_drive', 'Test drive'], ['inspection', 'Inspection']];

/**
 * Payment is settled enough for the gate pass when the invoice is paid —
 * or, for customers billed on account (internal fleet / asset / insurance,
 * corporate credit), once the invoice has been raised.
 */
export function paymentSettled(invoice, { customerClass, payerType }) {
  if (!invoice || ['void', 'cancelled'].includes(invoice.status)) return false;
  if (invoice.status === 'paid') return true;
  const onAccount = customerClass === 'internal' || ['fleet', 'insurance', 'corporate'].includes(payerType);
  return onAccount && invoice.status !== 'draft';
}

const CHANNEL_LABELS = {
  advisor: 'Service Advisor (manual)', fleet_link: 'Fleet coordinator link', website: 'Website',
  whatsapp: 'WhatsApp', social: 'Social media', api: 'API',
};

const minutesBetween = (a, b) => Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000));

/**
 * Where one work order stands in Steps 1–7, plus everything the job card
 * screen needs to act on it. Each step: { n, key, title, state, summary,
 * checks: [{ label, done, detail }] }. state is done | current | upcoming |
 * stopped (customer rejected everything). `next` says what has to happen
 * now and whose job it is.
 */
export async function buildWorkflow(workOrderId, workshopId) {
  const [wo] = await query(
    `SELECT wo.*, c.full_name AS customer_full_name, c.customer_class, c.customer_subcategory, c.code AS customer_code,
            c.email AS customer_email_ref, v.plate_number, v.make, v.model, v.year, v.vin,
            m.full_name AS mechanic_name, sa.full_name AS service_advisor_name,
            ur.full_name AS vehicle_received_by_name, c.entity_id, ce.name AS entity_name
       FROM work_orders wo
       LEFT JOIN customers c ON c.id = wo.customer_id
       LEFT JOIN customer_entities ce ON ce.id = c.entity_id
       LEFT JOIN vehicles v  ON v.id = wo.vehicle_id
       LEFT JOIN mechanics m ON m.id = wo.mechanic_id
       LEFT JOIN users sa ON sa.id = wo.service_advisor_id
       LEFT JOIN users ur ON ur.id = wo.vehicle_received_by
      WHERE wo.id = ? AND wo.workshop_id = ?`,
    [workOrderId, workshopId]
  );
  if (!wo) return null;

  const jobCards = await query(
    `SELECT jc.*, m.full_name AS mechanic_name, p.job_card_number AS parent_number
       FROM job_cards jc
       LEFT JOIN mechanics m ON m.id = jc.mechanic_id
       LEFT JOIN job_cards p ON p.id = jc.parent_job_card_id
      WHERE jc.work_order_id = ? AND jc.workshop_id = ? AND jc.status <> 'cancelled'
      ORDER BY jc.parent_job_card_id IS NOT NULL, jc.id`,
    [wo.id, workshopId]
  );
  const jcIds = jobCards.map(j => j.id);
  const main = jobCards.find(j => !j.parent_job_card_id) || null;
  // The jobs on each card and who works them (technicians per job, 16 Nov
  // 2026): the Work Order page lists every job card with them (30 Nov 2026).
  const jobTasks = jcIds.length ? await query(
    `SELECT t.id, t.job_card_id, t.job_name, t.status, t.mechanic_id, m.full_name AS mechanic_name
       FROM job_card_tasks t LEFT JOIN mechanics m ON m.id = t.mechanic_id
      WHERE t.job_card_id IN (?) AND t.status <> 'cancelled' ORDER BY t.sort_order, t.id`, [jcIds]).catch(() => []) : [];
  // A job closed on a rejected estimate cancels its job card; it was still opened.
  const [everOpened] = main ? [main] : await query(
    'SELECT job_card_number FROM job_cards WHERE work_order_id = ? AND workshop_id = ? AND parent_job_card_id IS NULL ORDER BY id LIMIT 1',
    [wo.id, workshopId]);

  const [items, timeLogs, qcRows, reqItems, estimates, inspections, invoices, contacts, gatePasses, assignment, sentNotices, [creator], [techRow]] = await Promise.all([
    query('SELECT id, name, item_type, quantity, unit_price, job_card_id, estimate_line_id FROM work_order_items WHERE work_order_id = ? ORDER BY id', [wo.id]),
    jcIds.length ? query(
      `SELECT t.id, t.job_card_id, t.mechanic_id, COALESCE(m.full_name, t.mechanic_name) AS mechanic_name,
              t.clock_in, t.clock_out, t.end_reason, t.pause_reason, t.end_note
         FROM technician_time_logs t LEFT JOIN mechanics m ON m.id = t.mechanic_id
        WHERE t.job_card_id IN (?) ORDER BY t.clock_in`, [jcIds]) : [],
    jcIds.length ? query('SELECT * FROM qc_checklists WHERE job_card_id IN (?)', [jcIds]) : [],
    jcIds.length ? query(
      `SELECT i.*, r.req_number, r.job_card_id, r.status AS requisition_status, r.created_at AS requested_at
         FROM material_requisition_items i JOIN material_requisitions r ON r.id = i.requisition_id
        WHERE r.job_card_id IN (?) AND r.status <> 'cancelled' ORDER BY i.id`, [jcIds]) : [],
    query(
      `SELECT id, estimate_number, status, customer_type, total_amount, estimate_format, parts_preference,
              internal_approved_at, sent_to_customer_at, customer_approved_at, customer_notes, created_at,
              work_order_id, intake_work_order_id, kind, parent_estimate_id
         FROM service_estimates
        WHERE workshop_id = ? AND (intake_work_order_id = ? OR work_order_id = ?)
        ORDER BY id DESC`, [workshopId, wo.id, wo.id]),
    query(`SELECT id, inspection_type, entry_mode, status, completed_at, customer_present, signed_at, signed_via, signed_by_name, shared_at, shared_via
             FROM vehicle_inspections WHERE work_order_id = ? AND workshop_id = ? ORDER BY id`, [wo.id, workshopId]),
    query(`SELECT id, invoice_number, status, total_amount, amount_paid, created_at,
                  sent_for_approval_at, customer_approved_at, customer_approved_name, customer_approval_channel
             FROM invoices
            WHERE work_order_id = ? AND workshop_id = ? AND status NOT IN ('void','cancelled') ORDER BY id DESC`, [wo.id, workshopId]),
    query(
      `SELECT c.*, u.full_name AS contacted_by_name FROM work_order_contacts c LEFT JOIN users u ON u.id = c.contacted_by
        WHERE c.work_order_id = ? AND c.workshop_id = ? ORDER BY c.id DESC`, [wo.id, workshopId]),
    query(`SELECT gp.*, ui.full_name AS issued_by_name, ur.full_name AS released_by_name
             FROM gate_passes gp LEFT JOIN users ui ON ui.id = gp.issued_by LEFT JOIN users ur ON ur.id = gp.released_by
            WHERE gp.work_order_id = ? AND gp.workshop_id = ? AND gp.status <> 'voided' ORDER BY gp.id DESC`, [wo.id, workshopId]),
    query(
      `SELECT a.assigned_at, a.scheduled_start_at, a.scheduled_end_at, u.full_name AS assigned_by_name
         FROM work_order_assignments a LEFT JOIN users u ON u.id = a.assigned_by
        WHERE a.work_order_id = ? AND a.is_current = 1 ORDER BY a.id DESC LIMIT 1`, [wo.id]),
    query(`SELECT type, status, created_at FROM notifications
            WHERE work_order_id = ? AND workshop_id = ? AND template_key = 'order_ready_for_pickup' AND status = 'sent'`, [wo.id, workshopId]),
    // Who opened the job (its first status log) — a counter price set by a
    // Supervisor / Workshop Manager is their approval (Step 5).
    query(
      `SELECT u.role, r.slug AS role_slug, u.is_owner FROM work_order_status_logs sl
         JOIN users u ON u.id = sl.changed_by LEFT JOIN roles r ON r.id = u.role_id
        WHERE sl.work_order_id = ? ORDER BY sl.id LIMIT 1`, [wo.id]),
    // Step 4: the technical inspection and its report (routes/technical-inspections.js).
    query(
      `SELECT ti.id, ti.status, ti.inspection_method, ti.completed_at, ti.service_lines, ti.shared_at, ti.shared_via,
              ui.full_name AS inspected_by_name, uc.full_name AS completed_by_name
         FROM technical_inspections ti
         LEFT JOIN users ui ON ui.id = ti.inspected_by LEFT JOIN users uc ON uc.id = ti.completed_by
        WHERE ti.work_order_id = ? AND ti.workshop_id = ?`, [wo.id, workshopId]),
  ]);

  // Estimate pricing summary (Step 5)
  // "The estimate" is the main one; supplementary estimates (SEST-…, client
  // meeting 3 Nov 2026) are extra work on top and never reopen Steps 4–6.
  const estimate = estimates.find(e => e.kind !== 'supplementary') || null;
  const supplementary = estimates.filter(e => e.kind === 'supplementary');
  // Priced at the counter (the intake wizard): a fee, or lines the job
  // started with that came from no estimate — a supplementary estimate's
  // approved lines carry their estimate line, and a line added by hand
  // after them does not make the job counter-priced.
  const counterPriced = !estimate && (Number(wo.service_fee) > 0 || (items.length > 0 && !items[0].estimate_line_id));
  // With no main estimate, a supplementary estimate raised on its own from
  // the technical report (client feedback, 16 Nov 2026) carries Steps 4–6:
  // the latest one not rejected or expired. It is never "the estimate"
  // (estimate, data.estimate): the main estimate can still be raised, and
  // rejecting it does not close the job (rejectedAll is the main one's).
  const loneSupplementary = !estimate && !counterPriced
    ? supplementary.find(e => !['rejected', 'expired'].includes(e.status)) || null : null;
  const stepEstimate = estimate || loneSupplementary;
  let pricing = null;
  if (stepEstimate) {
    const lines = await query(
      `SELECT id, job_name, line_type, description, quantity, unit_price,
              genuine_price, genuine_available, genuine_expected_date,
              aftermarket_price, aftermarket_available, aftermarket_expected_date,
              used_price, used_available, used_expected_date,
              alternative_option, alternative_for, alternative_approved, part_option, part_type, customer_status
         FROM estimate_lines WHERE estimate_id = ? AND line_type <> 'discount' ORDER BY sort_order, id`, [stepEstimate.id]);
    // Totals in the categories of the customer's parts preference.
    pricing = summariseEstimatePricing(lines, stepEstimate);
  }

  // Time booking per job card
  const now = new Date();
  const timeByCard = {};
  for (const t of timeLogs) {
    const k = t.job_card_id;
    timeByCard[k] ||= { minutes: 0, running: [], paused: false, sessions: 0 };
    timeByCard[k].sessions++;
    timeByCard[k].minutes += minutesBetween(t.clock_in, t.clock_out || now);
    if (!t.clock_out) timeByCard[k].running.push({ mechanic_id: t.mechanic_id, mechanic_name: t.mechanic_name, since: t.clock_in });
  }
  for (const k of Object.keys(timeByCard)) {
    const last = timeLogs.filter(t => String(t.job_card_id) === k).at(-1);
    timeByCard[k].state = timeByCard[k].running.length ? 'running' : last?.end_reason === 'pause' ? 'paused' : last?.end_reason === 'stop' ? 'stopped' : 'idle';
  }

  const cards = jobCards.map(jc => ({
    ...jc,
    items: items.filter(i => (i.job_card_id || main?.id) === jc.id),
    time: timeByCard[jc.id] || { minutes: 0, running: [], state: 'idle', sessions: 0 },
    time_logs: timeLogs.filter(t => t.job_card_id === jc.id),
    qc: qcRows.find(q => q.job_card_id === jc.id) || null,
    parts: reqItems.filter(r => r.job_card_id === jc.id),
    tasks: jobTasks.filter(x => x.job_card_id === jc.id),
  }));

  const invoice = invoices[0] || null;
  const gatePass = gatePasses.find(g => g.status === 'released') || gatePasses[0] || null;
  // Step 1 as recorded on the job at intake (fallback: the customer).
  const classification = jobClassification(wo);
  const customerClass = classification.cls;
  const customerSub = classification.sub;
  const isInternal = customerClass === 'internal';
  const isClosed = wo.status === 'completed';
  const isCancelled = wo.status === 'cancelled';
  // An external job priced at the counter skipped the estimate; it carries
  // the Supervisor / Workshop Manager approval only if one of them priced it.
  const counterSignedOff = counterPriced && !isInternal && !!creator && canApproveEstimates(creator);
  // The estimate's account type counts only for a job with no classification at all.
  const estimateInternal = isInternal || (!customerClass && stepEstimate?.customer_type === 'internal_fleet');
  // Off since the client's review (2 Nov 2026) unless the .env brings it back (lib/job-card-approval.js).
  const managerApproved = !ESTIMATE_APPROVAL_REQUIRED || estimateInternal || !!stepEstimate?.internal_approved_at || counterSignedOff;
  const hasVin = !!(wo.vin && String(wo.vin).trim());
  const hasIssue = !!(wo.description && wo.description.trim());
  // Step 2 of the process: the vehicle information and the reported issue.
  // The odometer and VIN are recorded when available but do not hold the step.
  const intakeMissing = [!wo.vehicle_id && 'the vehicle', !hasIssue && 'the reported issue'].filter(Boolean);
  const approved = !!wo.customer_approved_at || (stepEstimate && ['approved', 'partially_approved', 'converted'].includes(stepEstimate.status) && !!stepEstimate.customer_approved_at);
  const rejectedAll = estimate?.status === 'rejected';
  const workDone = cards.length > 0 && cards.every(c => JC_WORK_DONE.includes(c.status));
  const qcPassed = cards.length > 0 && cards.every(c => JC_QC_PASSED.includes(c.status));
  const qcFailed = cards.some(c => c.status === 'qc_failed');
  // The automatic "ready for collection" SMS/email is not the call the
  // process asks for ("call the customer to arrange collection") — only a
  // logged contact by staff completes it. (purpose 'pickup' is the stored key.)
  const pickupContacted = contacts.some(c => c.purpose === 'pickup');
  const paid = paymentSettled(invoice, { customerClass, payerType: wo.payer_type });
  const gateReleased = gatePass?.status === 'released';
  // Step 3: the physical inspection (the walk-around with the customer) and
  // their acknowledgement, which opens an external customer's job card
  // (lib/physical-inspection.js). Internal customers do not need it.
  const physicalRow = inspections.find(i => i.inspection_type === 'intake') || null;
  const ackVia = acknowledgedVia(physicalRow, wo);
  const [overrideBy] = wo.inspection_override_at && wo.inspection_override_by
    ? await query('SELECT full_name FROM users WHERE id = ?', [wo.inspection_override_by]) : [];
  const physical = {
    needed: !isInternal,
    inspection_id: physicalRow?.id || null,
    status: physicalRow ? (physicalRow.status === 'completed' ? 'completed' : 'draft') : 'none',
    entry_mode: physicalRow?.entry_mode || null,
    completed_at: physicalRow?.completed_at || null,
    customer_present: physicalRow ? !!physicalRow.customer_present : null,
    signed: !!physicalRow?.signed_at,
    signed_at: physicalRow?.signed_at || null, signed_via: physicalRow?.signed_via || null, signed_by_name: physicalRow?.signed_by_name || null,
    shared_at: physicalRow?.shared_at || null, shared_via: physicalRow?.shared_via || null,
    // Signed / paper form. A manager's override is not the customer's acknowledgement.
    acknowledged: !!ackVia && ackVia !== 'override',
    via: ackVia,
    override: wo.inspection_override_at
      ? { at: wo.inspection_override_at, by: overrideBy?.full_name || null, reason: wo.inspection_override_reason || null } : null,
    job_card_open: !!main,
  };
  const partsWaiting = reqItems.filter(i => i.availability !== 'available' && Number(i.quantity_issued) < Number(i.quantity_requested));
  // The parts are requested (MRN) before a technician is assigned (client
  // meeting, 3 Nov 2026; lib/parts-request.js): needed when the approved work has parts.
  const partsNeeded = items.some(i => i.item_type === 'parts');
  const mrnMissing = !!main && partsNeeded && reqItems.length === 0;
  // Step 4: the Supervisor / Foreman's technical inspection, whose report the
  // estimate is raised from (client review, 2 Nov 2026). lines: how many service lines.
  const technical = techRow ? {
    id: techRow.id, status: techRow.status, inspection_method: techRow.inspection_method || null, completed_at: techRow.completed_at || null,
    completed_by_name: techRow.completed_by_name || null, inspected_by_name: techRow.inspected_by_name || null,
    lines: countLines(techRow.service_lines),
    // The customer's copy (client meeting, 3 Nov 2026, point 8).
    shared_at: techRow.shared_at || null, shared_via: techRow.shared_via || null,
  } : null;
  const techDone = technical?.status === 'completed';
  // Client feedback (27 Nov 2026). Point 4: an internal customer's vehicle is
  // received before its Inspection job card opens. Point 5: after the
  // technical report the Inspection job card becomes the Main job card — or
  // the job stops at the inspection (the vehicle goes back with a gate pass).
  const received = !!wo.vehicle_received_at;
  const converted = !!main?.converted_at;
  const stopped = !!main?.stopped_at_inspection_at;
  // Point 20: after the quality check the invoice goes to the customer for
  // approval; the gate pass is issued, then released by the Security Guard.
  const invoiceApproved = !!invoice?.customer_approved_at;
  const gateIssued = !!gatePass;

  // Every visible string is sent with an i18n key + params (the screen
  // translates it; the English text is the fallback).
  const L = (key, text, params = {}) => ({ text, i18n: { key, params } });
  const C = (key, label, done, detail = null, detailI18n = null) => ({ key, label, done, detail, ...(detailI18n ? { detail_i18n: detailI18n } : {}) });
  const subLabel = fmtSub(customerSub);
  const sumOf = x => ({ summary: x.text, summary_i18n: x.i18n });
  const NOT_RECORDED = ['Not recorded', { key: 'val.not_recorded' }];

  const steps = [
    {
      n: 1, key: 'classification', title: 'Customer classification',
      ...sumOf(customerClass
        ? L(`sum.class_${customerClass}`, `${customerClass === 'internal' ? 'Internal' : 'External'}${subLabel ? ` · ${subLabel}` : ' · subcategory not set'}`, { sub: customerSub || '' })
        : L('sum.not_classified', 'Not classified')),
      checks: [
        C('main_category', 'Main category (Internal / External)', !!customerClass, customerClass ? cap(customerClass) : null, customerClass ? { key: `val.class_${customerClass}` } : null),
        C('subcategory', 'Subcategory', !!customerSub, subLabel, customerSub ? { key: `val.sub_${customerSub}` } : null),
        C('customer', 'Customer', !!(wo.customer_full_name || wo.customer_name), wo.customer_full_name || wo.customer_name),
      ],
      done: !!customerClass && !!customerSub,
    },
    {
      // Done with the vehicle and the reported issue (document Step 2). The
      // odometer and VIN are shown as recorded / not recorded and do not hold
      // the step. Checks are found by key on the screen; 'vin' is last.
      n: 2, key: 'intake', title: 'Vehicle information & issue',
      ...sumOf((() => { const v = [wo.plate_number, [wo.make, wo.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
        return v ? L('sum.raw', v, { v }) : L('sum.no_vehicle', 'No vehicle'); })()),
      checks: [
        C('vehicle', 'Vehicle', !!wo.vehicle_id, [wo.plate_number, wo.make, wo.model, wo.year].filter(Boolean).join(' ') || null),
        C('reported_issue', 'Reported issue', hasIssue, hasIssue ? clip(wo.description, 160) : null),
        C('odometer', 'Odometer', wo.odometer_in != null, wo.odometer_in != null ? `${Number(wo.odometer_in).toLocaleString('en-US')} km` : NOT_RECORDED[0], wo.odometer_in != null ? null : NOT_RECORDED[1]),
        C('received_via', 'Received via', true, CHANNEL_LABELS[wo.intake_channel] || 'Service Advisor (manual)', { key: `val.channel_${wo.intake_channel || 'advisor'}` }),
        C('vin', 'VIN / chassis number', !!wo.vehicle_id && hasVin, hasVin ? String(wo.vin).trim() : wo.vehicle_id ? 'No VIN on file' : null,
          !hasVin && wo.vehicle_id ? { key: 'val.no_vin' } : null),
      ],
      done: intakeMissing.length === 0,
    },
    {
      // The physical inspection with the customer, then the job card (client
      // e-mail, 2026-10-29): an external customer's main job card opens when
      // they acknowledge the inspection; an internal customer's opens with
      // the work order. Done once the main job card is open, however it was
      // opened (before the rule, a manager's override) — the first check
      // then says what did not happen. title_key: the screen's
      // workflow.steps.* key for this title (the key stays 'job_card').
      // An internal customer: Service Advisor → vehicle received → Inspection
      // job card (client feedback, 27 Nov 2026, point 4); no walk-around.
      n: 3, key: 'job_card', title_key: isInternal ? 'received_inspection' : 'physical_inspection',
      title: isInternal ? 'Vehicle received' : 'Physical inspection',
      ...sumOf(main
        ? (cards.length > 1 ? L('sum.jc_with_subs', `${main.job_card_number} + ${cards.length - 1} sub-job card(s)`, { jc: main.job_card_number, n: cards.length - 1 })
                            : L('sum.raw', main.job_card_number, { v: main.job_card_number }))
        : everOpened ? L('sum.jc_cancelled', `${everOpened.job_card_number} (cancelled)`, { jc: everOpened.job_card_number })
        : isInternal && !wo.service_advisor_id ? L('sum.no_advisor', 'Assign a Service Advisor')
        : isInternal && !received ? L('sum.waiting_vehicle', 'Waiting for the vehicle')
        : !physical.needed || physical.acknowledged ? L('sum.not_opened', 'Not opened')
        : physical.status === 'none' ? L('sum.pi_not_started', 'Physical inspection not started')
        : physical.status === 'draft' ? L('sum.pi_in_progress', 'Physical inspection in progress')
        : L('sum.pi_awaiting_ack', 'Waiting for the customer\'s acknowledgement')),
      checks: [
        C('service_advisor', 'Service Advisor assigned', !!wo.service_advisor_id, wo.service_advisor_name || null),
        ...(isInternal
          ? [C('vehicle_received', 'Vehicle received', received || !!everOpened,
              received ? [fmtStamp(wo.vehicle_received_at), wo.vehicle_received_by_name].filter(Boolean).join(' · ') : everOpened ? 'Before the rule' : null,
              !received && everOpened ? { key: 'val.before_rule' } : null)]
          : [C('physical_ack', 'Physical inspection acknowledged by the customer', !physical.needed || physical.acknowledged,
              ...physicalAckDetail(physical, !!everOpened))]),
        { ...C('main_jc_opened', 'Ready for the technical inspection', !!everOpened, null), label_key: 'ready_for_technical' },
        C('floor_notified', 'Supervisor, Foreman and Team Leader notified', !!everOpened, everOpened ? 'On opening' : null, everOpened ? { key: 'val.on_opening' } : null),
      ],
      done: !!everOpened,
    },
    {
      n: 4, key: 'inspection_pricing', title_key: 'technical_pricing', title: 'Technical inspection & pricing',
      ...sumOf(stopped ? L('sum.stopped_inspection', 'Stopped at the inspection')
        : counterPriced ? L('sum.priced_counter', 'Priced at the counter')
        : !stepEstimate ? (techDone ? L('sum.tech_report_ready', 'Technical report ready — raise the estimate')
          : technical ? L('sum.tech_in_progress', 'Technical inspection in progress')
          : physical.job_card_open || !physical.needed ? L('sum.tech_not_started', 'Technical inspection not started')
          : L('sum.no_estimate', 'No estimate yet'))
        : pricing.unpricedParts > 0 ? L('sum.parts_waiting_store', `${pricing.unpricedParts} part line(s) waiting for the store`, { n: pricing.unpricedParts })
        : pricing.unpricedLabour > 0 ? L('sum.labour_not_priced', 'Labour not priced')
        : L('sum.estimate_priced', `Estimate ${stepEstimate.estimate_number} priced`, { est: stepEstimate.estimate_number })),
      // A job priced at the counter skipped the estimate: it is priced (the
      // step is done), but the checks say what did not happen — no inspection
      // on record, parts not priced by the Storekeeper.
      // The technical inspection is the Supervisor / Foreman's report the
      // estimate is raised from (the physical inspection is Step 3's). Done
      // when the report is completed — or once an estimate is raised: jobs
      // from before the report existed, and an estimate raised without it
      // (the report guides the advisor, it does not hold the estimate).
      checks: [
        C('technical_inspection', 'Technical inspection', techDone || !!stepEstimate, ...techInspectionDetail(technical, stepEstimate, counterPriced)),
        // label_key: the screen's workflow.chk.* key for this wording (the check key stays).
        { ...C('parts_priced', `Parts priced by the Storekeeper (${prefText(partsPreference(stepEstimate))})`, !!pricing && pricing.unpricedParts === 0,
          pricing ? `${pricing.partLines - pricing.unpricedParts}/${pricing.partLines} part lines` : counterPriced ? 'Priced at the counter, not by the Storekeeper' : null,
          pricing ? { key: 'val.part_lines', params: { a: pricing.partLines - pricing.unpricedParts, b: pricing.partLines } } : counterPriced ? { key: 'val.counter_not_store' } : null),
          label_key: 'parts_priced_categories' },
        C('labour_priced', 'Labour priced by the Service Advisor', counterPriced || (!!pricing && pricing.unpricedLabour === 0),
          pricing ? `${pricing.labourLines - pricing.unpricedLabour}/${pricing.labourLines} labour lines` : counterPriced ? 'Priced at the counter' : null,
          pricing ? { key: 'val.labour_lines', params: { a: pricing.labourLines - pricing.unpricedLabour, b: pricing.labourLines } } : counterPriced ? { key: 'val.priced_counter' } : null),
      ],
      done: counterPriced || (!!pricing && pricing.lines > 0 && pricing.unpricedParts === 0 && pricing.unpricedLabour === 0),
    },
    {
      // External customers: the Supervisor or Workshop Manager approves first
      // (document Step 5). The classification decides, not the estimate's
      // account type. A counter-priced external job carries that approval only
      // when one of them priced it; otherwise the check stays open.
      n: 5, key: 'estimate', title: 'Estimate to customer',
      ...sumOf(counterPriced ? (managerApproved ? L('sum.shown_counter', 'Shown to the customer at the counter')
                                                : L('sum.counter_no_approval', 'Priced at the counter — no Supervisor / Workshop Manager approval'))
        : !stepEstimate ? L('sum.raw', '—', { v: '—' })
        : stepEstimate.sent_to_customer_at ? L('sum.sent_pref', `Sent — ${prefText(partsPreference(stepEstimate))}`, { pref: prefText(partsPreference(stepEstimate)) })
        : ESTIMATE_APPROVAL_REQUIRED && !estimateInternal && !stepEstimate.internal_approved_at ? L('sum.needs_approval', 'Needs Supervisor / Workshop Manager approval')
        : L('sum.ready_to_send', 'Ready to send')),
      checks: [
        // The Supervisor / Workshop Manager sign-off — only while it is switched on.
        ...(ESTIMATE_APPROVAL_REQUIRED ? [C('manager_approval', 'Supervisor / Workshop Manager approval (external customers)', estimateInternal || managerApproved,
          estimateInternal ? 'Not needed — internal customer' : stepEstimate?.internal_approved_at ? 'Approved'
            : counterSignedOff ? 'Priced by a Supervisor / Workshop Manager at the counter' : counterPriced ? 'Not given — priced at the counter' : null,
          estimateInternal ? { key: 'val.not_needed_internal' } : stepEstimate?.internal_approved_at ? { key: 'val.approved' }
            : counterSignedOff ? { key: 'val.counter_signed_off' } : counterPriced ? { key: 'val.counter_no_approval' } : null)] : []),
        C('sent', 'Sent by WhatsApp or Email', counterPriced || !!stepEstimate?.sent_to_customer_at,
          stepEstimate?.sent_to_customer_at ? prefText(partsPreference(stepEstimate)) : counterPriced ? 'Shown at the counter' : null,
          stepEstimate?.sent_to_customer_at ? { key: 'val.pref', params: { pref: prefText(partsPreference(stepEstimate)) } } : counterPriced ? { key: 'val.shown_counter' } : null),
      ],
      // A counter-priced external job without that approval is done here only
      // once the customer has agreed (history cannot be redone); the check
      // above still shows the approval never happened.
      done: counterPriced ? (managerApproved || approved) : !!stepEstimate?.sent_to_customer_at,
    },
    {
      n: 6, key: 'work', title: 'Customer decision & work',
      ...sumOf(rejectedAll ? L('sum.rejected_all', 'Customer rejected all work — job closed')
        : !approved ? L('sum.waiting_decision', 'Waiting for the customer\'s decision')
        : workDone ? L('sum.job_done', 'Job done')
        : timeByCardRunning(cards) ? L('sum.work_in_progress', 'Work in progress')
        : wo.mechanic_id ? L('sum.techs_assigned', 'Technicians assigned to the jobs')
        : L('sum.waiting_assign', 'Approved — waiting for the Team Leader to assign')),
      checks: [
        C('decision', 'Customer decision', approved || rejectedAll,
          rejectedAll ? 'Rejected all' : stepEstimate?.status === 'partially_approved' || (stepEstimate?.status === 'converted' && pricing?.rejected > 0) ? 'Partial approval — approved lines only' : approved ? 'Approved' : null,
          rejectedAll ? { key: 'val.rejected_all' } : stepEstimate?.status === 'partially_approved' || (stepEstimate?.status === 'converted' && pricing?.rejected > 0) ? { key: 'val.partial' } : approved ? { key: 'val.approved' } : null),
        // 9 Dec 2026: the Main job card opens when the customer approves the estimate.
        C('main_jc', 'Main job card opened on approval', converted,
          converted ? main.job_card_number : stopped ? 'Stopped at the inspection' : null,
          stopped ? { key: 'val.stopped_inspection' } : null),
        C('jc_for_work', 'Job card(s) for the approved work', approved && !!main,
          cards.length ? `${cards.length} job card(s)` : null, cards.length ? { key: 'val.job_cards', params: { n: cards.length } } : null),
        ...(partsNeeded ? [C('mrn', 'Parts requested from the Store (MRN)', !mrnMissing,
          reqItems.length ? [...new Set(reqItems.map(i => i.req_number))].join(', ') : null)] : []),
        C('technician', 'Technician assigned by the Team Leader', !!wo.mechanic_id, wo.mechanic_name || null),
        C('time_booked', 'Time booked (Start / Pause / Stop)', cards.some(c => c.time.sessions > 0),
          cards.some(c => c.time.sessions > 0) ? `${fmtMinutes(cards.reduce((s, c) => s + c.time.minutes, 0))}${timeByCardRunning(cards) ? ' · running' : ''}` : null,
          cards.some(c => c.time.sessions > 0) ? { key: timeByCardRunning(cards) ? 'val.minutes_running' : 'val.minutes', params: { t: fmtMinutes(cards.reduce((s, c) => s + c.time.minutes, 0)) } } : null),
        C('parts_issued', 'Parts issued', reqItems.length === 0 || partsWaiting.length === 0,
          reqItems.length ? `${reqItems.length - partsWaiting.length}/${reqItems.length} issued` : 'No parts requested',
          reqItems.length ? { key: 'val.issued_of', params: { a: reqItems.length - partsWaiting.length, b: reqItems.length } } : { key: 'val.no_parts' }),
        C('job_done', 'Job done', workDone),
      ],
      done: workDone,
      stopped: rejectedAll,
    },
    {
      n: 7, key: 'closure', title: 'Quality check, invoice & release',
      // Client feedback (27 Nov 2026), point 20: the Quality Analyst passes the
      // vehicle, the invoice goes to the customer for approval, the Service
      // Advisor issues the gate pass and the Security Guard releases the car.
      // A job stopped at the inspection only needs the gate pass (point 5).
      ...sumOf(isClosed ? L('sum.closed', 'Closed')
        : stopped ? (!gateIssued ? L('sum.stopped_gate_pass', 'Stopped at inspection — issue the gate pass')
          : !gateReleased ? L('sum.at_the_gate', 'At the gate — waiting for Security') : L('sum.released_close', 'Vehicle released — close the job'))
        : qcFailed ? L('sum.qc_failed', 'Quality check failed — back to the Team Leader')
        : !qcPassed ? (workDone ? L('sum.waiting_qc', 'Waiting for the quality check') : L('sum.raw', '—', { v: '—' }))
        : !invoice ? L('sum.raise_invoice', 'Quality check passed — raise the invoice')
        : !invoiceApproved ? (invoice.sent_for_approval_at ? L('sum.invoice_with_customer', 'Invoice with the customer for approval')
          : L('sum.send_invoice', 'Send the invoice to the customer for approval'))
        : !paid ? L('sum.waiting_payment', 'Waiting for payment')
        : !gateIssued ? L('sum.issue_gate_pass', 'Issue the gate pass')
        : !gateReleased ? L('sum.at_the_gate', 'At the gate — waiting for Security')
        : L('sum.released_close', 'Vehicle released — close the job')),
      checks: stopped ? [
        C('gate_pass', 'Gate pass issued by the Service Advisor', gateIssued, gatePass ? [gatePass.gate_pass_number, gatePass.issued_by_name].filter(Boolean).join(' · ') : null),
        C('released', 'Vehicle released at the gate (Security)', gateReleased, gateReleased ? [fmtStamp(gatePass.released_at), gatePass.released_by_name].filter(Boolean).join(' · ') : null),
        C('job_closed', 'Job closed', isClosed),
      ] : [
        C('qc_passed', 'Quality check & test drive passed', qcPassed, qcFailed ? 'Failed — rework' : null, qcFailed ? { key: 'val.failed_rework' } : null),
        C('invoice_raised', 'Invoice raised', !!invoice, invoice ? invoice.invoice_number : null),
        C('invoice_approved', 'Invoice approved by the customer', invoiceApproved,
          invoiceApproved ? [fmtStamp(invoice.customer_approved_at), invoice.customer_approved_name].filter(Boolean).join(' · ')
            : invoice?.sent_for_approval_at ? `Sent ${fmtStamp(invoice.sent_for_approval_at)}` : null),
        C('payment', 'Payment', paid, invoice ? `${invoice.invoice_number} · ${invoice.status.replace('_', ' ')}` : 'No invoice yet',
          invoice ? { key: `val.invoice_${invoice.status}`, params: { inv: invoice.invoice_number } } : { key: 'val.no_invoice' }),
        C('gate_pass', 'Gate pass issued by the Service Advisor', gateIssued, gatePass ? [gatePass.gate_pass_number, gatePass.issued_by_name].filter(Boolean).join(' · ') : null),
        C('released', 'Vehicle released at the gate (Security)', gateReleased, gateReleased ? [fmtStamp(gatePass.released_at), gatePass.released_by_name].filter(Boolean).join(' · ') : null),
        C('job_closed', 'Job closed', isClosed),
      ],
      done: isClosed,
    },
  ];

  // Current step = first not done. A rejected estimate stops the flow at 6.
  let currentFound = false;
  for (const s of steps) {
    if (isCancelled || (rejectedAll && s.n > 6)) { s.state = s.done ? 'done' : 'stopped'; continue; }
    // Stopped at the inspection: the steps of the work are skipped; the
    // vehicle still leaves with a gate pass (Step 7).
    if (stopped && s.n >= 4 && s.n <= 6) { s.state = s.n === 4 && techDone ? 'done' : 'stopped'; continue; }
    if (s.stopped) { s.state = 'stopped'; currentFound = true; continue; }
    if (s.done && !currentFound) { s.state = 'done'; continue; }
    if (!currentFound) { s.state = 'current'; currentFound = true; continue; }
    s.state = s.done ? 'done' : 'upcoming';
  }

  // Closed in the old system (imported, never had a job card): the 7 steps
  // don't apply — the screen shows a note instead of a half-empty stepper.
  const legacy = !everOpened && ['completed', 'cancelled'].includes(wo.status) && wo.billing_basis !== 'itemised';

  return {
    legacy,
    work_order: {
      id: wo.id, work_order_number: wo.work_order_number, status: wo.status, billing_basis: wo.billing_basis,
      completed_at: wo.completed_at, cancelled_at: wo.cancelled_at,
      // Asked at the enquiry / work order; ticked by the advisor at Step 4 (client review, 2 Nov 2026).
      parts_preference: wo.parts_preference ? String(wo.parts_preference).split(',') : null,
      job_types: jobTypesOf(wo),
      customer_id: wo.customer_id, customer_name: wo.customer_full_name || wo.customer_name, customer_phone: wo.customer_phone,
      // Step 1 as the job records it (classification_from_job: false = no
      // complete intake snapshot, the customer's current classification).
      customer_email: wo.customer_email || wo.customer_email_ref, customer_class: customerClass, customer_subcategory: customerSub,
      classification_from_job: classification.fromJob,
      payer_type: wo.payer_type, mechanic_id: wo.mechanic_id, mechanic_name: wo.mechanic_name, total_amount: wo.total_amount,
      service_status_token: wo.service_status_token, plate_number: wo.plate_number, make: wo.make, model: wo.model,
      vehicle_id: wo.vehicle_id, vin: wo.vin || null, odometer_in: wo.odometer_in, description: wo.description,
      customer_approved_at: wo.customer_approved_at, intake_channel: wo.intake_channel, updated_at: wo.updated_at,
      enquiry_id: wo.enquiry_id || null, fleet_intake_id: wo.fleet_intake_id || null,
      // Client feedback, 27 Nov 2026 (points 3, 4)
      service_advisor_id: wo.service_advisor_id || null, service_advisor_name: wo.service_advisor_name || null,
      vehicle_received_at: wo.vehicle_received_at || null, vehicle_received_by_name: wo.vehicle_received_by_name || null,
      entity_id: wo.entity_id || null, entity_name: wo.entity_name || null,
    },
    // Point 5: the Inspection job card → Main job card, or stopped at the inspection.
    main_job_card: main ? {
      id: main.id, job_card_number: main.job_card_number, converted_at: main.converted_at || null,
      stopped_at: main.stopped_at_inspection_at || null, stopped_reason: main.stopped_reason || null,
    } : null,
    steps,
    current_step: steps.find(s => s.state === 'current')?.n || null,
    next: nextAction({ wo, steps, estimate: stepEstimate, pricing, approved, counterPriced, managerApproved, intakeMissing, cards, workDone, qcPassed, qcFailed, pickupContacted, paid, gateReleased, isClosed, isCancelled, rejectedAll, partsWaiting, mrnMissing, customerClass, physical, techDone,
      isInternal, received, converted, stopped, invoice, invoiceApproved, gateIssued }),
    // Step 3: where the physical inspection and the customer's acknowledgement stand.
    physical_inspection: physical,
    // Step 4: the technical inspection (null = not started).
    technical_inspection: technical,
    job_cards: cards,
    estimate: estimate ? { ...estimate, pricing } : null,
    estimates,
    supplementary_estimates: supplementary,
    // Priced at the counter (no estimate); and the supplementary estimate
    // Steps 4–6 follow when there is no main estimate (id, or null).
    counter_priced: counterPriced,
    lone_supplementary_id: loneSupplementary?.id || null,
    inspections,
    invoice,
    contacts,
    gate_pass: gatePass,
    assignment: assignment[0] || null,
    qc_checklist: QC_CHECKLIST,
    parts_waiting: partsWaiting.length,
  };
}

/* ── Step 5 parts categories: Genuine, After-Market, Used ─────────────────
 * The customer's parts preference (service_estimates.parts_preference) is
 * any combination of the three. The Store prices every part line in each
 * category of the preference: available or not (*_available 0 = not
 * available), the price, and the expected delivery (*_expected_date; none =
 * in stock). When a requested category is not available the Store may offer
 * an ALTERNATIVE — a category the customer did not ask for
 * (alternative_option, standing in for alternative_for) — which only ever
 * counts once the customer has approved the line with it. Nothing falls back
 * to another category by itself.
 */
export const PART_CATEGORIES = ['genuine', 'after_market', 'used'];
export const PART_CATEGORY_LABEL = { genuine: 'Genuine', after_market: 'After-Market', used: 'Used' };
const CATEGORY_COLUMN = { genuine: 'genuine', after_market: 'aftermarket', used: 'used' };

/** The estimate_lines columns of one category: { price, available, expected, partNumber }. */
export function categoryColumns(category) {
  const p = CATEGORY_COLUMN[category];
  // Each part type has its own part number (client review, 2 Nov 2026).
  return { price: `${p}_price`, available: `${p}_available`, expected: `${p}_expected_date`, partNumber: `${p}_part_number` };
}

/**
 * The estimate's parts preference, in the order Genuine, After-Market, Used.
 * Takes the estimate row (or the preference itself: 'genuine,used' or an
 * array). An estimate from before the preference existed reads it from the
 * format it was sent in (Format 1 Genuine, 2 After-Market, 3 both).
 */
export function partsPreference(source) {
  const est = source && typeof source === 'object' && !Array.isArray(source) ? source : { parts_preference: source };
  const raw = est.parts_preference;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',').map(s => s.trim()) : [];
  const pref = PART_CATEGORIES.filter(c => list.includes(c));
  if (pref.length) return pref;
  if (est.estimate_format === 'genuine') return ['genuine'];
  if (est.estimate_format === 'after_market') return ['after_market'];
  return ['genuine', 'after_market'];
}

/** The old Format a preference amounts to (genuine / after_market / both), or null when it has none (Used). */
export function formatOfPreference(pref) {
  const key = PART_CATEGORIES.filter(c => pref.includes(c)).join(',');
  return { genuine: 'genuine', after_market: 'after_market', 'genuine,after_market': 'both' }[key] || null;
}

const priceOrNull = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * One category of a part line. available: true / false / null (not priced
 * yet); decided: priced or marked not available; usable: can be chosen.
 */
export function partCategory(l, category) {
  const col = categoryColumns(category);
  const unavailable = l[col.available] !== null && l[col.available] !== undefined && Number(l[col.available]) === 0;
  const price = unavailable ? null : priceOrNull(l[col.price]);
  return {
    option: category, price,
    part_number: l[col.partNumber] || null,
    available: unavailable ? false : price != null ? true : null,
    expected_date: !unavailable && l[col.expected] ? String(l[col.expected]).slice(0, 10) : null,
    decided: unavailable || price != null,
    usable: price != null,
  };
}

/** True when the Store has entered anything per category (otherwise: a line priced as one unit price, before categories). */
export function hasCategoryPricing(l) {
  return PART_CATEGORIES.some(c => {
    const col = categoryColumns(c);
    return (l[col.price] !== null && l[col.price] !== undefined) || (l[col.available] !== null && l[col.available] !== undefined);
  });
}

/**
 * The part types ticked on a line: estimate_lines.part_type, a list such as
 * 'genuine,used' (client feedback, 9 Dec 2026: tick boxes on each part; it
 * held one job-wide type from 30 Nov 2026). [] when none was set.
 */
export function lineTypes(l) {
  const raw = Array.isArray(l?.part_type) ? l.part_type : String(l?.part_type ?? '').split(',');
  const set = new Set(raw.map(s => String(s).trim()));
  return PART_CATEGORIES.filter(c => set.has(c));
}
/** Part types sent as an array or 'genuine,used', stored as 'genuine,used'; null when none is valid. */
export function partTypesValue(v) {
  const list = lineTypes({ part_type: v });
  return list.length ? list.join(',') : null;
}

/**
 * The categories a line is priced and chosen in: the types ticked on it
 * (or its job's type, on an estimate from 30 Nov – 9 Dec 2026), else the
 * estimate's preference.
 */
export function linePreference(l, pref) {
  const own = lineTypes(l);
  return own.length ? own : pref;
}

/**
 * What the customer can choose for a part line: each requested category,
 * and the alternative (priced and available, a category outside the
 * preference) or null. A line of a job with a part type offers that type only.
 */
export function partOptions(l, estimatePref) {
  const pref = linePreference(l, estimatePref);
  const requested = pref.map(c => partCategory(l, c));
  let alternative = null;
  const alt = l.alternative_option;
  if (alt && PART_CATEGORIES.includes(alt) && !pref.includes(alt)) {
    const o = partCategory(l, alt);
    if (o.usable) {
      alternative = {
        ...o, alternative: true,
        for: pref.includes(l.alternative_for) ? l.alternative_for : (requested.find(r => r.available === false)?.option || null),
        approved: l.alternative_approved === null || l.alternative_approved === undefined ? null : Number(l.alternative_approved) === 1,
      };
    }
  }
  return { requested, alternative };
}

/**
 * The option a part line counts at: the customer's choice while it is still
 * on offer, else the first priced, available requested category. The
 * alternative counts only when the customer approved the line with it.
 * null = nothing to count (not priced, or nothing available).
 */
export function effectivePartOption(l, pref) {
  const { requested, alternative } = partOptions(l, pref);
  const usable = requested.filter(o => o.usable);
  if (l.part_option) {
    const chosen = usable.find(o => o.option === l.part_option)
      || (alternative && alternative.option === l.part_option && alternative.approved ? alternative : null);
    if (chosen) return chosen;
  }
  return usable[0] || null;
}

/**
 * A part line the Store has still to price: a requested category that is
 * neither priced nor marked not available. A line priced before categories
 * existed (a unit price only) counts as priced.
 */
export function partLineUnpriced(l, pref) {
  if (l.line_type !== 'parts') return false;
  if (!hasCategoryPricing(l)) return !(Number(l.unit_price) > 0);
  return partOptions(l, pref).requested.some(o => !o.decided);
}

/** partLineUnpriced() in SQL, for the queues: `l` is the estimate_lines row, `e` its service_estimates row. */
export const UNPRICED_PART_SQL = `(l.line_type = 'parts' AND CASE
    WHEN l.genuine_price IS NULL AND l.aftermarket_price IS NULL AND l.used_price IS NULL
     AND l.genuine_available IS NULL AND l.aftermarket_available IS NULL AND l.used_available IS NULL
    THEN COALESCE(l.unit_price, 0) = 0
    ELSE (FIND_IN_SET('genuine', COALESCE(l.part_type, e.parts_preference)) > 0 AND l.genuine_price IS NULL AND COALESCE(l.genuine_available, 1) <> 0)
      OR (FIND_IN_SET('after_market', COALESCE(l.part_type, e.parts_preference)) > 0 AND l.aftermarket_price IS NULL AND COALESCE(l.aftermarket_available, 1) <> 0)
      OR (FIND_IN_SET('used', COALESCE(l.part_type, e.parts_preference)) > 0 AND l.used_price IS NULL AND COALESCE(l.used_available, 1) <> 0)
  END)`;

/**
 * Step 5 numbers: for each job (estimate lines grouped by job_name), the
 * parts and the total in each category of the customer's preference. Labour
 * counts in every category. A part counts in a category only when it is
 * priced and available in it — there is no fallback to another category; the
 * job is flagged (na) instead. Alternatives are listed on their own and
 * never added to a category's total.
 *
 * `preference`: the estimate row, or its parts_preference (default Genuine +
 * After-Market). The Genuine / After-Market keys of Format 1/2/3 stay for the
 * screens that read them (null when that category was not asked for).
 */
export function summariseEstimatePricing(lines, preference = null) {
  // The estimate's preference, plus any job part type outside it (30 Nov 2026).
  const basePref = partsPreference(preference);
  const pref = PART_CATEGORIES.filter(c => basePref.includes(c) || (lines || []).some(l => lineTypes(l).includes(c)));
  const zero = () => Object.fromEntries(pref.map(c => [c, 0]));
  const jobs = new Map();
  const alternatives = [];
  let unpricedParts = 0, unpricedLabour = 0, partLines = 0, labourLines = 0, rejected = 0;
  for (const l of lines) {
    const key = (l.job_name || l.description || 'Job').trim();
    if (!jobs.has(key)) jobs.set(key, { job: key, labour: 0, other: 0, parts: zero(), na: Object.fromEntries(pref.map(c => [c, false])), alternative: 0, alternatives: 0, waiting: 0, partLines: 0, lines: 0, type: null, mixed: false });
    const j = jobs.get(key);
    j.lines++;
    // The job's one part type: when every part of it is quoted in the same
    // single type (one price per job on the customer's copy).
    const own = lineTypes(l);
    if (l.line_type === 'parts' || own.length) {
      if (own.length !== 1 || (j.type && j.type !== own[0])) j.mixed = true;
      else j.type = own[0];
    }
    if (l.customer_status === 'rejected') rejected++;
    const qty = Number(l.quantity) || 1;
    if (l.line_type === 'labour') {
      labourLines++;
      if (l.unit_price == null || Number(l.unit_price) <= 0) unpricedLabour++;
      j.labour += qty * Number(l.unit_price || 0);
    } else if (l.line_type === 'parts') {
      partLines++; j.partLines++;
      if (partLineUnpriced(l, pref)) { unpricedParts++; j.waiting++; }
      if (!hasCategoryPricing(l)) {
        // Priced as one unit price before categories existed: the same in each.
        for (const c of pref) j.parts[c] += qty * Number(l.unit_price || 0);
        continue;
      }
      const { requested, alternative } = partOptions(l, pref);
      // In each type the part was ticked for, it counts at that price; in a
      // type it was not ticked for, at its own first priced type — so each
      // column of the job is a total the customer could really pay.
      const fallback = requested.find(o => o.usable) || null;
      const noneAvailable = requested.length > 0 && requested.every(r => r.available === false);
      for (const c of pref) {
        const own = requested.find(r => r.option === c);
        const at = own || fallback;
        if (at?.usable) j.parts[c] += qty * at.price;
        else if (own ? own.available === false : noneAvailable) j.na[c] = true;
      }
      if (alternative) {
        j.alternative += qty * alternative.price; j.alternatives++;
        alternatives.push({
          line_id: l.id ?? null, job: key, description: l.description, option: alternative.option, for: alternative.for,
          price: alternative.price, quantity: qty, amount: Math.round(qty * alternative.price * 100) / 100,
          expected_date: alternative.expected_date, approved: alternative.approved,
        });
      }
    } else {
      j.other += qty * Number(l.unit_price || 0);
    }
  }
  const r2 = n => Math.round(n * 100) / 100;
  const has = c => pref.includes(c);
  const out = [...jobs.values()].map(j => {
    if (j.mixed) j.type = null;
    const parts = Object.fromEntries(pref.map(c => [c, r2(j.parts[c])]));
    const totals = Object.fromEntries(pref.map(c => [c, r2(j.labour + j.parts[c] + j.other)]));
    return {
      job: j.job, part_type: j.type, labour: r2(j.labour), other: r2(j.other), parts, totals, na: j.na,
      alternative_parts: r2(j.alternative), alternatives: j.alternatives, waiting: j.waiting, part_lines: j.partLines,
      genuine_parts: has('genuine') ? parts.genuine : null, after_market_parts: has('after_market') ? parts.after_market : null,
      total_genuine: has('genuine') ? totals.genuine : null, total_after_market: has('after_market') ? totals.after_market : null,
      genuine_na: !!j.na.genuine, after_market_na: !!j.na.after_market,
    };
  });
  const totals = Object.fromEntries(pref.map(c => [c, r2(out.reduce((s, j) => s + j.totals[c], 0))]));
  return {
    preference: pref,
    // Every job has its own part type: one price per job, no columns per type.
    per_job_type: out.length > 0 && out.every(j => j.part_type),
    jobs: out,
    totals,
    total_genuine: has('genuine') ? totals.genuine : null,
    total_after_market: has('after_market') ? totals.after_market : null,
    alternatives,
    lines: lines.length, partLines, labourLines, unpricedParts, unpricedLabour, rejected,
  };
}

function nextAction(c) {
  const { steps } = c;
  // who_key / key are i18n keys (workflow.who.* / workflow.next.*); text is the English fallback.
  const N = (whoKey, who, key, text, action = null, params = {}) => ({ who_key: whoKey, who, key, text, action, params });
  if (c.isCancelled) return N(null, null, 'cancelled', 'This job card is cancelled.');
  if (c.isClosed) return N(null, null, 'closed', 'Job closed. Nothing left to do.');
  const cur = steps.find(s => s.state === 'current');
  if (c.rejectedAll) return N('service_advisor', 'Service Advisor', 'rejected_all', 'The customer rejected the estimate. The regret email has gone out — record their reason and close the job.');
  if (!cur) return null;
  switch (cur.key) {
    case 'classification': return N('service_advisor', 'Service Advisor', 'classify', 'Classify the customer: Internal or External, then Fleet, Insurance, Asset, Staff or Walk-in.', 'classify');
    case 'intake': {
      // Say what is missing, not just "the intake" (C7).
      const list = c.intakeMissing.length ? c.intakeMissing : ['the vehicle', 'the reported issue'];
      const missing = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0];
      return N('service_advisor', 'Service Advisor', 'intake_missing', `Record ${missing} on the work order.`, 'edit', { missing });
    }
    case 'job_card': {
      // An internal customer: a Service Advisor, then the vehicle received
      // (client feedback, 27 Nov 2026, point 4), and the card opens.
      if (c.isInternal) {
        if (!c.wo.service_advisor_id) return N('service_advisor', 'Service Advisor', 'assign_advisor', 'Assign the job to a Service Advisor.', 'assign_advisor');
        if (!c.received) return N('service_advisor', 'Service Advisor', 'confirm_received',
          'Confirm the vehicle is received — the technical inspection follows.', 'vehicle_received');
      }
      // An external customer's job card waits for their acknowledgement of
      // the physical inspection (lib/physical-inspection.js), which opens it.
      const p = c.physical;
      if (!p.needed || p.acknowledged || p.override) return N('service_advisor', 'Service Advisor', 'open_job_card', 'Send the car to the technical inspection.', 'open_job_card');
      if (p.status === 'none') return N('service_advisor', 'Service Advisor', 'physical_inspection',
        'Do the physical inspection with the customer: the vehicle\'s condition, damage and photos, and their signature. The job card opens when they sign.', 'inspect');
      if (p.status === 'draft') return N('service_advisor', 'Service Advisor', 'finish_physical_inspection',
        'Finish the physical inspection and get the customer\'s signature. The job card opens when they sign.', 'inspect');
      if (p.shared_at) return N('customer', 'Customer', 'await_acknowledgement',
        'Waiting for the customer\'s acknowledgement — the link was sent. They sign from the link or in the customer portal, and the job card opens.', 'inspect');
      return N('service_advisor', 'Service Advisor', 'send_inspection_link',
        'Waiting for the customer\'s acknowledgement — send them the inspection link to sign. The job card opens when they sign.', 'inspect');
    }
    case 'inspection_pricing':
      if (!c.estimate) {
        // The Supervisor / Foreman's technical report comes first, once the
        // job card is open; the advisor raises the estimate from it (POST
        // /estimates refuses one without a completed report).
        // Point 5: the report is stored — the job goes ahead on the Main job
        // card, or stops at the inspection.
        if (c.techDone) return N('service_advisor', 'Service Advisor', 'create_estimate_from_report',
          'Raise the estimate from the technical report: price the labour; the parts go to the Store.', 'create_estimate');
        if (c.physical.job_card_open || !c.physical.needed) return N('supervisor_foreman', 'Supervisor / Foreman', 'technical_inspection',
          'Carry out the technical inspection and write the technical report — each service line with its labour and parts.', 'tech_inspect');
        return N('service_advisor', 'Service Advisor', 'create_estimate', 'Carry out the technical inspection, then raise the estimate from its report.', 'create_estimate');
      }
      if (c.pricing?.unpricedParts > 0) {
        const pref = prefText(partsPreference(c.estimate));
        return N('storekeeper', 'Storekeeper', 'price_parts_categories', `Price the parts in the customer's categories (${pref}), or mark a category not available.`, 'price_parts', { pref });
      }
      return N('service_advisor', 'Service Advisor', 'price_labour', 'Price the labour on the estimate.', 'open_estimate');
    case 'estimate':
      if (c.counterPriced && !c.managerApproved) return N('service_advisor', 'Service Advisor', 'counter_needs_estimate',
        'This external job was priced at the counter without Supervisor / Workshop Manager approval. Raise the estimate so it can be approved before it goes to the customer.', 'create_estimate');
      if (c.counterPriced) return N('service_advisor', 'Service Advisor', 'record_approval', 'Record how the customer agreed to the job card.', 'record_approval');
      if (!c.managerApproved)
        return N('manager', 'Supervisor / Workshop Manager', 'approve_estimate', 'Approve the estimate before it goes to this external customer.', 'open_estimate');
      return N('service_advisor', 'Service Advisor', 'send_estimate', 'Send the estimate to the customer by WhatsApp or Email.', 'open_estimate');
    case 'work':
      if (!c.approved) return N('customer', 'Customer', 'await_customer', 'Waiting for the customer to approve or reject the estimate lines.', c.counterPriced ? 'record_approval' : 'open_estimate');
      if (!c.wo.mechanic_id && c.mrnMissing) return N('team_leader', 'Team Leader', 'request_parts', 'Request the parts from the Store with a material requisition (MRN), then assign the technician.', 'parts');
      if (!c.wo.mechanic_id) return N('team_leader', 'Team Leader', 'assign', 'Assign the job to a technician.', 'assign');
      if (c.partsWaiting.length) return N('storekeeper', 'Storekeeper', 'parts_waiting', `${c.partsWaiting.length} part(s) not issued yet — check the shelf or record the expected arrival date.`, 'parts', { n: c.partsWaiting.length });
      return N('technician', 'Technician', 'work', 'Work the job with time booking (Start / Pause / Stop), then mark it done.', 'time');
    case 'closure':
      // Client feedback (27 Nov 2026), point 20: QC → invoice approved by the
      // customer → gate pass (Service Advisor) → released at the gate (Security).
      if (c.stopped) {
        if (!c.gateIssued) return N('service_advisor', 'Service Advisor', 'gate_pass_stopped', 'The job stopped at the inspection. Issue the gate pass so the vehicle can leave.', 'gate_pass');
        if (!c.gateReleased) return N('security', 'Security Guard', 'await_release', 'At the gate — the Security Guard checks the gate pass and releases the vehicle.', 'gate_pass');
        return N('service_advisor', 'Service Advisor', 'close', 'Close the job.', 'close');
      }
      if (c.qcFailed) return N('team_leader', 'Team Leader', 'qc_failed', 'The quality check failed. Reassign the job and put it back in work, then re-check.', 'assign');
      if (!c.qcPassed) return N('quality_analyst', 'Quality Analyst', 'qc', 'Pass or fail the vehicle at the quality check, including the test drive.', 'qc');
      if (!c.invoice) return N('service_advisor', 'Service Advisor', 'raise_invoice', 'The quality check passed. Raise the invoice and send it to the customer for approval.', 'send_invoice');
      if (!c.invoiceApproved && !c.invoice.sent_for_approval_at) return N('service_advisor', 'Service Advisor', 'send_invoice', 'Send the invoice to the customer for approval.', 'send_invoice');
      if (!c.invoiceApproved) return N('customer', 'Customer', 'await_invoice', 'Waiting for the customer to approve the invoice — or record their approval.', 'send_invoice');
      if (!c.paid) return N('cashier', 'Cashier / Service Advisor', 'payment', 'Take the payment.', 'invoice');
      if (!c.gateIssued) return N('service_advisor', 'Service Advisor', 'gate_pass', 'Issue the gate pass and share it with the Security Guard.', 'gate_pass');
      if (!c.gateReleased) return N('security', 'Security Guard', 'await_release', 'At the gate — the Security Guard checks the gate pass and releases the vehicle.', 'gate_pass');
      return N('service_advisor', 'Service Advisor', 'close', 'The vehicle has left. Close the job.', 'close');
    default: return null;
  }
}

/** Step 3's "acknowledged by the customer" check: [detail, detail_i18n]. */
function physicalAckDetail(p, jobCardOpened) {
  const who = p.signed_by_name ? ` · ${p.signed_by_name}` : '';
  if (!p.needed) return ['Not needed — internal customer', { key: 'val.not_needed_internal' }];
  if (p.acknowledged) {
    return ({
      on_site: [`Signed at the car${who}`, { key: 'val.pi_on_site', params: { name: p.signed_by_name || '' } }],
      link: [`Signed from the link${who}`, { key: 'val.pi_link', params: { name: p.signed_by_name || '' } }],
      portal: [`Signed in the customer portal${who}`, { key: 'val.pi_portal', params: { name: p.signed_by_name || '' } }],
      paper: ['Paper form uploaded', { key: 'val.pi_paper' }],
    })[p.via] || [null, null];
  }
  if (p.override) {
    const text = `Skipped — job card opened by ${p.override.by || 'a manager'}${p.override.reason ? `: ${p.override.reason}` : ''}`;
    return [text, { key: 'val.pi_override', params: { name: p.override.by || '', reason: p.override.reason || '' } }];
  }
  if (p.status === 'completed') {
    return p.shared_at ? ['Link sent — waiting for the signature', { key: 'val.pi_link_sent' }]
      : ['Completed, not signed — send the link', { key: 'val.pi_unsigned' }];
  }
  if (p.status === 'draft') return ['In progress', { key: 'val.pi_in_progress' }];
  if (jobCardOpened) return ['Not recorded — the job card was opened before it was required', { key: 'val.pi_before_rule' }];
  return [null, null];
}

/** Step 4's "Technical inspection" check: [detail, detail_i18n]. */
function techInspectionDetail(technical, estimate, counterPriced) {
  if (technical?.status === 'completed') {
    const name = technical.completed_by_name || '';
    const lines = `${technical.lines} service line${technical.lines === 1 ? '' : 's'}`;
    return [`Completed${name ? ` by ${name}` : ''} · ${lines}`, { key: 'val.tech_report_done', params: { name, n: technical.lines } }];
  }
  if (estimate) return [`With estimate ${estimate.estimate_number}`, { key: 'val.tech_with_estimate', params: { est: estimate.estimate_number } }];
  if (technical) {
    return [`In progress — ${technical.lines} service line${technical.lines === 1 ? '' : 's'} so far`, { key: 'val.tech_in_progress', params: { n: technical.lines } }];
  }
  if (counterPriced) return ['Not recorded — priced at the counter', { key: 'val.inspection_not_recorded' }];
  return [null, null];
}

/** How many service lines a technical report has (technical_inspections.service_lines, JSON). */
function countLines(v) {
  try { const a = typeof v === 'string' ? JSON.parse(v) : v; return Array.isArray(a) ? a.length : 0; } catch { return 0; }
}

function timeByCardRunning(cards) { return cards.some(c => c.time.state === 'running'); }
function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : s; }
function clip(s, max) { const t = String(s || '').trim(); return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t; }
function fmtSub(s) { return s ? ({ walkin: 'Walk-in', fleet: 'Fleet', insurance: 'Insurance', asset: 'Asset' })[s] || cap(s) : null; }
/** The customer's parts categories in words: "Genuine", "Genuine & After-Market", "Genuine, After-Market & Used". */
function prefText(pref) {
  const words = pref.map(c => PART_CATEGORY_LABEL[c] || c);
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} & ${words.at(-1)}` : words[0] || '';
}
function fmtOutcome(o) { return o === 'reached' ? 'reached' : o === 'no_answer' ? 'no answer' : o === 'message_sent' ? 'message sent' : 'logged'; }
/** 27 Nov, 09:37 — a moment on a check line. */
function fmtStamp(d) {
  if (!d) return null;
  const x = new Date(d);
  return Number.isNaN(x.getTime()) ? null : x.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}
export function fmtMinutes(m) { const h = Math.floor(m / 60); const mm = m % 60; return h ? `${h}h ${mm}m` : `${mm}m`; }

/**
 * Step 6, technician assignment: the main job card follows the work order's
 * technician, and the technician is told. Called by every assign path
 * (Team Leader board, job card screen, work order assign).
 */
export async function onTechnicianAssigned({ workOrderId, workshopId, mechanicId }) {
  try {
    // An external job whose physical inspection is not acknowledged yet has
    // no job card, and assigning a technician does not open one.
    const { jobCard: main } = await openJobCardIfReady({ workOrderId, workshopId, notify: false });
    if (main) await execute('UPDATE job_cards SET mechanic_id = ? WHERE id = ?', [mechanicId, main.id]);
    // The jobs on it follow the job card's technician straight away (the scan
    // station reads them), whichever screen assigned the whole job.
    if (main) {
      const { syncJobTasks } = await import('./job-tasks.js');
      await syncJobTasks({ workOrderId, workshopId });
    }
    await notifyTechnicianAssigned({ workshopId, workOrderId, mechanicId, jobCardId: main?.id || null });
  } catch (err) {
    console.error('[Workflow] assignment follow-up failed:', err.message);
  }
}

/**
 * Step 6: tell the technician a job card is theirs — in-app ("Job assigned:
 * WO · plate", the prefix the QA suite checks) and a phone push ("New job
 * card: plate vehicle"), both opening the card in the technician app. The
 * job card, vehicle and reported issue only: no customer name or phone, no
 * money, no "pickup".
 *
 * Every assign path ends here — onTechnicianAssigned, lib/notify.js
 * notifyMechanicAssigned (job assignment, auto-assign) and a manual
 * "assigned" status — and the in-app dedup (technician + work order +
 * 'workflow_assigned' within the hour) keeps it to one notice and one push
 * per assignment.
 *
 * @returns {Promise<null|{jobCardId, jobCardNumber, plate, makeModel, complaint, link}>}
 *   what was said (lib/notify.js reuses it for the technician's email), or
 *   null when the work order does not exist.
 */
export async function notifyTechnicianAssigned({ workshopId, workOrderId, mechanicId, jobCardId = null }) {
  const [wo] = await query(
    `SELECT wo.work_order_number, wo.description, v.plate_number, v.make, v.model
       FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id WHERE wo.id = ? AND wo.workshop_id = ?`,
    [workOrderId, workshopId]
  );
  if (!wo) return null;
  // The card named in the notice: the one given, else the technician's own
  // (main first), else the work order's main card.
  const [jc] = jobCardId
    ? await query('SELECT id, job_card_number FROM job_cards WHERE id = ? AND workshop_id = ?', [jobCardId, workshopId])
    : await query(
      `SELECT id, job_card_number FROM job_cards
        WHERE work_order_id = ? AND workshop_id = ? AND status <> 'cancelled' AND (mechanic_id = ? OR parent_job_card_id IS NULL)
        ORDER BY mechanic_id = ? DESC, parent_job_card_id IS NOT NULL, id LIMIT 1`,
      [workOrderId, workshopId, mechanicId, mechanicId]);
  const plate = String(wo.plate_number || '').trim();
  const makeModel = [wo.make, wo.model].filter(Boolean).join(' ').trim();
  const vehicle = [plate, makeModel].filter(Boolean).join(' ');
  const complaint = shortText(wo.description, 140);
  const what = jc ? `Job card ${jc.job_card_number}` : `Work order ${wo.work_order_number}`;
  // Only a card given by the caller is trusted as theirs; otherwise the link
  // looks up the technician's own card (a card that is not theirs would 404).
  const link = await technicianJobLink({ workshopId, mechanicId, orderId: workOrderId, jobCardId });
  await notifyMechanic(workshopId, mechanicId, {
    title: `Job assigned: ${wo.work_order_number}${plate ? ` · ${plate}` : ''}`,
    body: `${what} assigned${vehicle ? `: ${vehicle}` : ''}${complaint ? ` — ${complaint}` : ''}${complaint.endsWith('…') ? ' ' : '. '}Press Start when you begin.`,
    link, orderId: workOrderId, type: 'workflow_assigned',
    push: { title: `New job card: ${vehicle || wo.work_order_number}` },
  });
  return { jobCardId: jc?.id || null, jobCardNumber: jc?.job_card_number || null, plate, makeModel, complaint, link };
}

/* ── The Service Advisor in charge (client feedback, 27 Nov 2026) ─────────
 * Point 3: an entity's fleet is looked after by one Service Advisor
 * (customer_entities.advisor_user_id), so its jobs go to them. Point 4: an
 * internal customer's work order is assigned to a Service Advisor first, who
 * then confirms the vehicle is received. work_orders.service_advisor_id. */

/** Role keys that act as the Service Advisor ('dispatcher': the legacy front desk). */
export const ADVISOR_ROLE_KEYS = ROLE_GROUPS.service_advisor;

/** True when the user id is an active Service Advisor of the workshop. */
export async function isServiceAdvisor(userId, workshopId) {
  if (!userId) return false;
  const [u] = await query(
    `SELECT u.id FROM users u LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.id = ? AND u.workshop_id = ? AND u.is_active = 1 AND COALESCE(r.slug, u.role) IN (?)`,
    [userId, workshopId, ADVISOR_ROLE_KEYS]);
  return !!u;
}

/**
 * Who a new job goes to: the entity's Service Advisor for an internal
 * account whose entity has one, else the person opening it when they are a
 * Service Advisor, else nobody (the job shows "Assign a Service Advisor").
 */
export async function defaultServiceAdvisor({ workshopId, customerId = null, userId = null }) {
  if (customerId) {
    const [e] = await query(
      `SELECT ce.advisor_user_id FROM customers c JOIN customer_entities ce ON ce.id = c.entity_id
        WHERE c.id = ? AND c.workshop_id = ? AND ce.advisor_user_id IS NOT NULL`, [customerId, workshopId]);
    if (e?.advisor_user_id && await isServiceAdvisor(e.advisor_user_id, workshopId)) return e.advisor_user_id;
  }
  return await isServiceAdvisor(userId, workshopId) ? userId : null;
}

/**
 * Set the work order's Service Advisor, log it and tell them. `advisorId`
 * null clears it. Never throws; returns the advisor's name, or null.
 */
export async function setServiceAdvisor({ workOrderId, workshopId, advisorId, byUserId = null, note = null }) {
  try {
    const [wo] = await query(
      `SELECT wo.id, wo.work_order_number, wo.status, wo.service_advisor_id, wo.customer_name, wo.description, v.plate_number
         FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id WHERE wo.id = ? AND wo.workshop_id = ?`,
      [workOrderId, workshopId]);
    if (!wo || Number(wo.service_advisor_id || 0) === Number(advisorId || 0)) return null;
    await execute('UPDATE work_orders SET service_advisor_id = ? WHERE id = ?', [advisorId || null, wo.id]);
    const [u] = advisorId ? await query('SELECT full_name FROM users WHERE id = ?', [advisorId]) : [];
    await execute('INSERT INTO work_order_status_logs (work_order_id, status, changed_by, note) VALUES (?, ?, ?, ?)',
      [wo.id, wo.status, byUserId, note || (advisorId ? `Service Advisor: ${u?.full_name || `user #${advisorId}`}` : 'Service Advisor removed')]);
    if (advisorId && Number(advisorId) !== Number(byUserId || 0)) {
      const vehicle = wo.plate_number ? ` · ${wo.plate_number}` : '';
      const complaint = shortText(wo.description, 100);
      await createInAppNotification({
        workshopId, userId: advisorId, type: 'workflow_advisor_assigned', icon: '🧾',
        title: `Assigned to you: ${wo.work_order_number}${vehicle}`,
        body: `${wo.customer_name || 'A customer'}${complaint ? ` — ${complaint}` : ''}. Confirm when the vehicle is received.`,
        link: `/work-orders/${wo.id}`, orderId: wo.id,
      });
    }
    return u?.full_name || null;
  } catch (err) {
    console.error('[Workflow] set service advisor failed:', err.message);
    return null;
  }
}

/* ── Point 5: the Inspection job card becomes the Main job card ─────────
 * After the technical report the job either goes ahead — the Inspection job
 * card is converted to the Main job card (same card and number, so its
 * barcode and history stay; the Inspection job card is not listed any more)
 * and the estimate is raised from it — or it stops at the inspection: the
 * card stays the Inspection job card and the vehicle leaves with a gate pass. */

/**
 * Convert the work order's Inspection job card to the Main job card. Safe to
 * call again (returns the card as it is). Returns the main card, or null when
 * the job has none or stopped at the inspection.
 */
export async function convertToMainJobCard({ workOrderId, workshopId, userId = null }) {
  const main = await getMainJobCard(workOrderId, workshopId);
  if (!main || main.converted_at) return main;
  if (main.stopped_at_inspection_at) return null;
  const r = await execute(
    `UPDATE job_cards SET converted_at = NOW(), converted_by = ?,
            title = IF(title IN ('Inspection job card', 'Main job card') OR title IS NULL, 'Main job card', title)
      WHERE id = ? AND converted_at IS NULL AND stopped_at_inspection_at IS NULL`, [userId, main.id]);
  if (r.affectedRows) {
    const [wo] = await query('SELECT status FROM work_orders WHERE id = ?', [workOrderId]);
    await execute('INSERT INTO work_order_status_logs (work_order_id, status, changed_by, note) VALUES (?, ?, ?, ?)',
      [workOrderId, wo?.status || 'pending', userId, `Customer approved — job card ${main.job_card_number} opened`]);
  }
  return getMainJobCard(workOrderId, workshopId);
}

/** A new job's Service Advisor (defaultServiceAdvisor), when it has none. Never throws. */
export async function assignDefaultAdvisor({ workOrderId, workshopId, userId = null }) {
  try {
    const [wo] = await query('SELECT customer_id, service_advisor_id FROM work_orders WHERE id = ? AND workshop_id = ?', [workOrderId, workshopId]);
    if (!wo || wo.service_advisor_id) return;
    const advisorId = await defaultServiceAdvisor({ workshopId, customerId: wo.customer_id, userId });
    if (advisorId) await setServiceAdvisor({ workOrderId, workshopId, advisorId, byUserId: userId });
  } catch (err) {
    console.error('[Workflow] default advisor failed:', err.message);
  }
}

/** Step 6: the customer approved — the floor is told the work is ready to assign. */
export async function onWorkApproved({ workOrderId, workshopId, userId = null, how = '' }) {
  try {
    // Not for an external job whose physical inspection is not acknowledged
    // yet (a job priced and agreed at the counter): its card opens on the
    // acknowledgement, and only then can it be assigned.
    const { jobCard: opened } = await openJobCardIfReady({ workOrderId, workshopId, userId, notify: false });
    // Approved work goes ahead on the Main job card (client feedback, 27 Nov 2026, point 5).
    const main = opened ? (await convertToMainJobCard({ workOrderId, workshopId, userId })) || opened : null;
    const [wo] = await query('SELECT work_order_number, mechanic_id FROM work_orders WHERE id = ? AND workshop_id = ?', [workOrderId, workshopId]);
    if (!wo) return;
    // Point 17: the parts go to the Store at once, on a material requisition.
    const mrn = main ? await (await import('./parts-request.js')).autoRaiseRequisition({ workOrderId, workshopId, userId }) : null;
    const next = !main ? 'The job card opens once the physical inspection is acknowledged.'
      : wo.mechanic_id ? 'A technician is already assigned.'
      : mrn ? `Parts requested from the Store (${mrn.req_number}); assign a technician once they are issued.` : 'Ready for the Team Leader to assign a technician.';
    await notifyGroups(workshopId, FLOOR, {
      title: `Approved: ${wo.work_order_number}`,
      body: `The customer approved the work${how ? ` (${how})` : ''}. ${next}${main ? ` Job card ${main.job_card_number}.` : ''}`,
      link: `/job-cards/${workOrderId}`, orderId: workOrderId, icon: '✅', type: 'workflow_work_approved', exceptUserId: userId,
    });
    // Points 14/17 (client meeting, 3 Nov 2026): each approved job becomes a
    // task with its own technician and barcode as soon as it is approved, so
    // the scan station knows it before anyone opens the job card. Loaded
    // lazily: job-tasks.js imports this module.
    if (main) {
      const { syncJobTasks } = await import('./job-tasks.js');
      await syncJobTasks({ workOrderId, workshopId, userId });
    }
  } catch (err) {
    console.error('[Workflow] approval follow-up failed:', err.message);
  }
}
