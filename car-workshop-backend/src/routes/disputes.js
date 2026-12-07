/**
 * disputes.js — Complaints.
 *
 * The `disputes` table has existed since the original schema and was later
 * extended (post/03_customer_journey.sql) with a full intake-to-resolution
 * shape: case_number, owner_user_id, intake_channel, acknowledged_at (target:
 * "within one working day"), response_due_at, outcome, outcome_communicated_at
 * ("decision given in writing"), authority_level, changes_made. None of it was
 * ever wired to a route or a page — this file is that wiring.
 *
 * 20260911_complaint_severity_workflow.sql layered on the workshop's actual
 * complaint-management policy on top of that shape:
 *   - severity (S1 safety/repeat, S2 workmanship/billing, S3 conduct/info),
 *     each with its own working-day SLA (see SEVERITY_META) and default
 *     owning tier (authority_level doubles as the escalation tier: advisor
 *     = Tier 1 Service Advisor, manager = Tier 2 Branch Manager, senior =
 *     Tier 3 General Manager)
 *   - a second complaint on the same customer within 90 days is auto-flagged
 *     is_repeat and forced to S1, per policy
 *   - root_cause (+ category) and a corrective_action with an owner/due date,
 *     mandatory before closing an S1
 *   - customer_confirmed_at is the actual close gate: "a case is closed only
 *     when the customer confirms the outcome — not when the work is
 *     finished" — POST /:id/close now requires it (and root_cause for S1)
 *
 * What's deliberately NOT here: an automated escalation notifier. The "time"
 * escalation trigger (target date passes → rises a tier) is surfaced as a
 * computed field for the reporting/list views to act on, not as a cron job
 * that pages anyone — no notification channel for that exists yet.
 *
 *   GET   /api/disputes            list, filterable (supports from/to date range)
 *   GET   /api/disputes/stats      KPI cards (volume, SLA, resolution time, outcome mix, by severity)
 *   GET   /api/disputes/:id        detail
 *   POST  /api/disputes            create (opens as 'open')
 *   PATCH /api/disputes/:id        partial update (only keys present are touched)
 *   POST  /api/disputes/:id/acknowledge  stamp acknowledged_at
 *   POST  /api/disputes/:id/resolve      internal decision: status, outcome, resolution
 *   POST  /api/disputes/:id/communicate  stamp outcome_communicated_at (told the customer)
 *   POST  /api/disputes/:id/confirm      customer confirmed the outcome (the real close gate)
 *   POST  /api/disputes/:id/escalate     bump the owning tier (advisor → manager → senior)
 *   POST  /api/disputes/:id/close        final closure — requires customer confirmation
 *                                        (and root cause, if S1)
 */

import { Router } from 'express';
import { query, execute } from '../lib/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { clampText } from '../lib/sanitize.js';
import { logAudit } from '../lib/audit.js';
import { getPolicy, savePolicy, parsePolicy, addWorkingDays as addPolicyWorkingDays } from '../lib/complaint-policy.js';
import { isManagerRole } from '../lib/roles.js';

const router = Router();
router.use(authMiddleware);

const STATUSES = ['open', 'investigating', 'resolved', 'closed'];
const INTAKE_CHANNELS = ['in_person', 'phone', 'email', 'whatsapp', 'portal', 'letter'];
const OUTCOMES = ['pending', 'refund_due', 'charge_correct', 'partial_refund', 'goodwill'];
const AUTHORITY_LEVELS = ['advisor', 'manager', 'senior'];
const SEVERITIES = ['S1', 'S2', 'S3'];
const ROOT_CAUSE_CATEGORIES = ['method', 'machine', 'material', 'manpower', 'measurement', 'environment'];
const CONFIRM_CHANNELS = ['in_person', 'phone', 'email', 'whatsapp', 'portal', 'letter', 'signed_link'];

// WS2 2B.4.3: an S1 or repeat complaint needs a root cause, its category and the
// corrective action before it can be resolved or closed. Returns the missing fields.
function rootCauseGaps(c) {
  if (!(c.severity === 'S1' || Number(c.is_repeat) === 1)) return [];
  const gaps = [];
  if (!String(c.root_cause || '').trim()) gaps.push('root_cause');
  if (!c.root_cause_category) gaps.push('root_cause_category');
  if (!String(c.corrective_action || '').trim()) gaps.push('corrective_action');
  return gaps;
}
function rootCauseRefusal(res, gaps, verb) {
  return res.status(422).json({
    success: false, code: 'ROOT_CAUSE_REQUIRED',
    message: `An S1 or repeat complaint needs its root cause, root cause category and corrective action before it can be ${verb}.`,
    errors: gaps.map(field => ({ field, message: 'Required for S1 and repeat complaints' })),
  });
}

// WS2 2B.4.4: every change to a complaint goes to audit_logs with before and after.
function audit(req, action, id, before, after) {
  return logAudit({
    workshopId: req.workshopId, userId: req.user?.id || null, action: `dispute.${action}`,
    entityType: 'dispute', entityId: id, oldValue: before || null, newValue: after || null,
    ip: req.ip, userAgent: req.headers?.['user-agent'],
  });
}
async function loadCase(id, workshopId) {
  const [row] = await query('SELECT * FROM disputes WHERE id = ? AND workshop_id = ?', [id, workshopId]);
  return row || null;
}

// Working-day SLA by severity, and who owns it by default (Tier 1/2/3 from
// the policy map onto the authority_level enum this schema already had).
const SEVERITY_META = {
  S1: { resolveDays: 2, defaultTier: 'manager' },   // Safety / repeat failure — 1-2 working days, Branch Manager
  S2: { resolveDays: 5, defaultTier: 'manager' },   // Workmanship / billing — 3-5 working days, Branch Manager
  S3: { resolveDays: 3, defaultTier: 'advisor' },   // Conduct / information — 2-3 working days, Service Advisor
};

function genCaseNumber() {
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const rand = Math.floor(Math.random() * 9000) + 1000;
  return `CMP-${stamp}-${rand}`;
}

const pad = n => String(n).padStart(2, '0');
const mysqlDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
  `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
function parseWhen(v) {
  if (!v || Number.isNaN(Date.parse(v))) return null;
  return mysqlDate(new Date(v));
}

// Working days now come from the workshop's complaint policy (lib/complaint-policy.js).

/* ═══════════════════════════════════════════════════════════
   GET / — list, filterable
   ═══════════════════════════════════════════════════════════ */
router.get('/', async (req, res) => {
  try {
    const { status, intake_channel, from, to, search } = req.query;
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(parseInt(req.query.limit, 10) || 25, 200);
    const offset = (page - 1) * limit;

    const where = ['d.workshop_id = ?'];
    const params = [req.workshopId];

    if (status && STATUSES.includes(status)) { where.push('d.status = ?'); params.push(status); }
    else if (!status) { where.push("d.status IN ('open','investigating')"); }

    if (intake_channel && INTAKE_CHANNELS.includes(intake_channel)) {
      where.push('d.intake_channel = ?'); params.push(intake_channel);
    }
    if (from) { where.push('d.created_at >= ?'); params.push(`${from} 00:00:00`); }
    if (to) { where.push('d.created_at <= ?'); params.push(`${to} 23:59:59`); }
    if (search) {
      where.push('(d.case_number LIKE ? OR c.full_name LIKE ? OR c.phone LIKE ? OR d.reason LIKE ?)');
      const like = `%${search}%`;
      params.push(like, like, like, like);
    }
    const clause = where.join(' AND ');

    const [{ total }] = await query(
      `SELECT COUNT(*) AS total FROM disputes d
         LEFT JOIN customers c ON c.id = d.customer_id
        WHERE ${clause}`, params
    );

    const rows = await query(
      `SELECT d.id, d.case_number, d.status, d.intake_channel, d.reason, d.amount,
              d.severity, d.is_repeat, d.root_cause, d.root_cause_category,
              d.acknowledged_at, d.response_due_at, d.outcome, d.outcome_communicated_at,
              d.authority_level, d.resolution, d.resolved_at, d.customer_confirmed_at,
              d.escalated_at, d.created_at,
              c.full_name AS customer_name, c.phone AS customer_phone,
              wo.work_order_number,
              ou.full_name AS owner_name,
              (d.response_due_at IS NOT NULL AND d.response_due_at < NOW()
                AND d.status IN ('open','investigating')) AS is_escalation_due
         FROM disputes d
         LEFT JOIN customers c ON c.id = d.customer_id
         LEFT JOIN work_orders wo ON wo.id = d.work_order_id
         LEFT JOIN users ou ON ou.id = d.owner_user_id
        WHERE ${clause}
        ORDER BY d.created_at DESC
        LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    return res.json({
      success: true,
      data: rows,
      pagination: { page, limit, total: Number(total), pages: Math.ceil(Number(total) / limit) },
    });
  } catch (err) {
    console.error('[disputes] list error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load complaints' });
  }
});

/* ═══════════════════════════════════════════════════════════
   GET /stats — KPI cards
   ═══════════════════════════════════════════════════════════ */
router.get('/stats', async (req, res) => {
  try {
    const { from, to } = req.query;
    const where = ['workshop_id = ?'];
    const params = [req.workshopId];
    if (from) { where.push('created_at >= ?'); params.push(`${from} 00:00:00`); }
    if (to) { where.push('created_at <= ?'); params.push(`${to} 23:59:59`); }
    const clause = where.join(' AND ');

    const [h] = await query(
      `SELECT
         COUNT(*) AS total,
         COALESCE(SUM(status = 'open'), 0) AS open_count,
         COALESCE(SUM(status = 'investigating'), 0) AS investigating_count,
         COALESCE(SUM(status = 'resolved'), 0) AS resolved_count,
         COALESCE(SUM(status = 'closed'), 0) AS closed_count,
         COALESCE(SUM(acknowledged_at IS NOT NULL
                      AND TIMESTAMPDIFF(HOUR, created_at, acknowledged_at) <= 24), 0) AS ack_within_day,
         AVG(CASE WHEN acknowledged_at IS NOT NULL
                  THEN TIMESTAMPDIFF(MINUTE, created_at, acknowledged_at) END) AS avg_ack_minutes,
         AVG(CASE WHEN resolved_at IS NOT NULL
                  THEN TIMESTAMPDIFF(HOUR, created_at, resolved_at) END) AS avg_resolution_hours,
         COALESCE(SUM(response_due_at IS NOT NULL), 0) AS due_count,
         COALESCE(SUM(response_due_at IS NOT NULL AND outcome_communicated_at IS NOT NULL
                      AND outcome_communicated_at <= response_due_at), 0) AS response_on_time,
         -- Still open with the target date already gone. The list query
         -- computes this per row as is_escalation_due; the SOP asks for the
         -- count ("open any case shown as past target"), so it's reported
         -- here too rather than made the page's job to tally.
         COALESCE(SUM(response_due_at IS NOT NULL AND response_due_at < NOW()
                      AND status IN ('open','investigating')), 0) AS past_target
       FROM disputes WHERE ${clause}`,
      params
    );

    const byChannel = await query(
      `SELECT intake_channel AS channel, COUNT(*) AS count
         FROM disputes WHERE ${clause} GROUP BY intake_channel ORDER BY count DESC`,
      params
    );
    const byOutcome = await query(
      `SELECT outcome, COUNT(*) AS count
         FROM disputes WHERE ${clause} GROUP BY outcome ORDER BY count DESC`,
      params
    );
    const bySeverity = await query(
      `SELECT severity,
              COUNT(*) AS count,
              AVG(CASE WHEN resolved_at IS NOT NULL
                       THEN TIMESTAMPDIFF(HOUR, created_at, resolved_at) END) AS avg_resolution_hours,
              COALESCE(SUM(resolved_at IS NOT NULL AND response_due_at IS NOT NULL
                           AND resolved_at <= response_due_at), 0) AS sla_met,
              COALESCE(SUM(resolved_at IS NOT NULL), 0) AS resolved_count
         FROM disputes WHERE ${clause} GROUP BY severity ORDER BY severity`,
      params
    );

    const pct = (num, den) => (den ? Math.round((Number(num) / Number(den)) * 100) : null);
    const total = Number(h.total);

    return res.json({
      success: true,
      data: {
        headline: {
          total,
          open: Number(h.open_count),
          investigating: Number(h.investigating_count),
          resolved: Number(h.resolved_count),
          closed: Number(h.closed_count),
          stillOpen: Number(h.open_count) + Number(h.investigating_count),
          ackSlaPct: pct(h.ack_within_day, total),
          avgAckHours: h.avg_ack_minutes != null ? Math.round((h.avg_ack_minutes / 60) * 10) / 10 : null,
          avgResolutionDays: h.avg_resolution_hours != null ? Math.round((h.avg_resolution_hours / 24) * 10) / 10 : null,
          responseSlaPct: pct(h.response_on_time, h.due_count),
          responseSlaTracked: Number(h.due_count),
          resolutionRatePct: pct(Number(h.resolved_count) + Number(h.closed_count), total),
          pastTarget: Number(h.past_target),
        },
        by_channel: byChannel,
        by_outcome: byOutcome,
        by_severity: bySeverity.map(r => ({
          severity: r.severity,
          count: Number(r.count),
          avgResolutionDays: r.avg_resolution_hours != null ? Math.round((r.avg_resolution_hours / 24) * 10) / 10 : null,
          slaCompliancePct: pct(r.sla_met, r.resolved_count),
        })),
      },
    });
  } catch (err) {
    console.error('[disputes] stats error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load complaint stats' });
  }
});

/* ═══════════════════════════════════════════════════════════
   GET /:id — detail
   ═══════════════════════════════════════════════════════════ */
/* ═══════════════════════════════════════════════════════════
   GET /policy, PUT /policy — SLA targets, weekend days, public holidays and
   escalation interval (WS2 2B.4.1). Anyone can read; managers change it.
   ═══════════════════════════════════════════════════════════ */
router.get('/policy', async (req, res) => {
  try {
    return res.json({ success: true, data: await getPolicy(req.workshopId) });
  } catch (err) {
    console.error('[disputes] policy error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load the complaint policy' });
  }
});
router.put('/policy', async (req, res) => {
  try {
    if (!isManagerRole(req.user)) return res.status(403).json({ success: false, message: 'Only a manager can change the complaint policy.' });
    const before = await getPolicy(req.workshopId);
    const parsed = parsePolicy(req.body || {}, before);
    if (parsed.error) return res.status(400).json({ success: false, code: 'INVALID_POLICY', message: parsed.error });
    await savePolicy(req.workshopId, parsed.value);
    audit(req, 'policy_updated', 0, before, parsed.value);
    return res.json({ success: true, data: { ...parsed.value, configured: true }, message: 'Complaint policy saved. New cases use it; existing due dates are unchanged.' });
  } catch (err) {
    console.error('[disputes] policy save error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to save the complaint policy' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const [row] = await query(
      `SELECT d.*,
              c.full_name AS customer_name, c.phone AS customer_phone, c.email AS customer_email,
              wo.work_order_number,
              ou.full_name AS owner_name,
              cb.full_name AS created_by_name,
              rb.full_name AS resolved_by_name
         FROM disputes d
         LEFT JOIN customers c ON c.id = d.customer_id
         LEFT JOIN work_orders wo ON wo.id = d.work_order_id
         LEFT JOIN users ou ON ou.id = d.owner_user_id
         LEFT JOIN users cb ON cb.id = d.created_by
         LEFT JOIN users rb ON rb.id = d.resolved_by
        WHERE d.id = ? AND d.workshop_id = ?`,
      [Number(req.params.id), req.workshopId]
    );
    if (!row) return res.status(404).json({ success: false, message: 'Complaint not found' });
    return res.json({ success: true, data: row });
  } catch (err) {
    console.error('[disputes] detail error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load the complaint' });
  }
});

/* ═══════════════════════════════════════════════════════════
   POST / — create (opens as 'open')
   ═══════════════════════════════════════════════════════════ */
router.post('/', async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.reason || !String(b.reason).trim()) {
      return res.status(422).json({
        success: false, message: 'Describe what the complaint is about',
        errors: [{ field: 'reason', message: 'A reason is required' }],
      });
    }

    const customerId = b.customer_id ? Number(b.customer_id) : null;

    // Repeat trigger: a second complaint on this customer within 90 days is
    // raised to S1 and reviewed at Tier 3, per policy — regardless of what
    // severity was picked on the form.
    let severity = SEVERITIES.includes(b.severity) ? b.severity : 'S2';
    let isRepeat = false;
    if (customerId) {
      const [{ c: priorCount } = { c: 0 }] = await query(
        `SELECT COUNT(*) AS c FROM disputes
          WHERE workshop_id = ? AND customer_id = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 90 DAY)`,
        [req.workshopId, customerId]
      );
      if (Number(priorCount) > 0) { isRepeat = true; severity = 'S1'; }
    }

    const meta = SEVERITY_META[severity];
    // Working-day target from the workshop's complaint policy: weekend days and
    // UAE public holidays do not count (lib/complaint-policy.js).
    const policy = await getPolicy(req.workshopId);
    const responseDueAt = b.response_due_at ? parseWhen(b.response_due_at)
      : mysqlDate(addPolicyWorkingDays(new Date(), policy.sla_days[severity] ?? meta.resolveDays, policy));
    const authorityLevel = AUTHORITY_LEVELS.includes(b.authority_level) ? b.authority_level : meta.defaultTier;

    const caseNumber = genCaseNumber();
    const result = await execute(
      `INSERT INTO disputes
         (workshop_id, work_order_id, invoice_id, customer_id, amount, reason, status,
          case_number, owner_user_id, intake_channel, response_due_at, authority_level,
          severity, is_repeat, created_by, created_at)
       VALUES (?,?,?,?,?,?, 'open', ?,?,?,?,?, ?,?, ?, NOW())`,
      [
        req.workshopId,
        b.work_order_id ? Number(b.work_order_id) : null,
        b.invoice_id ? Number(b.invoice_id) : null,
        customerId,
        b.amount != null && b.amount !== '' ? Number(b.amount) : 0,
        clampText(b.reason, 5000),
        caseNumber,
        b.owner_user_id ? Number(b.owner_user_id) : (req.user?.id || null),
        INTAKE_CHANNELS.includes(b.intake_channel) ? b.intake_channel : 'in_person',
        responseDueAt,
        authorityLevel,
        severity,
        isRepeat ? 1 : 0,
        req.user?.id || null,
      ]
    );

    const [row] = await query('SELECT * FROM disputes WHERE id = ?', [result.insertId]);
    audit(req, 'created', result.insertId, null, row);
    return res.status(201).json({ success: true, data: row });
  } catch (err) {
    console.error('[disputes] create error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to log the complaint' });
  }
});

/* ═══════════════════════════════════════════════════════════
   PATCH /:id — partial update (only keys present are touched)
   ═══════════════════════════════════════════════════════════ */
router.patch('/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    const sets = [];
    const params = [];
    const has = k => Object.prototype.hasOwnProperty.call(b, k);

    const before = await loadCase(id, req.workshopId);
    if (!before) return res.status(404).json({ success: false, message: 'Complaint not found' });
    const done = ['resolved', 'closed'].includes(before.status);

    // Resolving and closing have their own endpoints with their own checks;
    // a plain edit must not be a way round them.
    if (has('status') && ['resolved', 'closed'].includes(b.status) && b.status !== before.status) {
      return res.status(409).json({ success: false, code: 'USE_STATUS_ENDPOINT',
        message: `Use the ${b.status === 'resolved' ? 'Resolve' : 'Close'} action to ${b.status === 'resolved' ? 'resolve' : 'close'} a complaint.` });
    }
    if (before.status === 'closed' && has('status') && b.status !== 'closed') {
      return res.status(409).json({ success: false, message: 'A closed complaint cannot be reopened by editing it.' });
    }
    // A repeat complaint is S1 by rule and stays S1.
    if (has('severity') && Number(before.is_repeat) === 1 && b.severity !== 'S1') {
      return res.status(422).json({ success: false, code: 'REPEAT_IS_S1',
        message: 'A repeat complaint is S1 and its severity cannot be lowered.' });
    }
    // Once resolved, the root cause and corrective action of an S1 or repeat case cannot be wiped.
    if (done) {
      const after = { ...before };
      for (const k of ['root_cause', 'root_cause_category', 'corrective_action']) if (has(k)) after[k] = b[k];
      if (has('severity') && SEVERITIES.includes(b.severity)) after.severity = b.severity;
      const gaps = rootCauseGaps(after);
      if (gaps.length && !rootCauseGaps(before).length) return rootCauseRefusal(res, gaps, 'left resolved');
      if (before.severity === 'S1' && after.severity !== 'S1') {
        return res.status(409).json({ success: false, message: 'Severity cannot be lowered once an S1 complaint is resolved.' });
      }
    }

    if (has('reason') && String(b.reason).trim()) { sets.push('reason = ?'); params.push(clampText(b.reason, 5000)); }
    if (has('amount')) { sets.push('amount = ?'); params.push(b.amount != null && b.amount !== '' ? Number(b.amount) : 0); }
    if (has('intake_channel') && INTAKE_CHANNELS.includes(b.intake_channel)) {
      sets.push('intake_channel = ?'); params.push(b.intake_channel);
    }
    if (has('authority_level') && AUTHORITY_LEVELS.includes(b.authority_level)) {
      sets.push('authority_level = ?'); params.push(b.authority_level);
    }
    if (has('owner_user_id')) { sets.push('owner_user_id = ?'); params.push(b.owner_user_id ? Number(b.owner_user_id) : null); }
    if (has('response_due_at')) { sets.push('response_due_at = ?'); params.push(parseWhen(b.response_due_at)); }
    if (has('work_order_id')) { sets.push('work_order_id = ?'); params.push(b.work_order_id ? Number(b.work_order_id) : null); }
    if (has('invoice_id')) { sets.push('invoice_id = ?'); params.push(b.invoice_id ? Number(b.invoice_id) : null); }
    if (has('customer_id')) { sets.push('customer_id = ?'); params.push(b.customer_id ? Number(b.customer_id) : null); }
    if (has('changes_made')) { sets.push('changes_made = ?'); params.push(clampText(b.changes_made, 5000)); }
    if (has('resolution')) { sets.push('resolution = ?'); params.push(clampText(b.resolution, 5000)); }
    if (has('outcome') && OUTCOMES.includes(b.outcome)) { sets.push('outcome = ?'); params.push(b.outcome); }
    if (has('severity') && SEVERITIES.includes(b.severity)) { sets.push('severity = ?'); params.push(b.severity); }
    if (has('root_cause')) { sets.push('root_cause = ?'); params.push(clampText(b.root_cause, 5000)); }
    if (has('root_cause_category') && (b.root_cause_category === null || ROOT_CAUSE_CATEGORIES.includes(b.root_cause_category))) {
      sets.push('root_cause_category = ?'); params.push(b.root_cause_category || null);
    }
    if (has('corrective_action')) { sets.push('corrective_action = ?'); params.push(clampText(b.corrective_action, 5000)); }
    if (has('corrective_action_owner')) { sets.push('corrective_action_owner = ?'); params.push(b.corrective_action_owner ? Number(b.corrective_action_owner) : null); }
    if (has('corrective_action_due_at')) { sets.push('corrective_action_due_at = ?'); params.push(b.corrective_action_due_at || null); }
    if (has('corrective_action_closed_at')) { sets.push('corrective_action_closed_at = ?'); params.push(parseWhen(b.corrective_action_closed_at)); }

    if (has('status') && STATUSES.includes(b.status)) {
      sets.push('status = ?'); params.push(b.status);
      if (b.status === 'investigating' && !has('acknowledged_at')) {
        // Moving a case into investigation is itself an acknowledgement if
        // nobody has stamped one yet — the case is demonstrably being looked at.
        sets.push('acknowledged_at = COALESCE(acknowledged_at, NOW())');
      }
    }

    if (!sets.length) return res.status(422).json({ success: false, message: 'Nothing to update' });

    const result = await execute(
      `UPDATE disputes SET ${sets.join(', ')} WHERE id = ? AND workshop_id = ?`,
      [...params, id, req.workshopId]
    );
    if (!result.affectedRows) return res.status(404).json({ success: false, message: 'Complaint not found' });

    const [row] = await query('SELECT * FROM disputes WHERE id = ?', [id]);
    audit(req, 'updated', id, before, row);
    return res.json({ success: true, data: row });
  } catch (err) {
    console.error('[disputes] update error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to update the complaint' });
  }
});

/* ═══════════════════════════════════════════════════════════
   POST /:id/acknowledge — stamp acknowledged_at (idempotent)
   ═══════════════════════════════════════════════════════════ */
router.post('/:id/acknowledge', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const before = await loadCase(id, req.workshopId);
    const result = await execute(
      `UPDATE disputes SET acknowledged_at = COALESCE(acknowledged_at, NOW())
        WHERE id = ? AND workshop_id = ?`,
      [id, req.workshopId]
    );
    if (!result.affectedRows) return res.status(404).json({ success: false, message: 'Complaint not found' });
    const [row] = await query('SELECT * FROM disputes WHERE id = ?', [id]);
    audit(req, 'acknowledged', id, before, row);
    return res.json({ success: true, data: row, message: 'Acknowledged.' });
  } catch (err) {
    console.error('[disputes] acknowledge error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to acknowledge the complaint' });
  }
});

/* ═══════════════════════════════════════════════════════════
   POST /:id/resolve — the internal decision (status, outcome, resolution)

   Deliberately separate from /communicate: the schema tracks resolved_at
   (we decided) and outcome_communicated_at (we told the customer, in
   writing) as two different moments, because a decision sitting unwritten
   in someone's inbox is not the same as a customer who has actually heard it.
   ═══════════════════════════════════════════════════════════ */
router.post('/:id/resolve', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    const outcome = OUTCOMES.includes(b.outcome) ? b.outcome : 'pending';

    const existing = await loadCase(id, req.workshopId);
    if (!existing) return res.status(404).json({ success: false, message: 'Complaint not found' });
    // What the case will hold after this request: new values where given, else the stored ones.
    const gaps = rootCauseGaps({
      ...existing,
      root_cause: String(b.root_cause || '').trim() ? b.root_cause : existing.root_cause,
      root_cause_category: ROOT_CAUSE_CATEGORIES.includes(b.root_cause_category) ? b.root_cause_category : existing.root_cause_category,
      corrective_action: String(b.corrective_action || '').trim() ? b.corrective_action : existing.corrective_action,
    });
    if (gaps.length) return rootCauseRefusal(res, gaps, 'resolved');

    const result = await execute(
      `UPDATE disputes
          SET status = 'resolved', resolved_at = NOW(), resolved_by = ?,
              acknowledged_at = COALESCE(acknowledged_at, NOW()),
              outcome = ?,
              resolution = COALESCE(?, resolution),
              changes_made = COALESCE(?, changes_made),
              root_cause = COALESCE(?, root_cause),
              root_cause_category = COALESCE(?, root_cause_category),
              corrective_action = COALESCE(?, corrective_action),
              corrective_action_owner = COALESCE(?, corrective_action_owner),
              corrective_action_due_at = COALESCE(?, corrective_action_due_at)
        WHERE id = ? AND workshop_id = ? AND status IN ('open','investigating')`,
      [
        req.user?.id || null, outcome,
        b.resolution ? clampText(b.resolution, 5000) : null,
        b.changes_made ? clampText(b.changes_made, 5000) : null,
        b.root_cause ? clampText(b.root_cause, 5000) : null,
        ROOT_CAUSE_CATEGORIES.includes(b.root_cause_category) ? b.root_cause_category : null,
        b.corrective_action ? clampText(b.corrective_action, 5000) : null,
        b.corrective_action_owner ? Number(b.corrective_action_owner) : null,
        b.corrective_action_due_at || null,
        id, req.workshopId,
      ]
    );
    if (!result.affectedRows) {
      return res.status(409).json({
        success: false, message: 'That complaint is not open — it may already be resolved or closed',
      });
    }
    const [row] = await query('SELECT * FROM disputes WHERE id = ?', [id]);
    audit(req, 'resolved', id, existing, row);
    return res.json({ success: true, data: row, message: 'Marked resolved.' });
  } catch (err) {
    console.error('[disputes] resolve error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to resolve the complaint' });
  }
});

/* ═══════════════════════════════════════════════════════════
   POST /:id/communicate — the decision was given to the customer, in writing
   ═══════════════════════════════════════════════════════════ */
router.post('/:id/communicate', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const before = await loadCase(id, req.workshopId);
    const result = await execute(
      `UPDATE disputes SET outcome_communicated_at = COALESCE(outcome_communicated_at, NOW())
        WHERE id = ? AND workshop_id = ? AND status IN ('resolved','closed')`,
      [id, req.workshopId]
    );
    if (!result.affectedRows) {
      return res.status(409).json({
        success: false, message: 'Resolve the complaint before recording that the outcome was communicated',
      });
    }
    const [row] = await query('SELECT * FROM disputes WHERE id = ?', [id]);
    audit(req, 'outcome_communicated', id, before, row);
    return res.json({ success: true, data: row, message: 'Recorded as communicated.' });
  } catch (err) {
    console.error('[disputes] communicate error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to record that' });
  }
});

/* ═══════════════════════════════════════════════════════════
   POST /:id/confirm — the customer confirmed the outcome. The actual close
   gate: "a case is closed only when the customer confirms the outcome — not
   when the work is finished."
   ════════════════════════════════════════════════════════ */
router.post('/:id/confirm', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    const before = await loadCase(id, req.workshopId);
    if (!before) return res.status(404).json({ success: false, message: 'Complaint not found' });
    // Record how the customer confirmed and who recorded it (WS2 2B.4.4). The
    // channel defaults to the channel the complaint came in on.
    const via = CONFIRM_CHANNELS.includes(b.via) ? b.via
      : (CONFIRM_CHANNELS.includes(before.intake_channel) ? before.intake_channel : 'in_person');
    const name = b.customer_name ? clampText(String(b.customer_name), 150) : null;
    const result = await execute(
      `UPDATE disputes SET customer_confirmed_at = COALESCE(customer_confirmed_at, NOW()),
              customer_confirmed_by = COALESCE(customer_confirmed_by, ?),
              customer_confirmed_via = COALESCE(customer_confirmed_via, ?),
              customer_confirmed_name = COALESCE(customer_confirmed_name, ?)
        WHERE id = ? AND workshop_id = ? AND status = 'resolved'`,
      [req.user?.id || null, via, name, id, req.workshopId]
    );
    if (!result.affectedRows) {
      return res.status(409).json({
        success: false, message: 'Resolve the complaint before recording the customer\'s confirmation',
      });
    }
    const [row] = await query('SELECT * FROM disputes WHERE id = ?', [id]);
    audit(req, 'customer_confirmed', id, before, row);
    return res.json({ success: true, data: row, message: 'Customer confirmation recorded.' });
  } catch (err) {
    console.error('[disputes] confirm error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to record the confirmation' });
  }
});

/* ════════════════════════════════════════════════════════
   POST /:id/escalate — manual bump to the next tier (the "request" trigger:
   a customer asking for someone more senior, escalated without qualification).
   The "time" trigger (target date passed) is surfaced via is_escalation_due
   on the list instead of auto-escalating here — no notification channel
   exists yet to page anyone, so nothing should silently change ownership.
   ════════════════════════════════════════════════════════ */
const NEXT_TIER = { advisor: 'manager', manager: 'senior', senior: 'senior' };
router.post('/:id/escalate', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [existing] = await query(
      'SELECT authority_level FROM disputes WHERE id = ? AND workshop_id = ?', [id, req.workshopId]
    );
    if (!existing) return res.status(404).json({ success: false, message: 'Complaint not found' });
    const nextTier = NEXT_TIER[existing.authority_level] || 'senior';
    const before = await loadCase(id, req.workshopId);

    await execute(
      `UPDATE disputes SET authority_level = ?, escalated_at = NOW() WHERE id = ? AND workshop_id = ?`,
      [nextTier, id, req.workshopId]
    );
    const [row] = await query('SELECT * FROM disputes WHERE id = ?', [id]);
    audit(req, 'escalated', id, before, row);
    return res.json({ success: true, data: row, message: `Escalated to ${nextTier}.` });
  } catch (err) {
    console.error('[disputes] escalate error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to escalate the complaint' });
  }
});
router.post('/:id/close', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await loadCase(id, req.workshopId);
    if (!existing) return res.status(404).json({ success: false, message: 'Complaint not found' });
    if (existing.status !== 'resolved') {
      return res.status(409).json({ success: false, message: 'Only a resolved complaint can be closed' });
    }
    if (!existing.customer_confirmed_at) {
      return res.status(422).json({
        success: false,
        message: 'The customer needs to confirm the outcome before this can be closed',
      });
    }
    const closeGaps = rootCauseGaps(existing);
    if (closeGaps.length) return rootCauseRefusal(res, closeGaps, 'closed');

    const result = await execute(
      `UPDATE disputes SET status = 'closed'
        WHERE id = ? AND workshop_id = ? AND status = 'resolved'`,
      [id, req.workshopId]
    );
    if (!result.affectedRows) {
      return res.status(409).json({
        success: false, message: 'Only a resolved complaint can be closed',
      });
    }
    const [row] = await query('SELECT * FROM disputes WHERE id = ?', [id]);
    audit(req, 'closed', id, existing, row);
    return res.json({ success: true, data: row, message: 'Closed.' });
  } catch (err) {
    console.error('[disputes] close error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to close the complaint' });
  }
});

/* ═══════════════════════════════════════════════════════════
   GET /:id/audit — the complaint's audit trail, with before and after
   values (WS2 2B.4.4). ?format=csv downloads it.
   ═══════════════════════════════════════════════════════════ */
router.get('/:id/audit', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const kase = await loadCase(id, req.workshopId);
    if (!kase) return res.status(404).json({ success: false, message: 'Complaint not found' });
    const rows = await query(
      `SELECT a.created_at, a.action, a.user_id, u.full_name AS user_name, a.old_value, a.new_value
         FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.workshop_id = ? AND a.entity_type = 'dispute' AND a.entity_id = ?
        ORDER BY a.created_at, a.id`, [req.workshopId, id]);
    const parse = v => { if (v == null) return null; if (typeof v === 'object') return v; try { return JSON.parse(v); } catch { return v; } };
    const entries = rows.map(r => {
      const before = parse(r.old_value) || {};
      const after = parse(r.new_value) || {};
      const changes = [];
      for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (['updated_at'].includes(k)) continue;
        const b = before[k] ?? null, a = after[k] ?? null;
        if (JSON.stringify(b) !== JSON.stringify(a)) changes.push({ field: k, before: b, after: a });
      }
      return { at: r.created_at, action: r.action, user_id: r.user_id, user_name: r.user_name, changes };
    });
    if (req.query.format === 'csv') {
      const esc = v => { const s = v == null ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v)); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const lines = [['at', 'action', 'user', 'field', 'before', 'after'].join(',')];
      for (const e of entries) {
        const list = e.changes.length ? e.changes : [{ field: '', before: '', after: '' }];
        for (const c of list) lines.push([e.at, e.action, e.user_name || e.user_id || '', c.field, c.before, c.after].map(esc).join(','));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${String(kase.case_number || 'complaint-' + id).replace(/[^A-Za-z0-9_-]/g, '')}-audit.csv"`);
      return res.send(lines.join('\n'));
    }
    return res.json({ success: true, data: entries });
  } catch (err) {
    console.error('[disputes] audit error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to load the audit trail' });
  }
});

export default router;
