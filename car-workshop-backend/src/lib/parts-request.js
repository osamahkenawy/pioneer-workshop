/**
 * parts-request.js — the parts come before the technician (client meeting,
 * 3 Nov 2026, point 18): whoever assigns a technician first requests the
 * job's parts from the Store with a material requisition (MRN, POST
 * /api/job-cards/:id/requisitions).
 *
 * Needed when the approved work has parts (work_order_items of type parts) and
 * no requisition has been raised on any of the job's job cards; labour-only
 * work needs none. Jobs without a main job card (imported history) are left
 * alone. Every assignment path asks this before it writes.
 *
 * The boards ask for many jobs at once (partsRequestStatus) and the Request
 * parts dialog starts from the approved parts lines (approvedPartsLines) —
 * client feedback, 16 Nov 2026, point 5: "no option to request for parts from
 * the Job assignment screen or Team board screen".
 */
import { query } from './database.js';

export const MRN_REQUIRED = 'MRN_REQUIRED';

/** null when the job may be assigned, else { code, message } for a 409. */
export async function partsRequestMissing({ workOrderId, workshopId, q = query }) {
  const [row] = await q(
    `SELECT wo.work_order_number,
            (SELECT COUNT(*) FROM job_cards jc
              WHERE jc.work_order_id = wo.id AND jc.parent_job_card_id IS NULL AND jc.status <> 'cancelled') AS cards,
            (SELECT COUNT(*) FROM work_order_items i WHERE i.work_order_id = wo.id AND i.item_type = 'parts') AS parts,
            (SELECT COUNT(*) FROM material_requisitions r JOIN job_cards jc ON jc.id = r.job_card_id
              WHERE jc.work_order_id = wo.id AND r.status <> 'cancelled') AS mrns
       FROM work_orders wo WHERE wo.id = ? AND wo.workshop_id = ?`,
    [workOrderId, workshopId]
  );
  if (!row || !Number(row.cards) || !Number(row.parts) || Number(row.mrns)) return null;
  return {
    code: MRN_REQUIRED,
    message: `${row.work_order_number}'s approved work has parts — request them from the Store with a material requisition (MRN) first, then assign the technician.`,
  };
}

/**
 * The same rule for many work orders at once (the boards):
 * Map work order id → { needed, parts, requisitions, main_job_card_id }.
 */
export async function partsRequestStatus(workOrderIds, workshopId) {
  const ids = [...new Set((workOrderIds || []).map(Number).filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await query(
    `SELECT wo.id,
            (SELECT jc.id FROM job_cards jc
              WHERE jc.work_order_id = wo.id AND jc.parent_job_card_id IS NULL AND jc.status <> 'cancelled'
              ORDER BY jc.id LIMIT 1) AS main_job_card_id,
            (SELECT COUNT(*) FROM work_order_items i WHERE i.work_order_id = wo.id AND i.item_type = 'parts') AS parts,
            (SELECT COUNT(*) FROM material_requisitions r JOIN job_cards jc ON jc.id = r.job_card_id
              WHERE jc.work_order_id = wo.id AND r.status <> 'cancelled') AS mrns
       FROM work_orders wo WHERE wo.workshop_id = ? AND wo.id IN (?)`,
    [workshopId, ids]);
  // Issued or not, line by line (9 Dec 2026: "how can I check the parts were
  // issued before assigning the technician?").
  const lines = await partsIssueLines(ids, workshopId);
  return new Map(rows.map(r => [r.id, {
    needed: !!r.main_job_card_id && Number(r.parts) > 0 && !Number(r.mrns),
    parts: Number(r.parts), requisitions: Number(r.mrns), main_job_card_id: r.main_job_card_id || null,
    issue: partsIssueSummary(lines.get(r.id) || []),
  }]));
}

/** The requisition lines of each work order: { id, description, req_number, issued, expected_date }. */
export async function partsIssueLines(workOrderIds, workshopId) {
  const ids = [...new Set((workOrderIds || []).map(Number).filter(Boolean))];
  const by = new Map();
  if (!ids.length) return by;
  const rows = await query(
    `SELECT jc.work_order_id, i.id, i.description, i.quantity_requested, i.quantity_issued, i.status, i.availability,
            i.expected_date, r.req_number
       FROM material_requisition_items i
       JOIN material_requisitions r ON r.id = i.requisition_id AND r.status <> 'cancelled'
       JOIN job_cards jc ON jc.id = r.job_card_id
      WHERE r.workshop_id = ? AND jc.work_order_id IN (?) AND i.status NOT IN ('cancelled','returned')
      ORDER BY i.id`, [workshopId, ids]);
  for (const r of rows) {
    if (!by.has(r.work_order_id)) by.set(r.work_order_id, []);
    by.get(r.work_order_id).push({
      id: r.id, description: r.description, quantity: Number(r.quantity_requested) || 1, req_number: r.req_number,
      issued: r.status === 'issued' || Number(r.quantity_issued) >= Number(r.quantity_requested),
      not_available: r.availability === 'not_available', expected_date: r.expected_date || null,
    });
  }
  return by;
}

/** { requested, issued, waiting, all_issued, waiting_lines } for one work order's lines. */
export function partsIssueSummary(lines) {
  const waiting = lines.filter(l => !l.issued);
  return {
    requested: lines.length, issued: lines.length - waiting.length, waiting: waiting.length,
    all_issued: lines.length > 0 && waiting.length === 0,
    waiting_lines: waiting.slice(0, 8).map(l => ({ description: l.description, quantity: l.quantity, req_number: l.req_number,
      not_available: l.not_available, expected_date: l.expected_date })),
  };
}

/** The part number of the category the customer approved, else the line's own. */
function partNumberOf(l) {
  const byOption = { genuine: l.genuine_part_number, after_market: l.aftermarket_part_number, used: l.used_part_number }[l.part_option];
  return String(byOption || l.part_number || '').trim() || null;
}

/**
 * What the Request parts dialog starts from: the approved parts lines
 * (work_order_items of type parts) with their estimate line's job and part
 * number, the main job card the requisition goes on, and the requisitions
 * already raised on the job (each line marked `requested` when an open
 * requisition already carries a part of that name).
 */
export async function approvedPartsLines(workOrderId, workshopId) {
  const [wo] = await query('SELECT id, work_order_number, status FROM work_orders WHERE id = ? AND workshop_id = ?', [workOrderId, workshopId]);
  if (!wo) return null;
  const [lines, [main], reqs] = await Promise.all([
    query(
      `SELECT i.id, i.name, i.quantity, i.job_card_id, el.job_name, el.part_number, el.part_option,
              el.genuine_part_number, el.aftermarket_part_number, el.used_part_number
         FROM work_order_items i LEFT JOIN estimate_lines el ON el.id = i.estimate_line_id
        WHERE i.work_order_id = ? AND i.item_type = 'parts'
        ORDER BY i.id`, [wo.id]),
    query(
      `SELECT id, job_card_number, status FROM job_cards
        WHERE work_order_id = ? AND workshop_id = ? AND parent_job_card_id IS NULL AND status <> 'cancelled'
        ORDER BY id LIMIT 1`, [wo.id, workshopId]),
    query(
      `SELECT r.id, r.req_number, r.status, r.created_at, jc.job_card_number,
              GROUP_CONCAT(LOWER(TRIM(ri.description)) SEPARATOR '\n') AS names, COUNT(ri.id) AS items
         FROM material_requisitions r
         JOIN job_cards jc ON jc.id = r.job_card_id
         LEFT JOIN material_requisition_items ri ON ri.requisition_id = r.id AND ri.status <> 'cancelled'
        WHERE jc.work_order_id = ? AND r.workshop_id = ? AND r.status <> 'cancelled'
        GROUP BY r.id ORDER BY r.id`, [wo.id, workshopId]),
  ]);
  const requested = new Set(reqs.flatMap(r => String(r.names || '').split('\n').filter(Boolean)));
  return {
    work_order: { id: wo.id, work_order_number: wo.work_order_number, status: wo.status },
    job_card: main ? { id: main.id, job_card_number: main.job_card_number, status: main.status } : null,
    lines: lines.map(l => {
      const name = String(l.name || '').trim();
      const partNumber = partNumberOf(l);
      // The approved line reads "Brake pads (After-Market · P/N 123)": the
      // part number has its own column on the requisition.
      const description = partNumber ? name.split(` · P/N ${partNumber}`).join('') : name;
      return {
        item_id: l.id, description, part_number: partNumber,
        quantity: Number(l.quantity) > 0 ? Number(l.quantity) : 1, job_name: l.job_name || null,
        requested: requested.has(name.toLowerCase()) || requested.has(description.toLowerCase()),
      };
    }),
    requisitions: reqs.map(r => ({
      id: r.id, req_number: r.req_number, status: r.status, created_at: r.created_at,
      job_card_number: r.job_card_number, items: Number(r.items),
    })),
  };
}

/**
 * Client feedback (27 Nov 2026), point 17: once the customer approves the
 * estimate, the material requisition (MRN) is raised by itself and goes to
 * the Storekeeper, who checks each part, issues it, and the Team Leader is
 * told (routes/workflow.js PATCH /requisition-items/:id).
 *
 * Raises one requisition on the main job card for the approved parts lines
 * not on a requisition yet (a later supplementary approval raises another
 * for its own parts). Nothing when the work has no parts or no job card.
 * Never throws; returns { requisitionId, req_number, items } or null.
 */
export async function autoRaiseRequisition({ workOrderId, workshopId, userId = null }) {
  try {
    const data = await approvedPartsLines(workOrderId, workshopId);
    if (!data?.job_card || ['completed', 'cancelled'].includes(data.work_order.status)) return null;
    const lines = data.lines.filter(l => !l.requested && l.description);
    if (!lines.length) return null;
    const { execute } = await import('./database.js');
    const { notifyGroups } = await import('./workflow.js');
    const reqNumber = `MR-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900) + 100}`;
    // Raised on the customer's approval (often from their link, with nobody
    // signed in): it is the job's Service Advisor's request.
    const [who] = await query(
      `SELECT COALESCE(?, wo.service_advisor_id, jc.created_by,
              (SELECT u.id FROM users u WHERE u.workshop_id = wo.workshop_id AND u.is_active = 1 ORDER BY u.is_owner DESC, u.id LIMIT 1)) AS uid
         FROM work_orders wo LEFT JOIN job_cards jc ON jc.id = ? WHERE wo.id = ?`,
      [userId, data.job_card.id, workOrderId]);
    const r = await execute(
      `INSERT INTO material_requisitions (workshop_id, req_number, job_card_id, requested_by, status, notes)
       VALUES (?, ?, ?, ?, 'pending', ?)`,
      [workshopId, reqNumber, data.job_card.id, who?.uid || null, 'Raised automatically when the customer approved the estimate']);
    for (const l of lines) {
      await execute(
        'INSERT INTO material_requisition_items (requisition_id, part_number, description, quantity_requested) VALUES (?, ?, ?, ?)',
        [r.insertId, l.part_number || null, String(l.description).slice(0, 500), l.quantity]);
    }
    const [wo] = await query('SELECT status FROM work_orders WHERE id = ?', [workOrderId]);
    await execute('INSERT INTO work_order_status_logs (work_order_id, status, changed_by, note) VALUES (?, ?, ?, ?)',
      [workOrderId, wo?.status || 'pending', userId, `Material requisition ${reqNumber} raised automatically: ${lines.length} part(s) to the Store`]);
    await notifyGroups(workshopId, ['storekeeper'], {
      title: `Material requisition ${reqNumber}`,
      body: `${data.work_order.work_order_number} / ${data.job_card.job_card_number} — approved by the customer: ${lines.map(l => `${l.quantity} × ${l.description}`).join(', ').slice(0, 180)}. Check each part and issue it.`,
      link: '/store', orderId: workOrderId, icon: '📦', type: `workflow_requisition_${r.insertId}`, exceptUserId: userId,
    });
    import('./integrations-hub.js').then(m => m.emitIntegrationEvent(workshopId, 'requisition.raised', { requisitionId: r.insertId })).catch(() => {});
    return { requisitionId: r.insertId, req_number: reqNumber, items: lines.length };
  } catch (err) {
    console.error('[PartsRequest] automatic requisition failed:', err.message);
    return null;
  }
}
