// Demo: the workshop capacity planner (src/lib/capacity.js, /capacity page).
//
//   import seedCapacity from './seed-capacity.mjs';
//   const summary = await seedCapacity({ q, workshopId, now });
//
// Runs after the demo workshop has its technicians, bays and bookings. Sets the
// workshop's capacity settings (settings key 'capacity_planner': opening hours
// as the demo builds them — 07:30–19:00, closed on Fridays — 8 h shifts, 85 %
// efficiency, 10 % booking buffer) and a few technician leaves in the next two
// weeks, so the planner has something to say:
//   - the busiest booked day ahead gets two (up to four) technicians on leave,
//     enough to push it over capacity when its bookings allow — "Thu 26 Nov is
//     112% booked — 2 technicians on leave";
//   - a week of annual leave next week, a half-day of training, a day off, and
//     one technician on training today (never one with a login, a running
//     clock or open work today, so the demo's technician flows are untouched).
// Leave goes on technicians without a login. The workshop's roles that plan the
// floor or take bookings get the 'capacity' menu module (as the migration does).
//
// Re-runnable: deletes this workshop's capacity settings and the leave it made
// before (external_ref 'demo-seed-capacity:*') first. No network.
// q(sql, params) runs SQL on the local database and returns the rows.

const TAG = 'demo-seed-capacity';
const p2 = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const plusDays = (d, n) => { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() + n); return x; };
const asDate = v => (v instanceof Date ? ymd(v) : String(v).slice(0, 10));
const skillsOf = v => { try { const a = typeof v === 'string' ? JSON.parse(v) : v; return Array.isArray(a) ? a : []; } catch { return []; } };

export const DEMO_CAPACITY_SETTINGS = {
  opening_hours: {
    sun: { open: '07:30', close: '19:00' }, mon: { open: '07:30', close: '19:00' }, tue: { open: '07:30', close: '19:00' },
    wed: { open: '07:30', close: '19:00' }, thu: { open: '07:30', close: '19:00' }, fri: null, sat: { open: '07:30', close: '19:00' },
  },
  shift_hours: 8,
  efficiency_pct: 85,
  booking_buffer_pct: 10,
  warn_pct: 85,
  durations: { service: 60, repair: 120, diagnostic: 60, bodywork: 240, accident: 480, other: 60 },
};
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export default async function seed({ q, workshopId, now = new Date() }) {
  const W = Number(workshopId);
  if (!W) throw new Error('seed-capacity: workshopId is required');
  const rows = async (sql, params = []) => {
    const r = await q(sql, params);
    return Array.isArray(r) && Array.isArray(r[0]) ? r[0] : r; // q may return [rows, fields]
  };
  const [tbl] = await rows("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'technician_leave'");
  if (!Number(tbl?.n)) throw new Error('seed-capacity: run src/migrations/20261123_capacity.sql first (table technician_leave is missing)');

  // ── Own rows first, so it can be re-run ──
  await rows("DELETE FROM technician_leave WHERE workshop_id = ? AND external_ref LIKE ?", [W, `${TAG}:%`]);
  await rows("DELETE FROM settings WHERE workshop_id = ? AND `key` = 'capacity_planner'", [W]);

  // ── Settings ──
  const S = DEMO_CAPACITY_SETTINGS;
  await rows("INSERT INTO settings (workshop_id, `key`, `value`, `type`) VALUES (?, 'capacity_planner', ?, 'json')", [W, JSON.stringify(S)]);

  // ── The menu module for this workshop's planning / booking roles ──
  await rows(
    `UPDATE roles SET modules = JSON_ARRAY_APPEND(modules, '$', 'capacity')
      WHERE workshop_id = ? AND modules IS NOT NULL AND JSON_TYPE(modules) = 'ARRAY'
        AND (JSON_CONTAINS(modules, '"appointments"') OR JSON_CONTAINS(modules, '"team-leader"')
             OR JSON_CONTAINS(modules, '"service-bays"') OR JSON_CONTAINS(modules, '"job-assignment"'))
        AND NOT JSON_CONTAINS(modules, '"capacity"')`, [W]).catch(() => {});

  // ── Technicians who can take leave: no login (the demo's tech1/tech2 keep working) ──
  const techs = await rows(
    'SELECT id, full_name, skills, user_id FROM mechanics WHERE workshop_id = ? AND is_active = 1 ORDER BY id', [W]);
  const summary = { settings: 'capacity_planner', technicians: techs.length, leaves: [], busiest_day: null };
  const spare = techs.filter(t => !t.user_id);
  if (!spare.length) return summary;

  const today = new Date(now);
  const open = d => !!S.opening_hours[WEEKDAYS[d.getDay()]];
  const span = d => { const o = S.opening_hours[WEEKDAYS[d.getDay()]]; if (!o) return 0; const m = s => +s.slice(0, 2) * 60 + +s.slice(3, 5); return (m(o.close) - m(o.open)) / 60; };
  const perTech = d => Math.min(S.shift_hours, span(d)) * S.efficiency_pct / 100;
  const days = Array.from({ length: 14 }, (_, i) => plusDays(today, i));

  // ── A busy fortnight (WS2 demo): bookings topped up to a realistic load — most open days
  //    50–75 % of the technicians' hours, the first Thursday ahead near full (the leave below
  //    then tips it over capacity). Each bay's day is filled back to back from opening time.
  //    The ids are kept in settings 'demo_capacity_bookings' and removed on a re-run.
  const mins = s => +String(s).slice(0, 2) * 60 + +String(s).slice(3, 5);
  const insertId = r => (Array.isArray(r) ? r[0] : r)?.insertId;
  const [prev] = await rows("SELECT `value` FROM settings WHERE workshop_id = ? AND `key` = 'demo_capacity_bookings'", [W]);
  try {
    const ids = JSON.parse(prev?.value || '[]');
    if (ids.length) await rows('DELETE FROM appointments WHERE workshop_id = ? AND id IN (?)', [W, ids]);
  } catch { /* nothing to remove */ }
  await rows("DELETE FROM settings WHERE workshop_id = ? AND `key` = 'demo_capacity_bookings'", [W]);
  const pairs = await rows(
    `SELECT v.id AS vehicle_id, c.id AS customer_id, c.full_name, c.phone FROM vehicles v JOIN customers c ON c.id = v.customer_id
      WHERE v.workshop_id = ? AND c.workshop_id = ? AND c.is_active = 1 ORDER BY v.id`, [W, W]);
  const bays = await rows('SELECT id FROM service_bays WHERE workshop_id = ? ORDER BY id', [W]);
  // Mostly service and mechanical work; bodywork is rarer (it needs the few body technicians).
  const KINDS = [['oil_change', 60], ['general_maintenance', 90], ['brake_repair', 120], ['electrical', 90],
    ['ac_service', 90], ['tyres', 60], ['diagnostic', 60], ['general_maintenance', 120], ['oil_change', 60],
    ['brake_repair', 90], ['general_maintenance', 90], ['ac_service', 60], ['bodywork', 180], ['tyres', 60]];
  const SOURCES = ['call_centre', 'call_centre', 'self_service', 'app', 'app', 'walk_in'];
  let seedN = 11;
  const rnd = () => { seedN = (seedN * 9301 + 49297) % 233280; return seedN / 233280; };
  const peak = days.slice(2).find(d => open(d) && d.getDay() === 4);
  const added = [];
  if (pairs.length && bays.length) {
    const have = new Map((await rows(
      `SELECT appointment_date AS d, SUM(slot_duration_min) AS m FROM appointments
        WHERE workshop_id = ? AND appointment_date BETWEEN ? AND ? AND status IN ('pending','confirmed')
        GROUP BY appointment_date`, [W, ymd(days[1]), ymd(days[13])])).map(r => [asDate(r.d), Number(r.m) / 60]));
    for (const d of days.slice(1)) {
      if (!open(d)) continue;
      const o = S.opening_hours[WEEKDAYS[d.getDay()]];
      const openMin = mins(o.open), closeMin = mins(o.close);
      const cap = techs.length * perTech(d);
      const target = peak && ymd(d) === ymd(peak) ? 0.97
        : d.getDay() === 6 ? 0.62 + rnd() * 0.1 : d.getDay() === 0 ? 0.5 + rnd() * 0.12 : 0.55 + rnd() * 0.2;
      let h = have.get(ymd(d)) || 0;
      const free = bays.map(() => openMin + Math.floor(rnd() * 4) * 30); // each bay's next free minute
      let guard = 0;
      while (h < target * cap && guard++ < 400) {
        const [cat, dur] = KINDS[Math.floor(rnd() * KINDS.length)];
        const b = free.indexOf(Math.min(...free));
        const start = free[b];
        if (start + dur > closeMin) { if (Math.min(...free) + 60 > closeMin) break; free[b] = closeMin; continue; }
        const pair = pairs[Math.floor(rnd() * pairs.length)];
        const r = await q(
          `INSERT INTO appointments (workshop_id, customer_id, vehicle_id, customer_name, customer_phone, service_bay_id,
             appointment_date, appointment_time, slot_duration_min, service_category, source, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
          [W, pair.customer_id, pair.vehicle_id, pair.full_name, pair.phone, bays[b].id, ymd(d),
            `${p2(Math.floor(start / 60))}:${p2(start % 60)}:00`, dur, cat, SOURCES[Math.floor(rnd() * SOURCES.length)],
            rnd() < 0.7 ? 'confirmed' : 'pending']);
        const id = insertId(r);
        if (id) added.push(id);
        free[b] = start + dur + (rnd() < 0.5 ? 0 : 30);
        h += dur / 60;
      }
    }
    await rows("INSERT INTO settings (workshop_id, `key`, `value`, `type`) VALUES (?, 'demo_capacity_bookings', ?, 'json')", [W, JSON.stringify(added)]);
  }
  summary.bookings_added = added.length;

  // Booked hours per day ahead (bookings not yet arrived), and who is busy today.
  const booked = new Map((await rows(
    `SELECT appointment_date AS d, SUM(slot_duration_min) AS m FROM appointments
      WHERE workshop_id = ? AND appointment_date BETWEEN ? AND ? AND status IN ('pending','confirmed')
      GROUP BY appointment_date`, [W, ymd(days[1]), ymd(days[13])])).map(r => [asDate(r.d), Number(r.m) / 60]));
  const busyToday = new Set((await rows(
    `SELECT DISTINCT mechanic_id AS id FROM (
        SELECT l.mechanic_id FROM technician_time_logs l WHERE l.workshop_id = ? AND (l.clock_out IS NULL OR l.clock_in >= CURDATE())
        UNION SELECT t.mechanic_id FROM job_card_tasks t WHERE t.workshop_id = ? AND t.status IN ('open','in_progress','paused') AND t.mechanic_id IS NOT NULL
        UNION SELECT jc.mechanic_id FROM job_cards jc WHERE jc.workshop_id = ? AND jc.status IN ('open','parts_requested','parts_issued','in_progress','qc_failed') AND jc.mechanic_id IS NOT NULL
        UNION SELECT wa.mechanic_id FROM work_order_assignments wa JOIN work_orders wo ON wo.id = wa.work_order_id
         WHERE wo.workshop_id = ? AND wa.is_current = 1 AND wa.scheduled_start_at < CURDATE() + INTERVAL 1 DAY
           AND COALESCE(wa.scheduled_end_at, wa.scheduled_start_at) >= CURDATE()) x`, [W, W, W, W])).map(r => Number(r.id)));

  const used = new Set();
  const take = (pred = () => true) => {
    const t = spare.find(x => !used.has(x.id) && pred(x)) || spare.find(x => !used.has(x.id));
    if (t) used.add(t.id);
    return t || null;
  };
  let n = 0;
  const leave = async (t, from, to, type, note, hoursOff = null) => {
    if (!t) return;
    await rows(
      `INSERT INTO technician_leave (workshop_id, mechanic_id, start_date, end_date, leave_type, hours_off, note, source, external_ref)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?)`,
      [W, t.id, ymd(from), ymd(to), type, hoursOff, note, `${TAG}:${++n}`]);
    summary.leaves.push({ technician: t.full_name, from: ymd(from), to: ymd(to), type, hours_off: hoursOff });
  };

  // 1. The busiest day ahead (a Thursday when nothing is booked yet): two technicians
  //    off, up to four while the day stays under capacity.
  const ahead = days.slice(2).filter(open);
  let busiest = ahead.reduce((best, d) => ((booked.get(ymd(d)) || 0) > (booked.get(ymd(best)) || 0) ? d : best), ahead.find(d => d.getDay() === 4) || ahead[0]);
  if (busiest) {
    const h = booked.get(ymd(busiest)) || 0;
    const ratio = k => h / Math.max(0.1, (techs.length - k) * perTech(busiest));
    let k = 2;
    while (k < 4 && k < spare.length && techs.length - k > 2 && ratio(k) < 1.05) k++;
    const offOnBusy = [];
    offOnBusy.push(take(x => skillsOf(x.skills).includes('bodywork')));
    offOnBusy.push(take(x => skillsOf(x.skills).includes('repair')));
    while (offOnBusy.length < k) offOnBusy.push(take());
    await leave(offOnBusy[0], plusDays(busiest, -1), busiest, 'annual', 'Family visit');
    await leave(offOnBusy[1], busiest, busiest, 'sick', 'Sick note');
    for (const t of offOnBusy.slice(2)) await leave(t, busiest, busiest, 'training', 'Manufacturer training (EV systems)');
    summary.busiest_day = { date: ymd(busiest), booked_h: Math.round(h * 10) / 10, on_leave: k,
      capacity_h: Math.round((techs.length - k) * perTech(busiest) * 10) / 10, utilisation_pct: Math.round(ratio(k) * 100) };
  }

  // 2. A week of annual leave next week (its open days).
  const nextWeek = days.filter(d => d >= plusDays(today, 7 - ((today.getDay() + 6) % 7)) && open(d)).slice(0, 4);
  if (nextWeek.length) await leave(take(), nextWeek[0], nextWeek[nextWeek.length - 1], 'annual', 'Annual leave');

  // 3. Half a day of training, and a day off.
  const later = days.slice(3).filter(open).filter(d => !busiest || ymd(d) !== ymd(busiest));
  if (later[1]) await leave(take(x => skillsOf(x.skills).includes('diagnostic')), later[1], later[1], 'training', 'ADAS calibration course', 4);
  if (later[4]) await leave(take(), later[4], later[4], 'day_off', 'Day off in lieu');

  // 4. Today: one technician on training, if one is free of work today.
  if (open(today)) {
    const t = take(x => !busyToday.has(Number(x.id)));
    if (t && !busyToday.has(Number(t.id))) await leave(t, today, today, 'training', 'Safety refresher');
  }
  return summary;
}
