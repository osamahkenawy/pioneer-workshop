/**
 * dvi.js — the digital vehicle inspection engine (WS2 2A.4.1 and 2A.4.2).
 *
 * Templates
 *   A template is a checklist: sections, each with items. Every item has a
 *   key, a label, a check type, whether it is mandatory, and its order (its
 *   place in the list). Templates are versioned: an inspection stores the exact
 *   version (dvi_inspections.template_id) and copies each item's label and
 *   thresholds onto its result row, so last month's inspection still reads as
 *   it was done even after the template changes.
 *
 *   Which template: the one whose vehicle types, powertrains and job types fit
 *   the work order best, chosen when the inspection starts (no manual pick).
 *   An empty list on a template means "any". The most specific fit wins.
 *
 * Check types
 *   condition    Good / Needs attention / Urgent  → green / amber / red
 *   pass_fail    Pass / Fail                       → green / red
 *   measurement  a number in `unit`, rated by its thresholds (below)
 *   note         free text, not rated
 *   Any rated item can be "Not checked" (na), with a note saying why.
 *
 * Measurements (2A.4.2)
 *   direction 'higher' (higher is better: pad thickness, tread depth, battery
 *   health) or 'lower' (lower is better: disc runout, AC vent temperature).
 *   `green` and `amber` are the limits:
 *     higher: value >= green → green; value >= amber → amber; else red
 *     lower:  value <= green → green; value <= amber → amber; else red
 *   `by_vehicle` overrides the limits per body type or powertrain, e.g.
 *   { suv: { green: 7, amber: 4 }, electric: {...} }. The rating is always set
 *   by the engine; nobody picks a colour for a measurement.
 *
 * The defaults below are interim placeholders: WS1 1A.2 sets the real
 * checklist and thresholds. They are marked `interim` so screens can say so.
 */
import { query, execute } from './database.js';
import { VEHICLE_TYPES, JOB_TYPES } from './intake-rules.js';

export const CHECK_TYPES = ['condition', 'measurement', 'pass_fail', 'note'];
export const POWERTRAINS = ['petrol', 'diesel', 'hybrid', 'electric', 'other'];
export const RATINGS = ['green', 'amber', 'red', 'na'];
const CONDITION_RATING = { good: 'green', attention: 'amber', urgent: 'red', pass: 'green', fail: 'red' };

const KEY_RE = /^[a-z0-9_]{1,60}$/;
const POSITION_RE = /^[A-Za-z0-9_-]{1,12}$/;
const clean = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const num = v => (v === '' || v == null ? null : Number(v));
const parseJson = (v, d) => { if (v == null) return d; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return d; } };

/* ── Rating ────────────────────────────────────────────────────────────── */

/** The thresholds for this vehicle: the item's own, or a by_vehicle override (body type first, then powertrain). */
export function thresholdsFor(item, ctx = {}) {
  const by = item.by_vehicle || {};
  const o = (ctx.vehicle_type && by[ctx.vehicle_type]) || (ctx.powertrain && by[ctx.powertrain]) || null;
  return {
    direction: item.direction === 'lower' ? 'lower' : 'higher',
    green: num(o?.green ?? item.green),
    amber: num(o?.amber ?? item.amber),
    unit: item.unit || null,
    ...(o ? { override: ctx.vehicle_type && by[ctx.vehicle_type] ? ctx.vehicle_type : ctx.powertrain } : {}),
  };
}

/** Rate a measured value: 'green' | 'amber' | 'red'. */
export function rateMeasurement(value, rule) {
  const v = Number(value);
  if (!Number.isFinite(v) || rule.green == null || rule.amber == null) return null;
  if (rule.direction === 'lower') return v <= rule.green ? 'green' : v <= rule.amber ? 'amber' : 'red';
  return v >= rule.green ? 'green' : v >= rule.amber ? 'amber' : 'red';
}

/**
 * Turn what the inspector entered into the stored result. `input`:
 *   { value } a number (measurement) or good | attention | urgent | pass | fail,
 *   or { na: true } for "not checked"; plus note and recommendation.
 * Returns { value_num, value_text, rating } or { error }.
 */
export function evaluate(row, input) {
  if (input.na === true) return { value_num: null, value_text: null, rating: 'na' };
  const raw = input.value;
  if (raw === '' || raw == null) return { value_num: null, value_text: row.check_type === 'note' ? null : null, rating: null };
  switch (row.check_type) {
    case 'measurement': {
      const v = Number(raw);
      if (!Number.isFinite(v) || Math.abs(v) > 1e8) return { error: `${row.label}: enter a number` };
      const rule = parseJson(row.rule, {});
      return { value_num: Math.round(v * 1000) / 1000, value_text: null, rating: rateMeasurement(v, rule) };
    }
    case 'condition':
      if (!['good', 'attention', 'urgent'].includes(raw)) return { error: `${row.label}: choose Good, Needs attention or Urgent` };
      return { value_num: null, value_text: raw, rating: CONDITION_RATING[raw] };
    case 'pass_fail':
      if (!['pass', 'fail'].includes(raw)) return { error: `${row.label}: choose Pass or Fail` };
      return { value_num: null, value_text: raw, rating: CONDITION_RATING[raw] };
    default:
      return { value_num: null, value_text: clean(raw, 500) || null, rating: null };
  }
}

/* ── Template validation ───────────────────────────────────────────────── */

/** Check and tidy a template's sections. Returns { sections } or { error }. */
export function parseSections(input) {
  if (!Array.isArray(input) || !input.length) return { error: 'Add at least one section.' };
  if (input.length > 30) return { error: 'Up to 30 sections.' };
  const seen = new Set();
  const sections = [];
  let count = 0;
  for (const [si, s] of input.entries()) {
    const title = clean(s?.title, 120);
    if (!title) return { error: `Section ${si + 1} needs a title.` };
    if (!Array.isArray(s.items) || !s.items.length) return { error: `"${title}" needs at least one item.` };
    const items = [];
    for (const [ii, it] of s.items.entries()) {
      const label = clean(it?.label, 160);
      const where = `"${title}", item ${ii + 1}`;
      if (!label) return { error: `${where} needs a name.` };
      const key = clean(it.key || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''), 60);
      if (!KEY_RE.test(key)) return { error: `${where}: the key may only use a-z, 0-9 and _.` };
      if (seen.has(key)) return { error: `Two items use the key "${key}". Each item needs its own.` };
      seen.add(key);
      const check_type = it.check_type;
      if (!CHECK_TYPES.includes(check_type)) return { error: `${where}: check type must be ${CHECK_TYPES.join(', ')}.` };
      const out = { key, label, check_type, mandatory: !!it.mandatory };
      if (check_type === 'measurement') {
        out.unit = clean(it.unit, 20);
        if (!out.unit) return { error: `"${label}": a measurement needs a unit (mm, %, °C…).` };
        out.direction = it.direction === 'lower' ? 'lower' : 'higher';
        const g = num(it.green), a = num(it.amber);
        if (!Number.isFinite(g) || !Number.isFinite(a)) return { error: `"${label}": set the green and amber limits.` };
        if (out.direction === 'higher' ? g < a : g > a) {
          return { error: `"${label}": with ${out.direction === 'higher' ? 'higher' : 'lower'} is better, the green limit must be ${out.direction === 'higher' ? 'at or above' : 'at or below'} the amber limit.` };
        }
        out.green = g; out.amber = a;
        if (it.by_vehicle && typeof it.by_vehicle === 'object') {
          const by = {};
          for (const [k, v] of Object.entries(it.by_vehicle)) {
            if (!(k in VEHICLE_TYPES) && !POWERTRAINS.includes(k)) return { error: `"${label}": unknown vehicle type "${k}".` };
            const vg = num(v?.green), va = num(v?.amber);
            if (!Number.isFinite(vg) || !Number.isFinite(va)) return { error: `"${label}" (${k}): set both limits.` };
            if (out.direction === 'higher' ? vg < va : vg > va) return { error: `"${label}" (${k}): the green limit is on the wrong side of amber.` };
            by[k] = { green: vg, amber: va };
          }
          if (Object.keys(by).length) out.by_vehicle = by;
        }
      }
      if (Array.isArray(it.positions) && it.positions.length) {
        const ps = [...new Set(it.positions.map(p => clean(p, 12)))];
        if (ps.length > 8 || ps.some(p => !POSITION_RE.test(p))) return { error: `"${label}": up to 8 positions, letters and numbers only (FL, FR…).` };
        out.positions = ps;
      }
      const rec = clean(it.recommendation, 300); if (rec) out.recommendation = rec;
      const st = clean(it.service_type, 30).toLowerCase(); if (st) out.service_type = st;
      const rem = num(it.remind_after_days);
      if (rem != null) { if (!Number.isInteger(rem) || rem < 1 || rem > 730) return { error: `"${label}": remind after 1 to 730 days.` }; out.remind_after_days = rem; }
      const hint = clean(it.hint, 300); if (hint) out.hint = hint;
      items.push(out);
      count += out.positions?.length || 1;
    }
    sections.push({ title, items });
  }
  if (count > 300) return { error: 'Up to 300 checks per template.' };
  return { sections };
}

/** Check a template's "applies to" lists. Returns { vehicle_types, powertrains, job_types } or { error }. */
export function parseScope(body, jobTypeKeys = Object.keys(JOB_TYPES)) {
  const list = (v, allowed, name) => {
    if (v == null || v === '') return { v: [] };
    if (!Array.isArray(v)) return { error: `${name} must be a list` };
    const bad = v.filter(x => !allowed.includes(x));
    if (bad.length) return { error: `Unknown ${name}: ${bad.join(', ')}` };
    return { v: [...new Set(v)] };
  };
  const vt = list(body.vehicle_types, Object.keys(VEHICLE_TYPES), 'vehicle type'); if (vt.error) return vt;
  const pt = list(body.powertrains, POWERTRAINS, 'powertrain'); if (pt.error) return pt;
  const jt = list(body.job_types, jobTypeKeys, 'job type'); if (jt.error) return jt;
  return { vehicle_types: vt.v, powertrains: pt.v, job_types: jt.v };
}

/* ── Choosing the template ─────────────────────────────────────────────── */

/** What the template is chosen by: the car's body type and powertrain, and the job's types. */
export async function vehicleContext(workOrderId, workshopId) {
  const [wo] = await query(
    `SELECT wo.id, wo.vehicle_id, wo.job_types, v.vehicle_type, v.fuel_type
       FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id
      WHERE wo.id = ? AND wo.workshop_id = ?`, [workOrderId, workshopId]);
  if (!wo) return null;
  const jt = parseJson(wo.job_types, []);
  return {
    vehicle_id: wo.vehicle_id || null,
    vehicle_type: wo.vehicle_type || null,
    powertrain: wo.fuel_type || null,
    job_types: Array.isArray(jt) ? jt.map(String) : String(wo.job_types || '').split(',').map(s => s.trim()).filter(Boolean),
  };
}

/** Score a template against the vehicle: null when it does not apply, else how specific the fit is. */
export function fitScore(tpl, ctx) {
  let score = 0;
  const dims = [
    [parseJson(tpl.vehicle_types, []), ctx.vehicle_type ? [ctx.vehicle_type] : []],
    [parseJson(tpl.powertrains, []), ctx.powertrain ? [ctx.powertrain] : []],
    [parseJson(tpl.job_types, []), ctx.job_types || []],
  ];
  for (const [want, have] of dims) {
    if (!want.length) continue;
    if (!have.some(h => want.includes(h))) return null;
    score += 1;
  }
  return score;
}

/** The active template that fits best (most specific, then newest code). Seeds the defaults on first use. */
export async function resolveTemplate(workshopId, ctx) {
  let active = await query("SELECT * FROM dvi_templates WHERE workshop_id = ? AND status = 'active' ORDER BY id", [workshopId]);
  if (!active.length) {
    await seedDefaultTemplates(workshopId);
    active = await query("SELECT * FROM dvi_templates WHERE workshop_id = ? AND status = 'active' ORDER BY id", [workshopId]);
  }
  let best = null, bestScore = -1;
  for (const t of active) {
    const s = fitScore(t, ctx);
    if (s != null && s > bestScore) { best = t; bestScore = s; }
  }
  return best;
}

/** The result rows a template makes for this vehicle: one per item and position. */
export function resultRows(tpl, ctx) {
  const rows = [];
  let order = 0;
  for (const s of parseJson(tpl.sections, [])) {
    for (const it of s.items) {
      const rule = it.check_type === 'measurement' ? thresholdsFor(it, ctx) : null;
      for (const position of it.positions?.length ? it.positions : ['']) {
        rows.push({
          item_key: it.key, position, section_title: s.title,
          label: position ? `${it.label} (${position})` : it.label,
          check_type: it.check_type, mandatory: it.mandatory ? 1 : 0, sort_order: order++,
          unit: it.unit || null, rule, recommendation: it.recommendation || null, service_type: it.service_type || null,
        });
      }
    }
  }
  return rows;
}

/* ── Defaults (interim, until WS1 1A.2) ────────────────────────────────── */

const TYRES = ['FL', 'FR', 'RL', 'RR'];
const cond = (key, label, extra = {}) => ({ key, label, check_type: 'condition', ...extra });

const COMMON_SECTIONS = {
  tyres: {
    title: 'Tyres and wheels',
    items: [
      { key: 'tyre_tread', label: 'Tread depth', check_type: 'measurement', unit: 'mm', direction: 'higher', green: 4, amber: 2.5, positions: TYRES, mandatory: true,
        recommendation: 'Replace tyre', service_type: 'service', remind_after_days: 30, hint: 'Measure at the shallowest groove.' },
      { key: 'tyre_pressure', label: 'Pressure set to placard', check_type: 'pass_fail', positions: TYRES, recommendation: 'Check for a slow puncture', service_type: 'repair' },
      cond('tyre_age_condition', 'Age, cracks and bulges', { recommendation: 'Replace tyre', service_type: 'service', hint: 'Check the DOT date: UAE rules limit tyre age.' }),
      cond('wheel_alignment', 'Uneven wear (alignment)', { recommendation: 'Wheel alignment', service_type: 'service' }),
    ],
  },
  brakes: {
    title: 'Brakes',
    items: [
      { key: 'pads_front', label: 'Front pad thickness', check_type: 'measurement', unit: 'mm', direction: 'higher', green: 6, amber: 3, mandatory: true,
        recommendation: 'Replace front brake pads', service_type: 'repair', remind_after_days: 30 },
      { key: 'pads_rear', label: 'Rear pad thickness', check_type: 'measurement', unit: 'mm', direction: 'higher', green: 5, amber: 3, mandatory: true,
        recommendation: 'Replace rear brake pads', service_type: 'repair', remind_after_days: 30 },
      { key: 'disc_runout', label: 'Front disc runout', check_type: 'measurement', unit: 'mm', direction: 'lower', green: 0.03, amber: 0.05,
        recommendation: 'Skim or replace front discs', service_type: 'repair' },
      cond('discs_condition', 'Disc surface (scoring, lip)', { recommendation: 'Replace brake discs', service_type: 'repair' }),
      cond('brake_fluid', 'Brake fluid level and condition', { mandatory: true, recommendation: 'Brake fluid flush', service_type: 'service' }),
    ],
  },
  fluids: {
    title: 'Fluids',
    items: [
      cond('engine_oil', 'Engine oil level and condition', { mandatory: true, recommendation: 'Oil and filter change', service_type: 'service', remind_after_days: 30 }),
      cond('coolant', 'Coolant level and condition', { mandatory: true, recommendation: 'Coolant flush', service_type: 'service' }),
      cond('transmission_fluid', 'Transmission fluid', { recommendation: 'Transmission fluid service', service_type: 'service' }),
      cond('power_steering_fluid', 'Power steering fluid', { recommendation: 'Power steering fluid service', service_type: 'service' }),
      cond('washer_fluid', 'Washer fluid', { recommendation: 'Top up washer fluid', service_type: 'service' }),
      cond('leaks', 'Leaks under the car', { mandatory: true, recommendation: 'Trace and repair the leak', service_type: 'diagnostic' }),
    ],
  },
  ac: {
    title: 'Air conditioning',
    items: [
      { key: 'ac_vent_temp', label: 'Centre vent temperature', check_type: 'measurement', unit: '°C', direction: 'lower', green: 8, amber: 12, mandatory: true,
        recommendation: 'AC service and gas recharge', service_type: 'service', remind_after_days: 30, hint: 'Engine running, AC on max, after 5 minutes.' },
      cond('cabin_filter', 'Cabin air filter', { recommendation: 'Replace cabin air filter', service_type: 'service' }),
    ],
  },
  electrics: {
    title: 'Lights, wipers and electrics',
    items: [
      { key: 'lights', label: 'All exterior lights work', check_type: 'pass_fail', mandatory: true, recommendation: 'Replace bulb(s)', service_type: 'repair' },
      cond('wipers', 'Wiper blades', { recommendation: 'Replace wiper blades', service_type: 'service' }),
      { key: 'warning_lights', label: 'No warning lights on the dashboard', check_type: 'pass_fail', mandatory: true, recommendation: 'Diagnostic scan', service_type: 'diagnostic' },
    ],
  },
  chassis: {
    title: 'Steering and suspension',
    items: [
      cond('shock_absorbers', 'Shock absorbers', { recommendation: 'Replace shock absorbers', service_type: 'repair' }),
      cond('steering_joints', 'Steering joints and boots', { recommendation: 'Replace steering joints', service_type: 'repair' }),
      cond('cv_boots', 'CV boots', { recommendation: 'Replace CV boot', service_type: 'repair' }),
      cond('exhaust', 'Exhaust and mountings', { recommendation: 'Repair exhaust', service_type: 'repair' }),
    ],
  },
  notes: { title: 'Notes', items: [{ key: 'general_notes', label: 'Other findings', check_type: 'note' }] },
};

export const DEFAULT_TEMPLATES = [
  {
    code: 'standard', name: 'Standard vehicle health check (interim)', powertrains: [],
    sections: [
      COMMON_SECTIONS.tyres, COMMON_SECTIONS.brakes,
      { title: 'Battery', items: [
        { key: 'battery_soh', label: '12 V battery state of health', check_type: 'measurement', unit: '%', direction: 'higher', green: 80, amber: 60, mandatory: true,
          recommendation: 'Replace 12 V battery', service_type: 'service', remind_after_days: 30, hint: 'From the battery tester. UAE heat shortens battery life.' },
        cond('battery_terminals', 'Terminals and mounting', { recommendation: 'Clean and secure battery terminals', service_type: 'service' }),
      ] },
      COMMON_SECTIONS.fluids,
      { title: 'Engine bay', items: [
        cond('air_filter', 'Engine air filter', { recommendation: 'Replace air filter', service_type: 'service' }),
        cond('drive_belt', 'Drive belt', { recommendation: 'Replace drive belt', service_type: 'repair' }),
      ] },
      COMMON_SECTIONS.ac, COMMON_SECTIONS.electrics, COMMON_SECTIONS.chassis, COMMON_SECTIONS.notes,
    ],
  },
  {
    code: 'ev_hybrid', name: 'EV and hybrid health check (interim)', powertrains: ['electric', 'hybrid'],
    sections: [
      { title: 'High-voltage system', items: [
        { key: 'hv_battery_soh', label: 'HV battery state of health', check_type: 'measurement', unit: '%', direction: 'higher', green: 85, amber: 70, mandatory: true,
          recommendation: 'HV battery diagnosis', service_type: 'diagnostic', remind_after_days: 90, hint: 'From the diagnostic tool.' },
        { key: 'hv_isolation', label: 'Isolation check', check_type: 'pass_fail', mandatory: true, recommendation: 'HV isolation fault diagnosis', service_type: 'diagnostic' },
        cond('hv_coolant', 'Battery coolant level', { mandatory: true, recommendation: 'Battery coolant service', service_type: 'service' }),
        cond('charge_port', 'Charging port and cable', { recommendation: 'Repair charging port', service_type: 'repair' }),
        cond('hv_cables', 'Orange cables and connectors (visual)', { mandatory: true, recommendation: 'HV cable inspection by a certified technician', service_type: 'diagnostic' }),
      ] },
      { title: '12 V battery', items: [
        { key: 'battery_soh', label: '12 V battery state of health', check_type: 'measurement', unit: '%', direction: 'higher', green: 80, amber: 60, mandatory: true,
          recommendation: 'Replace 12 V battery', service_type: 'service', remind_after_days: 30 },
      ] },
      COMMON_SECTIONS.tyres, COMMON_SECTIONS.brakes,
      // EVs have no engine oil or gearbox fluid to check, hybrids do: kept, not mandatory.
      { title: 'Fluids', items: COMMON_SECTIONS.fluids.items.map(i => (['engine_oil', 'transmission_fluid', 'power_steering_fluid'].includes(i.key) ? { ...i, mandatory: false } : i)) },
      COMMON_SECTIONS.ac, COMMON_SECTIONS.electrics, COMMON_SECTIONS.chassis, COMMON_SECTIONS.notes,
    ],
  },
];

/** Create the interim templates for a workshop that has none. */
export async function seedDefaultTemplates(workshopId) {
  for (const t of DEFAULT_TEMPLATES) {
    const parsed = parseSections(t.sections);
    if (parsed.error) throw new Error(`Default template ${t.code}: ${parsed.error}`);
    await execute(
      `INSERT IGNORE INTO dvi_templates (workshop_id, code, version, name, vehicle_types, powertrains, job_types, sections, status, interim, change_note, published_at)
       VALUES (?, ?, 1, ?, '[]', ?, '[]', ?, 'active', 1, 'Interim checklist until the WS1 standard (1A.2) is agreed', NOW())`,
      [workshopId, t.code, t.name, JSON.stringify(t.powertrains || []), JSON.stringify(parsed.sections)]);
  }
}

/* ── Declined work → reminder ──────────────────────────────────────────── */

// service_reminders.service_type is a fixed list; map the item to the nearest.
const REMINDER_TYPE_BY_KEY = [
  [/^tyre|^wheel/, 'tire_service'], [/pad|disc|brake/, 'brake_repair'], [/oil/, 'oil_change'],
  [/battery|hv_|light|warning|charge/, 'electrical'], [/transmission/, 'transmission'],
];
export function reminderTypeFor(result) {
  for (const [re, t] of REMINDER_TYPE_BY_KEY) if (re.test(result.item_key)) return t;
  if (result.service_type === 'diagnostic') return 'diagnostic';
  if (result.service_type === 'bodywork') return 'bodywork';
  if (result.service_type === 'service') return 'general_maintenance';
  return 'other';
}

/** Days until the reminder: the item's own setting, else 7 for urgent and 30 for needs attention. */
export function remindAfterDays(result, item) {
  if (item?.remind_after_days) return result.rating === 'red' ? Math.min(7, item.remind_after_days) : item.remind_after_days;
  return result.rating === 'red' ? 7 : 30;
}
