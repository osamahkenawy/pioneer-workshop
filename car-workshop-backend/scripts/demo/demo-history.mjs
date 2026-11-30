// About three months of finished jobs, written straight into the database
// with past dates (the API stamps NOW() on everything it writes). Each job is
// the whole chain the app would have left behind — work order, physical and
// technical inspection, estimate (priced by the Store, approved through the
// link), main job card, MRN, time booked, quality check, invoice, payment,
// collection call, gate pass, status history — so a closed job opened from a
// list reads complete in the 7-step panel. Then the customer side: enquiries,
// bookings, the follow-up calls, surveys, complaints, warranty claims,
// reminders, tasks, activities, customer messages and the technicians' KPIs.
import crypto from 'crypto';
import {
  insertOne, insertMany, sqlDT, sqlD, addMin, addDays, at, startOfDay, isWorkingDay, workAdd, makeRng, r2, VAT,
} from './demo-common.mjs';
import { JOBS, JOB_MIX, PARTS, QC_OK, QC_COMMENTS, NPS_REASONS } from './demo-data.mjs';

const HISTORY_DAYS = 92;
const tok = (n = 32) => crypto.randomBytes(n).toString('hex');
const ymd = d => sqlD(d).replace(/-/g, '');

/** Unique business numbers (several are unique across every workshop). */
export async function numberFactory(q, rng) {
  const taken = {
    wo: new Set((await q('SELECT work_order_number n FROM work_orders')).map(r => r.n)),
    jc: new Set((await q('SELECT job_card_number n FROM job_cards')).map(r => r.n)),
    est: new Set((await q('SELECT estimate_number n FROM service_estimates')).map(r => r.n)),
    gp: new Set((await q('SELECT gate_pass_number n FROM gate_passes')).map(r => r.n)),
    mr: new Set((await q('SELECT req_number n FROM material_requisitions')).map(r => r.n)),
    enq: new Set(), cmp: new Set(),
  };
  const make = (kind, fn) => { for (;;) { const n = fn(); if (!taken[kind].has(n)) { taken[kind].add(n); return n; } } };
  return {
    wo: d => make('wo', () => `WO-${ymd(d)}-${rng.int(1000, 9999)}`),
    jc: d => make('jc', () => `JC-${ymd(d)}-${rng.int(10000, 99999)}`),
    est: (d, kind = 'main') => make('est', () => `${kind === 'supplementary' ? 'SEST' : 'EST'}-${ymd(d)}-${rng.int(1000, 9999)}`),
    gp: d => make('gp', () => `GP-${d.getTime().toString(36).toUpperCase()}-${rng.int(100, 999)}`),
    mr: d => make('mr', () => `MR-${(d.getTime() + rng.int(0, 999)).toString(36).toUpperCase()}-${rng.int(100, 999)}`),
    enq: d => make('enq', () => `ENQ-${ymd(d)}-${rng.int(1000, 9999)}`),
    cmp: d => make('cmp', () => `CMP-${ymd(d)}-${rng.int(1000, 9999)}`),
  };
}

const MIX_OF = v => {
  if (v.profile === 'corporate') return /Hiace|Urvan/.test(v.model) ? 'bus' : /L200/.test(v.model) ? 'fleet4x4' : 'leasing';
  return { taxi: 'taxi', fleet4x4: 'fleet4x4', bus: 'bus', leasing: 'leasing', private: 'private', insurance: 'insurance' }[v.profile] || 'private';
};
const VISIT_WEIGHT = { taxi: 4, fleet4x4: 2.4, bus: 2.4, leasing: 1.5, corporate: 1.6, private: 1, insurance: 0.5 };
const MIN_GAP_DAYS = { taxi: 9, fleet4x4: 12, bus: 14, leasing: 18, corporate: 16, private: 24, insurance: 60 };

/** The lines of one job: labour, its parts in the chosen category, consumables. */
export function jobLines(jobKey, option) {
  const j = JOBS[jobKey];
  const lines = [{ job_name: j.name, line_type: 'labour', description: j.labour[0], quantity: 1, unit_price: j.labour[1] }];
  for (const [pk, qty] of j.parts) {
    const [desc, gpn, apn, gp, ap] = PARTS[pk];
    lines.push({ job_name: j.name, line_type: 'parts', description: desc, quantity: qty, part_key: pk, genuine_price: gp, aftermarket_price: ap,
      genuine_part_number: gpn, aftermarket_part_number: apn, option, unit_price: option === 'after_market' ? ap : gp, part_number: option === 'after_market' ? apn : gpn });
  }
  for (const [desc, price] of j.consumables || []) lines.push({ job_name: j.name, line_type: 'consumable', description: desc, quantity: 1, unit_price: price });
  return lines;
}
export const itemName = l => l.line_type === 'parts'
  ? `${l.description} (${l.option === 'after_market' ? 'After-Market' : 'Genuine'} · P/N ${l.part_number})` : l.description;

/** Plans the jobs (who, what, when) — nothing written yet. */
function planJobs(ctx, rng, now) {
  const first = startOfDay(addDays(now, -HISTORY_DAYS));
  const days = [];
  for (let d = first; d < startOfDay(now); d = addDays(d, 1)) if (isWorkingDay(d)) days.push(d);
  const lastVisit = new Map();
  const jobs = [];
  days.forEach((day, i) => {
    const progress = i / days.length;
    const dow = day.getDay();
    const rate = (3.6 + 3.6 * progress) * (dow === 0 ? 0.7 : dow === 6 ? 0.9 : 1);
    const n = Math.max(2, Math.min(10, Math.round(rate + (rng.next() - 0.5) * 3)));
    for (let k = 0; k < n; k++) {
      const pool = ctx.vehicles.filter(v => {
        const last = lastVisit.get(v.id);
        return !last || (day - last) / 864e5 >= MIN_GAP_DAYS[v.profile];
      });
      if (!pool.length) continue;
      const v = rng.weighted(pool.map(x => [x, VISIT_WEIGHT[x.profile] || 1]));
      lastVisit.set(v.id, day);
      const mix = JOB_MIX[MIX_OF(v)];
      const main = rng.weighted(mix);
      const keys = [main];
      if (MIX_OF(v) !== 'insurance' && rng.chance(0.28)) { const extra = rng.weighted(mix); if (!keys.includes(extra)) keys.push(extra); }
      if (['private', 'taxi', 'leasing'].includes(MIX_OF(v)) && rng.chance(0.08) && !keys.includes('wipers')) keys.push('wipers');
      const arrival = rng.chance(0.82) ? addMin(at(day, 7, 40), rng.int(0, 210)) : addMin(at(day, 13, 0), rng.int(0, 160));
      jobs.push({ v, keys, arrival });
    }
  });
  return jobs;
}

/** Times of each step of a finished job (working hours only). */
function timeline(job, rng) {
  const internal = job.v.customer.cls === 'internal';
  const hours = job.keys.reduce((s, k) => s + JOBS[k].hours, 0);
  const t = {};
  t.open = job.arrival;
  t.ack = internal ? t.open : workAdd(t.open, rng.int(8, 25));
  t.tiStart = workAdd(t.ack, rng.int(10, 40));
  t.tiDone = workAdd(t.tiStart, rng.int(20, 60));
  t.est = workAdd(t.tiDone, rng.int(8, 25));
  t.priced = workAdd(t.est, rng.int(12, 50));
  t.sent = workAdd(t.priced, rng.int(4, 20));
  t.approved = workAdd(t.sent, internal ? rng.int(10, 60) : rng.int(15, 200));
  t.mrn = workAdd(t.approved, rng.int(5, 20));
  t.issued = workAdd(t.mrn, rng.int(10, 45));
  t.assign = workAdd(t.approved, rng.int(10, 35));
  t.start = workAdd(t.issued > t.assign ? t.issued : t.assign, rng.int(5, 40));
  t.done = workAdd(t.start, Math.round(hours * 60 * (0.85 + rng.next() * 0.4)));
  t.qc = workAdd(t.done, rng.int(15, 80));
  t.contact = workAdd(t.qc, rng.int(5, 40));
  t.collect = workAdd(t.contact, rng.chance(0.75) ? rng.int(30, 150) : rng.int(180, 600));
  return t;
}

export async function buildHistory(q, ctx, { now = new Date(), numbers }) {
  const rng = makeRng(4242);
  const W = ctx.W;
  const U = ctx.users;
  const advisors = [U.advisor, U.advisor2];
  const inspectors = [U.supervisor, U.foreman];
  const qcBy = [U.supervisor, U.supervisor, U.foreman, U.leader1, U.leader2];
  const counts = { work_orders: 0, invoices: 0, cancelled: 0 };

  const plans = planJobs(ctx, rng, now)
    .map(p => ({ ...p, t: timeline(p, rng) }))
    .filter(p => p.t.collect < addMin(now, -45)); // still open → the live jobs cover that
  plans.sort((a, b) => a.t.assign - b.t.assign);
  let invNo = 0;
  for (const p of plans) p.invoiceNumber = `INV-${String(++invNo).padStart(4, '0')}`;
  plans.sort((a, b) => a.t.open - b.t.open);

  const odoOf = (v, d) => Math.max(500, Math.round(v.odoNow - ((now - d) / 864e5) * v.daily - rng.int(0, 40)));
  const load = new Map();
  const techFor = type => {
    const ok = ctx.mechanics.filter(m => m.skills.includes(type));
    const m = rng.weighted((ok.length ? ok : ctx.mechanics).map(x => [x, 1 / (1 + (load.get(x.id) || 0)) ** 2]));
    load.set(m.id, (load.get(m.id) || 0) + 1);
    return m;
  };
  const bayFor = dept => ctx.bays[{ body_paint: rng.pick([5, 6]), tyres: 7, electrical: rng.pick([3, 4]), mechanical: rng.pick([0, 1, 2]) }[dept] ?? 1];

  const done = [];
  for (const p of plans) {
    const { v, keys, t } = p;
    const c = v.customer;
    const internal = c.cls === 'internal';
    const advisor = rng.pick(advisors);
    const main = JOBS[keys[0]];
    const tech = techFor(main.type);
    const leader = ctx.users[tech.team];
    const inspector = rng.pick(inspectors);
    const pref = internal || c.sub === 'insurance' ? ['genuine'] : ['genuine', 'after_market'];
    const option = pref.length === 1 ? 'genuine' : (rng.chance(0.45) ? 'after_market' : 'genuine');
    // The customer sometimes declines a second job.
    const declined = keys.length > 1 && !internal && rng.chance(0.18) ? keys[keys.length - 1] : null;
    const lines = keys.flatMap(k => jobLines(k, option).map(l => ({ ...l, jobKey: k, approved: k !== declined })));
    const approvedLines = lines.filter(l => l.approved);
    const sum = ls => r2(ls.reduce((s, l) => s + l.quantity * l.unit_price, 0));
    const subtotal = sum(approvedLines);
    const vat = r2(subtotal * VAT / 100);
    const total = r2(subtotal + vat);
    const odo = odoOf(v, t.open);
    const payer = internal ? (c.sub === 'insurance' ? 'insurance' : 'fleet') : c.sub === 'insurance' ? 'insurance' : c.sub === 'fleet' ? 'corporate' : 'self_pay';
    const onAccount = payer !== 'self_pay';
    const channel = internal && c.sub === 'fleet' && rng.chance(0.5) ? 'fleet_link'
      : internal ? 'advisor' : rng.weighted([['advisor', 7], ['whatsapp', 1.4], ['website', 1], ['social', 0.4]]);
    const woNumber = numbers.wo(t.open);
    const jcNumber = numbers.jc(t.ack);
    const estNumber = numbers.est(t.est);
    const gpNumber = numbers.gp(t.collect);
    const dept = main.dept;
    const bay = bayFor(dept);

    // Paid: walk-ins at collection; accounts monthly (older than ~3 weeks), else outstanding.
    const ageDays = (now - t.collect) / 864e5;
    let invStatus = 'paid', paidAt = t.collect, payMethod = rng.weighted([['card', 6], ['cash', 2.5], ['bank_transfer', 1]]);
    if (onAccount) {
      if (ageDays > 24) { invStatus = 'paid'; paidAt = addDays(new Date(t.collect.getFullYear(), t.collect.getMonth() + 1, rng.int(5, 12), 11, 0), 0); payMethod = 'bank_transfer'; if (paidAt > now) { invStatus = 'sent'; paidAt = null; } }
      else { invStatus = 'sent'; paidAt = null; payMethod = null; }
      if (payer === 'corporate' && invStatus === 'sent' && ageDays > 14 && rng.chance(0.5)) invStatus = 'overdue';
    }

    const woId = await insertOne(q, 'work_orders', {
      workshop_id: W, work_order_number: woNumber, customer_id: c.id, vehicle_id: v.id, odometer_in: odo, intake_channel: channel,
      intake_customer_class: c.cls, intake_customer_subcategory: c.sub, mechanic_id: tech.id, service_bay_id: bay.id,
      customer_name: c.full_name, customer_phone: c.phone || null, customer_email: c.email || null,
      work_order_type: 'standard', service_category: main.cat, description: keys.map(k => JOBS[k].complaint).join(' '),
      started_at: sqlDT(t.start), completed_at: sqlDT(t.collect), payment_method: onAccount ? 'credit' : 'cash', payer_type: payer,
      payment_status: invStatus === 'paid' ? 'paid' : 'pending', cash_amount: subtotal, cash_collected: !onAccount ? total : 0,
      cash_collected_at: !onAccount ? sqlDT(t.collect) : null, service_fee: 0, discount: 0, billing_basis: 'itemised',
      customer_approved_at: sqlDT(t.approved), customer_approval_channel: 'estimate', customer_approved_total: total,
      total_amount: total, vat_rate: VAT, vat_amount: vat, net_payable: total, status: 'completed', priority: rng.chance(0.06) ? 'urgent' : 'normal',
      estimated_completion_at: sqlDT(workAdd(t.start, Math.round(keys.reduce((s, k) => s + JOBS[k].hours, 0) * 60) + 60)),
      service_status_token: tok(32), created_at: sqlDT(t.open), updated_at: sqlDT(t.collect),
      intake_inspection_at: internal ? null : sqlDT(t.ack), job_card_signed_at: sqlDT(t.ack), diagnosed_at: sqlDT(t.tiDone),
      estimate_approved_at: sqlDT(t.approved), invoiced_at: sqlDT(t.assign), odometer_at_service: odo,
      parts_preference: pref.join(','), job_types: JSON.stringify([...new Set(keys.map(k => JOBS[k].type))]),
      mechanic_rating: rng.chance(0.3) ? rng.weighted([[5, 6], [4, 3], [3, 1]]) : null,
    });
    counts.work_orders++;
    const jcId = await insertOne(q, 'job_cards', {
      workshop_id: W, job_card_number: jcNumber, work_order_id: woId, title: 'Inspection job card', customer_id: c.id, vehicle_id: v.id,
      vehicle_plate: v.plate_number, service_bay_id: bay.id, foreman_id: U.foreman.id, mechanic_id: tech.id, department: dept, status: 'billed',
      started_at: sqlDT(t.start), completed_at: sqlDT(t.done), qc_passed_at: sqlDT(t.qc), qc_inspector_id: null,
      labour_cost: sum(approvedLines.filter(l => l.line_type === 'labour')), parts_cost: sum(approvedLines.filter(l => l.line_type !== 'labour')),
      total_cost: subtotal, wip_opened_at: sqlDT(t.ack), wip_closed_at: sqlDT(t.collect), created_by: advisor.id, created_at: sqlDT(t.ack), updated_at: sqlDT(t.collect),
    });

    // Physical inspection (external), technical inspection, estimate.
    if (!internal) {
      await insertOne(q, 'vehicle_inspections', {
        workshop_id: W, work_order_id: woId, job_card_id: null, vehicle_id: v.id, customer_id: c.id, inspection_type: 'intake', entry_mode: 'form',
        customer_name: c.full_name, customer_phone: c.phone, customer_email: c.email || null, vehicle_year: String(v.year), vehicle_make: v.make,
        vehicle_model: v.model, vin: v.vin, plate_number: v.plate_number, odometer: odo, marks: JSON.stringify([]), notes: rng.chance(0.3) ? 'Minor scratches on the rear bumper noted with the customer.' : null,
        customer_present: 1, signed_by_name: c.full_name, signed_at: sqlDT(t.ack), signed_via: 'on_site', status: 'completed',
        inspected_by: advisor.id, completed_at: sqlDT(t.ack), created_at: sqlDT(addMin(t.ack, -8)), updated_at: sqlDT(t.ack),
      });
    }
    const serviceLines = keys.map(k => ({
      job: JOBS[k].name, service_type: JOBS[k].type, labour: JOBS[k].labour[0], hours: JOBS[k].hours,
      parts: JOBS[k].parts.map(([pk, qty]) => ({ description: PARTS[pk][0], part_number: PARTS[pk][1], quantity: qty })), notes: null,
    }));
    await insertOne(q, 'technical_inspections', {
      workshop_id: W, work_order_id: woId, job_card_id: jcId, status: 'completed', service_lines: JSON.stringify(serviceLines),
      inspected_by: inspector.id, completed_by: inspector.id, completed_at: sqlDT(t.tiDone), created_at: sqlDT(t.tiStart), updated_at: sqlDT(t.tiDone),
    });
    const estSub = sum(lines);
    const estId = await insertOne(q, 'service_estimates', {
      workshop_id: W, estimate_number: estNumber, kind: 'main', customer_id: c.id, vehicle_id: v.id, customer_name: c.full_name,
      customer_type: internal ? 'internal_fleet' : c.sub === 'insurance' ? 'insurance' : c.sub === 'fleet' ? 'credit' : 'retail_cash',
      vehicle_plate: v.plate_number, vehicle_vin: v.vin, subtotal_labour: sum(lines.filter(l => l.line_type === 'labour')),
      subtotal_parts: sum(lines.filter(l => l.line_type !== 'labour')), vat_rate: VAT, vat_amount: r2(estSub * VAT / 100), total_amount: r2(estSub * (1 + VAT / 100)),
      status: 'converted', approval_token: tok(32), approval_token_expires_at: sqlDT(addDays(t.sent, 14)), sent_to_customer_at: sqlDT(t.sent),
      customer_approved_at: sqlDT(t.approved), valid_until: sqlD(addDays(t.sent, 14)), work_order_id: woId, intake_work_order_id: woId,
      estimate_format: pref.length === 2 ? 'both' : 'genuine', parts_preference: pref.join(','), advisor_id: advisor.id, created_by: advisor.id,
      created_at: sqlDT(t.est), updated_at: sqlDT(t.approved),
    });
    const itemRows = [];
    let sort = 0;
    for (const l of lines) {
      const isPart = l.line_type === 'parts';
      const lineId = await insertOne(q, 'estimate_lines', {
        estimate_id: estId, workshop_id: W, line_type: l.line_type, description: l.description, job_name: l.job_name, part_number: isPart ? l.part_number : null,
        quantity: l.quantity, unit_cost: 0, unit_price: l.unit_price,
        genuine_price: isPart ? l.genuine_price : null, genuine_available: isPart ? 1 : null,
        aftermarket_price: isPart && pref.includes('after_market') ? l.aftermarket_price : null, aftermarket_available: isPart && pref.includes('after_market') ? 1 : null,
        genuine_part_number: isPart ? l.genuine_part_number : null, aftermarket_part_number: isPart && pref.includes('after_market') ? l.aftermarket_part_number : null,
        part_option: isPart && l.approved ? l.option : null, priced_by: isPart ? U.store.id : null, priced_at: isPart ? sqlDT(t.priced) : null,
        customer_status: l.approved ? 'approved' : 'rejected', sort_order: sort++, created_at: sqlDT(t.est),
        customer_responded_at: sqlDT(t.approved), customer_responded_by: c.full_name, response_channel: internal ? 'email' : rng.pick(['email', 'whatsapp', 'in_person']),
      });
      if (l.approved) itemRows.push({ work_order_id: woId, job_card_id: null, name: itemName(l), item_type: l.line_type, estimate_line_id: lineId, quantity: l.quantity, unit_price: l.unit_price, notes: null });
    }
    await insertMany(q, 'work_order_items', itemRows);

    // MRN and issue (jobs with parts).
    const partLines = approvedLines.filter(l => l.line_type === 'parts');
    if (partLines.length) {
      const reqId = await insertOne(q, 'material_requisitions', {
        workshop_id: W, req_number: numbers.mr(t.mrn), job_card_id: jcId, requested_by: leader.id, status: 'issued', notes: null,
        created_at: sqlDT(t.mrn), updated_at: sqlDT(t.issued) });
      await insertMany(q, 'material_requisition_items', partLines.map(l => ({
        requisition_id: reqId, part_number: l.part_number, description: l.description, quantity_requested: l.quantity, quantity_issued: l.quantity,
        unit_cost: r2(l.unit_price * (l.option === 'after_market' ? 0.55 : 0.64)), status: 'issued', availability: 'available', expected_date: null,
        checked_by: U.store.id, checked_at: sqlDT(t.issued), created_at: sqlDT(t.mrn) })));
    }

    // Time booked: one or two sessions.
    const logs = [];
    if ((t.done - t.start) / 60000 > 240 && rng.chance(0.6)) {
      const mid = addMin(t.start, Math.round((t.done - t.start) / 120000));
      const midEnd = mid.getDate() === t.start.getDate() ? mid : at(t.start, 18, 30);
      logs.push({ clock_in: t.start, clock_out: midEnd, end_reason: 'pause', pause_reason: rng.pick(['break', 'waiting_parts', 'other_job']) });
      logs.push({ clock_in: workAdd(midEnd, rng.int(20, 50)), clock_out: t.done, end_reason: 'stop', pause_reason: null });
    } else logs.push({ clock_in: t.start, clock_out: t.done, end_reason: 'stop', pause_reason: null });
    await insertMany(q, 'technician_time_logs', logs.map(l => ({
      workshop_id: W, job_card_id: jcId, job_card_line_id: null, task_id: null, mechanic_id: tech.id, mechanic_name: tech.name,
      clock_in: sqlDT(l.clock_in), clock_out: sqlDT(l.clock_out), end_reason: l.end_reason, pause_reason: l.pause_reason, end_note: null, activity_notes: null, created_at: sqlDT(l.clock_in) })));

    // Quality check.
    const comment = rng.pick(QC_COMMENTS);
    const inspectorQc = rng.pick(qcBy);
    await insertOne(q, 'qc_checklists', {
      workshop_id: W, job_card_id: jcId, inspector_id: inspectorQc.id,
      checklist_items: JSON.stringify(QC_OK.map(i => i.key === 'other_issues' ? { ...i, notes: comment } : i)),
      overall_result: 'passed', inspector_notes: comment || null, inspected_at: sqlDT(t.qc) });
    await q('UPDATE job_cards SET qc_inspector_id = ?, qc_notes = ? WHERE id = ?', [inspectorQc.id, comment || null, jcId]);

    // Invoice, payment, collection call, gate pass.
    const invId = await insertOne(q, 'invoices', {
      workshop_id: W, work_order_id: woId, invoice_number: p.invoiceNumber, customer_id: c.id, subtotal, discount_amount: 0, discount_type: 'fixed',
      tax_rate: VAT, tax_amount: vat, total_amount: total, amount_paid: invStatus === 'paid' ? total : 0, currency: 'AED', status: invStatus,
      invoice_type: 'invoice', payment_method: payMethod, paid_at: paidAt ? sqlDT(paidAt) : null,
      due_date: sqlD(addDays(t.assign, onAccount ? 30 : 0)), notes: null, created_by: advisor.id, created_at: sqlDT(t.assign), updated_at: sqlDT(paidAt || t.collect),
    });
    await insertMany(q, 'invoice_items', itemRows.map(i => ({
      invoice_id: invId, item_type: i.item_type === 'labour' ? 'service' : 'parts', description: i.name, quantity: i.quantity, unit_price: i.unit_price,
      discount: 0, total: r2(i.quantity * i.unit_price), created_at: sqlDT(t.assign) })));
    counts.invoices++;
    await insertOne(q, 'work_order_contacts', { workshop_id: W, work_order_id: woId, channel: rng.pick(['phone', 'phone', 'whatsapp']), purpose: 'pickup', outcome: 'reached',
      note: rng.pick([null, 'Collecting after work', 'Driver will collect', 'Collecting this evening']), contacted_by: advisor.id, created_at: sqlDT(t.contact) });
    await insertOne(q, 'gate_passes', { workshop_id: W, gate_pass_number: gpNumber, job_card_id: jcId, work_order_id: woId, invoice_id: invId, customer_id: c.id,
      customer_name: c.full_name, vehicle_id: v.id, vehicle_plate: v.plate_number, odometer_out: odo + rng.int(2, 15), payment_confirmed: invStatus === 'paid' ? 1 : 0,
      qc_confirmed: 1, released_by: advisor.id, released_at: sqlDT(t.collect), status: 'released', created_at: sqlDT(t.collect) });

    // Status history and the assignment.
    const notes = [
      [t.open, 'pending', advisor.id, `Work order opened (${channel === 'fleet_link' ? 'fleet coordinator link' : channel === 'advisor' ? 'Service Advisor' : channel})`],
      [t.ack, 'pending', advisor.id, internal ? `Inspection job card ${jcNumber} opened — internal customer` : `Inspection job card ${jcNumber} opened — physical inspection acknowledged (signed by the customer at the car)`],
      [t.approved, 'estimate_approved', null, `Customer approved estimate ${estNumber}${declined ? ' (partly)' : ''}`],
      [t.assign, 'assigned', leader.id, `${keys.filter(k => k !== declined).map(k => JOBS[k].name).join(', ')} assigned to ${tech.name}`],
      [t.start, 'in_progress', leader.id, 'Work started'],
      [t.done, 'inspection', leader.id, `Job done on ${jcNumber} — ready for the quality check`],
      [t.qc, 'ready_for_pickup', inspectorQc.id, 'Quality check passed — ready for collection'],
      [t.collect, 'completed', advisor.id, `Gate pass ${gpNumber} released — job closed`],
    ];
    await insertMany(q, 'work_order_status_logs', notes.map(([d, status, by, note]) => ({ work_order_id: woId, status, changed_by: by, note, created_at: sqlDT(d) })));
    await insertOne(q, 'work_order_assignments', { work_order_id: woId, mechanic_id: tech.id, assigned_by: leader.id, assigned_at: sqlDT(t.assign),
      scheduled_start_at: sqlDT(t.start), scheduled_end_at: sqlDT(addMin(t.done, 30)), accepted_at: sqlDT(t.start), is_current: 1 });

    done.push({ woId, jcId, invId, estId, v, c, keys, t, tech, advisor, total, odo, internal, payer, woNumber, invStatus });
  }

  // The cars' latest readings and the technicians' totals follow the history.
  for (const v of ctx.vehicles) {
    const last = done.filter(d => d.v.id === v.id).at(-1);
    v.lastOdo = last ? last.odo : null;
    v.history = done.filter(d => d.v.id === v.id);
    if (last) await q('UPDATE vehicles SET mileage = ? WHERE id = ?', [last.odo, v.id]);
  }
  for (const m of ctx.mechanics) {
    const n = done.filter(d => d.tech.id === m.id).length;
    await q('UPDATE mechanics SET total_jobs_completed = ? WHERE id = ?', [n + 140 + (m.id % 7) * 23, m.id]);
  }
  // A customer exists before their first visit.
  await q(`UPDATE customers c JOIN (SELECT customer_id, MIN(created_at) f FROM work_orders WHERE workshop_id = ? GROUP BY customer_id) x ON x.customer_id = c.id
             SET c.created_at = LEAST(c.created_at, DATE_SUB(x.f, INTERVAL 3 DAY)) WHERE c.workshop_id = ?`, [W, W]);

  ctx.history = done;
  await buildCustomerSide(q, ctx, { now, numbers, rng, counts });
  return counts;
}

/** Enquiries, bookings, follow-ups, surveys, complaints, warranty, reminders, tasks, activities, messages, KPIs. */
async function buildCustomerSide(q, ctx, { now, numbers, rng, counts }) {
  const W = ctx.W, U = ctx.users, H = ctx.history;
  const ext = H.filter(h => !h.internal);
  const advisorOf = () => rng.pick([U.advisor, U.advisor2]);
  const sum1 = ls => r2(ls.reduce((s, l) => s + l.quantity * l.unit_price, 0));

  // ── Enquiries that became these jobs (source attribution) and lost ones ──
  const enquiryRows = [];
  for (const h of ext.filter(() => rng.chance(0.42))) {
    const at0 = workAdd(addDays(h.t.open, -rng.int(1, 6)), rng.int(0, 400));
    const src = rng.weighted([['search_discovery', 3], ['owned_repeat', 3], ['passing_local', 2], ['partner_referred', 1]]);
    const method = { search_discovery: rng.pick(['website_form', 'phone', 'whatsapp']), owned_repeat: rng.pick(['phone', 'whatsapp', 'reminder']), passing_local: 'walk_in', partner_referred: 'referral' }[src];
    const id = await insertOne(q, 'enquiries', {
      workshop_id: W, enquiry_number: numbers.enq(at0), customer_id: h.c.id, vehicle_id: h.v.id, contact_name: h.c.full_name, contact_phone: h.c.phone,
      contact_email: h.c.email || null, emirate: h.c.emirate || 'Dubai', vehicle_description: `${h.v.make} ${h.v.model} ${h.v.year}`, vehicle_make: h.v.make,
      vehicle_model: h.v.model, vehicle_year: h.v.year, vehicle_plate: h.v.plate_number, enquiry_type: JOBS[h.keys[0]].type === 'service' ? 'service' : JOBS[h.keys[0]].type === 'accident' ? 'accident' : JOBS[h.keys[0]].type === 'bodywork' ? 'bodywork' : JOBS[h.keys[0]].type === 'diagnostic' ? 'diagnostic' : 'repair',
      description: JOBS[h.keys[0]].complaint, quoted_amount: h.total, quoted_at: sqlDT(h.t.sent), source_channel: src, contact_method: method,
      payer_type: h.payer, status: 'converted', work_order_id: h.woId, converted_work_order_id: h.woId, converted_at: sqlDT(h.t.open),
      assigned_to: h.advisor.id, created_by: h.advisor.id, created_at: sqlDT(at0), updated_at: sqlDT(h.t.open), intake_origin: 'internal',
      service_requested: JOBS[h.keys[0]].name, parts_preference: 'genuine,after_market',
    });
    await q('UPDATE work_orders SET enquiry_id = ? WHERE id = ?', [id, h.woId]);
    enquiryRows.push(id);
  }
  const walkins = ctx.customers.filter(c => c.sub === 'walkin');
  const lostReasons = [['price', 4], ['timing', 2], ['went_elsewhere', 2], ['no_response', 3], ['not_needed', 1], ['location', 1]];
  for (let i = 0; i < 26; i++) {
    const c = rng.pick(walkins); const v = rng.pick(c.vehicles);
    const d = workAdd(at(addDays(now, -rng.int(4, 88)), 8, 0), rng.int(0, 500));
    const reason = rng.weighted(lostReasons);
    const job = rng.pick(['minor_service', 'brakes_front', 'ac_service', 'tyres', 'timing', 'ac_compressor', 'bumper']);
    const woNumber = numbers.wo(d);
    const woId = await insertOne(q, 'work_orders', {
      workshop_id: W, work_order_number: woNumber, customer_id: c.id, vehicle_id: v.id, intake_channel: rng.pick(['advisor', 'whatsapp', 'website']),
      intake_customer_class: 'external', intake_customer_subcategory: 'walkin', customer_name: c.full_name, customer_phone: c.phone, customer_email: c.email || null,
      service_category: JOBS[job].cat, description: JOBS[job].complaint, status: 'cancelled', cancelled_at: sqlDT(workAdd(d, rng.int(600, 3000))),
      cancellation_reason: `Enquiry closed: ${reason.replace('_', ' ')}`, billing_basis: 'itemised', service_status_token: tok(32),
      created_at: sqlDT(d), updated_at: sqlDT(d), payment_method: 'cash', payer_type: 'self_pay',
    });
    const id = await insertOne(q, 'enquiries', {
      workshop_id: W, enquiry_number: numbers.enq(d), customer_id: c.id, vehicle_id: v.id, contact_name: c.full_name, contact_phone: c.phone, contact_email: c.email || null,
      emirate: c.emirate || 'Dubai', vehicle_description: `${v.make} ${v.model} ${v.year}`, vehicle_make: v.make, vehicle_model: v.model, vehicle_year: v.year, vehicle_plate: v.plate_number,
      enquiry_type: JOBS[job].type === 'service' ? 'service' : JOBS[job].type === 'bodywork' ? 'bodywork' : 'repair', description: JOBS[job].complaint,
      quoted_amount: reason === 'price' ? r2(jobLines(job, 'genuine').reduce((s, l) => s + l.quantity * l.unit_price, 0) * 1.05) : null,
      source_channel: rng.weighted([['search_discovery', 4], ['passing_local', 2], ['owned_repeat', 1], ['partner_referred', 1]]),
      contact_method: rng.pick(['phone', 'whatsapp', 'website_form', 'email']), status: 'lost', lost_reason: reason,
      lost_notes: { price: 'Found a cheaper quote.', timing: 'Will come back next month.', went_elsewhere: 'Went to the dealer.', no_response: 'No answer after three follow-ups.', not_needed: 'Problem went away.', location: 'Too far from home.' }[reason],
      work_order_id: woId, assigned_to: advisorOf().id, created_by: advisorOf().id, created_at: sqlDT(d), updated_at: sqlDT(d), service_requested: JOBS[job].name,
    });
    await q('UPDATE work_orders SET enquiry_id = ? WHERE id = ?', [id, woId]);
    await insertMany(q, 'work_order_status_logs', [
      { work_order_id: woId, status: 'pending', changed_by: U.advisor.id, note: 'Work order opened with the enquiry', created_at: sqlDT(d) },
      { work_order_id: woId, status: 'cancelled', changed_by: U.advisor.id, note: `Enquiry closed: ${reason.replace('_', ' ')}`, created_at: sqlDT(workAdd(d, 900)) },
    ]);
    counts.cancelled++;
  }
  counts.enquiries_history = enquiryRows.length + 26;

  // ── Estimates the customer turned down (Step 6 "Reject all": the job closes, no work done) ──
  for (const [k, name, reason] of [['timing', 'Omar Haddad', 'Too expensive — will get it done next month.'], ['ac_compressor', 'Vikram Rao', 'Car is being sold.'],
    ['accident', 'Rania Khoury', 'Will claim through the agency instead.']]) {
    const c = ctx.customers.find(x => x.full_name === name); const v = c?.vehicles[0];
    if (!v) continue;
    const t0 = workAdd(at(addDays(now, -rng.int(12, 70)), 8, 0), rng.int(0, 240));
    const ack = workAdd(t0, 15), tiDone = workAdd(ack, 60), sent = workAdd(tiDone, 90), rejected = workAdd(sent, rng.int(120, 900));
    const advisor = advisorOf();
    const lines = jobLines(k, 'genuine');
    const sub = r2(lines.reduce((s, l) => s + l.quantity * l.unit_price, 0));
    const woNumber = numbers.wo(t0), estNumber = numbers.est(tiDone), jcNumber = numbers.jc(ack);
    const woId = await insertOne(q, 'work_orders', {
      workshop_id: W, work_order_number: woNumber, customer_id: c.id, vehicle_id: v.id, odometer_in: Math.round(v.odoNow - ((now - t0) / 864e5) * v.daily),
      intake_channel: 'advisor', intake_customer_class: 'external', intake_customer_subcategory: c.sub, customer_name: c.full_name, customer_phone: c.phone,
      customer_email: c.email || null, service_category: JOBS[k].cat, description: JOBS[k].complaint, status: 'cancelled', cancelled_at: sqlDT(rejected),
      cancellation_reason: `Customer rejected estimate ${estNumber}`, billing_basis: 'itemised', service_status_token: tok(32), payment_method: 'cash', payer_type: 'self_pay',
      intake_inspection_at: sqlDT(ack), diagnosed_at: sqlDT(tiDone), parts_preference: 'genuine,after_market', job_types: JSON.stringify([JOBS[k].type]),
      created_at: sqlDT(t0), updated_at: sqlDT(rejected) });
    const jcId = await insertOne(q, 'job_cards', { workshop_id: W, job_card_number: jcNumber, work_order_id: woId, title: 'Inspection job card', customer_id: c.id, vehicle_id: v.id,
      vehicle_plate: v.plate_number, department: JOBS[k].dept, status: 'cancelled', wip_opened_at: sqlDT(ack), created_by: advisor.id, created_at: sqlDT(ack), updated_at: sqlDT(rejected) });
    await insertOne(q, 'vehicle_inspections', { workshop_id: W, work_order_id: woId, vehicle_id: v.id, customer_id: c.id, inspection_type: 'intake', entry_mode: 'form',
      customer_name: c.full_name, customer_phone: c.phone, vehicle_year: String(v.year), vehicle_make: v.make, vehicle_model: v.model, vin: v.vin, plate_number: v.plate_number,
      marks: JSON.stringify([]), customer_present: 1, signed_by_name: c.full_name, signed_at: sqlDT(ack), signed_via: 'on_site', status: 'completed', inspected_by: advisor.id,
      completed_at: sqlDT(ack), created_at: sqlDT(t0), updated_at: sqlDT(ack) });
    await insertOne(q, 'technical_inspections', { workshop_id: W, work_order_id: woId, job_card_id: jcId, status: 'completed', inspected_by: U.supervisor.id, completed_by: U.supervisor.id,
      service_lines: JSON.stringify([{ job: JOBS[k].name, service_type: JOBS[k].type, labour: JOBS[k].labour[0], hours: JOBS[k].hours,
        parts: JOBS[k].parts.map(([pk, qty]) => ({ description: PARTS[pk][0], part_number: PARTS[pk][1], quantity: qty })), notes: null }]),
      completed_at: sqlDT(tiDone), created_at: sqlDT(ack), updated_at: sqlDT(tiDone) });
    const estId = await insertOne(q, 'service_estimates', { workshop_id: W, estimate_number: estNumber, kind: 'main', customer_id: c.id, vehicle_id: v.id, customer_name: c.full_name,
      customer_type: c.sub === 'insurance' ? 'insurance' : 'retail_cash', vehicle_plate: v.plate_number, vehicle_vin: v.vin, subtotal_labour: sum1(lines.filter(l => l.line_type === 'labour')),
      subtotal_parts: sum1(lines.filter(l => l.line_type !== 'labour')), vat_rate: VAT, vat_amount: r2(sub * VAT / 100), total_amount: r2(sub * (1 + VAT / 100)), status: 'rejected',
      approval_token: tok(32), approval_token_expires_at: sqlDT(addDays(sent, 14)), sent_to_customer_at: sqlDT(sent), customer_notes: reason, valid_until: sqlD(addDays(sent, 14)),
      intake_work_order_id: woId, estimate_format: 'both', parts_preference: 'genuine,after_market', advisor_id: advisor.id, created_by: advisor.id, created_at: sqlDT(tiDone), updated_at: sqlDT(rejected) });
    await insertMany(q, 'estimate_lines', lines.map((l, i) => ({ estimate_id: estId, workshop_id: W, line_type: l.line_type, description: l.description, job_name: l.job_name,
      part_number: l.line_type === 'parts' ? l.genuine_part_number : null, quantity: l.quantity, unit_price: l.unit_price,
      genuine_price: l.line_type === 'parts' ? l.genuine_price : null, genuine_available: l.line_type === 'parts' ? 1 : null,
      aftermarket_price: l.line_type === 'parts' ? l.aftermarket_price : null, aftermarket_available: l.line_type === 'parts' ? 1 : null,
      genuine_part_number: l.line_type === 'parts' ? l.genuine_part_number : null, aftermarket_part_number: l.line_type === 'parts' ? l.aftermarket_part_number : null,
      priced_by: l.line_type === 'parts' ? U.store.id : null, priced_at: l.line_type === 'parts' ? sqlDT(addMin(tiDone, 40)) : null, customer_status: 'rejected', sort_order: i,
      created_at: sqlDT(tiDone), customer_responded_at: sqlDT(rejected), customer_responded_by: c.full_name, response_channel: 'email' })));
    await insertMany(q, 'work_order_status_logs', [
      { work_order_id: woId, status: 'pending', changed_by: advisor.id, note: 'Work order opened (Service Advisor)', created_at: sqlDT(t0) },
      { work_order_id: woId, status: 'pending', changed_by: advisor.id, note: `Inspection job card ${jcNumber} opened — physical inspection acknowledged (signed by the customer at the car)`, created_at: sqlDT(ack) },
      { work_order_id: woId, status: 'cancelled', changed_by: null, note: `Customer rejected estimate ${estNumber} — no work carried out. Reason: ${reason}`, created_at: sqlDT(rejected) },
    ]);
    counts.cancelled++;
  }

  // ── Bookings that arrived (about half the jobs), plus no-shows and cancellations ──
  const apptRows = [];
  for (const h of H.filter(() => rng.chance(0.5))) {
    const t0 = h.t.open;
    apptRows.push({ workshop_id: W, customer_id: h.c.id, vehicle_id: h.v.id, customer_name: h.c.full_name, customer_phone: h.c.phone, service_bay_id: null,
      appointment_date: sqlD(t0), appointment_time: `${String(t0.getHours()).padStart(2, '0')}:${t0.getMinutes() < 30 ? '00' : '30'}:00`, slot_duration_min: 60,
      service_category: JOBS[h.keys[0]].cat, notes: JOBS[h.keys[0]].complaint, source: rng.weighted([['call_centre', 5], ['self_service', 2], ['walk_in', 1], ['app', 1]]),
      status: 'completed', work_order_id: h.woId, enquiry_id: null, estimate_id: null, booked_by_user_id: h.advisor.id, cancelled_reason: null,
      created_at: sqlDT(addDays(t0, -rng.int(1, 7))), updated_at: sqlDT(h.t.collect) });
  }
  for (let i = 0; i < 14; i++) {
    const c = rng.pick(ctx.customers); const v = rng.pick(c.vehicles); if (!v) continue;
    const d = at(addDays(now, -rng.int(2, 85)), rng.pick([8, 9, 10, 11, 14, 15]), rng.pick([0, 30]));
    if (!isWorkingDay(d)) continue;
    const noShow = rng.chance(0.55);
    apptRows.push({ workshop_id: W, customer_id: c.id, vehicle_id: v.id, customer_name: c.full_name, customer_phone: c.phone, service_bay_id: null,
      appointment_date: sqlD(d), appointment_time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:00`, slot_duration_min: 60,
      service_category: 'general_maintenance', notes: 'Routine service', source: 'call_centre', status: noShow ? 'no_show' : 'cancelled',
      work_order_id: null, enquiry_id: null, estimate_id: null, booked_by_user_id: advisorOf().id, cancelled_reason: noShow ? null : rng.pick(['Customer travelling', 'Rescheduled by phone', 'Car sold']),
      created_at: sqlDT(addDays(d, -rng.int(1, 5))), updated_at: sqlDT(d) });
  }
  await insertMany(q, 'appointments', apptRows);
  counts.appointments_history = apptRows.length;

  // ── After the visit: follow-up calls (48 h), surveys, complaints ──
  const fbRows = [];
  for (const h of ext) {
    const due = workAdd(h.t.collect, 9 * 60);
    const age = (now - due) / 864e5;
    if (age < -1) continue;
    if (age < 0.2) { fbRows.push({ workshop_id: W, work_order_id: h.woId, customer_id: h.c.id, scheduled_at: sqlDT(due), status: 'scheduled', channel: 'phone', attempts: 0,
      contacted_at: null, satisfied: null, rating: null, nps_score: null, comments: null, handled_by: null, completed_at: null, created_at: sqlDT(h.t.collect) }); continue; }
    const r = rng.next();
    const status = r < 0.72 ? 'completed' : r < 0.9 ? 'attempted' : 'skipped';
    const rating = status === 'completed' ? rng.weighted([[5, 6], [4, 3], [3, 0.8], [2, 0.3]]) : null;
    fbRows.push({ workshop_id: W, work_order_id: h.woId, customer_id: h.c.id, scheduled_at: sqlDT(due), status, channel: rng.pick(['phone', 'phone', 'whatsapp']),
      attempts: status === 'attempted' ? rng.int(1, 3) : status === 'completed' ? 1 : 0, contacted_at: status === 'skipped' ? null : sqlDT(addMin(due, rng.int(10, 300))),
      satisfied: rating ? (rating >= 4 ? 1 : 0) : null, rating, nps_score: rating ? Math.min(10, rating * 2 + rng.int(-1, 0)) : null,
      comments: rating ? (rating >= 4 ? rng.pick(['Happy with the work.', 'Car drives well now.', 'Thanks for the quick service.', null]) : rng.pick(['Noise still there sometimes.', 'Took longer than promised.'])) : null,
      handled_by: rng.pick([U.advisor.id, U.advisor2.id]), completed_at: status === 'completed' ? sqlDT(addMin(due, rng.int(10, 300))) : null, created_at: sqlDT(h.t.collect) });
  }
  await insertMany(q, 'customer_feedback', fbRows);
  counts.followup_calls = fbRows.length;

  let surveys = 0;
  const detractorJobs = [];
  for (const h of ext.filter(x => (now - x.t.collect) / 864e5 > 1 && rng.chance(0.78))) {
    const sent = workAdd(h.t.collect, rng.int(60, 600));
    const responded = rng.chance(0.66);
    const inviteId = await insertOne(q, 'survey_invites', {
      workshop_id: W, token: tok(24), work_order_id: h.woId, customer_id: h.c.id, contact_name: h.c.full_name, contact_phone: h.c.phone, contact_email: h.c.email || null,
      branch: 'Al Quoz', service_requested: JOBS[h.keys[0]].name, channel: rng.weighted([['whatsapp', 5], ['sms', 2], ['email', 2]]), sent_at: sqlDT(sent),
      sent_by: h.advisor.id, expires_at: sqlDT(addDays(sent, 30)), responded_at: null, created_at: sqlDT(sent) });
    if (!responded) continue;
    const cat = rng.weighted([['promoter', 66], ['passive', 23], ['detractor', 11]]);
    const nps = cat === 'promoter' ? rng.pick([9, 10, 10]) : cat === 'passive' ? rng.pick([7, 8]) : rng.pick([3, 5, 6]);
    const base = cat === 'promoter' ? 5 : cat === 'passive' ? 4 : 2;
    const sc = () => Math.max(1, Math.min(5, base + rng.pick([0, 0, 0, -1, base < 5 ? 1 : 0])));
    const csat = [sc(), sc(), sc(), sc(), sc(), sc()];
    const ces = [sc(), sc()];
    const resolution = cat === 'detractor' ? rng.pick(['partially', 'no']) : cat === 'passive' && rng.chance(0.15) ? 'partially' : 'yes';
    const flagged = cat === 'detractor' || resolution !== 'yes' ? 1 : 0;
    const at1 = addMin(sent, rng.int(20, 2000));
    if (at1 > now) continue;
    await insertOne(q, 'survey_responses', {
      workshop_id: W, invite_id: inviteId, work_order_id: h.woId, customer_id: h.c.id, ces_find_channel: ces[0], ces_easy_handle: ces[1], resolution,
      nps_score: nps, nps_reason: rng.pick(NPS_REASONS[cat]), csat_overall: csat[0], csat_as_advertised: csat[1], csat_expectations: csat[2],
      csat_rep_knowledge: csat[3], csat_communication: csat[4], csat_response_time: csat[5], ces_avg: r2((ces[0] + ces[1]) / 2),
      csat_avg: r2(csat.reduce((s, x) => s + x, 0) / 6), nps_category: cat, contact_name: h.c.full_name, contact_phone: h.c.phone, contact_email: h.c.email || null,
      branch: 'Al Quoz', service_requested: JOBS[h.keys[0]].name, language: /[؀-ۿ]/.test(h.c.full_name) ? 'ar' : 'en', source: 'link', is_flagged: flagged,
      followed_up_at: flagged && rng.chance(0.6) ? sqlDT(addDays(at1, 1)) : null, followed_up_by: flagged ? U.manager.id : null,
      follow_up_notes: flagged ? 'Called the customer, apologised and offered a free re-check.' : null, submitted_at: sqlDT(at1), created_at: sqlDT(at1) });
    await q('UPDATE survey_invites SET responded_at = ? WHERE id = ?', [sqlDT(at1), inviteId]);
    surveys++;
    if (cat === 'detractor') detractorJobs.push({ h, at: at1 });
  }
  counts.survey_responses = surveys;

  // Complaints (disputes)
  // [severity, what the customer said, status, root-cause category, action, the job it is about, days ago it came in]
  const complaintSpecs = [
    ['S1', 'Brake noise returned two days after the brake job — customer worried about safety.', 'resolved', 'method', 'Pads re-bedded and caliper slides lubricated; brake job checklist updated.', ['brakes_front', 'brakes_rear'], 48],
    ['S2', 'Invoice shows the genuine filter price but the after-market filter was fitted.', 'closed', 'manpower', 'Price corrected and credit note issued; Store reminded to confirm the category on issue.', ['minor_service', 'major_service'], 62],
    ['S2', 'Car was promised for 4 pm and was ready at 7 pm; no call to update.', 'closed', 'method', 'ETA updates now sent at every delay over 30 minutes.', ['timing', 'shocks', 'radiator'], 37],
    ['S3', 'Advisor did not explain why a supplementary estimate was needed.', 'resolved', 'manpower', 'Coaching session on explaining supplementary estimates.', ['diagnostic', 'oil_leak'], 25],
    ['S2', 'Small scratch on the driver door after the service.', 'investigating', null, null, ['minor_service', 'major_service', 'ac_service'], 2],
    ['S1', 'AC stopped cooling again a week after the compressor replacement.', 'open', null, null, ['ac_compressor', 'ac_service'], 1],
    ['S2', 'Customer charged for wheel alignment that was not requested.', 'closed', 'manpower', 'Refunded; alignment is now its own line on the estimate.', ['alignment', 'tyres'], 55],
    ['S3', 'Waited 25 minutes at the counter at collection.', 'resolved', 'environment', 'Second advisor desk opened at peak hours.', ['minor_service', 'battery', 'wipers'], 14],
  ];
  const used = new Set();
  for (const [sev, reason, status, cause, action, keys, daysAgo] of complaintSpecs) {
    const target = addDays(now, -daysAgo);
    const pool = ext.filter(x => x.c.sub === 'walkin' && !used.has(x.woId) && x.keys.some(k => keys.includes(k)) && x.t.collect < addDays(target, -1));
    const h = pool.sort((a, b) => Math.abs(a.t.collect - addDays(target, -4)) - Math.abs(b.t.collect - addDays(target, -4)))[0]
      || rng.pick(ext.filter(x => (now - x.t.collect) / 864e5 > 3));
    used.add(h.woId);
    const opened = workAdd(at(target, 9, 0), rng.int(0, 420)) > now ? addMin(now, -90) : workAdd(at(target, 9, 0), rng.int(0, 420));
    const closed = ['resolved', 'closed'].includes(status);
    const dueMin = (sev === 'S1' ? 2 : sev === 'S2' ? 5 : 3) * 690;
    const resolvedAt = closed ? workAdd(opened, rng.int(Math.round(dueMin * 0.3), Math.round(dueMin * 0.85))) : null;
    await insertOne(q, 'disputes', {
      workshop_id: W, work_order_id: h.woId, invoice_id: h.invId, customer_id: h.c.id, amount: /charged|Invoice/.test(reason) ? rng.pick([129, 48, 95]) : 0,
      reason, status, resolution: closed ? action : null, resolved_by: closed ? U.manager.id : null, resolved_at: resolvedAt ? sqlDT(resolvedAt) : null,
      created_by: rng.pick([U.advisor.id, U.advisor2.id]), created_at: sqlDT(opened), case_number: numbers.cmp(opened), owner_user_id: sev === 'S3' ? U.advisor.id : U.manager.id,
      intake_channel: rng.pick(['phone', 'whatsapp', 'in_person', 'email']), acknowledged_at: sqlDT(addMin(opened, rng.int(20, 300))),
      response_due_at: sqlDT(workAdd(opened, dueMin)),
      outcome: closed ? (/charged|Invoice/.test(reason) ? 'refund_due' : 'goodwill') : 'pending', outcome_communicated_at: closed ? sqlDT(resolvedAt) : null,
      authority_level: sev === 'S3' ? 'advisor' : 'manager', changes_made: closed ? action : null, severity: sev, is_repeat: /again|returned/.test(reason) ? 1 : 0,
      root_cause: closed ? action : null, root_cause_category: cause, corrective_action: closed ? action : null, corrective_action_owner: closed ? U.manager.id : null,
      corrective_action_due_at: closed ? sqlD(addDays(resolvedAt, 14)) : null, corrective_action_closed_at: status === 'closed' ? sqlDT(addDays(resolvedAt, 3)) : null,
      customer_confirmed_at: status === 'closed' ? sqlDT(addDays(resolvedAt, 1)) : null, escalated_at: sev === 'S1' && !closed ? sqlDT(addMin(opened, 120)) : null,
    });
  }
  counts.complaints = complaintSpecs.length;

  // Warranty claims on earlier jobs
  const wcSpecs = [
    ['brakes_front', 'Brake squeal returned within 3 weeks of the pads being replaced.', 'resolved', 'our_workmanship', 0],
    ['ac_compressor', 'AC compressor clutch noise — compressor fitted last month.', 'in_progress', 'pending', 0],
    ['battery', 'New battery not holding charge after 6 weeks.', 'approved', 'different_fault', 0],
    ['shocks', 'Knocking from the front left after the shock absorber replacement.', 'requested', 'pending', 0],
    ['tyres', 'Tyre bulge on the sidewall — customer hit a kerb.', 'rejected', 'customer_induced', 1],
  ];
  for (const [key, reason, status, det, chargeable] of wcSpecs) {
    const h = H.find(x => x.keys.includes(key) && (now - x.t.collect) / 864e5 > 10) || rng.pick(H.filter(x => (now - x.t.collect) / 864e5 > 10));
    const opened = workAdd(addDays(h.t.collect, rng.int(7, 25)), rng.int(0, 300));
    if (opened > now) continue;
    await insertOne(q, 'warranty_claims', {
      workshop_id: W, work_order_id: h.woId, customer_id: h.c.id, reason, status, resolution_notes: status === 'resolved' ? 'Pads replaced under warranty, no charge.' : status === 'rejected' ? 'Damage caused by impact — not covered.' : null,
      requested_by: h.advisor.id, approved_by: ['approved', 'in_progress', 'resolved'].includes(status) ? U.manager.id : null,
      approved_at: ['approved', 'in_progress', 'resolved'].includes(status) ? sqlDT(addMin(opened, 180)) : null, resolved_at: status === 'resolved' ? sqlDT(addDays(opened, 2)) : null,
      created_at: sqlDT(opened), updated_at: sqlDT(opened), original_work_order_id: h.woId, determination: det, determination_at: det !== 'pending' ? sqlDT(addMin(opened, 240)) : null,
      determination_by: det !== 'pending' ? U.supervisor.id : null, chargeable, responsible_mechanic_id: det === 'our_workmanship' ? h.tech.id : null,
      qc_released_by: U.supervisor.id, queue_priority: status === 'requested' ? 'urgent' : 'priority', diagnostic_fee_waived: chargeable ? 0 : 1,
    });
  }
  counts.warranty_claims = wcSpecs.length;

  // ── Service reminders: every car with a visit gets its next service ──
  const remRows = [];
  const todayD = startOfDay(now);
  for (const v of ctx.vehicles) {
    const last = v.history?.at(-1);
    let due, status, sentAt = null, snooze = null;
    if (last) {
      const months = ['taxi', 'fleet4x4', 'bus'].includes(v.profile) ? 1.5 : 4;
      due = addDays(startOfDay(last.t.collect), Math.round(months * 30));
    } else {
      due = addDays(todayD, rng.int(-20, 60));
    }
    const daysToDue = (due - todayD) / 864e5;
    if (daysToDue < -3) { status = rng.weighted([['sent', 3], ['due', 2], ['snoozed', 1], ['dismissed', 0.5]]); if (status === 'sent') sentAt = addDays(due, -3); if (status === 'snoozed') snooze = sqlD(addDays(todayD, rng.int(3, 20))); }
    else if (daysToDue <= 7) status = rng.weighted([['due', 3], ['sent', 1]]);
    else status = 'scheduled';
    if (status === 'sent' && !sentAt) sentAt = addDays(todayD, -1);
    remRows.push({ workshop_id: W, customer_id: v.customer.id, vehicle_id: v.id, service_type: last ? JOBS[last.keys[0]].cat === 'oil_change' ? 'oil_change' : 'general_maintenance' : 'oil_change',
      due_at: sqlD(due), due_mileage: (v.lastOdo || v.odoNow) + (['taxi', 'fleet4x4', 'bus'].includes(v.profile) ? 10000 : 5000), last_service_at: last ? sqlD(last.t.collect) : null,
      last_service_wo_id: last?.woId || null, current_mileage: v.lastOdo || v.odoNow, status, send_channel: v.customer.cls === 'internal' ? 'email' : 'whatsapp',
      sent_at: sentAt ? sqlDT(at(sentAt, 10, 0)) : null, send_attempts: sentAt ? 1 : 0, snoozed_until: snooze, notes: null,
      created_by: null, created_at: sqlDT(last ? last.t.collect : addDays(now, -30)) });
  }
  await insertMany(q, 'service_reminders', remRows);
  counts.reminders = remRows.length;
  counts.reminders_due = remRows.filter(r => ['due', 'sent'].includes(r.status)).length;

  // ── CRM tasks ──
  const taskRows = [];
  const recent = ext.filter(h => (now - h.t.collect) / 864e5 < 3);
  for (const h of recent.slice(-6)) taskRows.push({ title: `48-hour follow-up call: ${h.c.full_name}`, details: `${h.woNumber} — ${h.v.make} ${h.v.model} (${h.v.plate_number}). Ask how the car is driving.`,
    task_type: 'follow_up', priority: 'normal', status: 'open', customer_id: h.c.id, vehicle_id: h.v.id, related_type: 'work_order', related_id: h.woId,
    assigned_to: h.advisor.id, due_at: sqlDT(workAdd(h.t.collect, 9 * 60)), created_at: sqlDT(h.t.collect) });
  for (const h of H.filter(x => x.invStatus === 'overdue').slice(0, 4)) taskRows.push({ title: `Collect payment: ${h.c.full_name}`, details: `Invoice for ${h.woNumber} is past its 30-day terms.`,
    task_type: 'collect_payment', priority: 'high', status: 'open', customer_id: h.c.id, vehicle_id: h.v.id, related_type: 'invoice', related_id: h.invId,
    assigned_to: U.advisor2.id, due_at: sqlDT(at(now, 12, 0)), created_at: sqlDT(addDays(now, -2)) });
  for (const d of detractorJobs.slice(0, 3)) taskRows.push({ title: `Complaint call-back: ${d.h.c.full_name}`, details: 'Low survey score — call, listen and log the complaint.',
    task_type: 'complaint', priority: 'urgent', status: rng.pick(['done', 'open']), customer_id: d.h.c.id, vehicle_id: d.h.v.id, related_type: 'work_order', related_id: d.h.woId,
    assigned_to: U.manager.id, due_at: sqlDT(addDays(d.at, 1)), created_at: sqlDT(d.at) });
  for (const h of ext.filter(x => (now - x.t.collect) / 864e5 > 5).slice(-25)) taskRows.push({ title: `48-hour follow-up call: ${h.c.full_name}`, details: `${h.woNumber}`,
    task_type: 'follow_up', priority: 'normal', status: 'done', customer_id: h.c.id, vehicle_id: h.v.id, related_type: 'work_order', related_id: h.woId,
    assigned_to: h.advisor.id, due_at: sqlDT(workAdd(h.t.collect, 9 * 60)), completed_at: sqlDT(workAdd(h.t.collect, 10 * 60)), completed_by: h.advisor.id,
    outcome: rng.pick(['Customer happy.', 'Reached — no issues.', 'Left a WhatsApp message.']), created_at: sqlDT(h.t.collect) });
  await insertMany(q, 'crm_tasks', taskRows.map(r => ({ workshop_id: W, completed_at: null, completed_by: null, outcome: null, created_by: U.advisor.id, ...r })));
  counts.crm_tasks = taskRows.length;

  // ── Customer activities (Customer 360 timelines) ──
  const actRows = [];
  for (const h of H.filter(() => rng.chance(0.35))) {
    const type = rng.weighted([['call_out', 3], ['whatsapp', 3], ['call_in', 2], ['email', 1], ['visit', 1]]);
    actRows.push({ workshop_id: W, customer_id: h.c.id, vehicle_id: h.v.id, activity_type: type,
      subject: { call_out: 'Estimate explained by phone', whatsapp: 'Estimate link sent on WhatsApp', call_in: 'Customer asked for an update', email: 'Invoice copy sent', visit: 'Customer visited to discuss the repair' }[type],
      body: `${h.woNumber} — ${h.keys.map(k => JOBS[k].name).join(', ')}.`, related_type: 'work_order', related_id: h.woId,
      occurred_at: sqlDT(addMin(h.t.sent, rng.int(5, 90))), created_by: h.advisor.id, created_at: sqlDT(addMin(h.t.sent, 95)) });
  }
  await insertMany(q, 'customer_activities', actRows);
  counts.activities = actRows.length;

  // ── Customer messages (the last two weeks) ──
  const msgRows = [];
  for (const h of H.filter(x => (now - x.t.collect) / 864e5 < 14)) {
    const to = { recipient_phone: h.c.phone, recipient_email: null };
    const label = `${h.v.make} ${h.v.model} (${h.v.plate_number})`;
    msgRows.push({ ...to, type: 'sms', template_key: 'order_pending', message: `Pioneer Car Service Center: we have received your ${label}, job ${h.woNumber}. Follow your service online.`, at: h.t.open });
    msgRows.push({ ...to, type: 'sms', template_key: 'order_ready_for_pickup', message: `Pioneer Car Service Center: your ${label} is ready for collection. Amount due: AED ${h.total.toFixed(2)}.`, at: h.t.qc });
    msgRows.push({ ...to, type: 'sms', template_key: 'order_completed', message: `Thank you for choosing Pioneer Car Service Center. Job ${h.woNumber} is closed.`, at: h.t.collect });
    msgRows.at(-1).wo = msgRows.at(-2).wo = msgRows.at(-3).wo = h.woId;
  }
  await insertMany(q, 'notifications', msgRows.map(m => ({ workshop_id: W, type: m.type, recipient_phone: m.recipient_phone, recipient_email: m.recipient_email,
    template_key: m.template_key, message: m.message, work_order_id: m.wo, user_id: null, mechanic_id: null, status: 'delivered', error_message: null,
    sent_at: sqlDT(addMin(m.at, 1)), created_at: sqlDT(m.at) })));
  counts.messages = msgRows.length;

  // ── Technician KPI snapshots (monthly, from the time booked) ──
  const kpiRows = [];
  for (let back = 2; back >= 0; back--) {
    const m0 = new Date(now.getFullYear(), now.getMonth() - back, 1);
    const m1 = back === 0 ? addDays(startOfDay(now), -1) : new Date(now.getFullYear(), now.getMonth() - back + 1, 0);
    let days = 0; for (let d = new Date(m0); d <= m1; d = addDays(d, 1)) if (isWorkingDay(d)) days++;
    for (const m of ctx.mechanics) {
      // The monthly KPI file (attendance and hours from HR, billed hours from
      // the DMS): a full workshop, each technician with their own level.
      const level = 0.82 + ((m.id * 37) % 17) / 100;            // 0.82 – 0.98, stable per technician
      const present = Math.max(1, days - rng.int(0, 2));
      const avail = present * 9;
      const ot = back === 0 ? rng.int(0, 10) : rng.int(4, 22);
      const worked = r2(avail * level * (0.86 + rng.next() * 0.08));
      const billedHrs = r2(worked * (0.88 + rng.next() * 0.24));
      const billedValue = r2(billedHrs * (m.specialty === 'bodywork' ? 210 : 185));
      kpiRows.push({ workshop_id: W, mechanic_id: m.id, period_start: sqlD(m0), period_end: sqlD(m1), employee_code: `PCS-${String(1000 + m.id % 1000)}`,
        designation: m.specialty === 'bodywork' ? 'Body Technician' : m.specialty === 'electrical' ? 'Auto Electrician' : 'Mechanic', days_present: present,
        avail_hrs: avail, ot_hrs: ot, total_hrs: avail + ot, worked_hrs: worked, prod_hrs_pct: (worked / avail).toFixed(4),
        idle_hrs_pct: (1 - worked / avail).toFixed(4), billed_value: billedValue, billed_hrs: billedHrs, billed_hours: billedHrs,
        utilization_pct: r2(worked / avail * 100), productivity_pct: r2(billedHrs / avail * 100), efficiency_pct: r2(billedHrs / Math.max(1, worked) * 100), source: 'demo' });
    }
  }
  await insertMany(q, 'mechanic_kpi_snapshots', kpiRows);
  counts.kpi_snapshots = kpiRows.length;
}
