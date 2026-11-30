/**
 * capacity.js — the workshop's capacity, day by day: what the floor can do
 * (supply) against what is asked of it (demand). Read by the Capacity page
 * (routes/capacity.js) and by booking (routes/appointments.js: the free
 * times, and the check that refuses an overbooking), so both always agree.
 *
 * Gap list (ADNOC WS2, "Appointments & Workshop Planning"): "the system
 * doesn't have a clear cycle to define workshop capacity based on the
 * labours and bays". The cycle:
 *
 *   SUPPLY per day
 *     labour  = every active technician not on leave × their shift hours
 *               (the workshop's default shift, never longer than that day's
 *               opening hours; partial leave takes its hours off)
 *               × efficiency % (the productive share of a shift).
 *     bays    = every active bay × its capacity × that day's opening hours.
 *
 *   DEMAND per day
 *     booked     bookings not yet done (pending / confirmed / arrived /
 *                in progress): the length the booking stores. A booking
 *                whose job card already has approved labour is counted
 *                through that job instead (never twice).
 *     scheduled  technicians' booked windows on open jobs (Team Board,
 *                work_order_assignments.scheduled_start_at/_end_at),
 *                within that day's opening hours.
 *     carry-over the approved labour still to do on open jobs
 *                (work_order_items labour hours − time already booked on
 *                their job cards − what their windows already cover). It
 *                is flexible: it fills the free hours from today on, and
 *                what does not fit carries over to the next working day.
 *                A new booking can take that time — the work moves back.
 *
 *   committed = booked + scheduled  (what bookings must fit beside)
 *   load      = committed + carry-over placed that day
 *   utilisation = load ÷ labour capacity; green below the warning
 *   threshold, amber from it to 100 %, red over 100 %.
 *
 *   BOOKING RULES (routes/appointments.js, the free times shown)
 *     - the workshop must be open that day, and the booking start within
 *       its opening hours;
 *     - a slot needs a free bay place and a free technician at that time;
 *     - the day's committed hours + the booking may not pass the labour
 *       capacity (409 OVER_CAPACITY — a manager may override); past the
 *       bookable share (capacity − booking buffer %, kept for walk-ins and
 *       overruns) the booking is saved with a warning.
 *
 *   BY SKILL: a technician's skills (mechanics.skills, the service types of
 *   lib/intake-rules.js JOB_TYPES) put their hours in each of those types;
 *   bookings and jobs ask for their service type. A technician with no
 *   skills on file counts for the workshop total but no single type.
 *
 * Workshop settings (Capacity page → Settings, stored in `settings` under
 * 'capacity_planner'): opening hours per weekday (null = closed), default
 * shift hours, efficiency %, booking buffer %, the amber threshold, and the
 * default booking length per service type. Until a workshop saves them it
 * runs on the defaults: open every day from workshops.settings open_hour /
 * close_hour (08:00–18:00), 8 h shifts, 85 % efficiency, 10 % buffer.
 *
 * Leave: lib/technician-leave.js (the HR system feeds it later — point 13).
 */
import { query, execute } from './database.js';
import { JOB_TYPES, jobTypesOf } from './intake-rules.js';
import { jobKey, skillsOf } from './job-tasks.js';
import { listLeave, isDate } from './technician-leave.js';
import { technicianRoster } from './technician-availability.js';
import { CAPABILITIES, can, isManagerRole } from './roles.js';

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const WEEKDAY_LABELS = {
  mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday',
};
export const SETTINGS_KEY = 'capacity_planner';
/** Default booking length per service type, minutes. */
export const DEFAULT_DURATIONS = { service: 60, repair: 120, diagnostic: 60, bodywork: 240, accident: 480, other: 60 };

/** Work orders still in the workshop (ready for pickup = the work is done). */
const OPEN_WO = "status NOT IN ('ready_for_pickup','completed','cancelled')";
/** Job card statuses with work left on them (as lib/job-tasks.js). */
const WORKABLE_CARDS = ['open', 'parts_requested', 'parts_issued', 'in_progress', 'qc_failed'];
/** Bookings whose work is still to do. */
const LABOUR_BOOKING = ['pending', 'confirmed', 'arrived', 'in_progress'];

/**
 * May this user change the capacity settings and leave, and book over the
 * labour capacity? Managers, and roles holding 'capacity.manage' once
 * lib/roles.js lists it.
 */
export function canManageCapacity(user) {
  return CAPABILITIES['capacity.manage'] ? can(user, 'capacity.manage') : isManagerRole(user);
}

// ── booking categories ─────────────────────────────────────────────────
// work_orders.service_category is an ENUM; appointments.service_category is
// free text (older bookings say things like "Tyre replacement").
export const WO_CATEGORIES = ['oil_change', 'brake_repair', 'diagnostic', 'bodywork', 'tire_service', 'engine_repair',
  'transmission', 'electrical', 'general_maintenance', 'other'];
/** A booking's service as a work_orders.service_category (check-in carries it to the job card). */
export function woCategory(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 'general_maintenance';
  if (WO_CATEGORIES.includes(s)) return s;
  const rules = [
    [/oil|lube/, 'oil_change'], [/brake/, 'brake_repair'], [/diagnos|scan|check.?engine/, 'diagnostic'],
    [/body|paint|dent|scratch/, 'bodywork'], [/tyre|tire|wheel|alignment|balanc/, 'tire_service'],
    [/engine/, 'engine_repair'], [/transmission|gearbox|clutch/, 'transmission'],
    [/electr|battery|wiring|a\/?c\b|air.?con/, 'electrical'], [/service|maintenance/, 'general_maintenance'],
  ];
  for (const [re, cat] of rules) if (re.test(s)) return cat;
  return 'other';
}
const CATEGORY_TYPE = {
  oil_change: 'service', general_maintenance: 'service', diagnostic: 'diagnostic', bodywork: 'bodywork',
  brake_repair: 'repair', tire_service: 'repair', engine_repair: 'repair', transmission: 'repair', electrical: 'repair',
  other: 'other',
};
/** A booking's / job's service as a service type (JOB_TYPES key — the technicians' skills). */
export function serviceTypeFor(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (JOB_TYPES[s]) return s;
  if (/accident|collision|crash/.test(s)) return 'accident';
  return CATEGORY_TYPE[woCategory(s)] || 'other';
}

// ── time helpers (dates are 'YYYY-MM-DD', times 'HH:MM'; minutes are absolute) ─
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMin = hm => { const [h, m] = String(hm).split(':').map(Number); return (h || 0) * 60 + (m || 0); };
export const fmtHm = min => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.round(min % 60)).padStart(2, '0')}`;
const dayNo = date => Date.parse(`${date}T00:00:00Z`) / 864e5;
export const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const weekdayOf = date => WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
const absMin = (date, hm) => dayNo(date) * 1440 + toMin(hm);
const absOf = dt => { const [d, t = '00:00'] = String(dt).split(/[ T]/); return absMin(d, t.slice(0, 5)); };
const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
/** "Thu 26 Nov" */
export const dayLabel = date => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const r1 = n => Math.round((Number(n) || 0) * 10) / 10;
const pctOf = (a, b) => (b > 0 ? Math.round((a / b) * 100) : (a > 0 ? null : 0));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Union of [start, end] intervals → total minutes. */
function unionMinutes(intervals) {
  const xs = intervals.filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
  let total = 0, cur = null;
  for (const [a, b] of xs) {
    if (!cur || a > cur[1]) { if (cur) total += cur[1] - cur[0]; cur = [a, b]; } else cur[1] = Math.max(cur[1], b);
  }
  return total + (cur ? cur[1] - cur[0] : 0);
}

// ── settings ───────────────────────────────────────────────────────────
const parseJson = v => { if (typeof v !== 'string') return v || {}; try { return JSON.parse(v) || {}; } catch { return {}; } };

/** The defaults: open every day as the booking slots always assumed (workshops.settings open_hour / close_hour). */
export function defaultCapacitySettings(ws = {}) {
  const o = Math.min(Math.max(Number(ws.open_hour) || 8, 0), 23);
  const c = Math.min(Math.max(Number(ws.close_hour) || 18, o + 1), 24);
  const open = fmtHm(Math.round(o * 60)), close = c >= 24 ? '23:59' : fmtHm(Math.round(c * 60));
  return {
    configured: false,
    opening_hours: Object.fromEntries(WEEKDAYS.map(d => [d, { open, close }])),
    shift_hours: 8,
    efficiency_pct: 85,
    booking_buffer_pct: 10,
    warn_pct: 85,
    durations: { ...DEFAULT_DURATIONS },
  };
}

/**
 * Settings from a request (or storage) over `base`. { value } or { error }.
 * opening_hours: { mon: { open: 'HH:MM', close: 'HH:MM' } | null (closed), … }
 */
export function parseCapacitySettings(input = {}, base = defaultCapacitySettings()) {
  const out = { ...base, opening_hours: { ...base.opening_hours }, durations: { ...base.durations } };
  delete out.configured;
  const src = input && typeof input === 'object' ? input : {};
  if (src.opening_hours !== undefined) {
    if (!src.opening_hours || typeof src.opening_hours !== 'object') return { error: 'opening_hours must give each weekday its hours, or null when closed.' };
    for (const d of WEEKDAYS) {
      if (!(d in src.opening_hours)) continue;
      const v = src.opening_hours[d];
      if (v === null || v === false || v?.closed === true) { out.opening_hours[d] = null; continue; }
      const o = String(v?.open || '').slice(0, 5), c = String(v?.close || '').slice(0, 5);
      if (!HM_RE.test(o) || !HM_RE.test(c)) return { error: `${WEEKDAY_LABELS[d]}: give the opening and closing time as HH:MM.` };
      if (toMin(c) - toMin(o) < 60) return { error: `${WEEKDAY_LABELS[d]}: the workshop must be open at least an hour (closing after opening).` };
      out.opening_hours[d] = { open: o, close: c };
    }
  }
  const num = (key, min, max, label, step = 1) => {
    if (src[key] === undefined || src[key] === null || src[key] === '') return null;
    const n = Number(src[key]);
    if (!Number.isFinite(n) || n < min || n > max) return `${label} must be between ${min} and ${max}.`;
    out[key] = Math.round(n / step) * step;
    return null;
  };
  const err = num('shift_hours', 1, 16, 'Shift hours', 0.25)
    || num('efficiency_pct', 30, 100, 'Efficiency %')
    || num('booking_buffer_pct', 0, 50, 'Booking buffer %')
    || num('warn_pct', 50, 100, 'Warning threshold %');
  if (err) return { error: err };
  if (src.durations !== undefined) {
    if (!src.durations || typeof src.durations !== 'object') return { error: 'durations must give minutes per service type.' };
    for (const k of Object.keys(JOB_TYPES)) {
      if (src.durations[k] === undefined || src.durations[k] === null || src.durations[k] === '') continue;
      const n = Number(src.durations[k]);
      if (!Number.isFinite(n) || n < 15 || n > 600) return { error: `${JOB_TYPES[k]}: the booking length must be 15 to 600 minutes.` };
      out.durations[k] = Math.round(n / 5) * 5;
    }
  }
  return { value: out };
}

/** The workshop's capacity settings (the defaults until saved); `configured` says which. */
export async function getCapacitySettings(workshopId) {
  const [[w], rows] = await Promise.all([
    query('SELECT settings FROM workshops WHERE id = ?', [workshopId]),
    query('SELECT `value` FROM settings WHERE workshop_id = ? AND `key` = ?', [workshopId, SETTINGS_KEY]),
  ]);
  const base = defaultCapacitySettings(parseJson(w?.settings));
  if (!rows.length) return base;
  const parsed = parseCapacitySettings(parseJson(rows[0].value), base);
  return parsed.error ? base : { ...parsed.value, configured: true };
}

export async function saveCapacitySettings(workshopId, value) {
  const { configured, ...clean } = value; // eslint-disable-line no-unused-vars
  const json = JSON.stringify(clean);
  await execute(
    'INSERT INTO settings (workshop_id, `key`, `value`, `type`) VALUES (?, ?, ?, \'json\') ON DUPLICATE KEY UPDATE `value` = ?, `type` = \'json\'',
    [workshopId, SETTINGS_KEY, json, json]);
}

// ── inputs ─────────────────────────────────────────────────────────────
async function loadInputs({ workshopId, start, end, excludeAppointmentId }) {
  const endNext = addDays(end, 1);
  const [settings, techs, leave, bays, bookings, windows, jobs, [unsized]] = await Promise.all([
    getCapacitySettings(workshopId),
    query(
      `SELECT m.id, m.full_name, m.specialty, m.skills, m.team_leader_id, u.full_name AS team_leader_name
         FROM mechanics m LEFT JOIN users u ON u.id = m.team_leader_id
        WHERE m.workshop_id = ? AND m.is_active = 1 ORDER BY m.full_name LIMIT 2000`, [workshopId]),
    listLeave({ workshopId, from: start, to: end }),
    query(
      `SELECT id, name, bay_number, bay_type, COALESCE(NULLIF(capacity, 0), 1) AS capacity
         FROM service_bays WHERE workshop_id = ? AND is_active = 1 ORDER BY bay_number, name`, [workshopId]),
    query(
      `SELECT a.id, a.appointment_date, a.appointment_time, a.slot_duration_min, a.service_category, a.status,
              a.service_bay_id, a.work_order_id, COALESCE(c.full_name, a.customer_name) AS customer_name,
              v.plate_number, v.make, v.model
         FROM appointments a
         LEFT JOIN customers c ON c.id = a.customer_id
         LEFT JOIN vehicles v ON v.id = a.vehicle_id
        WHERE a.workshop_id = ? AND a.appointment_date BETWEEN ? AND ? AND a.status NOT IN ('cancelled','no_show')
          ${excludeAppointmentId ? 'AND a.id <> ?' : ''}
        ORDER BY a.appointment_date, a.appointment_time, a.id`,
      excludeAppointmentId ? [workshopId, start, end, excludeAppointmentId] : [workshopId, start, end]),
    query(
      `SELECT wa.id, wa.work_order_id, wa.mechanic_id, m.full_name AS mechanic_name,
              wa.scheduled_start_at AS start_at,
              COALESCE(wa.scheduled_end_at, wa.scheduled_start_at + INTERVAL 1 HOUR) AS end_at,
              wo.work_order_number, wo.service_bay_id, wo.customer_name, v.plate_number
         FROM work_order_assignments wa
         JOIN work_orders wo ON wo.id = wa.work_order_id
         LEFT JOIN mechanics m ON m.id = wa.mechanic_id
         LEFT JOIN vehicles v ON v.id = wo.vehicle_id
        WHERE wa.is_current = 1 AND wo.workshop_id = ? AND wo.${OPEN_WO}
          AND wa.scheduled_start_at IS NOT NULL AND wa.scheduled_start_at < ?
          AND COALESCE(wa.scheduled_end_at, wa.scheduled_start_at + INTERVAL 1 HOUR) > ?
        ORDER BY wa.scheduled_start_at`, [workshopId, endNext, start]),
    query(
      `SELECT wo.id, wo.work_order_number, wo.status, wo.service_bay_id, wo.service_category, wo.job_types,
              wo.customer_name, v.plate_number, lab.h AS labour_h,
              (SELECT COALESCE(SUM(TIMESTAMPDIFF(MINUTE, l.clock_in, COALESCE(l.clock_out, NOW()))), 0)
                 FROM technician_time_logs l JOIN job_cards jc ON jc.id = l.job_card_id
                WHERE jc.work_order_id = wo.id) AS logged_min,
              (SELECT COUNT(*) FROM job_cards jc WHERE jc.work_order_id = wo.id AND jc.status <> 'cancelled') AS cards,
              (SELECT COUNT(*) FROM job_cards jc WHERE jc.work_order_id = wo.id AND jc.status IN (?)) AS workable_cards
         FROM work_orders wo
         JOIN (SELECT i.work_order_id, SUM(i.quantity) AS h
                 FROM work_order_items i JOIN work_orders w2 ON w2.id = i.work_order_id
                WHERE w2.workshop_id = ? AND w2.${OPEN_WO} AND i.item_type = 'labour'
                GROUP BY i.work_order_id) lab ON lab.work_order_id = wo.id
         LEFT JOIN vehicles v ON v.id = wo.vehicle_id
        WHERE wo.workshop_id = ? AND wo.${OPEN_WO} AND lab.h > 0`, [WORKABLE_CARDS, workshopId, workshopId]),
    // Jobs past reception with no approved labour yet: not in the figures, said so.
    query(
      `SELECT COUNT(*) AS n FROM work_orders wo
        WHERE wo.workshop_id = ? AND wo.status NOT IN ('pending','ready_for_pickup','completed','cancelled')
          AND NOT EXISTS (SELECT 1 FROM work_order_items i WHERE i.work_order_id = wo.id AND i.item_type = 'labour' AND i.quantity > 0)`,
      [workshopId]),
  ]);

  // Each sized job's labour by service type: its lines' job → that job's task type,
  // else the work order's first job type, else its category.
  const jobIds = jobs.map(j => j.id);
  const [lines, tasks] = jobIds.length ? await Promise.all([
    query(
      `SELECT i.work_order_id, COALESCE(NULLIF(TRIM(el.job_name), ''), i.name) AS job, SUM(i.quantity) AS h
         FROM work_order_items i LEFT JOIN estimate_lines el ON el.id = i.estimate_line_id
        WHERE i.work_order_id IN (?) AND i.item_type = 'labour' GROUP BY i.work_order_id, job`, [jobIds]),
    query(
      `SELECT work_order_id, job_key, service_type FROM job_card_tasks
        WHERE workshop_id = ? AND work_order_id IN (?) AND status <> 'cancelled'`, [workshopId, jobIds]),
  ]) : [[], []];
  const taskType = new Map(tasks.filter(t => JOB_TYPES[t.service_type]).map(t => [`${t.work_order_id}|${t.job_key}`, t.service_type]));
  const shares = new Map();
  for (const j of jobs) {
    // The planner plans by the built-in types; a workshop's own job type (Settings) falls back to the category's.
    const fallback = jobTypesOf(j).find(k => JOB_TYPES[k]) || serviceTypeFor(j.service_category);
    const mine = lines.filter(l => l.work_order_id === j.id);
    const by = {};
    let total = 0;
    for (const l of mine) {
      const type = taskType.get(`${j.id}|${jobKey(l.job)}`) || fallback;
      by[type] = (by[type] || 0) + Number(l.h || 0);
      total += Number(l.h || 0);
    }
    if (!total) { by[fallback] = 1; total = 1; }
    for (const k of Object.keys(by)) by[k] /= total;
    j.shares = by;
    j.main_type = Object.entries(by).sort((a, b) => b[1] - a[1])[0][0];
    shares.set(j.id, by);
  }

  return { settings, techs, leave, bays, bookings, windows, jobs, unsized: Number(unsized?.n) || 0 };
}

// ── the model ──────────────────────────────────────────────────────────
/**
 * The plan for `days` days from `from` (default today). Carry-over is placed
 * from today, so the days before `from` are worked out too.
 *
 * { from, to, today, now, settings, days: [day…], totals, work_in_hand,
 *   by_skill, technicians, bays, warnings }   — plus, with { withContext },
 * `_ctx`: Map date → the inputs of that day (for slots and the day detail).
 */
export async function capacityPlan({ workshopId, from = null, days = 14, excludeAppointmentId = null, withContext = false }) {
  const [clock] = await query("SELECT CURDATE() AS today, DATE_FORMAT(NOW(), '%H:%i') AS now_hm");
  const today = clock.today;
  const nowAbs = absMin(today, clock.now_hm);
  const first = isDate(from) ? from : today;
  const n = Math.min(Math.max(parseInt(days, 10) || 14, 1), 62);
  const to = addDays(first, n - 1);
  // Carry-over starts today; a plan far in the past or future skips it.
  const start = first < today ? first : (dayNo(first) - dayNo(today) > 120 ? first : today);
  const inp = await loadInputs({ workshopId, start, end: to, excludeAppointmentId });
  const S = inp.settings;
  const eff = S.efficiency_pct / 100;
  const types = Object.keys(JOB_TYPES);

  const techSkills = new Map(inp.techs.map(t => [t.id, skillsOf(t)]));
  const techName = new Map(inp.techs.map(t => [t.id, t.full_name]));
  const leaveBy = new Map();
  for (const l of inp.leave) { if (!leaveBy.has(l.mechanic_id)) leaveBy.set(l.mechanic_id, []); leaveBy.get(l.mechanic_id).push(l); }
  const leaveOn = (id, date) => {
    const rows = (leaveBy.get(id) || []).filter(l => l.start_date <= date && l.end_date >= date);
    return rows.find(l => l.hours_off == null) || rows[0] || null;
  };
  const sized = new Map(inp.jobs.map(j => [j.id, j]));
  const bookingsBy = new Map();
  for (const b of inp.bookings) {
    const dur = Number(b.slot_duration_min) || S.durations[serviceTypeFor(b.service_category)] || 60;
    const s0 = absMin(b.appointment_date, String(b.appointment_time).slice(0, 5));
    Object.assign(b, {
      duration_min: dur, start: s0, end: s0 + dur, service_type: serviceTypeFor(b.service_category),
      // Counted through its job when that job has approved labour.
      labour: LABOUR_BOOKING.includes(b.status) && !sized.has(b.work_order_id),
    });
    if (!bookingsBy.has(b.appointment_date)) bookingsBy.set(b.appointment_date, []);
    bookingsBy.get(b.appointment_date).push(b);
  }
  for (const w of inp.windows) { w.start = absOf(w.start_at); w.end = Math.max(absOf(w.end_at), w.start + 15); }

  const out = [];
  const ctx = new Map();
  for (let d = start; d <= to; d = addDays(d, 1)) {
    const wd = weekdayOf(d);
    const oh = S.opening_hours[wd] || null;
    const base = dayNo(d) * 1440;
    const openAbs = oh ? base + toMin(oh.open) : base, closeAbs = oh ? base + toMin(oh.close) : base + 1440;
    const spanH = oh ? (closeAbs - openAbs) / 60 : 0;
    const shiftH = Math.min(S.shift_hours, spanH);

    // Supply
    const supplyBy = Object.fromEntries(types.map(k => [k, 0]));
    let capacity = 0, unskilled = 0, onDuty = 0;
    const onLeave = [];
    const techDays = inp.techs.map(t => {
      const lv = oh ? leaveOn(t.id, d) : null;
      const off = lv ? (lv.hours_off == null ? shiftH : Math.min(shiftH, lv.hours_off)) : 0;
      const hours = oh ? Math.max(0, shiftH - off) : 0;
      const productive = hours * eff;
      capacity += productive;
      if (hours > 0) onDuty++;
      if (lv) onLeave.push({ id: t.id, full_name: t.full_name, type: lv.leave_type, label: lv.label, hours_off: lv.hours_off, source: lv.source });
      const sk = techSkills.get(t.id);
      if (sk && sk.length) { for (const k of sk) if (k in supplyBy) supplyBy[k] += productive; } else unskilled += productive;
      return { tech: t, leave: lv, hours, productive, shiftStart: openAbs, shiftEnd: openAbs + hours * 60 };
    });

    // Demand: bookings
    const dayBookings = bookingsBy.get(d) || [];
    const demandBy = Object.fromEntries(types.map(k => [k, 0]));
    let booked = 0;
    for (const b of dayBookings) if (b.labour) { booked += b.duration_min / 60; demandBy[b.service_type] += b.duration_min / 60; }

    // Demand: booked technician windows, within the day's opening hours
    const dayWindows = [];
    let scheduled = 0;
    for (const w of inp.windows) {
      const mins = overlap(w.start, w.end, openAbs, closeAbs);
      if (mins <= 0) continue;
      const job = sized.get(w.work_order_id);
      const type = job?.main_type || 'other';
      dayWindows.push({ ...w, minutes: mins, s: Math.max(w.start, openAbs), e: Math.min(w.end, closeAbs), type });
      scheduled += mins / 60;
      demandBy[type] += mins / 60;
    }

    // Bays: capacity × opening hours; used by bookings and the jobs' windows (one car per job)
    const bayCap = inp.bays.reduce((s, b) => s + Number(b.capacity) * spanH, 0);
    let bayUsedMin = 0;
    for (const b of dayBookings) bayUsedMin += overlap(b.start, b.end, openAbs, closeAbs);
    const byJob = new Map();
    for (const w of dayWindows) { if (!byJob.has(w.work_order_id)) byJob.set(w.work_order_id, []); byJob.get(w.work_order_id).push([w.s, w.e]); }
    for (const iv of byJob.values()) bayUsedMin += unionMinutes(iv);

    const day = {
      date: d, weekday: wd, label: dayLabel(d), is_today: d === today, is_past: d < today,
      closed: !oh, open: oh?.open || null, close: oh?.close || null, opening_h: r1(spanH),
      technicians: inp.techs.length, on_duty: onDuty, on_leave: onLeave, shift_h: r1(shiftH),
      capacity_h: capacity, bookable_h: capacity * (1 - S.booking_buffer_pct / 100),
      booked_h: booked, bookings_n: dayBookings.filter(b => b.labour).length, scheduled_h: scheduled,
      committed_h: booked + scheduled, carry_over_h: 0,
      bays: { count: inp.bays.length, capacity_h: bayCap, used_h: bayUsedMin / 60 },
      supply_by: supplyBy, demand_by: demandBy, unskilled_h: unskilled,
    };
    out.push(day);
    ctx.set(d, { day, oh, openAbs, closeAbs, techDays, bookings: dayBookings, windows: dayWindows, bays: inp.bays });
  }

  // Work in hand: approved labour still to do, less what the windows from today cover.
  const todayAbs = dayNo(today) * 1440;
  let remainingTotal = 0, windowsAhead = 0;
  const backlogBy = Object.fromEntries(types.map(k => [k, 0]));
  const jobsOut = [];
  for (const j of inp.jobs) {
    const workable = Number(j.cards) === 0 || Number(j.workable_cards) > 0;
    const remaining = workable ? Math.max(0, Number(j.labour_h) - Number(j.logged_min) / 60) : 0;
    let ahead = 0;
    for (const c of ctx.values()) {
      if (c.day.date < today) continue;
      for (const w of c.windows) if (w.work_order_id === j.id && w.e > todayAbs) ahead += w.minutes / 60;
    }
    const backlog = Math.max(0, remaining - ahead);
    remainingTotal += remaining; windowsAhead += Math.min(ahead, remaining);
    for (const [k, share] of Object.entries(j.shares)) backlogBy[k] += backlog * share;
    if (remaining > 0) {
      jobsOut.push({
        id: j.id, work_order_number: j.work_order_number, status: j.status, plate_number: j.plate_number || null,
        customer_name: j.customer_name || null, service_type: j.main_type, labour_h: r1(j.labour_h),
        done_h: r1(Number(j.logged_min) / 60), remaining_h: r1(remaining), scheduled_h: r1(Math.min(ahead, remaining)), backlog_h: r1(backlog),
      });
    }
  }
  const backlogTotal = Object.values(backlogBy).reduce((s, v) => s + v, 0);

  // Carry-over: fill the free hours from today, the rest moves to the next working day.
  let carry = backlogTotal;
  for (const day of out) {
    if (day.is_past || day.closed || carry <= 0) continue;
    const room = Math.max(0, day.capacity_h - day.committed_h);
    const placed = Math.min(room, carry);
    day.carry_over_h = placed;
    carry -= placed;
    if (backlogTotal > 0) for (const k of types) day.demand_by[k] += placed * (backlogBy[k] / backlogTotal);
  }
  const carriedBeyond = carry;

  // Finish each day
  const warnPct = S.warn_pct;
  for (const day of out) {
    day.load_h = day.committed_h + day.carry_over_h;
    day.free_h = Math.max(0, day.capacity_h - day.load_h);
    day.hard_free_h = Math.max(0, day.capacity_h - day.committed_h);
    day.bookable_free_h = Math.max(0, day.bookable_h - day.committed_h);
    day.utilisation_pct = pctOf(day.load_h, day.capacity_h);
    day.committed_pct = pctOf(day.committed_h, day.capacity_h);
    day.status = statusOf({ closed: day.closed, capacity: day.capacity_h, load: day.load_h, warnPct });
    day.bays.utilisation_pct = pctOf(day.bays.used_h, day.bays.capacity_h);
    day.bays.status = statusOf({ closed: day.closed, capacity: day.bays.capacity_h, load: day.bays.used_h, warnPct });
  }

  // The window asked for
  const shown = out.filter(d => d.date >= first);
  const ahead = shown.filter(d => !d.is_past);

  // By skill, over the days ahead
  const bySkill = types.map(k => {
    const supply = ahead.reduce((s, d) => s + d.supply_by[k], 0);
    const demand = ahead.reduce((s, d) => s + d.demand_by[k], 0);
    const bookedK = ahead.reduce((s, d) => s + (ctx.get(d.date)?.bookings || []).filter(b => b.labour && b.service_type === k)
      .reduce((x, b) => x + b.duration_min / 60, 0), 0);
    return {
      type: k, label: JOB_TYPES[k],
      technicians: inp.techs.filter(t => (techSkills.get(t.id) || []).includes(k)).length,
      supply_h: r1(supply), booked_h: r1(bookedK), work_h: r1(Math.max(0, demand - bookedK)), demand_h: r1(demand),
      utilisation_pct: pctOf(demand, supply),
      status: statusOf({ closed: false, capacity: supply, load: demand, warnPct }),
    };
  });
  const skillsRecorded = inp.techs.filter(t => (techSkills.get(t.id) || []).length).length;

  const totals = {
    capacity_h: r1(ahead.reduce((s, d) => s + d.capacity_h, 0)),
    committed_h: r1(ahead.reduce((s, d) => s + d.committed_h, 0)),
    load_h: r1(ahead.reduce((s, d) => s + d.load_h, 0)),
    free_h: r1(ahead.reduce((s, d) => s + d.free_h, 0)),
    bookable_free_h: r1(ahead.reduce((s, d) => s + d.bookable_free_h, 0)),
    bay_capacity_h: r1(ahead.reduce((s, d) => s + d.bays.capacity_h, 0)),
    bay_used_h: r1(ahead.reduce((s, d) => s + d.bays.used_h, 0)),
    over_days: ahead.filter(d => d.status === 'over').length,
    busy_days: ahead.filter(d => d.status === 'busy').length,
    open_days: ahead.filter(d => !d.closed).length,
  };
  totals.utilisation_pct = pctOf(totals.load_h, totals.capacity_h);
  totals.bay_utilisation_pct = pctOf(totals.bay_used_h, totals.bay_capacity_h);

  const work = {
    jobs_n: jobsOut.length, remaining_h: r1(remainingTotal), scheduled_h: r1(windowsAhead), backlog_h: r1(backlogTotal),
    carried_beyond_h: r1(carriedBeyond), unsized_n: inp.unsized,
    jobs: jobsOut.sort((a, b) => b.remaining_h - a.remaining_h).slice(0, 40),
  };

  const plan = {
    from: first, to, today, now: clock.now_hm, settings: S,
    days: shown.map(publicDay),
    totals, work_in_hand: work, by_skill: bySkill,
    technicians: { total: inp.techs.length, skills_recorded: skillsRecorded, on_leave_today: ctx.get(today)?.day.on_leave.length || 0 },
    bays: { total: inp.bays.length, places: inp.bays.reduce((s, b) => s + Number(b.capacity), 0) },
    warnings: buildWarnings({ ahead, bySkill, skillsRecorded, techs: inp.techs, bays: inp.bays, work, to, ctx, techName }),
  };
  if (withContext) Object.defineProperty(plan, '_ctx', { value: { days: ctx, inputs: inp, nowAbs, today }, enumerable: false });
  return plan;
}

function statusOf({ closed, capacity, load, warnPct }) {
  if (closed) return 'closed';
  if (capacity <= 0) return load > 0 ? 'over' : 'none';
  const p = (load / capacity) * 100;
  return p > 100.5 ? 'over' : p >= warnPct ? 'busy' : 'ok';
}

/** A day as the API sends it: hours to one decimal. */
function publicDay(d) {
  const by = {};
  for (const k of Object.keys(d.supply_by)) by[k] = { supply_h: r1(d.supply_by[k]), demand_h: r1(d.demand_by[k]) };
  return {
    date: d.date, weekday: d.weekday, label: d.label, is_today: d.is_today, is_past: d.is_past,
    closed: d.closed, open: d.open, close: d.close, opening_h: d.opening_h,
    technicians: d.technicians, on_duty: d.on_duty, on_leave: d.on_leave, shift_h: d.shift_h,
    capacity_h: r1(d.capacity_h), bookable_h: r1(d.bookable_h),
    booked_h: r1(d.booked_h), bookings_n: d.bookings_n, scheduled_h: r1(d.scheduled_h), carry_over_h: r1(d.carry_over_h),
    committed_h: r1(d.committed_h), load_h: r1(d.load_h), free_h: r1(d.free_h), hard_free_h: r1(d.hard_free_h),
    bookable_free_h: r1(d.bookable_free_h), utilisation_pct: d.utilisation_pct, committed_pct: d.committed_pct, status: d.status,
    bays: { count: d.bays.count, capacity_h: r1(d.bays.capacity_h), used_h: r1(d.bays.used_h), utilisation_pct: d.bays.utilisation_pct, status: d.bays.status },
    by_skill: by, unskilled_h: r1(d.unskilled_h),
  };
}

/**
 * What needs attention, most serious first. Each:
 * { level: 'red'|'amber'|'info', code, date?, params, message }
 * (`message` in English; the page translates by code with `params`).
 */
function buildWarnings({ ahead, bySkill, skillsRecorded, techs, bays, work, to, ctx, techName }) {
  const w = [];
  if (!techs.length) w.push({ level: 'red', code: 'NO_TECHNICIANS', params: {}, message: 'No active technicians — the workshop has no labour capacity.' });
  for (const d of ahead) {
    const c = ctx.get(d.date);
    const leaveN = d.on_leave.length;
    const leaveTxt = leaveN ? ` — ${plural(leaveN, 'technician')} on leave` : '';
    if (d.closed) {
      const n = (c?.bookings || []).filter(b => b.labour).length;
      if (n) w.push({ level: 'red', code: 'CLOSED_BOOKED', date: d.date, params: { day: d.label, n }, message: `${d.label}: the workshop is closed but has ${plural(n, 'booking')}.` });
      continue;
    }
    if (d.status === 'over') {
      const p = d.utilisation_pct;
      w.push({ level: 'red', code: 'DAY_OVER', date: d.date, params: { day: d.label, pct: p, on_leave: leaveN, over_h: r1(d.load_h - d.capacity_h) },
        message: p == null ? `${d.label} has work booked but no technician on duty${leaveTxt}.`
          : `${d.label} is ${p}% booked${leaveTxt} (${r1(d.load_h - d.capacity_h)} h over).` });
    } else if (d.status === 'busy') {
      w.push({ level: 'amber', code: 'DAY_BUSY', date: d.date, params: { day: d.label, pct: d.utilisation_pct, free: r1(d.free_h), on_leave: leaveN },
        message: `${d.label} is ${d.utilisation_pct}% booked — ${r1(d.free_h)} h free${leaveTxt}.` });
    }
    if (d.bays.status === 'over') {
      w.push({ level: 'red', code: 'BAYS_OVER', date: d.date, params: { day: d.label, pct: d.bays.utilisation_pct },
        message: `${d.label}: bays are ${d.bays.utilisation_pct}% used — more cars than bay hours.` });
    }
    // A service type short of qualified technicians that day
    if (skillsRecorded) {
      for (const k of Object.keys(d.supply_by)) {
        const need = d.demand_by[k], have = d.supply_by[k];
        if (need >= 2 && need > have * 1.005) {
          w.push({ level: 'amber', code: 'DAY_SKILL_SHORT', date: d.date,
            params: { day: d.label, skill: JOB_TYPES[k], demand: r1(need), supply: r1(have) },
            message: `${d.label}: ${JOB_TYPES[k]} needs ${r1(need)} h, qualified technicians have ${r1(have)} h.` });
        }
      }
    }
    // Booked on a job while on leave
    for (const win of c?.windows || []) {
      const td = c.techDays.find(x => x.tech.id === win.mechanic_id);
      if (td?.leave && td.leave.hours_off == null) {
        w.push({ level: 'amber', code: 'LEAVE_CONFLICT', date: d.date,
          params: { day: d.label, name: techName.get(win.mechanic_id) || win.mechanic_name, job: win.work_order_number },
          message: `${techName.get(win.mechanic_id) || win.mechanic_name} is on leave on ${d.label} but booked on ${win.work_order_number}.` });
      }
    }
  }
  if (work.carried_beyond_h > 0.05) {
    w.push({ level: 'red', code: 'CARRY_BEYOND', params: { h: work.carried_beyond_h, day: dayLabel(to) },
      message: `${work.carried_beyond_h} h of work in hand does not fit before ${dayLabel(to)}.` });
  }
  if (techs.length && !skillsRecorded) {
    w.push({ level: 'info', code: 'SKILLS_NOT_RECORDED', params: { n: techs.length },
      message: 'No technician has skills on file — capacity by service type cannot be shown (Technicians page → skills).' });
  } else if (techs.length) {
    for (const s of bySkill) {
      if (s.demand_h <= 0) continue;
      if (s.supply_h <= 0) {
        w.push({ level: 'red', code: 'SKILL_NONE', params: { skill: s.label, demand: s.demand_h },
          message: `${s.label}: ${s.demand_h} h needed and no technician with this skill on duty.` });
      } else if (s.status === 'over') {
        w.push({ level: 'red', code: 'SKILL_SHORT', params: { skill: s.label, demand: s.demand_h, supply: s.supply_h },
          message: `${s.label}: ${s.demand_h} h needed, ${s.supply_h} h of qualified technicians.` });
      } else if (s.status === 'busy') {
        w.push({ level: 'amber', code: 'SKILL_TIGHT', params: { skill: s.label, pct: s.utilisation_pct },
          message: `${s.label}: qualified technicians are ${s.utilisation_pct}% booked.` });
      }
    }
    const missing = techs.length - skillsRecorded;
    if (missing) w.push({ level: 'info', code: 'SOME_SKILLS_MISSING', params: { n: missing },
      message: `${plural(missing, 'technician')} with no skills on file count for the total, not for a service type.` });
  }
  if (!bays.length) w.push({ level: 'info', code: 'NO_BAYS', params: {}, message: 'No active service bays — bay capacity is not measured.' });
  if (work.unsized_n) {
    w.push({ level: 'info', code: 'UNSIZED', params: { n: work.unsized_n },
      message: `${plural(work.unsized_n, 'job')} in the workshop ${work.unsized_n === 1 ? 'has' : 'have'} no approved labour yet — not in the figures.` });
  }
  const rank = { red: 0, amber: 1, info: 2 };
  return w.sort((a, b) => rank[a.level] - rank[b.level] || String(a.date || '9').localeCompare(String(b.date || '9')));
}

// ── slots ──────────────────────────────────────────────────────────────
/**
 * The floor between abs minutes s and e on a day: bay places (bookings and
 * jobs' windows — one car per job; with no bay they still take a place on
 * the floor) and technicians (on duty, less those booked or on a window).
 */
function floorAt(c, s, e, bayId = null) {
  const bays = c.bays.filter(b => !bayId || String(b.id) === String(bayId));
  const overB = c.bookings.filter(b => b.start < e && b.end > s);
  const overW = c.windows.filter(w => w.s < e && w.e > s);
  const jobsOn = new Map();
  for (const w of overW) if (!jobsOn.has(w.work_order_id)) jobsOn.set(w.work_order_id, w.service_bay_id || null);
  const jobBays = [...jobsOn.values()];
  const relevant = bayId
    ? overB.filter(b => String(b.service_bay_id) === String(bayId)).length + jobBays.filter(x => String(x) === String(bayId)).length
    : overB.length + jobBays.length;
  const totalCapacity = bays.reduce((sum, b) => sum + Number(b.capacity), 0);
  const baySlots = bays.map(b => {
    const n = overB.filter(x => x.service_bay_id === b.id).length + jobBays.filter(x => x === b.id).length;
    return { bay_id: b.id, bay_name: b.name, capacity: Number(b.capacity), booked: n, available: Math.max(0, Number(b.capacity) - n) };
  });
  const totalAvailable = Math.max(0, Math.min(baySlots.reduce((sum, b) => sum + b.available, 0), totalCapacity - relevant));
  const onDuty = c.techDays.filter(t => t.hours > 0).length;
  const techBusy = overB.filter(b => b.labour).length + new Set(overW.map(w => w.mechanic_id)).size;
  return {
    baySlots, totalCapacity, booked: relevant, totalAvailable,
    techFree: c.techDays.length ? Math.max(0, onDuty - techBusy) : null,
  };
}

/**
 * The booking times of one day (GET /appointments/available-slots, the
 * planner's next free slots). A slot needs a free bay place, a free
 * technician at that time, and room in the day's labour for its length.
 * `c` is plan._ctx.days.get(date).
 */
export function slotsForDay(c, { durationMin = 60, bayId = null, nowAbs = null, overrideLabour = false } = {}) {
  if (!c?.oh) return [];
  const { day, openAbs, closeAbs, techDays } = c;
  const hasTechs = techDays.length > 0;
  const dur = Math.min(Math.max(parseInt(durationMin, 10) || 60, 15), 600);
  const step = Math.min(dur, 60);
  const hours = dur / 60;
  const labourOk = !hasTechs || day.committed_h + hours <= day.capacity_h + 1e-6;
  const labourTight = hasTechs && day.committed_h + hours > day.bookable_h + 1e-6;
  const out = [];
  for (let s = openAbs; s + dur <= closeAbs; s += step) {
    const f = floorAt(c, s, s + dur, bayId);
    out.push({
      time: `${fmtHm(s % 1440)}:00`, duration_min: dur,
      total_capacity: f.totalCapacity, total_booked: f.booked, total_available: f.totalAvailable,
      technicians_free: f.techFree, labour_ok: labourOk, labour_tight: labourTight,
      is_past: nowAbs != null && s <= nowAbs,
      is_available: f.totalAvailable > 0 && (f.techFree == null || f.techFree > 0) && (labourOk || overrideLabour),
      bays: f.baySlots,
    });
  }
  return out;
}

/** The day's capacity in a few figures, for the booking form. */
export function daySummary(d) {
  return {
    date: d.date, label: d.label, weekday: d.weekday, closed: d.closed, open: d.open, close: d.close,
    technicians: d.technicians, on_duty: d.on_duty, on_leave_n: d.on_leave.length,
    capacity_h: r1(d.capacity_h), bookable_h: r1(d.bookable_h), committed_h: r1(d.committed_h), carry_over_h: r1(d.carry_over_h),
    load_h: r1(d.load_h), free_h: r1(d.free_h), hard_free_h: r1(d.hard_free_h), bookable_free_h: r1(d.bookable_free_h),
    utilisation_pct: d.utilisation_pct, committed_pct: d.committed_pct, status: d.status, bookings_n: d.bookings_n,
    bays: { count: d.bays.count, capacity_h: r1(d.bays.capacity_h), used_h: r1(d.bays.used_h), utilisation_pct: d.bays.utilisation_pct, status: d.bays.status },
  };
}

/**
 * GET /appointments/available-slots: the day's slots and its capacity.
 * { closed, open, close, slots, capacity (daySummary), bays_n }
 */
export async function availableSlots({ workshopId, date, durationMin = 60, bayId = null, overrideLabour = false }) {
  const plan = (await capacityPlan({ workshopId, from: date, days: 1, withContext: true }));
  const c = plan._ctx.days.get(date);
  const day = plan.days[0];
  return {
    closed: day.closed, open: day.open, close: day.close, weekday: day.weekday, bays_n: plan.bays.total,
    capacity: daySummary(day),
    settings: { durations: plan.settings.durations, booking_buffer_pct: plan.settings.booking_buffer_pct, warn_pct: plan.settings.warn_pct },
    slots: plan.bays.total ? slotsForDay(c, { durationMin, bayId, overrideLabour }) : [],
  };
}

/**
 * The next free booking times from `from`: at most `perDay` a day, `limit`
 * in all. [{ date, label, time, technicians_free, bays_free, labour_tight }]
 */
export async function nextFreeSlots({ workshopId, from = null, days = 14, durationMin = 60, limit = 8, perDay = 3, plan = null }) {
  const p = plan && plan._ctx ? plan : await capacityPlan({ workshopId, from, days, withContext: true });
  const out = [];
  const startDate = p.from < p._ctx.today ? p._ctx.today : p.from;
  for (const [date, c] of p._ctx.days) {
    if (date < startDate || date > p.to || out.length >= limit) continue;
    let n = 0;
    for (const s of slotsForDay(c, { durationMin, nowAbs: p._ctx.nowAbs })) {
      if (!s.is_available || s.is_past || (!p._ctx.inputs.bays.length)) continue;
      out.push({ date, label: c.day.label, time: s.time.slice(0, 5), duration_min: s.duration_min,
        technicians_free: s.technicians_free, bays_free: s.total_available, labour_tight: s.labour_tight });
      if (++n >= perDay || out.length >= limit) break;
    }
  }
  return out;
}

/**
 * Would this booking overbook? (req 61.) Checks, in order: the workshop is
 * open that day and the booking starts within its hours; a bay place is free
 * at that time (bookings and jobs' windows — routes/appointments.js
 * capacityProblem checks the bookings first, with the same messages); a
 * technician is free at that time; the day's labour can take its length.
 * Returns
 *   { problem: { status, code, message, overridable, day, alternatives } }  refused
 *   { problem: null, warning: string|null, day }                           fits
 * `override`: a manager booking over the labour capacity on purpose (bays
 * and opening hours are never overridden).
 */
export async function bookingCapacityCheck({ workshopId, date, time, durationMin, bayId = null, excludeAppointmentId = null, override = false }) {
  const plan = await capacityPlan({ workshopId, from: date, days: 1, excludeAppointmentId, withContext: true });
  const c = plan._ctx.days.get(date);
  const d = c.day;
  const label = dayLabel(date);
  const hhmm = String(time).slice(0, 5);
  const dur = Math.min(Math.max(parseInt(durationMin, 10) || 60, 15), 600);
  const alternatives = () => nextFreeSlots({ workshopId, from: date < plan.today ? plan.today : date, days: 14, durationMin: dur, limit: 3, perDay: 1 }).catch(() => []);
  const refuse = async (code, message, overridable) => ({ problem: {
    status: 409, code, overridable, day: daySummary(d), message, alternatives: await alternatives(),
  } });

  if (!c.oh) return refuse('WORKSHOP_CLOSED', `The workshop is closed on ${WEEKDAY_LABELS[d.weekday]}s. Choose another day.`, false);
  const t = toMin(hhmm);
  if (t < toMin(c.oh.open) || t >= toMin(c.oh.close)) {
    return refuse('OUTSIDE_OPENING_HOURS', `On ${WEEKDAY_LABELS[d.weekday]}s the workshop is open ${c.oh.open}–${c.oh.close}. Choose a time in those hours.`, false);
  }
  const s0 = absMin(date, hhmm);
  const knownBay = bayId && c.bays.some(b => String(b.id) === String(bayId));
  const f = floorAt(c, s0, s0 + dur, knownBay ? bayId : null);
  if (c.bays.length && (knownBay || !bayId) && f.totalAvailable <= 0) {
    return refuse('BAY_FULL', knownBay
      ? `Bay is fully booked for this slot (capacity: ${f.totalCapacity}). Please choose a different time.`
      : `The workshop is fully booked for this slot (${f.totalCapacity} bays). Please choose a different time.`, false);
  }
  if (!c.techDays.length) return { problem: null, warning: null, day: daySummary(d) };

  const hours = dur / 60;
  const after = d.committed_h + hours;
  if (after > d.capacity_h + 1e-6 && !override) {
    const left = r1(Math.max(0, d.capacity_h - d.committed_h));
    return refuse('OVER_CAPACITY', d.capacity_h <= 0
      ? `No technician is on duty on ${label}${d.on_leave.length ? ` (${plural(d.on_leave.length, 'technician')} on leave)` : ''}. Choose another day.`
      : `${label} is fully booked: ${left} h of technician time left, this booking needs ${r1(hours)} h. Choose another day or time.`, true);
  }
  if (f.techFree === 0 && !override) {
    return refuse('NO_TECHNICIAN_FREE', `Every technician on duty is already booked at ${hhmm} on ${label}. Choose another time.`, true);
  }
  const p = d.capacity_h > 0 ? Math.round((after / d.capacity_h) * 100) : null;
  let warning = null;
  if (after > d.capacity_h + 1e-6 || f.techFree === 0) warning = `Booked over capacity: ${label} is now ${p ?? '—'}% booked.`;
  else if (after > d.bookable_h + 1e-6) warning = `This uses the walk-in buffer: ${label} will be ${p}% booked.`;
  else if (p != null && p >= plan.settings.warn_pct) warning = `${label} will be ${p}% booked.`;
  return { problem: null, warning, day: { ...daySummary(d), committed_h: r1(after), committed_pct: p } };
}

// ── one day in detail ──────────────────────────────────────────────────
/**
 * GET /api/capacity/day: who works, what each bay holds, the day's
 * bookings and skills. Today also carries each technician's live state
 * (lib/technician-availability.js technicianRoster).
 */
export async function capacityDay({ workshopId, date }) {
  const plan = (await capacityPlan({ workshopId, from: date, days: 1, withContext: true }));
  const c = plan._ctx.days.get(plan.from);
  const d = plan.days[0];
  const roster = d.is_today ? new Map((await technicianRoster({ workshopId })).map(r => [r.id, r])) : new Map();
  const at = abs => fmtHm(((abs % 1440) + 1440) % 1440);

  const technicians = c.techDays.map(td => {
    const t = td.tech;
    const wins = c.windows.filter(w => w.mechanic_id === t.id);
    const sched = wins.reduce((s, w) => s + w.minutes, 0) / 60;
    const live = roster.get(t.id);
    return {
      id: t.id, full_name: t.full_name, specialty: t.specialty || null, skills: skillsOf(t),
      team_leader_name: t.team_leader_name || null,
      shift: td.hours > 0 ? { start: at(td.shiftStart), end: at(td.shiftEnd), hours: r1(td.hours) } : null,
      leave: td.leave ? { type: td.leave.leave_type, label: td.leave.label, hours_off: td.leave.hours_off, note: td.leave.note || null,
        source: td.leave.source, start_date: td.leave.start_date, end_date: td.leave.end_date } : null,
      productive_h: r1(td.productive), scheduled_h: r1(sched), free_h: r1(Math.max(0, td.productive - sched)),
      windows: wins.map(w => ({ start: at(w.s), end: at(w.e), work_order_id: w.work_order_id, work_order_number: w.work_order_number, plate_number: w.plate_number || null })),
      state: live?.state || null, running: live?.running || null, open_jobs: live?.open_jobs ?? null,
      worked_h: live ? r1(live.worked_min_today / 60) : null,
    };
  }).sort((a, b) => (!!a.leave && !a.shift) - (!!b.leave && !b.shift) || b.scheduled_h - a.scheduled_h || a.full_name.localeCompare(b.full_name));

  const item = b => ({
    kind: 'booking', id: b.id, start: at(Math.max(b.start, c.openAbs)), end: at(Math.min(b.end, c.closeAbs)),
    title: b.plate_number || b.customer_name || `#${b.id}`, sub: b.customer_name && b.plate_number ? b.customer_name : null,
    service_type: b.service_type, service_category: b.service_category, status: b.status, duration_min: b.duration_min,
  });
  const jobItems = new Map();
  for (const w of c.windows) {
    const key = `${w.work_order_id}|${w.s}|${w.e}`;
    if (!jobItems.has(key)) jobItems.set(key, { kind: 'job', id: w.work_order_id, start: at(w.s), end: at(w.e), title: w.plate_number || w.work_order_number,
      sub: w.work_order_number, technician: w.mechanic_name || null, bay_id: w.service_bay_id || null, service_type: w.type, minutes: w.minutes });
  }
  const jobs = [...jobItems.values()];
  const spanH = d.opening_h;
  const bays = c.bays.map(b => {
    const items = [...c.bookings.filter(x => x.service_bay_id === b.id).map(item), ...jobs.filter(j => j.bay_id === b.id)];
    const used = c.bookings.filter(x => x.service_bay_id === b.id).reduce((s, x) => s + overlap(x.start, x.end, c.openAbs, c.closeAbs), 0)
      + jobs.filter(j => j.bay_id === b.id).reduce((s, j) => s + j.minutes, 0);
    const capH = Number(b.capacity) * spanH;
    return { id: b.id, name: b.name, bay_number: b.bay_number, bay_type: b.bay_type, capacity: Number(b.capacity),
      capacity_h: r1(capH), used_h: r1(used / 60), utilisation_pct: pctOf(used / 60, capH), items: items.sort((x, y) => x.start.localeCompare(y.start)) };
  });
  const unassigned = [...c.bookings.filter(x => !x.service_bay_id || !c.bays.some(b => b.id === x.service_bay_id)).map(item),
    ...jobs.filter(j => !j.bay_id || !c.bays.some(b => b.id === j.bay_id))].sort((x, y) => x.start.localeCompare(y.start));

  const bySkill = Object.keys(JOB_TYPES).map(k => ({
    type: k, label: JOB_TYPES[k], supply_h: d.by_skill[k].supply_h, demand_h: d.by_skill[k].demand_h,
    technicians: c.techDays.filter(td => td.hours > 0 && (skillsOf(td.tech) || []).includes(k)).length,
    utilisation_pct: pctOf(d.by_skill[k].demand_h, d.by_skill[k].supply_h),
    status: statusOf({ closed: d.closed, capacity: d.by_skill[k].supply_h, load: d.by_skill[k].demand_h, warnPct: plan.settings.warn_pct }),
  }));

  return {
    date: plan.from, today: plan.today, now: plan.now, settings: plan.settings, day: d,
    technicians, bays, unassigned,
    bookings: c.bookings.map(b => ({ ...item(b), bay_id: b.service_bay_id || null, work_order_id: b.work_order_id || null, counted: b.labour })),
    by_skill: bySkill,
    warnings: plan.warnings.filter(w => !w.date || w.date === plan.from),
  };
}
