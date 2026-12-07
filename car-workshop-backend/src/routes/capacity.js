/**
 * ═══════════════════════════════════════════════════════════════
 *  Workshop capacity planner — /api/capacity (lib/capacity.js)
 *
 *  Gap list (ADNOC WS2, "Appointments & Workshop Planning"): a clear cycle
 *  that defines the workshop's capacity from its labour and its bays —
 *  technicians × shift × efficiency (less leave), bays × opening hours —
 *  against bookings, booked technician windows and the approved labour
 *  still to do on open jobs (req 61 capacity-aware booking, req 63 bay
 *  scheduling and capacity planning).
 *
 *  GET    /                ?from=YYYY-MM-DD&days=14   the plan: per day labour and bay
 *                          capacity vs demand, utilisation, per skill, work in hand,
 *                          warnings, the next free booking times
 *  GET    /day             ?date=YYYY-MM-DD           one day: technicians (shift, booked,
 *                          free, leave), each bay's timeline, bookings, skills
 *  GET    /slots           ?from=&days=&duration_min=&service_type=&limit=
 *                          the next free booking times
 *  GET    /settings        opening hours per weekday, shift hours, efficiency %,
 *                          booking buffer %, warning threshold, booking lengths
 *  PUT    /settings        (capacity managers)
 *  GET    /leave           ?from=&to=                 technician leave
 *  POST   /leave           (capacity managers) { mechanic_id, start_date, end_date,
 *                          leave_type, hours_off?, note? }
 *  DELETE /leave/:id       (capacity managers) manual leave only
 *  PUT    /leave/hr-sync   (capacity managers) the HR system's feed (client meeting,
 *                          3 Nov 2026, point 13): { from, to, records: [...] } —
 *                          lib/technician-leave.js syncHrLeave
 *
 *  Reads: any staff (technicians are kept to their own app by lib/access.js).
 *  Writes: managers, and roles holding 'capacity.manage' once lib/roles.js
 *  lists it (Workshop Foreman, Supervisor by default).
 * ═══════════════════════════════════════════════════════════════
 */
import express from 'express';
import { query, execute } from '../lib/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { logAudit } from '../lib/audit.js';
import { JOB_TYPES } from '../lib/intake-rules.js';
import {
  capacityPlan, capacityDay, nextFreeSlots, getCapacitySettings, parseCapacitySettings, saveCapacitySettings,
  defaultCapacitySettings, addDays, canManageCapacity, WEEKDAYS, WEEKDAY_LABELS,
} from '../lib/capacity.js';
import { listLeave, parseLeave, addLeave, syncHrLeave, isDate, LEAVE_TYPES } from '../lib/technician-leave.js';
import { getOnlineBooking, parseOnlineBooking, saveOnlineBooking, defaultOnlineBooking } from '../lib/online-booking.js';

const router = express.Router();
router.use(authMiddleware);

const manage = (req, res, next) => (canManageCapacity(req.user) ? next() : res.status(403).json({
  success: false, code: 'ROLE_NOT_ALLOWED',
  message: "Your role can't change the workshop's capacity (opening hours, shifts, leave). Ask a manager.",
}));

const fail = (res, where, err) => {
  console.error(`[Capacity] ${where}:`, err?.message || err);
  return res.status(err?.status || 500).json({ success: false, message: err?.status ? err.message : 'Could not work out the capacity' });
};

/** Labels the page needs once: service types, leave types, weekdays. */
const meta = () => ({ job_types: JOB_TYPES, leave_types: LEAVE_TYPES, weekdays: WEEKDAYS, weekday_labels: WEEKDAY_LABELS });

// GET /api/capacity?from=&days=
router.get('/', async (req, res) => {
  try {
    const from = isDate(req.query.from) ? req.query.from : null;
    const plan = await capacityPlan({ workshopId: req.workshopId, from, days: req.query.days || 14, withContext: true });
    const slotLen = Math.min(Math.max(parseInt(req.query.duration_min, 10) || 60, 15), 600);
    const next = await nextFreeSlots({ workshopId: req.workshopId, plan, durationMin: slotLen, limit: 8, perDay: 3 });
    return res.json({ success: true, data: { ...plan, next_free_slots: next, can_manage: canManageCapacity(req.user), meta: meta() } });
  } catch (err) { return fail(res, 'plan', err); }
});

// GET /api/capacity/day?date=
router.get('/day', async (req, res) => {
  try {
    const date = isDate(req.query.date) ? req.query.date : null;
    const [today] = await query('SELECT CURDATE() AS d');
    const data = await capacityDay({ workshopId: req.workshopId, date: date || today.d });
    return res.json({ success: true, data: { ...data, can_manage: canManageCapacity(req.user) } });
  } catch (err) { return fail(res, 'day', err); }
});

// GET /api/capacity/slots?from=&days=&duration_min=&service_type=&limit=
router.get('/slots', async (req, res) => {
  try {
    const settings = await getCapacitySettings(req.workshopId);
    const type = JOB_TYPES[req.query.service_type] ? req.query.service_type : null;
    const durationMin = Math.min(Math.max(parseInt(req.query.duration_min, 10) || (type ? settings.durations[type] : 60), 15), 600);
    const slots = await nextFreeSlots({
      workshopId: req.workshopId, from: isDate(req.query.from) ? req.query.from : null,
      days: Math.min(Math.max(parseInt(req.query.days, 10) || 14, 1), 31), durationMin,
      limit: Math.min(Math.max(parseInt(req.query.limit, 10) || 8, 1), 30), perDay: 3,
    });
    return res.json({ success: true, data: { duration_min: durationMin, service_type: type, slots } });
  } catch (err) { return fail(res, 'slots', err); }
});

// GET /api/capacity/settings
router.get('/settings', async (req, res) => {
  try {
    const settings = await getCapacitySettings(req.workshopId);
    return res.json({ success: true, data: { settings, can_manage: canManageCapacity(req.user), meta: meta() } });
  } catch (err) { return fail(res, 'settings', err); }
});

// PUT /api/capacity/settings — body: the settings (any part of them)
router.put('/settings', manage, async (req, res) => {
  try {
    const before = await getCapacitySettings(req.workshopId);
    const body = req.body?.settings || req.body || {};
    // { reset: true } goes back to the defaults.
    const base = body.reset === true ? defaultCapacitySettings() : before;
    const parsed = parseCapacitySettings(body.reset === true ? {} : body, base);
    if (parsed.error) return res.status(400).json({ success: false, code: 'INVALID_SETTINGS', message: parsed.error });
    if (!WEEKDAYS.some(d => parsed.value.opening_hours[d])) {
      return res.status(400).json({ success: false, code: 'INVALID_SETTINGS', message: 'The workshop must be open at least one day a week.' });
    }
    await saveCapacitySettings(req.workshopId, parsed.value);
    logAudit(req.workshopId, req.user?.id, 'UPDATE', 'capacity_settings', req.workshopId, before, parsed.value).catch(() => {});
    return res.json({ success: true, message: 'Capacity settings saved', data: { settings: { ...parsed.value, configured: true } } });
  } catch (err) { return fail(res, 'save settings', err); }
});

// GET /api/capacity/online-booking — the website's services, prices and rules (lib/online-booking.js)
router.get('/online-booking', async (req, res) => {
  try {
    const settings = await getOnlineBooking(req.workshopId);
    return res.json({ success: true, data: { settings, can_manage: canManageCapacity(req.user), job_types: JOB_TYPES } });
  } catch (err) { return fail(res, 'online booking', err); }
});

// PUT /api/capacity/online-booking — (capacity managers) any part of the settings; { reset: true } = defaults
router.put('/online-booking', manage, async (req, res) => {
  try {
    const before = await getOnlineBooking(req.workshopId);
    const body = req.body?.settings || req.body || {};
    const base = body.reset === true ? defaultOnlineBooking((await getCapacitySettings(req.workshopId)).durations) : before;
    const parsed = parseOnlineBooking(body.reset === true ? {} : body, base);
    if (parsed.error) return res.status(400).json({ success: false, code: 'INVALID_SETTINGS', message: parsed.error });
    if (parsed.value.enabled && !parsed.value.services.some(x => x.active)) {
      return res.status(400).json({ success: false, code: 'INVALID_SETTINGS', message: 'Turn on at least one service before opening online booking.' });
    }
    await saveOnlineBooking(req.workshopId, parsed.value);
    logAudit(req.workshopId, req.user?.id, 'UPDATE', 'online_booking_settings', req.workshopId, before, parsed.value).catch(() => {});
    return res.json({ success: true, message: 'Online booking saved', data: { settings: { ...parsed.value, configured: true } } });
  } catch (err) { return fail(res, 'save online booking', err); }
});

// GET /api/capacity/leave?from=&to=  (default: today → 60 days on)
router.get('/leave', async (req, res) => {
  try {
    const [t] = await query('SELECT CURDATE() AS d');
    const from = isDate(req.query.from) ? req.query.from : t.d;
    const to = isDate(req.query.to) && req.query.to >= from ? req.query.to : addDays(from, 60);
    const rows = await listLeave({ workshopId: req.workshopId, from, to, mechanicId: Number(req.query.mechanic_id) || null });
    return res.json({ success: true, data: { from, to, leave: rows, can_manage: canManageCapacity(req.user), leave_types: LEAVE_TYPES } });
  } catch (err) { return fail(res, 'leave', err); }
});

// POST /api/capacity/leave
router.post('/leave', manage, async (req, res) => {
  try {
    const [m] = await query('SELECT id, full_name, is_active FROM mechanics WHERE id = ? AND workshop_id = ?', [Number(req.body?.mechanic_id) || 0, req.workshopId]);
    if (!m) return res.status(404).json({ success: false, message: 'Technician not found' });
    const parsed = parseLeave(req.body);
    if (parsed.error) return res.status(400).json({ success: false, code: 'INVALID_LEAVE', message: parsed.error });
    const l = parsed.value;
    const [clash] = await query(
      `SELECT id, start_date, end_date FROM technician_leave
        WHERE workshop_id = ? AND mechanic_id = ? AND start_date <= ? AND end_date >= ? AND hours_off IS NULL LIMIT 1`,
      [req.workshopId, m.id, l.end_date, l.start_date]);
    if (clash && l.hours_off == null) {
      return res.status(409).json({ success: false, code: 'LEAVE_OVERLAPS',
        message: `${m.full_name} is already on leave ${clash.start_date} – ${clash.end_date}. Change or remove that leave first.` });
    }
    const id = await addLeave({ workshopId: req.workshopId, mechanicId: m.id, leave: l, userId: req.user?.id || null });
    logAudit(req.workshopId, req.user?.id, 'CREATE', 'technician_leave', id, null, { mechanic_id: m.id, ...l }).catch(() => {});
    const [row] = await listLeave({ workshopId: req.workshopId, from: l.start_date, to: l.end_date, mechanicId: m.id }).then(r => r.filter(x => x.id === id));
    return res.status(201).json({ success: true, message: `Leave saved for ${m.full_name}`, data: row || { id } });
  } catch (err) {
    if (err?.code === 'ER_NO_SUCH_TABLE') return res.status(503).json({ success: false, message: 'Run migration 20261123_capacity.sql first.' });
    return fail(res, 'add leave', err);
  }
});

// DELETE /api/capacity/leave/:id — manual leave; HR leave changes in the HR system.
router.delete('/leave/:id', manage, async (req, res) => {
  try {
    const [row] = await query('SELECT id, mechanic_id, start_date, end_date, leave_type, source FROM technician_leave WHERE id = ? AND workshop_id = ?',
      [Number(req.params.id) || 0, req.workshopId]);
    if (!row) return res.status(404).json({ success: false, message: 'Leave not found' });
    if (row.source === 'hr') return res.status(409).json({ success: false, code: 'HR_LEAVE', message: 'This leave comes from the HR system — change it there.' });
    await execute('DELETE FROM technician_leave WHERE id = ? AND workshop_id = ?', [row.id, req.workshopId]);
    logAudit(req.workshopId, req.user?.id, 'DELETE', 'technician_leave', row.id, row, null).catch(() => {});
    return res.json({ success: true, message: 'Leave removed' });
  } catch (err) { return fail(res, 'delete leave', err); }
});

// PUT /api/capacity/leave/hr-sync — the HR system's feed (point 13)
router.put('/leave/hr-sync', manage, async (req, res) => {
  try {
    const { from, to, records } = req.body || {};
    if (!Array.isArray(records) || records.length > 5000) {
      return res.status(400).json({ success: false, message: 'records must be a list (at most 5000).' });
    }
    const result = await syncHrLeave({ workshopId: req.workshopId, from, to, records });
    logAudit(req.workshopId, req.user?.id, 'SYNC', 'technician_leave', null, null, { from, to, ...result, unmatched: result.unmatched.length }).catch(() => {});
    return res.json({ success: true, data: result });
  } catch (err) { return fail(res, 'hr sync', err); }
});

export default router;
