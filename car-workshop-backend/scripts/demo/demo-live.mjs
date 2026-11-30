// Today's workshop, driven through the API with the demo staff's own logins,
// so every business rule holds: enquiries, bookings and today's arrivals,
// and ~25 jobs left at every step of Steps 1–7.
//
// The API stamps NOW() on what it writes, so each job is "time-travelled":
// after each step every row of that job is moved back by the gap to the next
// step (shiftJob), and after the last step back to its target time. The
// steps end up spread over the working day(s) they would have taken.
import {
  call, must, sqlDT, sqlD, addMin, addDays, at, startOfDay, isWorkingDay, workAgo, makeRng, r2, PNG,
} from './demo-common.mjs';
import { JOBS, PARTS, QC_OK } from './demo-data.mjs';
import { jobLines } from './demo-history.mjs';

/* ── Moving a job back in time ─────────────────────────────────────────── */

let DT_COLS = null;
async function dtColumns(q) {
  if (DT_COLS) return DT_COLS;
  const rows = await q(`SELECT TABLE_NAME t, COLUMN_NAME c FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND DATA_TYPE IN ('datetime','timestamp') AND EXTRA NOT LIKE '%VIRTUAL GENERATED%' AND EXTRA NOT LIKE '%STORED GENERATED%'`);
  DT_COLS = {};
  for (const r of rows) (DT_COLS[r.t] ||= []).push(r.c);
  return DT_COLS;
}

/** Every row of one work order, moved `seconds` into the past. */
export async function shiftJob(q, W, woId, seconds) {
  if (!seconds || seconds < 1) return;
  const cols = await dtColumns(q);
  const s = Math.round(seconds);
  const [wo] = await q('SELECT id, enquiry_id FROM work_orders WHERE id = ? AND workshop_id = ?', [woId, W]);
  if (!wo) return;
  const ids = async (sql, p) => (await q(sql, p)).map(r => r.id);
  const jc = await ids('SELECT id FROM job_cards WHERE work_order_id = ?', [woId]);
  const est = await ids('SELECT id FROM service_estimates WHERE workshop_id = ? AND (intake_work_order_id = ? OR work_order_id = ?)', [W, woId, woId]);
  const mr = jc.length ? await ids('SELECT id FROM material_requisitions WHERE job_card_id IN (?)', [jc]) : [];
  const inv = await ids('SELECT id FROM invoices WHERE work_order_id = ?', [woId]);
  const where = {
    work_orders: ['id = ?', [woId]],
    service_estimates: ['workshop_id = ? AND (intake_work_order_id = ? OR work_order_id = ?)', [W, woId, woId]],
    crm_tasks: ["workshop_id = ? AND ((related_type = 'work_order' AND related_id = ?) OR (related_type = 'quote' AND related_id IN (?)) OR (related_type = 'enquiry' AND related_id = ?))", [W, woId, est.length ? est : [0], wo.enquiry_id || 0]],
    customer_activities: ["workshop_id = ? AND related_type = 'work_order' AND related_id = ?", [W, woId]],
    service_reminders: ['workshop_id = ? AND (last_service_wo_id = ? OR converted_work_order_id = ?)', [W, woId, woId]],
  };
  if (wo.enquiry_id) where.enquiries = ['id = ? AND workshop_id = ?', [wo.enquiry_id, W]];
  for (const t of ['work_order_status_logs', 'work_order_assignments', 'vehicle_inspections', 'technical_inspections', 'job_cards', 'job_card_tasks', 'gate_passes',
    'work_order_contacts', 'invoices', 'appointments', 'notifications', 'user_notifications', 'wip_ledger', 'customer_feedback', 'survey_invites', 'work_order_scan_logs', 'parts']) {
    where[t] = ['work_order_id = ?', [woId]];
  }
  if (est.length) { where.estimate_lines = ['estimate_id IN (?)', [est]]; where.estimate_consents = ['estimate_id IN (?)', [est]]; }
  if (jc.length) for (const t of ['technician_time_logs', 'qc_checklists', 'material_requisitions', 'material_issues']) where[t] = ['job_card_id IN (?)', [jc]];
  if (mr.length) where.material_requisition_items = ['requisition_id IN (?)', [mr]];
  if (inv.length) where.invoice_items = ['invoice_id IN (?)', [inv]];
  for (const [t, [cond, params]] of Object.entries(where)) {
    const c = cols[t]; if (!c?.length) continue;
    await q(`UPDATE \`${t}\` SET ${c.map(x => `\`${x}\` = \`${x}\` - INTERVAL ? SECOND`).join(', ')} WHERE ${cond}`, [...c.map(() => s), ...params]);
  }
}

/**
 * When each step happens: a number is working minutes before now; 'd-1 13:30'
 * is that time on the working day N days back ('d0' = today). Kept in order,
 * at least 2 minutes apart, and before now.
 */
export function resolveTimes(whens, now) {
  const workingDay = n => { let d = new Date(now); let k = 0; while (k > n) { d = addDays(d, -1); if (isWorkingDay(d)) k--; } return d; };
  const raw = whens.map(w => {
    if (typeof w === 'number') return workAgo(w, now);
    const m = /^d(-?\d+) (\d{2}):(\d{2})$/.exec(w);
    return at(workingDay(Number(m[1])), Number(m[2]), Number(m[3]));
  });
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    let t = raw[i];
    if (i && t <= out[i - 1]) t = addMin(out[i - 1], 2);
    const latest = addMin(now, -2 * (raw.length - i));
    if (t > latest) t = latest;
    out.push(t);
  }
  // A later clamp may have pushed an earlier step past the next one: walk back.
  for (let i = out.length - 2; i >= 0; i--) if (out[i] >= out[i + 1]) out[i] = addMin(out[i + 1], -2);
  return out;
}

/* ── The live jobs ─────────────────────────────────────────────────────── */
// steps: [working minutes ago, action, arg?] in order. techs: job key → technician name.
const LIVE = [
  // Reception
  { id: 'J01', who: 'خالد المنصوري', jobs: ['major_service'], booking: true, steps: [[35, 'checkin']] },
  { id: 'J02', who: 'Layla Nasser', jobs: ['brakes_front'], steps: [[55, 'checkin'], [30, 'inspStart']] },
  // Inspection & pricing
  { id: 'J03', who: 'Yousef Al Marri', jobs: ['diagnostic', 'oil_leak'], steps: [[150, 'open'], [130, 'inspDone'], [70, 'tiStart']] },
  { id: 'J04', who: 'Al Noor Taxi', car: 0, jobs: ['minor_service', 'brakes_front'], steps: [[95, 'open'], [40, 'tiStart']] },
  { id: 'J05', who: 'Hessa Al Falasi', jobs: ['ac_compressor'], steps: [[190, 'checkin'], [175, 'inspDone'], [120, 'tiStart'], [75, 'tiDone'], [45, 'estimate']] },
  { id: 'J06', who: 'Gulf Crest Leasing', car: 0, jobs: ['major_service'], steps: [[230, 'open'], [150, 'tiStart'], [120, 'tiDone'], [95, 'estimate'], [60, 'pricePartial']] },
  // With the customer
  { id: 'J07', who: 'Sarah Collins', jobs: ['brakes_front', 'ac_service'], steps: [[300, 'checkin'], [285, 'inspDone'], [230, 'tiStart'], [200, 'tiDone'], [185, 'estimate'], [150, 'price'], [130, 'send']] },
  { id: 'J08', who: 'Omar Haddad', jobs: ['timing'], steps: [[700, 'open'], [690, 'inspDone'], [640, 'tiStart'], [600, 'tiDone'], [585, 'estimate'], [560, 'price'], [540, 'send']] },
  { id: 'J09', who: 'Ahmed Al Suwaidi', car: 0, jobs: ['brakes_front', 'shocks'], approveJobs: ['brakes_front'], steps: [[420, 'open'], [405, 'inspDone'], [360, 'tiStart'], [330, 'tiDone'], [315, 'estimate'], [285, 'price'], [270, 'send'], [95, 'partial']] },
  // In work
  { id: 'J10', who: 'Saif Al Ketbi', car: 0, jobs: ['shocks'], techs: { shocks: 'Joseph Mathew' }, steps: [[480, 'open'], [470, 'inspDone'], [420, 'tiStart'], [400, 'tiDone'], [385, 'estimate'], [360, 'price'], [350, 'send'], [260, 'approve'], [250, 'mrn'], [200, 'notAvailable'], [190, 'assign']] },
  { id: 'J11', who: 'Rania Khoury', jobs: ['minor_service', 'brakes_rear'], techs: { minor_service: 'Ravi Shankar', brakes_rear: 'Ravi Shankar' }, steps: [[260, 'checkin'], [250, 'inspDone'], [215, 'tiStart'], [195, 'tiDone'], [185, 'estimate'], [165, 'price'], [155, 'send'], [70, 'approve'], [60, 'mrn'], [40, 'issue'], [25, 'assign']] },
  { id: 'J12', who: 'ADNOC Fleet Services (Demo)', car: 0, jobs: ['fleet_pm', 'tyres'], techs: { fleet_pm: 'Bilal Ahmed', tyres: 'Nasir Khan' }, steps: [[270, 'open'], [220, 'tiStart'], [200, 'tiDone'], [190, 'estimate'], [170, 'price'], [160, 'send'], [140, 'approve'], [130, 'mrn'], [115, 'issue'], [105, 'assign'], [95, 'start']] },
  { id: 'J13', who: 'Majid Al Dhaheri', jobs: ['ac_compressor'], techs: { ac_compressor: 'Ramesh Kumar' }, sest: 'oil_leak', steps: [['d-1 08:10', 'open'], ['d-1 08:25', 'inspDone'], ['d-1 09:05', 'tiStart'], ['d-1 09:40', 'tiDone'], ['d-1 09:55', 'estimate'], ['d-1 10:25', 'price'], ['d-1 10:35', 'send'], ['d-1 11:40', 'approve'], ['d-1 11:50', 'mrn'], ['d-1 12:20', 'issue'], ['d-1 12:30', 'assign'], ['d-1 13:30', 'start'], ['d-1 18:30', 'pause', 'other'], ['d0 07:45', 'start'], [120, 'sest'], [60, 'sestApprove']] },
  { id: 'J14', who: 'Marina Crest Hospitality LLC', car: 0, jobs: ['major_service', 'brakes_front'], techs: { major_service: 'Imran Shaikh', brakes_front: 'Hassan Darwish' }, steps: [[520, 'open'], [505, 'inspDone'], [470, 'tiStart'], [450, 'tiDone'], [440, 'estimate'], [410, 'price'], [400, 'send'], [340, 'approve'], [330, 'mrn'], [310, 'issue'], [300, 'assign'], [290, 'start', 'major_service'], [120, 'end', 'major_service'], [80, 'start', 'brakes_front']] },
  { id: 'J15', who: 'Al Noor School Transport', car: 0, jobs: ['ac_service'], techs: { ac_service: 'Faisal Rahman' }, extraPart: true, steps: [[380, 'open'], [330, 'tiStart'], [310, 'tiDone'], [300, 'estimate'], [280, 'price'], [270, 'send'], [250, 'approve'], [240, 'mrn'], [225, 'issue'], [215, 'assign'], [200, 'start'], [110, 'morePartsNA'], [100, 'pause', 'waiting_parts']] },
  { id: 'J23', who: 'Sandstone Motor Insurance', car: 0, jobs: ['accident'], techs: { accident: 'Mohammed Rafiq' }, steps: [['d-2 09:00', 'open'], ['d-2 09:15', 'inspDone'], ['d-2 10:00', 'tiStart'], ['d-2 10:50', 'tiDone'], ['d-2 11:05', 'estimate'], ['d-2 12:10', 'price'], ['d-2 12:30', 'send'], ['d-2 15:40', 'approve'], ['d-2 15:50', 'mrn'], ['d-2 17:10', 'issue'], ['d-2 17:20', 'assign'], ['d-1 07:50', 'start'], ['d-1 12:30', 'pause', 'break'], ['d-1 13:15', 'start'], ['d-1 18:40', 'pause', 'other'], ['d0 07:50', 'start']] },
  { id: 'J24', who: 'Falcon Rent A Car LLC', car: 0, jobs: ['diagnostic'], steps: [[200, 'open'], [190, 'inspDone'], [160, 'tiStart'], [140, 'tiDone'], [130, 'estimate'], [120, 'send'], [45, 'approve']] },
  { id: 'J25', who: 'Tariq Mahmoud', jobs: ['brakes_front', 'battery'], steps: [[230, 'open'], [220, 'inspDone'], [180, 'tiStart'], [160, 'tiDone'], [150, 'estimate'], [130, 'price'], [120, 'send'], [35, 'approve'], [25, 'mrn']] },
  // Quality check
  { id: 'J16', who: 'Noura Al Zaabi', jobs: ['minor_service', 'alignment'], techs: { minor_service: 'Suresh Nair', alignment: 'Ravi Shankar' }, steps: [[420, 'checkin'], [410, 'inspDone'], [370, 'tiStart'], [350, 'tiDone'], [340, 'estimate'], [320, 'price'], [310, 'send'], [250, 'approve'], [240, 'mrn'], [225, 'issue'], [215, 'assign'], [200, 'start', 'minor_service'], [130, 'end', 'minor_service'], [125, 'start', 'alignment'], [70, 'end', 'alignment']] },
  { id: 'J17', who: 'Daniel Becker', jobs: ['brakes_front'], techs: { brakes_front: 'Arjun Pillai' }, steps: [[560, 'open'], [550, 'inspDone'], [500, 'tiStart'], [480, 'tiDone'], [470, 'estimate'], [450, 'price'], [440, 'send'], [380, 'approve'], [370, 'mrn'], [355, 'issue'], [345, 'assign'], [330, 'start'], [190, 'end'], [150, 'qcFail']] },
  // Ready for collection and handover
  { id: 'J18', who: 'Priya Raman', jobs: ['ac_service'], techs: { ac_service: 'Joseph Mathew' }, steps: [[400, 'checkin'], [390, 'inspDone'], [350, 'tiStart'], [330, 'tiDone'], [320, 'estimate'], [300, 'price'], [290, 'send'], [230, 'approve'], [220, 'mrn'], [205, 'issue'], [195, 'assign'], [180, 'start'], [80, 'end'], [40, 'qcPass']] },
  { id: 'J19', who: 'James Whitfield', jobs: ['battery', 'wipers'], techs: { battery: 'Suresh Nair', wipers: 'Suresh Nair' }, steps: [[330, 'open'], [320, 'inspDone'], [290, 'tiStart'], [275, 'tiDone'], [265, 'estimate'], [250, 'price'], [240, 'send'], [190, 'approve'], [180, 'mrn'], [170, 'issue'], [160, 'assign'], [150, 'start', 'battery'], [130, 'end', 'battery'], [125, 'start', 'wipers'], [110, 'end', 'wipers'], [85, 'qcPass'], [60, 'contact']] },
  { id: 'J20', who: 'Rahul Menon', car: 0, jobs: ['minor_service'], techs: { minor_service: 'Imran Shaikh' }, steps: [[700, 'open'], [690, 'inspDone'], [650, 'tiStart'], [635, 'tiDone'], [625, 'estimate'], [610, 'price'], [600, 'send'], [560, 'approve'], [550, 'mrn'], [540, 'issue'], [530, 'assign'], [520, 'start'], [440, 'end'], [400, 'qcPass'], [380, 'contact'], [25, 'pay'], [15, 'gatepass']] },
  { id: 'J21', who: 'Chen Wei', jobs: ['ac_service', 'minor_service'], techs: { ac_service: 'Faisal Rahman', minor_service: 'Arjun Pillai' }, steps: [[900, 'open'], [890, 'inspDone'], [850, 'tiStart'], [830, 'tiDone'], [820, 'estimate'], [800, 'price'], [790, 'send'], [740, 'approve'], [730, 'mrn'], [715, 'issue'], [705, 'assign'], [690, 'start'], [560, 'end'], [520, 'qcPass'], [500, 'contact'], [140, 'pay'], [130, 'gatepass'], [125, 'close']] },
  { id: 'J22', who: 'Gulf Crest Leasing', car: 2, jobs: ['minor_service'], techs: { minor_service: 'Arjun Pillai' }, steps: [[480, 'open'], [430, 'tiStart'], [415, 'tiDone'], [405, 'estimate'], [390, 'price'], [380, 'send'], [360, 'approve'], [350, 'mrn'], [340, 'issue'], [330, 'assign'], [320, 'start'], [240, 'end'], [200, 'qcPass'], [180, 'contact']] },
];

/* ── Enquiries and bookings ────────────────────────────────────────────── */
const LEADS = [
  { ago: 80, contact_name: 'Mansoor Al Habsi', phone: '+971500002901', email: 'mansoor.alhabsi@example.com', emirate: 'Dubai', make: 'Kia', model: 'Carnival', year: 2021, plate: 'L 58213',
    type: 'repair', desc: 'Brake noise and vibration at high speed — wants a quote.', source: 'search_discovery', method: 'phone', pref: ['genuine', 'after_market'] },
  { ago: 100, existing: 'Aisha Siddiqui', type: 'service', desc: 'Asked for an AC service price on the website.', source: 'search_discovery', method: 'website_form', pref: ['after_market'] },
  { ago: 125, contact_name: 'Ibrahim Saeed', phone: '+971500002902', emirate: 'Sharjah', make: 'Toyota', model: 'Camry', year: 2019, type: 'service',
    desc: 'Asked about the 80,000 km service on WhatsApp — will confirm after payday.', source: 'owned_repeat', method: 'whatsapp', nurture: 3 },
  { ago: 600, contact_name: 'Peter Lindqvist', phone: '+971500002903', email: 'peter.lindqvist@example.com', emirate: 'Dubai', make: 'Volvo', model: 'XC90', year: 2020, type: 'repair',
    desc: 'Gearbox jerking — compared prices.', source: 'search_discovery', method: 'email', lost: 'price' },
  { ago: 75, existing: 'Elena Petrova', type: 'service', desc: 'Wants the major service next week; prefers a morning slot.', source: 'owned_repeat', method: 'phone', bookInDays: 1 },
];

export async function buildLive(q, ctx, { now = new Date(), log = () => {}, tokens }) {
  const rng = makeRng(9001);
  const W = ctx.W, U = ctx.users, T = tokens;
  const counts = { live_jobs: 0, enquiries_open: 0, bookings_upcoming: 0, bookings_today: 0, problems: [] };
  const custByName = n => ctx.customers.find(c => c.full_name === n);
  const mechByName = n => ctx.mechanics.find(m => m.name === n);
  const leaderTok = m => (m.team === 'leader1' ? T.leader1 : T.leader2);
  const busy = new Set();
  const tomorrowWorking = () => { let d = addDays(startOfDay(now), 1); while (!isWorkingDay(d)) d = addDays(d, 1); return sqlD(d); };

  /* one job's state and actions */
  const act = {
    async open(j) {
      const c = j.c, v = j.v;
      const body = { customer_id: c.id, vehicle_id: v.id, customer_name: c.full_name, customer_phone: c.phone,
        description: j.keys.map(k => JOBS[k].complaint).join(' '), odometer_in: j.odo, payment_method: j.internal ? 'credit' : 'cash',
        service_fee: 0, items: [], parts_preference: j.pref, service_category: JOBS[j.keys[0]].cat, intake_channel: j.spec.channel || 'advisor' };
      const r = await must(`${j.spec.id} open`, 'POST', '/work-orders', T.advisor, body);
      j.woId = r.data.id;
    },
    async checkin(j) {
      // Booked for the half hour before the car arrived, on that day.
      const slot = addMin(j.when, -10); slot.setMinutes(slot.getMinutes() < 30 ? 0 : 30, 0, 0);
      // Bookings sit inside the planner's default opening hours (08:00–18:00); an early car simply waits.
      if (slot.getHours() < 8) slot.setHours(8, 0, 0, 0);
      if (slot.getHours() > 17) slot.setHours(17, 30, 0, 0);
      const b = await must(`${j.spec.id} booking`, 'POST', '/appointments', T.advisor, { customer_id: j.c.id, vehicle_id: j.v.id, appointment_date: sqlD(slot),
        appointment_time: sqlDT(slot).slice(11, 16), slot_duration_min: Math.max(60, Math.round(j.keys.reduce((h, k) => h + JOBS[k].hours, 0) * 60 / 30) * 30),
        service_category: JOBS[j.keys[0]].cat, notes: JOBS[j.keys[0]].complaint, source: rng.weighted([['call_centre', 3], ['self_service', 1], ['app', 1]]) });
      const r = await must(`${j.spec.id} check-in`, 'POST', `/appointments/${b.appointment.id}/check-in`, T.advisor, { odometer_in: j.odo, complaint: j.keys.map(k => JOBS[k].complaint).join(' ') });
      j.woId = r.work_order_id;
      await q('UPDATE appointments SET created_at = ? WHERE id = ?', [sqlDT(addDays(now, -rng.int(2, 6))), b.appointment.id]);
    },
    async inspStart(j) {
      const r = await must(`${j.spec.id} inspection`, 'POST', '/vehicle-inspections', T.advisor, { work_order_id: j.woId, inspection_type: 'intake' });
      j.inspId = r.data.id;
    },
    async inspDone(j) {
      if (!j.inspId) await act.inspStart(j);
      await must(`${j.spec.id} signature`, 'PATCH', `/vehicle-inspections/${j.inspId}/signature`, T.advisor, { signature: PNG, name: j.c.full_name });
      await must(`${j.spec.id} inspection complete`, 'PATCH', `/vehicle-inspections/${j.inspId}/complete`, T.advisor, {});
    },
    async tiStart(j) {
      const tok = j.spec.id.charCodeAt(2) % 2 ? T.supervisor : T.foreman;
      // An internal customer's Inspection job card opens once the Service Advisor
      // confirms the vehicle is here (client feedback, 27 Nov 2026, point 4).
      if (j.internal) await must(`${j.spec.id} vehicle received`, 'POST', `/workflow/work-orders/${j.woId}/vehicle-received`, T.advisor, {});
      const r = await must(`${j.spec.id} technical inspection`, 'POST', '/technical-inspections', tok, { work_order_id: j.woId });
      j.tiId = r.data.id; j.tiTok = tok;
      const service_lines = j.keys.map(k => ({ job: JOBS[k].name, service_type: JOBS[k].type, labour: JOBS[k].labour[0], hours: JOBS[k].hours,
        parts: JOBS[k].parts.map(([pk, qty]) => ({ description: PARTS[pk][0], part_number: PARTS[pk][1], quantity: qty })),
        notes: k === 'oil_leak' ? 'Oil seeping from the valve cover gasket; plugs wet.' : null }));
      // How it was inspected: test drive, on the jack or both (point 7).
      const inspection_method = rng.weighted([['both', 3], ['test_drive', 2], ['on_jack', 1]]);
      await must(`${j.spec.id} technical report`, 'PUT', `/technical-inspections/${j.tiId}`, tok, { service_lines, inspection_method });
    },
    async tiDone(j) { await must(`${j.spec.id} technical complete`, 'PATCH', `/technical-inspections/${j.tiId}/complete`, j.tiTok, {}); },
    async estimate(j) {
      // One part type per job (client feedback, 30 Nov 2026): the job's option.
      const lines = j.keys.flatMap(k => jobLines(k, 'genuine')).map(l => l.line_type === 'parts'
        ? { job_name: l.job_name, line_type: 'parts', description: l.description, quantity: l.quantity, part_number: l.genuine_part_number, part_type: j.option }
        : { job_name: l.job_name, line_type: l.line_type, description: l.description, quantity: l.quantity, unit_price: l.unit_price, part_type: j.option });
      const r = await must(`${j.spec.id} estimate`, 'POST', '/estimates', T.advisor, { intake_work_order_id: j.woId, parts_preference: [j.option], lines });
      j.estId = r.estimateId;
    },
    async price(j, partial = false, estId = j.estId) {
      const lines = await q("SELECT id, description, part_type FROM estimate_lines WHERE estimate_id = ? AND line_type = 'parts' ORDER BY sort_order, id", [estId]);
      for (const [i, l] of lines.entries()) {
        if (partial && i > 0) break;
        const p = Object.values(PARTS).find(x => x[0] === l.description);
        // A job with its part type is priced in that type only (30 Nov 2026).
        const types = l.part_type ? [l.part_type] : j.pref;
        const body = {};
        if (types.includes('genuine')) Object.assign(body, { genuine_price: p[3], genuine_part_number: p[1] });
        if (types.includes('after_market')) Object.assign(body, { aftermarket_price: p[4], aftermarket_part_number: p[2] });
        if (l.description === 'AC compressor' && types.includes('genuine')) body.genuine_expected_date = tomorrowWorking();
        await must(`${j.spec.id} price ${l.description}`, 'PATCH', `/estimates/${estId}/lines/${l.id}/pricing`, T.store, body);
      }
    },
    async pricePartial(j) { await act.price(j, true); },
    async send(j, estId = j.estId) {
      await must(`${j.spec.id} send`, 'POST', `/estimates/${estId}/send`, T.advisor, { format: j.pref.length > 1 ? 'both' : j.pref[0], channel: 'whatsapp' });
    },
    // The customer decides every job on the link at once and accepts the terms
    // (client feedback, 27 Nov 2026, point 15): the jobs not approved are rejected.
    async approve(j, onlyJobs = null) {
      const [{ approval_token: token }] = await q('SELECT approval_token FROM service_estimates WHERE id = ?', [j.estId]);
      const lines = await q("SELECT id, job_name, line_type FROM estimate_lines WHERE estimate_id = ? AND line_type <> 'discount'", [j.estId]);
      const pick = onlyJobs ? lines.filter(l => onlyJobs.map(k => JOBS[k].name).includes(l.job_name)) : lines;
      const part_options = Object.fromEntries(pick.filter(l => l.line_type === 'parts').map(l => [l.id, j.option]));
      const decisions = Object.fromEntries(lines.map(l => [l.id, pick.includes(l) ? 'approved' : 'rejected']));
      await must(`${j.spec.id} approve`, 'POST', `/public/estimates/${token}/submit`, null, { decisions, part_options, name: j.c.full_name, accept_terms: true,
        ...(pick.length < lines.length ? { reason: 'Will do the suspension next month' } : {}) });
    },
    async partial(j) { await act.approve(j, j.spec.approveJobs); },
    async mainJc(j) {
      const [jc] = await q("SELECT id FROM job_cards WHERE work_order_id = ? AND parent_job_card_id IS NULL AND status <> 'cancelled'", [j.woId]);
      return jc?.id;
    },
    async mrn(j) {
      const items = await q("SELECT name, quantity FROM work_order_items WHERE work_order_id = ? AND item_type = 'parts'", [j.woId]);
      if (!items.length) return;
      const jc = await act.mainJc(j);
      const lead = mechByName(Object.values(j.spec.techs || {})[0] || 'Ramesh Kumar');
      await must(`${j.spec.id} MRN`, 'POST', `/job-cards/${jc}/requisitions`, leaderTok(lead), {
        items: items.map(i => { const m = /^(.*) \((?:Genuine|After-Market)(?: · P\/N ([^)]+))?\)$/.exec(i.name); return { description: m ? m[1] : i.name, part_number: m?.[2] || null, quantity: Number(i.quantity) }; }) });
    },
    async issue(j, na = false) {
      const items = await q(`SELECT i.id, i.description, i.availability FROM material_requisition_items i JOIN material_requisitions r ON r.id = i.requisition_id
        JOIN job_cards jc ON jc.id = r.job_card_id WHERE jc.work_order_id = ? AND i.availability = 'unchecked'`, [j.woId]);
      for (const i of items) {
        const p = Object.values(PARTS).find(x => x[0] === i.description);
        const body = na ? { availability: 'not_available', expected_date: tomorrowWorking() } : { availability: 'available', unit_cost: p ? Math.round(p[j.option === 'after_market' ? 4 : 3] * 0.6) : 50 };
        await must(`${j.spec.id} store ${i.description}`, 'PATCH', `/workflow/requisition-items/${i.id}`, T.store, body);
      }
    },
    async notAvailable(j) { await act.issue(j, true); },
    async morePartsNA(j) {
      const jc = await act.mainJc(j);
      await must(`${j.spec.id} extra MRN`, 'POST', `/job-cards/${jc}/requisitions`, T.leader2, { items: [{ description: 'AC expansion valve', part_number: '88515-0K050', quantity: 1 }], notes: 'Found during the AC service.' });
      await act.issue(j, true);
    },
    async tasks(j) {
      const r = await must(`${j.spec.id} jobs`, 'GET', `/job-tasks?work_order_id=${j.woId}`, T.foreman);
      return r.data.tasks.filter(t => t.status !== 'cancelled');
    },
    async assign(j) {
      const tasks = await act.tasks(j);
      const byLeader = new Map();
      for (const t of tasks) {
        const key = Object.keys(JOBS).find(k => JOBS[k].name === t.job_name);
        const m = mechByName(j.spec.techs?.[key]);
        if (!m) continue;
        if (!byLeader.has(m.team)) byLeader.set(m.team, []);
        byLeader.get(m.team).push({ task_id: t.id, mechanic_id: m.id });
      }
      const techIds = new Set([...byLeader.values()].flat().map(a => a.mechanic_id));
      const hours = j.keys.reduce((h, k) => h + JOBS[k].hours, 0);
      const window = techIds.size === 1 ? { scheduled_start_at: sqlDT(addMin(new Date(), 10)).slice(0, 16), scheduled_end_at: sqlDT(addMin(new Date(), 10 + Math.ceil(hours * 1.15 * 60 / 15) * 15)).slice(0, 16) } : {};
      for (const [team, assignments] of byLeader) {
        await must(`${j.spec.id} assign`, 'POST', '/job-tasks/assign', team === 'leader1' ? T.leader1 : T.leader2, { work_order_id: j.woId, assignments, ...window });
      }
    },
    async scan(j, which, label) {
      const tasks = await act.tasks(j);
      for (const t of tasks) {
        const key = Object.keys(JOBS).find(k => JOBS[k].name === t.job_name);
        if (which && key !== which) continue;
        if (!j.spec.techs?.[key]) continue;
        const r = await call('POST', '/job-tasks/scan', T.foreman, { code: t.scan_code });
        if (r.status !== 200 && r.status !== 201) throw new Error(`${j.spec.id} ${label} ${t.job_name}: HTTP ${r.status} ${r.json?.code || ''} ${r.json?.message || ''}`);
      }
    },
    async start(j, which) { await act.scan(j, which, 'start'); },
    async end(j, which) { await act.scan(j, which, 'end'); },
    async pause(j, reason) {
      const jc = await act.mainJc(j);
      const m = mechByName(Object.values(j.spec.techs)[0]);
      await must(`${j.spec.id} pause`, 'POST', `/job-cards/${jc}/time/pause`, leaderTok(m), { mechanic_id: m.id, reason, ...(reason === 'other' ? { note: 'End of shift — carries on tomorrow' } : {}) });
    },
    async qc(j, passed) {
      const cards = await q("SELECT id FROM job_cards WHERE work_order_id = ? AND status <> 'cancelled'", [j.woId]);
      for (const c of cards) {
        const items = QC_OK.map(i => (!passed && i.key === 'issue_repaired' ? { ...i, passed: false } : i.key === 'other_issues' ? { ...i, notes: passed ? 'Road-tested 8 km, all good.' : '' } : i));
        await must(`${j.spec.id} QC`, 'POST', `/job-cards/${c.id}/qc`, T.qa || T.supervisor, { checklist_items: items, overall_result: passed ? 'passed' : 'failed',
          ...(passed ? {} : { inspector_notes: 'Brake judder still felt at 100 km/h on the test drive — recheck the disc run-out.' }) });
      }
    },
    async qcPass(j) { await act.qc(j, true); },
    async qcFail(j) { await act.qc(j, false); },
    async contact(j) { await must(`${j.spec.id} contact`, 'POST', `/workflow/work-orders/${j.woId}/contacts`, T.advisor, { channel: 'phone', outcome: 'reached', note: rng.pick(['Collecting after 5 pm', 'Driver will collect', 'On the way']) }); },
    // The customer approves the invoice before paying and before the gate pass
    // (client feedback, 27 Nov 2026, point 20): here at the counter.
    async invoiceApproval(j) {
      const [inv] = await q("SELECT id FROM invoices WHERE work_order_id = ? AND status NOT IN ('void','cancelled') ORDER BY id DESC LIMIT 1", [j.woId]);
      if (inv) await must(`${j.spec.id} invoice approval`, 'POST', `/invoices/${inv.id}/record-approval`, T.advisor, { channel: 'in_person', name: j.c.full_name });
    },
    async pay(j) {
      await act.invoiceApproval(j);
      const [inv] = await q("SELECT id, total_amount FROM invoices WHERE work_order_id = ? AND status NOT IN ('void','cancelled') ORDER BY id DESC LIMIT 1", [j.woId]);
      await must(`${j.spec.id} payment`, 'POST', `/invoices/${inv.id}/record-payment`, T.advisor, { amount: Number(inv.total_amount), payment_method: rng.pick(['card', 'card', 'cash']) });
    },
    // The Service Advisor issues the gate pass; it waits at the gate for Security.
    async gatepass(j) {
      await act.invoiceApproval(j);
      await must(`${j.spec.id} gate pass`, 'POST', `/workflow/work-orders/${j.woId}/gate-pass`, T.advisor, { odometer_out: j.odo + rng.int(3, 12) });
    },
    // Security releases the vehicle at the gate, then the job closes.
    async close(j) {
      const [gp] = await q("SELECT id FROM gate_passes WHERE work_order_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1", [j.woId]);
      if (gp) await must(`${j.spec.id} gate release`, 'POST', `/workflow/gate-passes/${gp.id}/release`, T.security, {});
      await must(`${j.spec.id} close`, 'POST', `/workflow/work-orders/${j.woId}/close`, T.advisor, {});
    },
    async sest(j) {
      const lines = [{ is_fixed_fee: true, line_type: 'labour', description: 'Technical inspection report', quantity: 1, unit_price: 0 },
        ...jobLines(j.spec.sest, 'genuine').map(l => l.line_type === 'parts'
          ? { job_name: l.job_name, line_type: 'parts', description: l.description, quantity: l.quantity, part_number: l.genuine_part_number }
          : { job_name: l.job_name, line_type: l.line_type, description: l.description, quantity: l.quantity, unit_price: l.unit_price })];
      // A supplementary estimate has a fixed cost: one part type.
      const r = await must(`${j.spec.id} supplementary estimate`, 'POST', '/estimates', T.advisor, { intake_work_order_id: j.woId, kind: 'supplementary', parts_preference: ['genuine'], lines });
      j.sestId = r.estimateId || r.data?.id;
      const pref = j.pref; j.pref = ['genuine'];
      await act.price(j, false, j.sestId);
      await act.send(j, j.sestId);
      j.pref = pref;
    },
    async sestApprove(j) {
      const [{ approval_token: token }] = await q('SELECT approval_token FROM service_estimates WHERE id = ?', [j.sestId]);
      const parts = await q("SELECT id FROM estimate_lines WHERE estimate_id = ? AND line_type = 'parts'", [j.sestId]);
      const all = await q("SELECT id FROM estimate_lines WHERE estimate_id = ? AND line_type <> 'discount'", [j.sestId]);
      const body = { decisions: Object.fromEntries(all.map(l => [l.id, 'approved'])), name: j.c.full_name, accept_terms: true,
        part_options: Object.fromEntries(parts.map(p => [p.id, 'genuine'])) };
      // The first try returns the amount the customer consents to.
      const first = await call('POST', `/public/estimates/${token}/submit`, null, body);
      const amount = first.json?.amount;
      await must(`${j.spec.id} supplementary consent`, 'POST', `/public/estimates/${token}/submit`, null, { ...body, consent: { agreed: true, name: j.c.full_name, amount } });
    },
  };

  // ── The jobs ──
  for (const spec of LIVE) {
    const c = custByName(spec.who);
    if (!c) { counts.problems.push(`${spec.id}: no customer ${spec.who}`); continue; }
    const v = c.vehicles[spec.car || 0];
    busy.add(v.id);
    const internal = c.cls === 'internal';
    const pref = internal || c.sub === 'insurance' ? ['genuine'] : ['genuine', 'after_market'];
    const j = { spec, c, v, internal, pref, keys: spec.jobs, option: pref.length > 1 && rng.chance(0.4) ? 'after_market' : 'genuine',
      odo: Math.max(v.lastOdo || 0, v.odoNow) + rng.int(60, 900) };
    const targets = resolveTimes(spec.steps.map(([when]) => when), now);
    try {
      for (let k = 0; k < spec.steps.length; k++) {
        const [, action, arg] = spec.steps[k];
        j.when = targets[k];
        await act[action](j, arg);
        const next = k + 1 < spec.steps.length ? targets[k + 1] : now;
        await shiftJob(q, W, j.woId, (next - targets[k]) / 1000);
      }
      counts.live_jobs++;
      log(`  ${spec.id} ${spec.who}: ${spec.steps.at(-1)[1]}`);
    } catch (err) {
      counts.problems.push(`${spec.id} (${spec.who}): ${err.message}`);
      log(`  ${spec.id} FAILED: ${err.message}`);
      // Whatever was done stays, moved to roughly its time.
      if (j.woId) await shiftJob(q, W, j.woId, 60 * 30).catch(() => {});
    }
  }

  // ── Enquiries (each opens its work order — the client's rule) ──
  for (const l of LEADS) {
    const ex = l.existing ? custByName(l.existing) : null;
    const ev = ex?.vehicles[0];
    const body = ex
      ? { customer_id: ex.id, contact_name: ex.full_name, contact_phone: ex.phone, contact_email: ex.email, emirate: ex.emirate || 'Dubai', vehicle_make: ev.make, vehicle_model: ev.model,
          vehicle_year: ev.year, vehicle_plate: ev.plate_number }
      : { contact_name: l.contact_name, contact_phone: l.phone, contact_email: l.email || null, emirate: l.emirate, vehicle_make: l.make, vehicle_model: l.model, vehicle_year: l.year,
          ...(l.plate ? { vehicle_plate: l.plate } : {}) };
    Object.assign(body, { enquiry_type: l.type, description: l.desc, source_channel: l.source, contact_method: l.method, ...(l.pref ? { parts_preference: l.pref } : {}) });
    try {
      const r = await must(`enquiry ${body.contact_name}`, 'POST', '/enquiries', T.advisor2, body);
      const enqId = r.data.id; const woId = r.work_order?.id;
      if (l.nurture) await must('nurture', 'PUT', `/enquiries/${enqId}`, T.advisor2, { status: 'nurture', follow_up_at: `${sqlD(addDays(now, l.nurture))} 10:00:00` });
      if (l.lost) await must('lost', 'POST', `/enquiries/${enqId}/lost`, T.advisor2, { lost_reason: l.lost, lost_notes: 'Found a cheaper quote elsewhere.' });
      if (l.bookInDays) {
        let d = addDays(startOfDay(now), l.bookInDays); while (!isWorkingDay(d)) d = addDays(d, 1);
        await must('booking from enquiry', 'POST', '/appointments', T.advisor2, { enquiry_id: enqId, appointment_date: sqlD(d), appointment_time: '09:00', slot_duration_min: 180, service_category: 'general_maintenance', source: 'call_centre' });
      }
      // Move the lead (and its work order) to when it came in.
      const back = Math.max(0, (now - workAgo(l.ago, now)) / 1000);
      if (woId) await shiftJob(q, W, woId, back);
      else await q('UPDATE enquiries SET created_at = created_at - INTERVAL ? SECOND, updated_at = updated_at - INTERVAL ? SECOND WHERE id = ?', [back, back, enqId]);
      await q(`UPDATE crm_tasks SET created_at = created_at - INTERVAL ? SECOND WHERE workshop_id = ? AND related_type = 'enquiry' AND related_id = ?`, [back, W, enqId]);
      if (!l.lost) counts.enquiries_open++;
    } catch (err) { counts.problems.push(`enquiry ${body.contact_name}: ${err.message}`); }
  }

  // ── Bookings: today's arrivals still to come, and the next 14 days ──
  const free = ctx.vehicles.filter(v => !busy.has(v.id));
  const pickCar = () => { const v = rng.pick(free.filter(x => !busy.has(x.id))); busy.add(v.id); return v; };
  const services = [['general_maintenance', 'Routine service', 60], ['oil_change', 'Oil & filter change', 60], ['brake_repair', 'Brake check — noise when stopping', 90],
    ['other', 'AC not cooling well', 90], ['tire_service', 'Four new tyres and alignment', 90], ['diagnostic', 'Check engine light', 60], ['bodywork', 'Scratch repair — front bumper', 240]];
  const book = async (d, hh, mm, v, status) => {
    const [cat, notes, dur] = rng.pick(services);
    const r = await call('POST', '/appointments', T.advisor2, { customer_id: v.customer.id, vehicle_id: v.id, appointment_date: sqlD(d),
      appointment_time: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`, slot_duration_min: dur, service_category: cat, notes,
      source: rng.weighted([['call_centre', 5], ['self_service', 2], ['app', 1]]) });
    if (r.status !== 201) { counts.problems.push(`booking ${sqlD(d)} ${hh}:${mm}: HTTP ${r.status} ${r.json?.message || ''}`); return false; }
    if (status === 'confirmed') await call('PATCH', `/appointments/${r.json.appointment.id}/status`, T.advisor2, { status: 'confirmed' });
    await q('UPDATE appointments SET created_at = ? WHERE id = ?', [sqlDT(addDays(d, -rng.int(1, 6)) > now ? addMin(now, -rng.int(60, 600)) : addDays(d, -rng.int(1, 6))), r.json.appointment.id]);
    return true;
  };
  // Today: the slots still ahead (from the next half hour to 17:30).
  let slot = addMin(now, 60); slot.setMinutes(slot.getMinutes() < 30 ? 30 : 60, 0, 0);
  for (let i = 0; i < 6 && slot <= at(now, 17, 30); i++) {
    if (await book(now, slot.getHours(), slot.getMinutes(), pickCar(), i < 2 ? 'confirmed' : 'pending')) counts.bookings_today++;
    slot = addMin(slot, rng.pick([30, 60, 60, 90]));
  }
  for (let dd = 1; dd <= 14; dd++) {
    const d = addDays(startOfDay(now), dd);
    if (!isWorkingDay(d)) continue;
    const n = dd <= 3 ? rng.int(3, 4) : dd <= 7 ? rng.int(2, 3) : rng.int(0, 2);
    const times = rng.shuffle([[8, 0], [8, 30], [9, 0], [10, 0], [11, 0], [12, 30], [14, 0], [15, 30], [16, 30]]).slice(0, n);
    for (const [hh, mm] of times) if (await book(d, hh, mm, pickCar(), dd <= 2 ? 'confirmed' : 'pending')) counts.bookings_upcoming++;
  }

  // Numbers carry the day they were issued: a job moved back to Saturday gets a Saturday WO / JC / EST number.
  counts.renumbered = await restampNumbers(q, W);

  // Who is doing what right now (the dashboard's technician tiles).
  await q(`UPDATE mechanics m SET m.status = CASE
      WHEN EXISTS (SELECT 1 FROM technician_time_logs l WHERE l.mechanic_id = m.id AND l.clock_out IS NULL) THEN 'busy'
      WHEN EXISTS (SELECT 1 FROM job_card_tasks t JOIN work_orders wo ON wo.id = t.work_order_id WHERE t.mechanic_id = m.id AND t.status IN ('open','in_progress','paused') AND wo.status NOT IN ('completed','cancelled')) THEN 'busy'
      ELSE 'available' END WHERE m.workshop_id = ?`, [W]);
  await q("UPDATE mechanics SET status = 'on_break' WHERE workshop_id = ? AND full_name = 'Anil Thomas'", [W]);
  return counts;
}

/**
 * The API numbers everything with today's date (WO-20261123-…); a job moved
 * back in time gets the date of the day it now starts on, in its numbers and
 * in every text that quotes them (notifications, history notes, tasks…).
 */
async function restampNumbers(q, W) {
  const today = sqlD(new Date()).replace(/-/g, '');
  const pairs = [];
  const plan = async (table, col, re) => {
    for (const r of await q(`SELECT id, \`${col}\` n, DATE_FORMAT(created_at, '%Y%m%d') d FROM \`${table}\` WHERE workshop_id = ? AND \`${col}\` LIKE ?`, [W, `%-${today}-%`])) {
      if (r.d === today || !re.test(r.n)) continue;
      const next = r.n.replace(`-${today}-`, `-${r.d}-`);
      const [clash] = await q(`SELECT id FROM \`${table}\` WHERE \`${col}\` = ?`, [next]);
      if (clash) continue;
      await q(`UPDATE \`${table}\` SET \`${col}\` = ?, updated_at = updated_at WHERE id = ?`, [next, r.id]);
      pairs.push([r.n, next]);
    }
  };
  await plan('work_orders', 'work_order_number', /^WO-\d{8}-\d{4}$/);
  await plan('job_cards', 'job_card_number', /^JC-\d{8}-\d{5}$/);
  await plan('service_estimates', 'estimate_number', /^S?EST-\d{8}-\d{4}$/);
  await plan('enquiries', 'enquiry_number', /^ENQ-\d{8}-\d{4}$/);
  const texts = { user_notifications: ['title', 'body', 'link'], notifications: ['message'], work_orders: ['description', 'notes', 'cancellation_reason'],
    crm_tasks: ['title', 'details'], wip_ledger: ['description'], invoices: ['notes'], customer_activities: ['subject', 'body'], enquiries: ['lost_notes'],
    material_requisitions: ['notes'], estimate_consents: ['consent_text'], service_estimates: ['customer_notes'] };
  const have = new Set((await q(`SELECT CONCAT(TABLE_NAME, '.', COLUMN_NAME) k FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()`)).map(r => r.k));
  for (const [oldN, newN] of pairs) {
    for (const [t, cols] of Object.entries(texts)) {
      for (const c of cols.filter(x => have.has(`${t}.${x}`))) {
        const dt = have.has(`${t}.updated_at`) ? ', updated_at = updated_at' : '';
        await q(`UPDATE \`${t}\` SET \`${c}\` = REPLACE(\`${c}\`, ?, ?)${dt} WHERE workshop_id = ? AND \`${c}\` LIKE ?`, [oldN, newN, W, `%${oldN}%`]);
      }
    }
    await q(`UPDATE work_order_status_logs l JOIN work_orders w ON w.id = l.work_order_id SET l.note = REPLACE(l.note, ?, ?)
              WHERE w.workshop_id = ? AND l.note LIKE ?`, [oldN, newN, W, `%${oldN}%`]);
  }
  return pairs.length;
}

/** Log every staff user in once (the login limiter allows 10 tries / 15 min per user). */
export async function loginAll(ctx, password) {
  const tokens = {};
  for (const [key, u] of Object.entries(ctx.users)) {
    if (u.role === 'mechanic') continue;
    const r = await call('POST', '/auth/login', null, { username: u.username, password });
    if (r.status !== 200 || !r.json?.data?.token) {
      throw new Error(`login ${u.username}: HTTP ${r.status} ${r.json?.message || ''} — is the API at ${process.env.DEMO_API || 'http://localhost:4100/api'} using this database?`);
    }
    tokens[key] = r.json.data.token;
  }
  return tokens;
}

export { r2, at };
