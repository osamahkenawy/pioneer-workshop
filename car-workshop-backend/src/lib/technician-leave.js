/**
 * technician-leave.js — who is off, and when (technician_leave,
 * migration 20261123_capacity.sql).
 *
 * Entered on the Capacity page (routes/capacity.js) for now. The HR system
 * (client meeting, 3 Nov 2026, point 13) feeds the same table later through
 * syncHrLeave(): its rows carry source 'hr' and the HR system's own id, and
 * the page shows them read-only. Everything that asks "is this technician
 * working that day?" reads here — the capacity model (lib/capacity.js) and
 * lib/technician-availability.js (a technician on full-day leave today
 * cannot be given a job or scan one).
 *
 * A row covers start_date..end_date inclusive; hours_off NULL is the whole
 * day, a number is partial leave (hours off on each of those days).
 */
import { query, execute } from './database.js';

export const LEAVE_TYPES = {
  annual: 'Annual leave', sick: 'Sick leave', training: 'Training',
  day_off: 'Day off', public_holiday: 'Public holiday', other: 'Other',
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isDate = s => DATE_RE.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** The table is missing until the migration runs: read as "nobody is on leave". */
const missingTable = e => e?.code === 'ER_NO_SUCH_TABLE';

/**
 * Leave overlapping from..to (inclusive), with the technician's name.
 * [{ id, mechanic_id, full_name, start_date, end_date, leave_type, label,
 *    hours_off (null = whole day), note, source, external_ref, created_by_name }]
 */
export async function listLeave({ workshopId, from, to, mechanicId = null }) {
  try {
    const rows = await query(
      `SELECT l.id, l.mechanic_id, m.full_name, l.start_date, l.end_date, l.leave_type, l.hours_off, l.note,
              l.source, l.external_ref, l.created_at, u.full_name AS created_by_name
         FROM technician_leave l
         JOIN mechanics m ON m.id = l.mechanic_id AND m.workshop_id = l.workshop_id
         LEFT JOIN users u ON u.id = l.created_by
        WHERE l.workshop_id = ? AND l.start_date <= ? AND l.end_date >= ? ${mechanicId ? 'AND l.mechanic_id = ?' : ''}
        ORDER BY l.start_date, m.full_name, l.id`,
      mechanicId ? [workshopId, to, from, mechanicId] : [workshopId, to, from]);
    return rows.map(r => ({
      ...r,
      hours_off: r.hours_off == null ? null : Number(r.hours_off),
      label: LEAVE_TYPES[r.leave_type] || r.leave_type,
    }));
  } catch (e) {
    if (missingTable(e)) return [];
    throw e;
  }
}

/**
 * Technicians on FULL-day leave on a date: Map mechanic id → leave row.
 * `date` null = today (the database's CURDATE()).
 */
export async function onFullDayLeave(mechanicIds, workshopId, date = null) {
  const ids = [...new Set((mechanicIds || []).map(Number).filter(Boolean))];
  if (!ids.length) return new Map();
  try {
    const day = date || 'CURDATE()';
    const rows = await query(
      `SELECT mechanic_id, leave_type, end_date FROM technician_leave
        WHERE workshop_id = ? AND mechanic_id IN (?) AND hours_off IS NULL
          AND start_date <= ${date ? '?' : day} AND end_date >= ${date ? '?' : day}`,
      date ? [workshopId, ids, date, date] : [workshopId, ids]);
    return new Map(rows.map(r => [r.mechanic_id, { ...r, label: LEAVE_TYPES[r.leave_type] || r.leave_type }]));
  } catch (e) {
    if (missingTable(e)) return new Map();
    throw e;
  }
}

/**
 * Check a leave entry from a request. { value: { start_date, end_date,
 * leave_type, hours_off, note } } or { error }.
 */
export function parseLeave(body = {}) {
  const start = String(body.start_date || '').slice(0, 10);
  const end = String(body.end_date || body.start_date || '').slice(0, 10);
  if (!isDate(start) || !isDate(end)) return { error: 'Give the first and last day of the leave (YYYY-MM-DD).' };
  if (end < start) return { error: 'The last day is before the first day.' };
  const days = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 864e5;
  if (days > 366) return { error: 'Leave can cover at most a year — add it in parts.' };
  const type = String(body.leave_type || 'annual').toLowerCase();
  if (!LEAVE_TYPES[type]) return { error: `Leave type must be one of: ${Object.values(LEAVE_TYPES).join(', ')}.` };
  let hours = null;
  if (body.hours_off !== undefined && body.hours_off !== null && String(body.hours_off).trim() !== '') {
    hours = Number(body.hours_off);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 16) return { error: 'Hours off must be between 0.5 and 16 (leave it empty for the whole day).' };
    hours = Math.round(hours * 4) / 4;
  }
  const note = body.note ? String(body.note).trim().slice(0, 255) : null;
  return { value: { start_date: start, end_date: end, leave_type: type, hours_off: hours, note } };
}

/** Add manual leave. Returns the new row id. */
export async function addLeave({ workshopId, mechanicId, leave, userId = null }) {
  const r = await execute(
    `INSERT INTO technician_leave (workshop_id, mechanic_id, start_date, end_date, leave_type, hours_off, note, source, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?)`,
    [workshopId, mechanicId, leave.start_date, leave.end_date, leave.leave_type, leave.hours_off, leave.note, userId]);
  return r.insertId;
}

/**
 * The HR feed (point 13) — the seam for the HR system. Replaces this
 * workshop's HR leave overlapping from..to with `records`; manual rows are
 * never touched. Each record:
 *   { ref,                       the HR system's id for the leave (required, unique per workshop)
 *     mechanic_id | national_id | email | badge_code   who (first one that matches an active technician)
 *     start_date, end_date, leave_type?, hours_off?, note? }
 * Returns { stored, removed, unmatched: [{ ref, reason }] }.
 */
export async function syncHrLeave({ workshopId, from, to, records = [] }) {
  if (!isDate(from) || !isDate(to) || to < from) throw Object.assign(new Error('from and to (YYYY-MM-DD) are required'), { status: 400 });
  const techs = await query(
    'SELECT id, national_id, email, badge_code FROM mechanics WHERE workshop_id = ? AND is_active = 1', [workshopId]);
  const by = (field, v) => v != null && String(v).trim() !== ''
    ? techs.find(t => String(t[field] ?? '').trim().toLowerCase() === String(v).trim().toLowerCase()) : null;

  const out = { stored: 0, removed: 0, unmatched: [] };
  const keep = [];
  for (const rec of Array.isArray(records) ? records : []) {
    const ref = String(rec?.ref ?? '').trim().slice(0, 100);
    if (!ref) { out.unmatched.push({ ref: null, reason: 'ref missing' }); continue; }
    const tech = by('id', rec.mechanic_id) || by('national_id', rec.national_id) || by('email', rec.email) || by('badge_code', rec.badge_code);
    if (!tech) { out.unmatched.push({ ref, reason: 'no active technician matches' }); continue; }
    const parsed = parseLeave(rec);
    if (parsed.error) { out.unmatched.push({ ref, reason: parsed.error }); continue; }
    const l = parsed.value;
    await execute(
      `INSERT INTO technician_leave (workshop_id, mechanic_id, start_date, end_date, leave_type, hours_off, note, source, external_ref)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'hr', ?)
       ON DUPLICATE KEY UPDATE mechanic_id = VALUES(mechanic_id), start_date = VALUES(start_date), end_date = VALUES(end_date),
         leave_type = VALUES(leave_type), hours_off = VALUES(hours_off), note = VALUES(note)`,
      [workshopId, tech.id, l.start_date, l.end_date, l.leave_type, l.hours_off, l.note, ref]);
    keep.push(ref);
    out.stored++;
  }
  // HR leave in the window the feed no longer sends was withdrawn there.
  const del = await execute(
    `DELETE FROM technician_leave WHERE workshop_id = ? AND source = 'hr' AND start_date <= ? AND end_date >= ?
       ${keep.length ? 'AND external_ref NOT IN (?)' : ''}`,
    keep.length ? [workshopId, to, from, keep] : [workshopId, to, from]);
  out.removed = del.affectedRows || 0;
  return out;
}
