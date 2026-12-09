/**
 * /api/workflow — the workshop workflow, Steps 1–7
 * (Pioneer_Complete_Workshop_Workflow_Steps_1_to_7.pdf), staff side.
 * Technicians use /api/job-cards (time booking, job done, requisitions).
 *
 *   GET   /work-orders/:id                 where the job stands in Steps 1–7
 *   POST  /work-orders/:id/job-card        open the main job card (Step 3; a manager's override)
 *   PATCH /work-orders/:id/service-advisor the Service Advisor in charge (27 Nov 2026)
 *   POST  /work-orders/:id/vehicle-received the vehicle is here (internal: opens the job card)
 *   POST  /work-orders/:id/sub-job-cards   sub-job card for part of the approved work (Step 6)
 *   PATCH /job-cards/:id/technician        assign a sub-job card's technician (Step 6)
 *   GET   /store/queue                     what the Store has to act on
 *   PATCH /requisition-items/:id           Store: on the shelf → issue; not → expected arrival date (Step 6)
 *   POST  /work-orders/:id/contacts        collection call log (Step 7.2)
 *   POST  /work-orders/:id/gate-pass       final gate pass (Step 7.2)
 *   POST  /work-orders/:id/close           close the job (Step 7.2)
 */
import express from 'express';
import { query, execute } from '../lib/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { logAudit } from '../lib/audit.js';
import {
  buildWorkflow, getMainJobCard, notifyGroups, notifyMechanic,
  paymentSettled, JC_QC_PASSED, FLOOR, genJobCardNumber, UNPRICED_PART_SQL,
  ADVISOR_ROLE_KEYS, isServiceAdvisor, setServiceAdvisor, convertToMainJobCard,
} from '../lib/workflow.js';
import { syncWorkOrderFromJobCards } from '../lib/workflow-sync.js';
import { can, requireCapability, capabilitiesOf, isManagerRole } from '../lib/roles.js';
import { ASSIGN_WHERE, ASSIGN_SUB_WHERE, QC_WHERE, REWORK_WHERE } from '../lib/floor-queues.js';
import { WAITING_TASK_WHERE } from '../lib/job-tasks.js';
import { jobCardGate, openJobCardIfReady, PHYSICAL_INSPECTION_REQUIRED, VEHICLE_NOT_RECEIVED } from '../lib/physical-inspection.js';
import { ESTIMATE_APPROVAL_REQUIRED } from '../lib/job-card-approval.js';

const anyCapability = caps => (req, res, next) => caps.some(c => can(req.user, c)) ? next()
  : res.status(403).json({ success: false, code: 'ROLE_NOT_ALLOWED', message: "Your role can't do this." });
import { applyStatusChange } from './work-orders.js';
import { parseJobTypes, jobTypesOf, jobTypesFor } from '../lib/intake-rules.js';
import { partsRequestMissing } from '../lib/parts-request.js';
import { createInvoiceFromWorkOrder } from './invoices.js';

const router = express.Router();
router.use(authMiddleware);

const DEPARTMENTS = ['mechanical', 'body_paint', 'electrical', 'tyres', 'other'];
const isoDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

async function loadWorkOrder(id, workshopId) {
  const [wo] = await query(
    `SELECT wo.*, c.customer_class FROM work_orders wo LEFT JOIN customers c ON c.id = wo.customer_id
      WHERE wo.id = ? AND wo.workshop_id = ?`, [id, workshopId]);
  return wo || null;
}

// GET /api/workflow/my-tasks — what is waiting on the logged-in person's
// role, step by step (the queues behind each capability). Each group: up to
// 8 items plus the total.
router.get('/my-tasks', async (req, res) => {
  try {
    const W = req.workshopId;
    const groups = [];
    const add = async (capability, kind, title, countSql, listSql, params, map) => {
      if (!can(req.user, capability)) return;
      const [{ n }] = await query(countSql, params);
      if (!Number(n)) return;
      const rows = await query(listSql + ' LIMIT 8', params);
      groups.push({ capability, kind, title, total: Number(n), items: rows.map(map) });
    };
    // These tasks are on jobs whose job card is open: they link to the Job Cards module.
    const woItem = r => ({ id: r.id, title: r.work_order_number, subtitle: [r.plate_number, r.customer_name].filter(Boolean).join(' · '), link: `/job-cards/${r.id}`, at: r.at });
    const WO_BASE = `FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id
                     WHERE wo.workshop_id = ? AND wo.status NOT IN ('completed','cancelled')
                       AND EXISTS (SELECT 1 FROM job_cards jc WHERE jc.work_order_id = wo.id AND jc.status <> 'cancelled')`;
    const WO_COLS = 'SELECT wo.id, wo.work_order_number, wo.customer_name, v.plate_number, wo.updated_at AS at ';

    // Storekeeper. A part line still to price in the customer's categories
    // (lib/workflow.js; `l` the line, `e` its estimate).
    const UNPRICED = UNPRICED_PART_SQL;
    await add('estimate.price_parts', 'price_parts', 'Price parts',
      `SELECT COUNT(DISTINCT e.id) n FROM service_estimates e JOIN estimate_lines l ON l.estimate_id = e.id WHERE e.workshop_id = ? AND e.status = 'draft' AND ${UNPRICED}`,
      `SELECT e.id, e.estimate_number, e.customer_name, e.vehicle_plate, e.created_at AS at, COUNT(*) AS n FROM service_estimates e JOIN estimate_lines l ON l.estimate_id = e.id
        WHERE e.workshop_id = ? AND e.status = 'draft' AND ${UNPRICED} GROUP BY e.id ORDER BY e.created_at`,
      [W], r => ({ id: r.id, title: r.estimate_number, subtitle: [r.vehicle_plate, r.customer_name, `${r.n} part line(s)`].filter(Boolean).join(' · '), link: `/estimates?id=${r.id}`, at: r.at }));
    const REQ = `FROM material_requisition_items i JOIN material_requisitions r ON r.id = i.requisition_id JOIN job_cards jc ON jc.id = r.job_card_id
                 JOIN work_orders wo ON wo.id = jc.work_order_id
                 WHERE r.workshop_id = ? AND r.status <> 'cancelled' AND i.status NOT IN ('issued','cancelled','returned') AND wo.status NOT IN ('completed','cancelled')
                   AND (i.availability = 'unchecked' OR (i.availability = 'not_available' AND i.expected_date <= CURDATE()))`;
    await add('store.issue', 'store', 'Check the shelf / issue parts',
      `SELECT COUNT(*) n ${REQ}`,
      `SELECT i.id, i.description, i.quantity_requested, i.availability, i.expected_date, wo.work_order_number, wo.id AS wo_id, r.created_at AS at ${REQ} ORDER BY r.created_at`,
      [W], r => ({ id: r.id, title: `${Number(r.quantity_requested)} × ${r.description}`, subtitle: `${r.work_order_number}${r.availability === 'not_available' ? ' · re-check — expected date reached' : ''}`, link: '/store', at: r.at }));

    // Supervisor / managers: external estimates waiting for sign-off — only
    // while that sign-off is switched on (lib/job-card-approval.js; off since
    // the client's review, 2 Nov 2026).
    if (ESTIMATE_APPROVAL_REQUIRED) {
      const APPROVE = `FROM service_estimates e LEFT JOIN customers c ON c.id = e.customer_id
                       WHERE e.workshop_id = ? AND e.status = 'draft' AND e.internal_approved_at IS NULL
                         AND COALESCE(c.customer_class, 'external') <> 'internal' AND e.customer_type <> 'internal_fleet'
                         AND EXISTS (SELECT 1 FROM estimate_lines l WHERE l.estimate_id = e.id)
                         AND NOT EXISTS (SELECT 1 FROM estimate_lines l WHERE l.estimate_id = e.id AND ${UNPRICED})`;
      await add('estimate.approve', 'approve_estimate', 'Approve estimates (external customers)',
        `SELECT COUNT(*) n ${APPROVE}`,
        `SELECT e.id, e.estimate_number, e.customer_name, e.vehicle_plate, e.total_amount, e.updated_at AS at ${APPROVE} ORDER BY e.updated_at`,
        [W], r => ({ id: r.id, title: r.estimate_number, subtitle: [r.vehicle_plate, r.customer_name].filter(Boolean).join(' · '), link: `/estimates?id=${r.id}`, at: r.at }));
    }

    // Supervisor / Workshop Foreman (Step 4): the technical inspection and its
    // report (routes/technical-inspections.js), once the main job card is open
    // — an internal customer's opens with the work order — until the report
    // is completed or an estimate is raised. A job priced at the counter or
    // already agreed has no estimate to raise, so it needs no report here.
    const TECH = `FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id LEFT JOIN customers c ON c.id = wo.customer_id
                  LEFT JOIN technical_inspections ti ON ti.work_order_id = wo.id
                  WHERE wo.workshop_id = ? AND wo.status NOT IN ('completed','cancelled') AND wo.customer_approved_at IS NULL
                    AND (ti.id IS NULL OR ti.status <> 'completed')
                    AND NOT EXISTS (SELECT 1 FROM work_order_items i WHERE i.work_order_id = wo.id)
                    AND NOT EXISTS (SELECT 1 FROM service_estimates e WHERE (e.intake_work_order_id = wo.id OR e.work_order_id = wo.id)
                                       AND e.status NOT IN ('rejected','expired'))
                    AND (EXISTS (SELECT 1 FROM job_cards jc WHERE jc.work_order_id = wo.id AND jc.parent_job_card_id IS NULL AND jc.status <> 'cancelled')
                      OR ((CASE WHEN wo.intake_customer_class IS NOT NULL AND wo.intake_customer_subcategory IS NOT NULL THEN wo.intake_customer_class
                                ELSE COALESCE(c.customer_class, wo.intake_customer_class, 'external') END) = 'internal'
                          AND NOT EXISTS (SELECT 1 FROM job_cards jx WHERE jx.work_order_id = wo.id)
                          AND wo.created_at >= COALESCE((SELECT MIN(jf.created_at) FROM job_cards jf WHERE jf.workshop_id = wo.workshop_id), wo.created_at)))`;
    await add('tech.inspect', 'technical_inspection', 'Technical inspection & report',
      `SELECT COUNT(*) n ${TECH}`,
      `SELECT wo.id, wo.work_order_number, wo.customer_name, v.plate_number, wo.created_at AS at, ti.status AS ti_status ${TECH} ORDER BY wo.created_at`,
      [W], r => ({ ...woItem(r), subtitle: [r.plate_number, r.customer_name, r.ti_status ? 'report in progress' : 'not started'].filter(Boolean).join(' · ') }));

    // Service Advisor
    // Step 3: external jobs whose job card waits for the physical inspection
    // and the customer's acknowledgement (lib/physical-inspection.js). A job
    // with no card opened before the workshop's first job card is the old
    // system's, as on the Vehicle Status Board (lib/job-phase.js isLegacyJob).
    const PHYSICAL = `FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id LEFT JOIN customers c ON c.id = wo.customer_id
                      LEFT JOIN vehicle_inspections vi ON vi.work_order_id = wo.id AND vi.inspection_type = 'intake'
                      WHERE wo.workshop_id = ? AND wo.status NOT IN ('completed','cancelled')
                        AND (CASE WHEN wo.intake_customer_class IS NOT NULL AND wo.intake_customer_subcategory IS NOT NULL THEN wo.intake_customer_class
                                  ELSE COALESCE(c.customer_class, wo.intake_customer_class, 'external') END) <> 'internal'
                        AND NOT EXISTS (SELECT 1 FROM job_cards jc WHERE jc.work_order_id = wo.id)
                        AND wo.created_at >= COALESCE((SELECT MIN(jf.created_at) FROM job_cards jf WHERE jf.workshop_id = wo.workshop_id), wo.created_at)`;
    const physicalState = r => (!r.insp_status ? 'physical inspection not started'
      : r.insp_status !== 'completed' ? 'physical inspection in progress'
      : r.signed_at || r.entry_mode === 'document' ? 'acknowledged — open the job card'
      : r.shared_at ? 'link sent — waiting for the signature' : 'not signed — send the link');
    await add('job.open', 'physical_inspection', 'Physical inspection',
      `SELECT COUNT(*) n ${PHYSICAL}`,
      `SELECT wo.id, wo.work_order_number, wo.customer_name, v.plate_number, wo.created_at AS at, vi.status AS insp_status, vi.signed_at, vi.entry_mode, vi.shared_at
         ${PHYSICAL} ORDER BY wo.created_at`,
      [W], r => ({ id: r.id, title: r.work_order_number, subtitle: [r.plate_number, r.customer_name, physicalState(r)].filter(Boolean).join(' · '),
                   link: `/work-orders/${r.id}/inspection?type=intake`, at: r.at }));
    // The estimate follows the completed technical report (client meeting,
    // 3 Nov 2026; POST /estimates refuses it before): only those jobs are listed.
    const TI_DONE = "EXISTS (SELECT 1 FROM technical_inspections ti WHERE ti.work_order_id = wo.id AND ti.status = 'completed')";
    await add('estimate.raise', 'raise_estimate', 'Raise the estimate',
      `SELECT COUNT(*) n ${WO_BASE} AND wo.customer_approved_at IS NULL AND ${TI_DONE}
         AND NOT EXISTS (SELECT 1 FROM work_order_items i WHERE i.work_order_id = wo.id)
         AND NOT EXISTS (SELECT 1 FROM service_estimates e WHERE e.intake_work_order_id = wo.id AND e.status NOT IN ('rejected','expired'))`,
      `${WO_COLS} ${WO_BASE} AND wo.customer_approved_at IS NULL AND ${TI_DONE}
         AND NOT EXISTS (SELECT 1 FROM work_order_items i WHERE i.work_order_id = wo.id)
         AND NOT EXISTS (SELECT 1 FROM service_estimates e WHERE e.intake_work_order_id = wo.id AND e.status NOT IN ('rejected','expired'))
       ORDER BY wo.created_at`, [W],
      r => ({ ...woItem(r), subtitle: [r.plate_number, r.customer_name, 'technical report ready'].filter(Boolean).join(' · ') }));
    // Priced estimates ready to go out: an external customer's needs the
    // sign-off first only while that is switched on (above).
    const SIGNED_OFF = ESTIMATE_APPROVAL_REQUIRED
      ? "AND (e.internal_approved_at IS NOT NULL OR COALESCE(c.customer_class, 'external') = 'internal' OR e.customer_type = 'internal_fleet')" : '';
    const SEND = `FROM service_estimates e LEFT JOIN customers c ON c.id = e.customer_id
                  WHERE e.workshop_id = ? AND e.status = 'draft'
                    ${SIGNED_OFF}
                    AND EXISTS (SELECT 1 FROM estimate_lines l WHERE l.estimate_id = e.id)
                    AND NOT EXISTS (SELECT 1 FROM estimate_lines l WHERE l.estimate_id = e.id AND ${UNPRICED})`;
    await add('estimate.raise', 'send_estimate', 'Send estimates to the customer',
      `SELECT COUNT(*) n ${SEND}`,
      `SELECT e.id, e.estimate_number, e.customer_name, e.vehicle_plate, e.updated_at AS at ${SEND} ORDER BY e.updated_at`,
      [W], r => ({ id: r.id, title: r.estimate_number, subtitle: [r.vehicle_plate, r.customer_name].filter(Boolean).join(' · '), link: `/estimates?id=${r.id}`, at: r.at }));
    await add('customer.approval', 'record_approval', "Record the customer's approval",
      `SELECT COUNT(*) n ${WO_BASE} AND wo.customer_approved_at IS NULL AND wo.billing_basis = 'itemised'
         AND EXISTS (SELECT 1 FROM work_order_items i WHERE i.work_order_id = wo.id)`,
      `${WO_COLS} ${WO_BASE} AND wo.customer_approved_at IS NULL AND wo.billing_basis = 'itemised'
         AND EXISTS (SELECT 1 FROM work_order_items i WHERE i.work_order_id = wo.id) ORDER BY wo.created_at`, [W], woItem);
    await add('customer.approval', 'convert_partial', 'Partially approved estimates — open the job card',
      `SELECT COUNT(*) n FROM service_estimates e WHERE e.workshop_id = ? AND e.status = 'partially_approved' AND e.work_order_id IS NULL`,
      `SELECT e.id, e.estimate_number, e.customer_name, e.vehicle_plate, e.updated_at AS at FROM service_estimates e
        WHERE e.workshop_id = ? AND e.status = 'partially_approved' AND e.work_order_id IS NULL ORDER BY e.updated_at`,
      [W], r => ({ id: r.id, title: r.estimate_number, subtitle: [r.vehicle_plate, r.customer_name].filter(Boolean).join(' · '), link: `/estimates?id=${r.id}`, at: r.at }));
    await add('delivery.handover', 'delivery', 'Ready for collection — call, payment, gate pass',
      `SELECT COUNT(*) n ${WO_BASE} AND wo.status = 'ready_for_pickup'`,
      `${WO_COLS} ${WO_BASE} AND wo.status = 'ready_for_pickup' ORDER BY wo.updated_at`, [W], woItem);

    // Floor — the same queues as the Team Board (lib/floor-queues.js)
    await add('job.assign', 'assign', 'Assign a technician',
      `SELECT COUNT(*) n FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id WHERE ${ASSIGN_WHERE}`,
      `${WO_COLS} FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id WHERE ${ASSIGN_WHERE} ORDER BY wo.customer_approved_at`, [W], woItem);
    // New approved jobs on a work order that already has technicians (an
    // approved supplementary estimate, …): the Team Board lists them under
    // "To assign" as well (routes/team-leader.js, the same WAITING_TASK_WHERE).
    const NEW_JOBS_FROM = `FROM (SELECT t.work_order_id, COUNT(*) AS n, MIN(t.created_at) AS since,
                GROUP_CONCAT(t.job_name ORDER BY t.sort_order, t.id SEPARATOR ' · ') AS names
           FROM job_card_tasks t JOIN job_cards jc ON jc.id = t.job_card_id
          WHERE t.workshop_id = ? AND ${WAITING_TASK_WHERE}
          GROUP BY t.work_order_id) w
      JOIN work_orders wo ON wo.id = w.work_order_id
     WHERE wo.workshop_id = ? AND wo.status NOT IN ('completed','cancelled') AND wo.mechanic_id IS NOT NULL`;
    await add('job.assign', 'assign_new', 'New work to assign',
      `SELECT COUNT(*) n ${NEW_JOBS_FROM}`,
      `SELECT wo.id, wo.work_order_number, w.names, w.since AS at ${NEW_JOBS_FROM} ORDER BY w.since`,
      [W, W], r => ({ id: r.id, title: r.work_order_number, subtitle: r.names || '', link: `/job-cards/${r.id}`, at: r.at }));
    await add('job.assign', 'assign_sub', 'Sub-job cards without a technician',
      `SELECT COUNT(*) n FROM job_cards jc JOIN work_orders wo ON wo.id = jc.work_order_id WHERE ${ASSIGN_SUB_WHERE}`,
      `SELECT wo.id, wo.work_order_number, jc.title, jc.job_card_number, jc.created_at AS at FROM job_cards jc JOIN work_orders wo ON wo.id = jc.work_order_id
        WHERE ${ASSIGN_SUB_WHERE} ORDER BY jc.created_at`,
      [W], r => ({ id: r.id, title: r.work_order_number, subtitle: `${r.job_card_number}${r.title ? ` · ${r.title}` : ''}`, link: `/job-cards/${r.id}`, at: r.at }));
    await add('qc.perform', 'qc', 'Quality check & test drive',
      `SELECT COUNT(*) n FROM job_cards jc JOIN work_orders wo ON wo.id = jc.work_order_id WHERE ${QC_WHERE}`,
      `SELECT wo.id, wo.work_order_number, wo.customer_name, jc.job_card_number, jc.title, jc.completed_at AS at FROM job_cards jc JOIN work_orders wo ON wo.id = jc.work_order_id
        WHERE ${QC_WHERE} ORDER BY jc.completed_at`,
      [W], r => ({ id: r.id, title: r.work_order_number, subtitle: `${r.job_card_number}${r.title && !['Main job card', 'Inspection job card'].includes(r.title) ? ` · ${r.title}` : ''}`, link: `/job-cards/${r.id}`, at: r.at }));
    await add('job.assign', 'rework', 'Rework after a failed quality check',
      `SELECT COUNT(*) n FROM job_cards jc JOIN work_orders wo ON wo.id = jc.work_order_id WHERE ${REWORK_WHERE}`,
      `SELECT wo.id, wo.work_order_number, jc.job_card_number, jc.qc_notes, jc.updated_at AS at FROM job_cards jc JOIN work_orders wo ON wo.id = jc.work_order_id
        WHERE ${REWORK_WHERE} ORDER BY jc.updated_at`,
      [W], r => ({ id: r.id, title: r.work_order_number, subtitle: `${r.job_card_number}${r.qc_notes ? ` · ${String(r.qc_notes).slice(0, 80)}` : ''}`, link: `/job-cards/${r.id}`, at: r.at }));

    res.json({ success: true, data: { capabilities: capabilitiesOf(req.user), groups } });
  } catch (err) {
    console.error('GET /workflow/my-tasks error:', err);
    res.status(500).json({ success: false, message: 'Failed to load your tasks' });
  }
});

// GET /api/workflow/work-orders/:id
router.get('/work-orders/:id', async (req, res) => {
  try {
    const data = await buildWorkflow(req.params.id, req.workshopId);
    if (!data) return res.status(404).json({ success: false, message: 'Work order not found' });
    // What the person looking can do — the screen shows only their actions.
    // can_override_job_card: may open an external job's card without the
    // customer's acknowledgement (POST /work-orders/:id/job-card).
    data.you = { capabilities: capabilitiesOf(req.user), can_override_job_card: isManagerRole(req.user) };
    res.json({ success: true, data });
  } catch (err) {
    console.error('GET /workflow/work-orders/:id error:', err);
    res.status(500).json({ success: false, message: 'Failed to load the workflow' });
  }
});

/**
 * POST /api/workflow/work-orders/:id/job-card — Step 3, open the main job card.
 * Body, for a manager's override only: { override_reason }
 *
 * An internal customer's job, or an external one whose physical inspection
 * the customer has acknowledged (lib/physical-inspection.js) — normally it
 * has opened by itself by then. Without the acknowledgement only a manager
 * (Workshop / General Manager, admin, the owner) may open it, giving a
 * reason: kept on the work order (inspection_override_*), in its history
 * and in the audit log. Anyone else gets 409 PHYSICAL_INSPECTION_REQUIRED.
 */
router.post('/work-orders/:id/job-card', requireCapability('job.open'), async (req, res) => {
  try {
    const wo = await loadWorkOrder(req.params.id, req.workshopId);
    if (!wo) return res.status(404).json({ success: false, message: 'Work order not found' });
    if (['completed', 'cancelled'].includes(wo.status)) return res.status(409).json({ success: false, message: `This job is ${wo.status}.` });
    const gate = await jobCardGate({ workOrderId: wo.id, workshopId: req.workshopId });
    let overridden = false;
    if (!gate.jobCardOpen && !gate.internal && !gate.acknowledged) {
      if (!isManagerRole(req.user)) {
        return res.status(409).json({ success: false, ...PHYSICAL_INSPECTION_REQUIRED,
          message: 'The customer has not acknowledged the physical inspection yet, so the job card cannot be opened. Only a manager can open it without that.' });
      }
      const reason = String(req.body?.override_reason ?? '').replace(/\s+/g, ' ').trim();
      if (!reason) {
        return res.status(400).json({ success: false, code: 'REASON_REQUIRED', message: 'Give the reason for opening the job card without the customer\'s acknowledgement.' });
      }
      await execute(
        `UPDATE work_orders SET inspection_override_at = NOW(), inspection_override_by = ?, inspection_override_reason = ?
          WHERE id = ? AND workshop_id = ?`,
        [req.user.id, reason.slice(0, 500), wo.id, req.workshopId]);
      await logAudit({
        workshopId: req.workshopId, userId: req.user.id, action: 'JOB_CARD_OVERRIDE', entityType: 'work_orders', entityId: wo.id,
        newValue: { reason: reason.slice(0, 500), physical_inspection: 'not acknowledged' },
      });
      overridden = true;
    }
    // The history gets "Inspection job card … opened — physical inspection skipped (…: reason)".
    const r = await openJobCardIfReady({ workOrderId: wo.id, workshopId: req.workshopId, userId: req.user.id });
    if (!r.opened) return res.status(409).json({ success: false, ...(r.reason === 'VEHICLE_NOT_RECEIVED' ? VEHICLE_NOT_RECEIVED : PHYSICAL_INSPECTION_REQUIRED) });
    res.status(201).json({ success: true, data: r.jobCard, overridden });
  } catch (err) {
    console.error('POST /workflow/work-orders/:id/job-card error:', err);
    res.status(500).json({ success: false, message: 'Failed to open the job card' });
  }
});

/* ── Client feedback (27 Nov 2026), point 4 ──────────────────────────────
 * An internal customer's job: Work order → Service Advisor → vehicle
 * received → Inspection job card (lib/physical-inspection.js).
 *
 *   GET   /service-advisors                 who a job can be given to
 *   PATCH /work-orders/:id/service-advisor  { user_id } — the advisor in charge (null clears)
 *   POST  /work-orders/:id/vehicle-received the vehicle is here; an internal job's
 *                                           Inspection job card opens */
const mayRunDesk = anyCapability(['job.open', 'estimate.raise', 'delivery.handover']);

router.get('/service-advisors', async (req, res) => {
  try {
    const rows = await query(
      `SELECT u.id, u.full_name FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.workshop_id = ? AND u.is_active = 1 AND COALESCE(r.slug, u.role) IN (?)
        ORDER BY u.full_name`, [req.workshopId, ADVISOR_ROLE_KEYS]);
    res.json({ success: true, data: rows });
  } catch (err) {
    console.error('GET /workflow/service-advisors error:', err);
    res.status(500).json({ success: false, message: 'Failed to load the Service Advisors' });
  }
});

router.patch('/work-orders/:id/service-advisor', mayRunDesk, async (req, res) => {
  try {
    const wo = await loadWorkOrder(req.params.id, req.workshopId);
    if (!wo) return res.status(404).json({ success: false, message: 'Work order not found' });
    if (['completed', 'cancelled'].includes(wo.status)) return res.status(409).json({ success: false, message: `This job is ${wo.status}.` });
    const advisorId = req.body?.user_id ? Number(req.body.user_id) : null;
    if (advisorId && !await isServiceAdvisor(advisorId, req.workshopId)) {
      return res.status(400).json({ success: false, code: 'NOT_AN_ADVISOR', message: 'Choose an active Service Advisor.' });
    }
    const name = await setServiceAdvisor({ workOrderId: wo.id, workshopId: req.workshopId, advisorId, byUserId: req.user.id });
    res.json({ success: true, data: { service_advisor_id: advisorId, service_advisor_name: name } });
  } catch (err) {
    console.error('PATCH /workflow/work-orders/:id/service-advisor error:', err);
    res.status(500).json({ success: false, message: 'Failed to assign the Service Advisor' });
  }
});

router.post('/work-orders/:id/vehicle-received', mayRunDesk, async (req, res) => {
  try {
    const wo = await loadWorkOrder(req.params.id, req.workshopId);
    if (!wo) return res.status(404).json({ success: false, message: 'Work order not found' });
    if (['completed', 'cancelled'].includes(wo.status)) return res.status(409).json({ success: false, message: `This job is ${wo.status}.` });
    if (!wo.vehicle_received_at) {
      await execute('UPDATE work_orders SET vehicle_received_at = NOW(), vehicle_received_by = ? WHERE id = ? AND vehicle_received_at IS NULL',
        [req.user.id, wo.id]);
      await execute('INSERT INTO work_order_status_logs (work_order_id, status, changed_by, note) VALUES (?, ?, ?, ?)',
        [wo.id, wo.status, req.user.id, `Vehicle received${req.body?.note ? `: ${String(req.body.note).slice(0, 200)}` : ''}`]);
      await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'VEHICLE_RECEIVED', entityType: 'work_orders', entityId: wo.id });
    }
    // Whoever receives the car runs the job when nobody does yet.
    if (!wo.service_advisor_id && await isServiceAdvisor(req.user.id, req.workshopId)) {
      await setServiceAdvisor({ workOrderId: wo.id, workshopId: req.workshopId, advisorId: req.user.id, byUserId: req.user.id });
    }
    // An internal job's Inspection job card opens now; an external one's waits
    // for the customer's acknowledgement of the physical inspection.
    const r = await openJobCardIfReady({ workOrderId: wo.id, workshopId: req.workshopId, userId: req.user.id });
    res.json({ success: true, data: { job_card: r.jobCard || null, job_card_opened: r.opened && r.reason === null, reason: r.reason } });
  } catch (err) {
    console.error('POST /workflow/work-orders/:id/vehicle-received error:', err);
    res.status(500).json({ success: false, message: 'Failed to record the vehicle' });
  }
});

// POST /api/workflow/work-orders/:id/sub-job-cards — { title, department, mechanic_id, item_ids }
/**
 * PATCH /api/workflow/work-orders/:id/job-types — the job types of the visit
 * (multi-select, process step 4: the Service Advisor ticks them once the car
 * has been inspected). Body { job_types: ['service','repair'] }; [] clears.
 */
router.patch('/work-orders/:id/job-types', anyCapability(['estimate.raise', 'job.open']), async (req, res) => {
  try {
    const [wo] = await query('SELECT id, status, job_types FROM work_orders WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    if (!wo) return res.status(404).json({ success: false, message: 'Work order not found' });
    if (['completed', 'cancelled'].includes(wo.status)) {
      return res.status(409).json({ success: false, code: 'JOB_CLOSED', message: `This work order is ${wo.status}.` });
    }
    // The workshop's active job types (Settings); one the work order already has may stay though inactive.
    const parsed = parseJobTypes(req.body?.job_types ?? null, await jobTypesFor(req.workshopId), jobTypesOf(wo));
    if (parsed.error) return res.status(400).json({ success: false, code: 'JOB_TYPES_INVALID', message: parsed.error });
    await execute('UPDATE work_orders SET job_types = ? WHERE id = ? AND workshop_id = ?', [parsed.value ?? null, wo.id, req.workshopId]);
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'JOB_TYPES', entityType: 'work_orders', entityId: wo.id,
      oldValue: { job_types: jobTypesOf(wo) }, newValue: { job_types: parsed.value ? JSON.parse(parsed.value) : [] } }).catch(() => {});
    return res.json({ success: true, data: { job_types: parsed.value ? JSON.parse(parsed.value) : [] } });
  } catch (err) {
    console.error('PATCH /workflow/work-orders/:id/job-types error:', err);
    return res.status(500).json({ success: false, message: 'Failed to save the job types' });
  }
});

router.post('/work-orders/:id/sub-job-cards', anyCapability(['job.open', 'job.assign']), async (req, res) => {
  try {
    const wo = await loadWorkOrder(req.params.id, req.workshopId);
    if (!wo) return res.status(404).json({ success: false, message: 'Work order not found' });
    if (['completed', 'cancelled'].includes(wo.status)) return res.status(409).json({ success: false, message: `This job is ${wo.status}.` });
    const title = String(req.body?.title || '').trim().slice(0, 255);
    if (!title) return res.status(400).json({ success: false, message: 'Give the sub-job card a title, e.g. "Body & paint".' });
    const department = DEPARTMENTS.includes(req.body?.department) ? req.body.department : 'mechanical';
    let mechanicId = Number(req.body?.mechanic_id) || null;
    if (mechanicId) {
      const [m] = await query('SELECT id FROM mechanics WHERE id = ? AND workshop_id = ?', [mechanicId, req.workshopId]);
      if (!m) mechanicId = null;
    }
    // A sub-job card hangs off the main one, which an external job only has
    // once the customer has acknowledged the physical inspection.
    const { jobCard: main } = await openJobCardIfReady({ workOrderId: wo.id, workshopId: req.workshopId, userId: req.user.id });
    if (!main) return res.status(409).json({ success: false, ...PHYSICAL_INSPECTION_REQUIRED });
    // A technician on it means the parts were requested first (lib/parts-request.js).
    if (mechanicId) {
      const mrn = await partsRequestMissing({ workOrderId: wo.id, workshopId: req.workshopId });
      if (mrn) return res.status(409).json({ success: false, ...mrn });
    }
    const [veh] = wo.vehicle_id ? await query('SELECT plate_number FROM vehicles WHERE id = ?', [wo.vehicle_id]) : [];

    let jcId, number;
    for (let attempt = 0; attempt < 3 && !jcId; attempt++) {
      number = genJobCardNumber();
      try {
        const r = await execute(
          `INSERT INTO job_cards (workshop_id, job_card_number, work_order_id, parent_job_card_id, title, customer_id,
                                  vehicle_id, vehicle_plate, service_bay_id, mechanic_id, department, status, wip_opened_at, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NOW(), ?)`,
          [req.workshopId, number, wo.id, main.id, title, wo.customer_id, wo.vehicle_id, veh?.plate_number || null,
           wo.service_bay_id, mechanicId, department, req.user.id]
        );
        jcId = r.insertId;
      } catch (err) { if (err.code !== 'ER_DUP_ENTRY') throw err; }
    }
    const itemIds = (Array.isArray(req.body?.item_ids) ? req.body.item_ids : []).map(Number).filter(Boolean);
    if (itemIds.length) {
      await execute('UPDATE work_order_items SET job_card_id = ? WHERE work_order_id = ? AND id IN (?)', [jcId, wo.id, itemIds]);
    }
    await notifyGroups(req.workshopId, FLOOR, {
      title: `Sub-job card ${number}: ${title}`,
      body: `${wo.work_order_number} — part of the approved work moved to its own job card.${mechanicId ? '' : ' Needs a technician.'}`,
      link: `/job-cards/${wo.id}`, orderId: wo.id, icon: '🧩', type: `workflow_sub_jc_${jcId}`, exceptUserId: req.user.id,
    });
    if (mechanicId) {
      await notifyMechanic(req.workshopId, mechanicId, {
        title: `Job assigned: ${wo.work_order_number} · ${title}`, body: `Sub-job card ${number}.`,
        jobCardId: jcId, orderId: wo.id, type: `workflow_sub_jc_${jcId}`,
      });
    }
    // A new open card means the job is not done any more.
    await syncWorkOrderFromJobCards({ workOrderId: wo.id, workshopId: req.workshopId, userId: req.user.id });
    await logAudit(req.workshopId, req.user.id, 'CREATE', 'job_cards', jcId, null, { job_card_number: number, parent: main.id, title });
    res.status(201).json({ success: true, data: { id: jcId, job_card_number: number } });
  } catch (err) {
    console.error('POST /workflow/work-orders/:id/sub-job-cards error:', err);
    res.status(500).json({ success: false, message: 'Failed to create the sub-job card' });
  }
});

// PATCH /api/workflow/job-cards/:id/technician — { mechanic_id } (sub-job cards; the main
// job card follows the work order's technician, assigned on the Team Leader board)
router.patch('/job-cards/:id/technician', async (req, res) => {
  try {
    if (!can(req.user, 'job.assign')) {
      return res.status(403).json({ success: false, code: 'ROLE_NOT_ALLOWED', message: 'The Team Leader assigns technicians.' });
    }
    const [jc] = await query(
      `SELECT jc.*, wo.work_order_number FROM job_cards jc JOIN work_orders wo ON wo.id = jc.work_order_id
        WHERE jc.id = ? AND jc.workshop_id = ?`, [req.params.id, req.workshopId]);
    if (!jc) return res.status(404).json({ success: false, message: 'Job card not found' });
    if (!jc.parent_job_card_id) return res.status(400).json({ success: false, message: 'Assign the main job card from the work order (Team Leader board).' });
    const [m] = await query('SELECT id, full_name FROM mechanics WHERE id = ? AND workshop_id = ?', [req.body?.mechanic_id, req.workshopId]);
    if (!m) return res.status(404).json({ success: false, message: 'Technician not found' });
    const mrn = await partsRequestMissing({ workOrderId: jc.work_order_id, workshopId: req.workshopId });
    if (mrn) return res.status(409).json({ success: false, ...mrn });
    await execute('UPDATE job_cards SET mechanic_id = ? WHERE id = ?', [m.id, jc.id]);
    await notifyMechanic(req.workshopId, m.id, {
      title: `Job assigned: ${jc.work_order_number} · ${jc.title || jc.job_card_number}`, body: `Sub-job card ${jc.job_card_number}.`,
      jobCardId: jc.id, orderId: jc.work_order_id, type: `workflow_sub_jc_${jc.id}_assigned`,
    });
    res.json({ success: true, message: `Assigned to ${m.full_name}` });
  } catch (err) {
    console.error('PATCH /workflow/job-cards/:id/technician error:', err);
    res.status(500).json({ success: false, message: 'Failed to assign the technician' });
  }
});

// GET /api/workflow/store/queue — part lines to check, overdue expected dates, estimates to price
router.get('/store/queue', async (req, res) => {
  try {
    if (!['store.issue', 'estimate.price_parts', 'job.assign', 'estimate.raise', 'qc.perform'].some(c => can(req.user, c))) {
      return res.status(403).json({ success: false, message: 'The Store queue is for the Store and the floor.' });
    }
    const items = await query(
      `SELECT i.id, i.description, i.part_number, i.quantity_requested, i.quantity_issued, i.availability, i.expected_date,
              i.eta_alerted_at, i.checked_at, r.req_number, r.created_at AS requested_at,
              jc.id AS job_card_id, jc.job_card_number, jc.title AS job_card_title, wo.id AS work_order_id, wo.work_order_number,
              v.plate_number, v.make, v.model, v.year, wo.customer_name, r.id AS requisition_id,
              u.full_name AS requested_by_name
         FROM material_requisition_items i
         JOIN material_requisitions r ON r.id = i.requisition_id
         JOIN job_cards jc ON jc.id = r.job_card_id
         JOIN work_orders wo ON wo.id = jc.work_order_id
         LEFT JOIN vehicles v ON v.id = wo.vehicle_id
         LEFT JOIN users u ON u.id = r.requested_by
        WHERE r.workshop_id = ? AND r.status <> 'cancelled' AND i.status NOT IN ('issued','cancelled','returned')
          AND wo.status NOT IN ('completed','cancelled')
        ORDER BY (i.availability = 'unchecked') DESC, i.expected_date IS NULL, i.expected_date, i.id`,
      [req.workshopId]
    );
    const estimates = await query(
      `SELECT e.id, e.estimate_number, e.customer_name, e.vehicle_plate, e.created_at, e.intake_work_order_id,
              COUNT(l.id) AS part_lines
         FROM service_estimates e
         JOIN estimate_lines l ON l.estimate_id = e.id AND l.line_type = 'parts'
        WHERE e.workshop_id = ? AND e.status = 'draft' AND ${UNPRICED_PART_SQL}
        GROUP BY e.id ORDER BY e.created_at`,
      [req.workshopId]
    );
    // Issued in the last 14 days, so a requisition can be found again (9 Dec 2026).
    const issued = await query(
      `SELECT i.id, i.description, i.part_number, i.quantity_requested, i.quantity_issued, i.unit_cost, i.checked_at,
              r.id AS requisition_id, r.req_number, r.created_at AS requested_at,
              jc.job_card_number, wo.id AS work_order_id, wo.work_order_number, wo.customer_name,
              v.plate_number, v.make, v.model
         FROM material_requisition_items i
         JOIN material_requisitions r ON r.id = i.requisition_id
         JOIN job_cards jc ON jc.id = r.job_card_id
         JOIN work_orders wo ON wo.id = jc.work_order_id
         LEFT JOIN vehicles v ON v.id = wo.vehicle_id
        WHERE r.workshop_id = ? AND i.status = 'issued' AND COALESCE(i.checked_at, r.created_at) >= NOW() - INTERVAL 14 DAY
        ORDER BY COALESCE(i.checked_at, r.created_at) DESC, i.id DESC
        LIMIT 300`,
      [req.workshopId]
    ).catch(e => { console.error('[store] issued list:', e.message); return []; });
    res.json({ success: true, data: { items, estimates, issued } });
  } catch (err) {
    console.error('GET /workflow/store/queue error:', err);
    res.status(500).json({ success: false, message: 'Failed to load the store queue' });
  }
});

// PATCH /api/workflow/requisition-items/:id — Store availability check
// { availability: 'available', unit_cost? }  → parts issued to the job card
// { availability: 'not_available', expected_date: 'YYYY-MM-DD' } → floor alerted 24 h before
router.patch('/requisition-items/:id', async (req, res) => {
  try {
    if (!can(req.user, 'store.issue')) {
      return res.status(403).json({ success: false, code: 'ROLE_NOT_ALLOWED', message: 'The Store checks availability and issues parts.' });
    }
    const [item] = await query(
      `SELECT i.*, r.id AS requisition_id, r.req_number, r.job_card_id, jc.job_card_number, jc.mechanic_id,
              jc.work_order_id, wo.work_order_number
         FROM material_requisition_items i
         JOIN material_requisitions r ON r.id = i.requisition_id
         JOIN job_cards jc ON jc.id = r.job_card_id
         JOIN work_orders wo ON wo.id = jc.work_order_id
        WHERE i.id = ? AND r.workshop_id = ?`, [req.params.id, req.workshopId]);
    if (!item) return res.status(404).json({ success: false, message: 'Requisition line not found' });
    if (item.status === 'issued') return res.status(409).json({ success: false, message: 'Already issued.' });
    const availability = req.body?.availability;

    if (availability === 'available') {
      const unitCost = req.body?.unit_cost != null && req.body.unit_cost !== '' ? Math.max(0, Number(req.body.unit_cost) || 0) : (item.unit_cost ?? 0);
      // A part held in stock must leave stock when it is issued. Take it from the first
      // location that has enough, atomically; a part that is not stocked is issued as before.
      if (item.part_number) {
        const qty = Number(item.quantity_requested) || 0;
        const stocked = await query(
          'SELECT location_id, quantity_on_hand FROM inventory_stock WHERE workshop_id = ? AND part_number = ? ORDER BY quantity_on_hand DESC',
          [req.workshopId, item.part_number]);
        if (stocked.length && qty > 0) {
          let taken = false;
          for (const loc of stocked) {
            const u = await execute(
              `UPDATE inventory_stock SET quantity_on_hand = quantity_on_hand - ?
                WHERE workshop_id = ? AND location_id = ? AND part_number = ? AND quantity_on_hand >= ?`,
              [qty, req.workshopId, loc.location_id, item.part_number, qty]);
            if (u.affectedRows) { taken = true; break; }
          }
          if (!taken) {
            const onHand = stocked.reduce((t, l) => t + Number(l.quantity_on_hand || 0), 0);
            return res.status(409).json({
              success: false, code: 'INSUFFICIENT_STOCK',
              message: `Only ${onHand} of ${item.part_number} in stock (${qty} needed at one location). Mark it not available with an expected date, or receive stock first.`,
            });
          }
        }
      }
      const issueNumber = `MI-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900) + 100}`;
      const r = await execute(
        `INSERT INTO material_issues (workshop_id, issue_number, requisition_id, job_card_id, issued_by, issue_type, notes)
         VALUES (?, ?, ?, ?, ?, 'standard', ?)`,
        [req.workshopId, issueNumber, item.requisition_id, item.job_card_id, req.user.id, `Issued against ${item.req_number}`]
      );
      await execute(
        'INSERT INTO material_issue_items (issue_id, part_number, description, quantity, unit_cost) VALUES (?, ?, ?, ?, ?)',
        [r.insertId, item.part_number, item.description, item.quantity_requested, unitCost]
      );
      await execute(
        `UPDATE material_requisition_items
            SET availability = 'available', status = 'issued', quantity_issued = quantity_requested, unit_cost = ?,
                checked_by = ?, checked_at = NOW()
          WHERE id = ?`, [unitCost, req.user.id, item.id]);
      const [left] = await query(
        "SELECT COUNT(*) AS n FROM material_requisition_items WHERE requisition_id = ? AND status NOT IN ('issued','cancelled')", [item.requisition_id]);
      await execute('UPDATE material_requisitions SET status = ? WHERE id = ?', [Number(left.n) ? 'partially_issued' : 'issued', item.requisition_id]);
      // The Team Leader follows the Store's updates (client feedback, 27 Nov 2026, point 17).
      await notifyGroups(req.workshopId, ['team_leader'], Number(left.n) ? {
        title: `Part issued: ${item.work_order_number}`,
        body: `${Number(item.quantity_requested)} × ${item.description} issued on ${item.req_number} (${item.job_card_number}); ${Number(left.n)} part(s) still to come.`,
        link: `/job-cards/${item.work_order_id}`, orderId: item.work_order_id, icon: '📦', type: `workflow_parts_issued_req_${item.requisition_id}`, exceptUserId: req.user.id,
      } : {
        title: `All parts issued: ${item.work_order_number}`,
        body: `${item.req_number} (${item.job_card_number}) is complete — the job can be assigned and started.`,
        link: `/job-cards/${item.work_order_id}`, orderId: item.work_order_id, icon: '✅', type: `workflow_parts_all_issued_${item.requisition_id}`, exceptUserId: req.user.id,
      });
      if (item.mechanic_id) {
        await notifyMechanic(req.workshopId, item.mechanic_id, {
          title: `Parts issued: ${item.work_order_number}`, body: `${Number(item.quantity_requested)} × ${item.description} — collect from the Store.`,
          jobCardId: item.job_card_id, orderId: item.work_order_id, type: `workflow_parts_issued_${item.id}`,
        });
      }
      await logAudit(req.workshopId, req.user.id, 'ISSUE', 'material_requisition_items', item.id, item.availability, { issue_number: issueNumber });
      return res.json({ success: true, message: 'Parts issued', issue_number: issueNumber });
    }

    if (availability === 'not_available') {
      const expected = req.body?.expected_date;
      if (!isoDate(expected)) return res.status(400).json({ success: false, message: 'Record the expected arrival date.' });
      const today = new Date(); today.setHours(0, 0, 0, 0);
      if (new Date(`${expected}T00:00:00`) < today) return res.status(400).json({ success: false, message: 'The expected arrival date is in the past.' });
      // A new date means a new 24-hour alert.
      await execute(
        `UPDATE material_requisition_items
            SET availability = 'not_available', expected_date = ?, eta_alerted_at = NULL, checked_by = ?, checked_at = NOW()
          WHERE id = ?`, [expected, req.user.id, item.id]);
      await notifyGroups(req.workshopId, FLOOR, {
        title: `Part not on the shelf: ${item.work_order_number}`,
        body: `${item.description} for ${item.job_card_number} — expected ${expected}. The floor will be alerted 24 hours before.`,
        link: `/job-cards/${item.work_order_id}`, orderId: item.work_order_id, icon: '⏳', type: `workflow_part_eta_${item.id}`, exceptUserId: req.user.id,
      });
      if (item.mechanic_id) {
        await notifyMechanic(req.workshopId, item.mechanic_id, {
          title: `Waiting for a part: ${item.work_order_number}`, body: `${item.description} expected ${expected}.`,
          jobCardId: item.job_card_id, orderId: item.work_order_id, type: `workflow_part_eta_${item.id}`,
        });
      }
      await logAudit(req.workshopId, req.user.id, 'NOT_AVAILABLE', 'material_requisition_items', item.id, item.availability, { expected_date: expected });
      return res.json({ success: true, message: `Recorded — expected ${expected}` });
    }
    return res.status(400).json({ success: false, message: "availability must be 'available' or 'not_available'" });
  } catch (err) {
    console.error('PATCH /workflow/requisition-items/:id error:', err);
    res.status(500).json({ success: false, message: 'Failed to update the part' });
  }
});

// POST /api/workflow/work-orders/:id/contacts — { channel, outcome, note, purpose }
router.post('/work-orders/:id/contacts', requireCapability('delivery.handover'), async (req, res) => {
  try {
    const wo = await loadWorkOrder(req.params.id, req.workshopId);
    if (!wo) return res.status(404).json({ success: false, message: 'Work order not found' });
    const channel = ['phone', 'whatsapp', 'email', 'sms'].includes(req.body?.channel) ? req.body.channel : null;
    if (!channel) return res.status(400).json({ success: false, message: 'channel must be phone, whatsapp, email or sms' });
    const outcome = ['reached', 'no_answer', 'message_sent'].includes(req.body?.outcome) ? req.body.outcome : (channel === 'phone' ? 'reached' : 'message_sent');
    const purpose = ['pickup', 'update', 'other'].includes(req.body?.purpose) ? req.body.purpose : 'pickup';
    const r = await execute(
      `INSERT INTO work_order_contacts (workshop_id, work_order_id, channel, purpose, outcome, note, contacted_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [req.workshopId, wo.id, channel, purpose, outcome, req.body?.note ? String(req.body.note).slice(0, 500) : null, req.user.id]
    );
    await execute(
      'INSERT INTO work_order_status_logs (work_order_id, status, changed_by, note) VALUES (?, ?, ?, ?)',
      [wo.id, wo.status, req.user.id, `Customer contacted for ${purpose === 'pickup' ? 'collection' : purpose} by ${channel} (${outcome.replace('_', ' ')})${req.body?.note ? `: ${String(req.body.note).slice(0, 150)}` : ''}`]
    );
    res.status(201).json({ success: true, id: r.insertId });
  } catch (err) {
    console.error('POST /workflow/work-orders/:id/contacts error:', err);
    res.status(500).json({ success: false, message: 'Failed to log the contact' });
  }
});

/**
 * Why the vehicle cannot leave yet (empty when it can). Client feedback
 * (27 Nov 2026): the quality check passed, the invoice approved by the
 * customer (point 20) and paid when the customer pays at collection. A job
 * stopped at the inspection (point 5) has no work to check or bill.
 */
async function gatePassBlockers(wo, workshopId) {
  const blockers = [];
  const cards = await query("SELECT status, stopped_at_inspection_at FROM job_cards WHERE work_order_id = ? AND workshop_id = ? AND status <> 'cancelled'", [wo.id, workshopId]);
  const stopped = cards.length > 0 && cards.every(c => c.stopped_at_inspection_at);
  const [invoice] = await query(
    `SELECT id, invoice_number, status, total_amount, amount_paid, customer_approved_at FROM invoices
      WHERE work_order_id = ? AND workshop_id = ? AND status NOT IN ('void','cancelled') ORDER BY id DESC LIMIT 1`,
    [wo.id, workshopId]);
  if (stopped) return { blockers, invoice: invoice || null, stopped };
  if (!cards.length || !cards.every(c => JC_QC_PASSED.includes(c.status))) blockers.push('The quality check has not passed on every job card.');
  if (!invoice) blockers.push('No invoice has been raised.');
  else {
    if (!invoice.customer_approved_at) blockers.push(`The customer has not approved invoice ${invoice.invoice_number} yet — send it for approval, or record their approval.`);
    if (!paymentSettled(invoice, { customerClass: wo.customer_class, payerType: wo.payer_type })) {
      const due = Math.max(0, (Number(invoice.total_amount) || 0) - (Number(invoice.amount_paid) || 0));
      blockers.push(`Invoice ${invoice.invoice_number} is ${invoice.status === 'partially_paid' ? 'partly paid' : 'not paid yet'} (AED ${due.toFixed(2)} due) — take the payment first.`);
    }
  }
  return { blockers, invoice: invoice || null, stopped };
}

/**
 * POST /api/workflow/work-orders/:id/gate-pass — { odometer_out, notes }.
 * The Service Advisor issues the gate pass (status 'pending'); the Security
 * Guards are told, and one of them releases the vehicle at the gate
 * (POST /gate-passes/:id/release). Client feedback, 27 Nov 2026, point 20.
 */
router.post('/work-orders/:id/gate-pass', requireCapability('delivery.handover'), async (req, res) => {
  try {
    const wo = await loadWorkOrder(req.params.id, req.workshopId);
    if (!wo) return res.status(404).json({ success: false, message: 'Work order not found' });
    const [existing] = await query(
      "SELECT * FROM gate_passes WHERE work_order_id = ? AND workshop_id = ? AND status IN ('pending','released') ORDER BY id DESC LIMIT 1",
      [wo.id, req.workshopId]);
    if (existing) return res.json({ success: true, data: existing, message: existing.status === 'released' ? 'The vehicle has already left' : 'The gate pass is already with Security' });

    const { blockers, invoice, stopped } = await gatePassBlockers(wo, req.workshopId);
    if (blockers.length) return res.status(409).json({ success: false, code: 'GATE_PASS_BLOCKED', message: blockers.join(' '), blockers });

    const main = await getMainJobCard(wo.id, req.workshopId);
    const [veh] = wo.vehicle_id ? await query('SELECT plate_number FROM vehicles WHERE id = ?', [wo.vehicle_id]) : [];
    const number = `GP-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900) + 100}`;
    const odo = Number(req.body?.odometer_out) > 0 ? Math.round(Number(req.body.odometer_out)) : null;
    const r = await execute(
      `INSERT INTO gate_passes (workshop_id, gate_pass_number, job_card_id, work_order_id, invoice_id, customer_id, customer_name,
                                vehicle_id, vehicle_plate, odometer_out, payment_confirmed, qc_confirmed, issued_by, issued_at, status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), 'pending', ?)`,
      [req.workshopId, number, main?.id || null, wo.id, invoice?.id || null, wo.customer_id, wo.customer_name, wo.vehicle_id,
       veh?.plate_number || null, odo, stopped ? 0 : 1, stopped ? 0 : 1, req.user.id, req.body?.notes ? String(req.body.notes).slice(0, 1000) : null]
    );
    await execute(
      'INSERT INTO work_order_status_logs (work_order_id, status, changed_by, note) VALUES (?, ?, ?, ?)',
      [wo.id, wo.status, req.user.id, `Gate pass ${number} issued — with Security at the gate`]
    );
    await notifyGroups(req.workshopId, ['security'], {
      title: `Gate pass ${number}${veh?.plate_number ? ` · ${veh.plate_number}` : ''}`,
      body: `${wo.work_order_number} — ${wo.customer_name || 'customer'}. Check the gate pass and release the vehicle at the gate.`,
      link: '/gate-passes', orderId: wo.id, icon: '🚧', type: `workflow_gate_pass_${r.insertId}`, exceptUserId: req.user.id,
    });
    await logAudit(req.workshopId, req.user.id, 'CREATE', 'gate_passes', r.insertId, null, { gate_pass_number: number });
    const [gp] = await query('SELECT * FROM gate_passes WHERE id = ?', [r.insertId]);
    res.status(201).json({ success: true, data: gp, message: `Gate pass ${number} issued — Security has been told` });
  } catch (err) {
    console.error('POST /workflow/work-orders/:id/gate-pass error:', err);
    res.status(500).json({ success: false, message: 'Failed to issue the gate pass' });
  }
});

/**
 * GET /api/workflow/gate-passes?status=pending|released — the Security
 * Guard's gate list: passes waiting at the gate, and today's releases.
 */
router.get('/gate-passes', anyCapability(['gate.release', 'delivery.handover']), async (req, res) => {
  try {
    const status = req.query.status === 'released' ? 'released' : 'pending';
    const rows = await query(
      `SELECT gp.id, gp.gate_pass_number, gp.status, gp.vehicle_plate, gp.customer_name, gp.odometer_out, gp.notes,
              gp.issued_at, gp.released_at, gp.work_order_id, wo.work_order_number, v.make, v.model, v.color,
              ui.full_name AS issued_by_name, ur.full_name AS released_by_name
         FROM gate_passes gp
         JOIN work_orders wo ON wo.id = gp.work_order_id
         LEFT JOIN vehicles v ON v.id = gp.vehicle_id
         LEFT JOIN users ui ON ui.id = gp.issued_by
         LEFT JOIN users ur ON ur.id = gp.released_by
        WHERE gp.workshop_id = ? AND gp.status = ?
          ${status === 'released' ? 'AND gp.released_at >= CURDATE()' : ''}
        ORDER BY ${status === 'released' ? 'gp.released_at DESC' : 'gp.issued_at'}
        LIMIT 200`, [req.workshopId, status]);
    const [counts] = await query(
      `SELECT SUM(status = 'pending') AS pending, SUM(status = 'released' AND released_at >= CURDATE()) AS released_today
         FROM gate_passes WHERE workshop_id = ?`, [req.workshopId]);
    res.json({ success: true, data: rows, counts: { pending: Number(counts?.pending) || 0, released_today: Number(counts?.released_today) || 0 } });
  } catch (err) {
    console.error('GET /workflow/gate-passes error:', err);
    res.status(500).json({ success: false, message: 'Failed to load the gate passes' });
  }
});

/**
 * POST /api/workflow/gate-passes/:id/release — { notes } — the Security
 * Guard lets the vehicle out; the Service Advisor is told (point 20).
 */
router.post('/gate-passes/:id/release', requireCapability('gate.release'), async (req, res) => {
  try {
    const [gp] = await query(
      `SELECT gp.*, wo.work_order_number, wo.status AS wo_status, wo.service_advisor_id
         FROM gate_passes gp JOIN work_orders wo ON wo.id = gp.work_order_id
        WHERE gp.id = ? AND gp.workshop_id = ?`, [req.params.id, req.workshopId]);
    if (!gp) return res.status(404).json({ success: false, message: 'Gate pass not found' });
    if (gp.status === 'released') return res.json({ success: true, message: 'Already released' });
    if (gp.status !== 'pending') return res.status(409).json({ success: false, message: 'This gate pass is void.' });
    const note = req.body?.notes ? String(req.body.notes).slice(0, 500) : null;
    await execute(
      `UPDATE gate_passes SET status = 'released', released_by = ?, released_at = NOW(),
              notes = IF(? IS NULL, notes, CONCAT_WS(' | ', notes, ?)) WHERE id = ? AND status = 'pending'`,
      [req.user.id, note, note ? `Gate: ${note}` : null, gp.id]);
    await execute('INSERT INTO work_order_status_logs (work_order_id, status, changed_by, note) VALUES (?, ?, ?, ?)',
      [gp.work_order_id, gp.wo_status, req.user.id, `Vehicle released at the gate (${gp.gate_pass_number})`]);
    const msg = {
      title: `Vehicle released: ${gp.work_order_number}${gp.vehicle_plate ? ` · ${gp.vehicle_plate}` : ''}`,
      body: `Security released the vehicle on gate pass ${gp.gate_pass_number}. Close the job.`,
      link: `/job-cards/${gp.work_order_id}`, orderId: gp.work_order_id, icon: '🚗', type: `workflow_gate_released_${gp.id}`,
    };
    if (gp.service_advisor_id) {
      const { createInAppNotification } = await import('../lib/notify.js');
      await createInAppNotification({ workshopId: req.workshopId, userId: gp.service_advisor_id, ...msg });
    } else {
      await notifyGroups(req.workshopId, ['service_advisor'], { ...msg, exceptUserId: req.user.id });
    }
    await logAudit(req.workshopId, req.user.id, 'RELEASE', 'gate_passes', gp.id, 'pending', { status: 'released' });
    res.json({ success: true, message: 'Vehicle released — the Service Advisor has been told' });
  } catch (err) {
    console.error('POST /workflow/gate-passes/:id/release error:', err);
    res.status(500).json({ success: false, message: 'Failed to release the vehicle' });
  }
});

/* ── Client feedback (27 Nov 2026), point 5 ──────────────────────────────
 *   POST /work-orders/:id/convert-main        the Inspection job card becomes the Main job card
 *   POST /work-orders/:id/stop-at-inspection  { reason } — the job ends at the inspection */
router.post('/work-orders/:id/convert-main', anyCapability(['estimate.raise', 'job.open']), async (req, res) => {
  try {
    const wo = await loadWorkOrder(req.params.id, req.workshopId);
    if (!wo) return res.status(404).json({ success: false, message: 'Work order not found' });
    if (['completed', 'cancelled'].includes(wo.status)) return res.status(409).json({ success: false, message: `This job is ${wo.status}.` });
    const main = await getMainJobCard(wo.id, req.workshopId);
    if (!main) return res.status(409).json({ success: false, code: 'NO_JOB_CARD', message: 'The physical inspection is not acknowledged yet.' });
    if (main.stopped_at_inspection_at) return res.status(409).json({ success: false, code: 'STOPPED', message: 'This job stopped at the inspection.' });
    if (!main.converted_at) {
      // 9 Dec 2026: the Main job card opens once the customer has approved
      // the estimate (approval converts it by itself: onWorkApproved).
      const [ok] = await query(
        `SELECT 1 AS y FROM work_orders w WHERE w.id = ? AND (w.customer_approved_at IS NOT NULL OR EXISTS (
           SELECT 1 FROM service_estimates e WHERE e.workshop_id = w.workshop_id AND e.customer_approved_at IS NOT NULL
              AND e.status IN ('approved','partially_approved','converted')
              AND (e.work_order_id = w.id OR e.id IN (SELECT estimate_id FROM job_cards WHERE work_order_id = w.id))))`,
        [wo.id]);
      if (!ok) {
        return res.status(409).json({ success: false, code: 'APPROVAL_REQUIRED', message: 'The Main job card opens when the customer approves the estimate.' });
      }
    }
    const card = await convertToMainJobCard({ workOrderId: wo.id, workshopId: req.workshopId, userId: req.user.id });
    res.json({ success: true, data: card, message: `${card?.job_card_number || 'The job card'} is now the Main job card` });
  } catch (err) {
    console.error('POST /workflow/work-orders/:id/convert-main error:', err);
    res.status(500).json({ success: false, message: 'Failed to convert the job card' });
  }
});

router.post('/work-orders/:id/stop-at-inspection', anyCapability(['estimate.raise', 'job.open']), async (req, res) => {
  try {
    const wo = await loadWorkOrder(req.params.id, req.workshopId);
    if (!wo) return res.status(404).json({ success: false, message: 'Work order not found' });
    if (['completed', 'cancelled'].includes(wo.status)) return res.status(409).json({ success: false, message: `This job is ${wo.status}.` });
    const reason = String(req.body?.reason ?? '').replace(/\s+/g, ' ').trim();
    if (!reason) return res.status(400).json({ success: false, code: 'REASON_REQUIRED', message: 'Say why the job stops at the inspection.' });
    const main = await getMainJobCard(wo.id, req.workshopId);
    if (!main) return res.status(409).json({ success: false, code: 'NO_JOB_CARD', message: 'The physical inspection is not acknowledged yet.' });
    if (main.converted_at) return res.status(409).json({ success: false, code: 'CONVERTED', message: 'The job is already on the Main job card.' });
    const [approved] = await query(
      "SELECT id FROM service_estimates WHERE workshop_id = ? AND (intake_work_order_id = ? OR work_order_id = ?) AND status IN ('approved','partially_approved','converted') LIMIT 1",
      [req.workshopId, wo.id, wo.id]);
    if (approved) return res.status(409).json({ success: false, code: 'WORK_APPROVED', message: 'The customer has approved work on this job.' });
    await execute(
      'UPDATE job_cards SET stopped_at_inspection_at = NOW(), stopped_at_inspection_by = ?, stopped_reason = ? WHERE id = ? AND stopped_at_inspection_at IS NULL',
      [req.user.id, reason.slice(0, 500), main.id]);
    await execute('INSERT INTO work_order_status_logs (work_order_id, status, changed_by, note) VALUES (?, ?, ?, ?)',
      [wo.id, wo.status, req.user.id, `Stopped at the inspection: ${reason.slice(0, 200)}`]);
    // Open estimates on the job lapse with it.
    await execute(
      "UPDATE service_estimates SET status = 'expired' WHERE workshop_id = ? AND (intake_work_order_id = ? OR work_order_id = ?) AND status IN ('draft','sent_to_customer')",
      [req.workshopId, wo.id, wo.id]);
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'STOP_AT_INSPECTION', entityType: 'work_orders', entityId: wo.id, newValue: { reason: reason.slice(0, 500) } });
    res.json({ success: true, message: 'The job stops at the inspection — issue the gate pass so the vehicle can leave.' });
  } catch (err) {
    console.error('POST /workflow/work-orders/:id/stop-at-inspection error:', err);
    res.status(500).json({ success: false, message: 'Failed to stop the job' });
  }
});

// POST /api/workflow/work-orders/:id/close — Step 7.2 Closing
router.post('/work-orders/:id/close', requireCapability('delivery.handover'), async (req, res) => {
  try {
    const wo = await loadWorkOrder(req.params.id, req.workshopId);
    if (!wo) return res.status(404).json({ success: false, message: 'Work order not found' });
    if (wo.status === 'completed') return res.json({ success: true, message: 'Already closed' });
    const live = await query("SELECT stopped_at_inspection_at FROM job_cards WHERE work_order_id = ? AND workshop_id = ? AND status <> 'cancelled'", [wo.id, req.workshopId]);
    if (live.length && live.every(c => c.stopped_at_inspection_at)) {
      // Stopped at the inspection (client feedback, 27 Nov 2026, point 5): no
      // work, so no QC or invoice — the job closes once the vehicle has left.
      const [gp] = await query("SELECT id FROM gate_passes WHERE work_order_id = ? AND workshop_id = ? AND status = 'released' LIMIT 1", [wo.id, req.workshopId]);
      if (!gp) return res.status(409).json({ success: false, code: 'GATE_PASS_REQUIRED', message: 'The vehicle has not left yet: the gate pass has to be released at the gate by Security first.' });
      await execute("UPDATE work_orders SET status = 'completed', completed_at = NOW() WHERE id = ? AND status <> 'completed'", [wo.id]);
      await execute('INSERT INTO work_order_status_logs (work_order_id, status, changed_by, note) VALUES (?, ?, ?, ?)',
        [wo.id, 'completed', req.user.id, req.body?.note ? String(req.body.note).slice(0, 500) : 'Job closed — stopped at the inspection']);
    } else {
      // Bring the status up to date first (e.g. QC passed but still 'inspection').
      await syncWorkOrderFromJobCards({ workOrderId: wo.id, workshopId: req.workshopId, userId: req.user.id });
      const r = await applyStatusChange({
        workOrderId: wo.id, workshopId: req.workshopId, userId: req.user.id, status: 'completed',
        note: req.body?.note ? String(req.body.note).slice(0, 500) : 'Job closed',
      });
      if (!r.ok) return res.status(r.http).json({ success: false, code: r.code, message: r.message });
    }
    // Close the job cards and their WIP.
    const cards = await query("SELECT id, job_card_number, total_cost FROM job_cards WHERE work_order_id = ? AND workshop_id = ? AND status <> 'cancelled'", [wo.id, req.workshopId]);
    for (const c of cards) {
      await execute("UPDATE job_cards SET status = 'billed', wip_closed_at = NOW() WHERE id = ?", [c.id]);
      await execute(
        `INSERT INTO wip_ledger (workshop_id, job_card_id, work_order_id, entry_type, amount, description, posted_by)
         VALUES (?, ?, ?, 'close', ?, ?, ?)`,
        [req.workshopId, c.id, wo.id, c.total_cost || 0, `WIP closed: ${c.job_card_number}`, req.user.id]
      ).catch(() => {});
    }
    res.json({ success: true, message: 'Job closed' });
  } catch (err) {
    console.error('POST /workflow/work-orders/:id/close error:', err);
    res.status(500).json({ success: false, message: 'Failed to close the job' });
  }
});

export default router;
