/**
 * complaint-policy.js — complaint SLA targets, working days and escalation
 * (WS2 2B.4.1 and 2B.4.2).
 *
 * The policy lives in workshops.settings.complaint_policy so it can change
 * without a release:
 *   sla_days      { S1, S2, S3 }  working days to resolve, from case creation
 *   weekend_days  [0-6]           days that are not working days (0 = Sunday, 5 = Friday)
 *   holidays      [{ date: 'YYYY-MM-DD', name, estimated? }]
 *   escalate_every_hours          how long an overdue case waits before it climbs another tier
 *
 * The defaults keep what the code did before (2 / 5 / 3 working days, Friday off).
 * WS1 1A.12 has still to confirm the targets: the work plan notes that S2 slower
 * than S3 looks wrong.
 *
 * Moveable Islamic holidays are marked estimated: confirm them when the UAE
 * announcement is made and edit them through PUT /api/disputes/policy.
 */

import cron from 'node-cron';
import { query, execute } from './database.js';
import { logAudit } from './audit.js';
import { usersInGroups } from './workflow.js';
import { createInAppNotification } from './notify.js';

export const DEFAULT_POLICY = Object.freeze({
  sla_days: { S1: 2, S2: 5, S3: 3 },
  weekend_days: [5],
  escalate_every_hours: 24,
  holidays: [
    { date: '2026-12-01', name: 'Commemoration Day' },
    { date: '2026-12-02', name: 'National Day' },
    { date: '2026-12-03', name: 'National Day' },
    { date: '2027-01-01', name: "New Year's Day" },
    { date: '2027-03-09', name: 'Eid al-Fitr', estimated: true },
    { date: '2027-03-10', name: 'Eid al-Fitr', estimated: true },
    { date: '2027-03-11', name: 'Eid al-Fitr', estimated: true },
    { date: '2027-05-15', name: 'Arafat Day', estimated: true },
    { date: '2027-05-16', name: 'Eid al-Adha', estimated: true },
    { date: '2027-05-17', name: 'Eid al-Adha', estimated: true },
    { date: '2027-05-18', name: 'Eid al-Adha', estimated: true },
    { date: '2027-06-06', name: 'Islamic New Year', estimated: true },
    { date: '2027-08-14', name: "Prophet's Birthday", estimated: true },
    { date: '2027-12-01', name: 'Commemoration Day' },
    { date: '2027-12-02', name: 'National Day' },
    { date: '2027-12-03', name: 'National Day' },
  ],
});

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Validate a policy change against the current policy. Returns { value } or { error }. */
export function parsePolicy(body, base = DEFAULT_POLICY) {
  const out = JSON.parse(JSON.stringify(base));
  if (body.sla_days != null) {
    for (const s of ['S1', 'S2', 'S3']) {
      if (body.sla_days[s] == null) continue;
      const n = Number(body.sla_days[s]);
      if (!Number.isInteger(n) || n < 1 || n > 60) return { error: `sla_days.${s} must be a whole number of working days from 1 to 60` };
      out.sla_days[s] = n;
    }
  }
  if (body.weekend_days != null) {
    if (!Array.isArray(body.weekend_days) || body.weekend_days.some(d => !Number.isInteger(d) || d < 0 || d > 6) || body.weekend_days.length > 3) {
      return { error: 'weekend_days must be up to 3 weekday numbers, 0 (Sunday) to 6 (Saturday)' };
    }
    out.weekend_days = [...new Set(body.weekend_days)].sort();
  }
  if (body.escalate_every_hours != null) {
    const n = Number(body.escalate_every_hours);
    if (!Number.isFinite(n) || n < 1 || n > 168) return { error: 'escalate_every_hours must be between 1 and 168' };
    out.escalate_every_hours = n;
  }
  if (body.holidays != null) {
    if (!Array.isArray(body.holidays) || body.holidays.length > 200) return { error: 'holidays must be a list of up to 200 dates' };
    const list = [];
    for (const h of body.holidays) {
      if (!h || !ISO.test(String(h.date)) || Number.isNaN(Date.parse(h.date))) return { error: `Invalid holiday date: ${h?.date}` };
      list.push({ date: h.date, name: String(h.name || 'Public holiday').slice(0, 80), ...(h.estimated ? { estimated: true } : {}) });
    }
    out.holidays = list.sort((a, b) => a.date.localeCompare(b.date));
  }
  return { value: out };
}

/** The workshop's policy, defaults filled in. */
export async function getPolicy(workshopId) {
  const [w] = await query('SELECT settings FROM workshops WHERE id = ?', [workshopId]);
  let s = w?.settings;
  if (typeof s === 'string') { try { s = JSON.parse(s); } catch { s = {}; } }
  const saved = s?.complaint_policy;
  if (!saved || typeof saved !== 'object') return { ...JSON.parse(JSON.stringify(DEFAULT_POLICY)), configured: false };
  const parsed = parsePolicy(saved);
  return { ...(parsed.value || JSON.parse(JSON.stringify(DEFAULT_POLICY))), configured: true };
}

export async function savePolicy(workshopId, policy) {
  const { configured, ...clean } = policy;
  await execute(
    "UPDATE workshops SET settings = JSON_SET(COALESCE(settings, JSON_OBJECT()), '$.complaint_policy', CAST(? AS JSON)) WHERE id = ?",
    [JSON.stringify(clean), workshopId]);
}

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** True if the date is a working day under the policy. */
export function isWorkingDay(date, policy = DEFAULT_POLICY) {
  if ((policy.weekend_days || []).includes(date.getDay())) return false;
  const day = ymd(date);
  return !(policy.holidays || []).some(h => h.date === day);
}

/**
 * Add N working days, skipping weekend days and public holidays. A case opened
 * on Thursday evening with Friday off and a holiday on Saturday is not due
 * until the working days are actually used.
 */
export function addWorkingDays(date, days, policy = DEFAULT_POLICY) {
  const d = new Date(date);
  let remaining = days;
  let guard = 0;
  while (remaining > 0 && guard++ < 400) {
    d.setDate(d.getDate() + 1);
    if (isWorkingDay(d, policy)) remaining--;
  }
  return d;
}

// ── Automatic escalation ─────────────────────────────────────────────────
// An open case past its due time climbs a tier (Service Advisor → Branch
// Manager → General Manager), at most once every escalate_every_hours. The
// new tier's people are notified and the case is reassigned to one of them.

const NEXT_TIER = { advisor: 'manager', manager: 'senior' };
const TIER_ROLES = { manager: ['workshop_manager', 'admin'], senior: ['general_manager', 'admin'] };
const TIER_LABEL = { advisor: 'Service Advisor', manager: 'Branch Manager', senior: 'General Manager' };

async function tierUsers(workshopId, tier) {
  for (const role of TIER_ROLES[tier] || []) {
    const rows = await query(
      `SELECT u.id FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.workshop_id = ? AND u.is_active = 1 AND COALESCE(r.slug, u.role) = ?
        ORDER BY u.id`, [workshopId, role]);
    if (rows.length) return rows.map(r => Number(r.id));
  }
  return usersInGroups(workshopId, ['manager']);
}

/** One pass: escalate every overdue case that is due another step. Returns how many moved. */
export async function escalateOverdueComplaints() {
  const cases = await query(
    `SELECT d.id, d.workshop_id, d.case_number, d.severity, d.authority_level, d.owner_user_id,
            d.response_due_at, d.escalated_at, d.reason
       FROM disputes d
      WHERE d.status IN ('open', 'investigating')
        AND d.response_due_at IS NOT NULL AND d.response_due_at < NOW()
        AND d.authority_level IN ('advisor', 'manager')
      LIMIT 500`);
  let moved = 0;
  const policies = new Map();
  for (const c of cases) {
    if (!policies.has(c.workshop_id)) policies.set(c.workshop_id, await getPolicy(c.workshop_id));
    const gapMs = policies.get(c.workshop_id).escalate_every_hours * 3600_000;
    const last = c.escalated_at ? Date.parse(String(c.escalated_at).replace(' ', 'T')) : 0;
    if (last && Date.now() - last < gapMs) continue;

    const next = NEXT_TIER[c.authority_level];
    if (!next) continue;
    const people = await tierUsers(c.workshop_id, next);
    const owner = people[0] || c.owner_user_id || null;
    const r = await execute(
      `UPDATE disputes SET authority_level = ?, owner_user_id = ?, escalated_at = NOW()
        WHERE id = ? AND authority_level = ? AND status IN ('open', 'investigating')`,
      [next, owner, c.id, c.authority_level]);
    if (!r.affectedRows) continue;
    moved++;
    await logAudit({
      workshopId: c.workshop_id, userId: null, action: 'dispute.auto_escalated', entityType: 'dispute', entityId: c.id,
      oldValue: { authority_level: c.authority_level, owner_user_id: c.owner_user_id },
      newValue: { authority_level: next, owner_user_id: owner, reason: `past its due time (${c.response_due_at})` },
    });
    for (const userId of people) {
      await createInAppNotification({
        workshopId: c.workshop_id, userId,
        title: `Complaint escalated to you: ${c.case_number} (${c.severity})`,
        body: `Past its response target of ${c.response_due_at}. Now with the ${TIER_LABEL[next]}. ${String(c.reason || '').slice(0, 120)}`,
        type: `complaint_escalated_${c.id}_${next}`, icon: 'alert', link: '/complaints',
      }).catch(() => {});
    }
  }
  return moved;
}

let job = null;
export function startComplaintEscalation() {
  if (job) return;
  let running = false;
  job = cron.schedule('*/30 * * * *', async () => {
    if (running) return;
    running = true;
    try {
      const n = await escalateOverdueComplaints();
      if (n) console.log(`[ComplaintEscalation] Escalated ${n} overdue complaint(s)`);
    } catch (err) {
      console.error('[ComplaintEscalation] Error:', err.message);
    } finally { running = false; }
  });
  console.log('[ComplaintEscalation] Cron scheduled — every 30 minutes');
}
