/**
 * Intake rules from the client's review (2026-11-02):
 *
 *  - the vehicle: VIN, plate number, emirate and model year are required on
 *    the car booked in (the VIN check itself is VIN_REQUIRED in
 *    routes/work-orders.js); the vehicle type is one of VEHICLE_TYPES;
 *  - the odometer: required at intake, and never below the car's previous
 *    reading — for every role, managers included (no override);
 *  - the parts the customer accepts (Genuine / After-Market / Used), asked at
 *    the enquiry / work order and carried to the estimate;
 *  - the job types the Service Advisor ticks at Step 4 (multi-select).
 */
import { query } from './database.js';

// As lib/workflow.js PART_CATEGORIES (kept here so the two modules don't import each other).
const PART_CATEGORIES = ['genuine', 'after_market', 'used'];

export const VEHICLE_TYPES = {
  sedan: 'Sedan', crossover: 'Crossover', suv: 'SUV',
  medium_bus: 'Medium Bus', large_bus: 'Large Bus',
  medium_truck: 'Medium Truck', large_truck: 'Large Truck',
  hydraulic_equipment: 'Hydraulic equipment',
};

/**
 * The built-in job types (the old enquiry types). Each workshop edits its own
 * list in Settings → Categories (setting `job_types`, jobTypesFor() below);
 * these are its defaults, so nothing changes until someone edits it. Their
 * keys never change: they are stored on work orders, jobs and skills, and the
 * capacity planner (lib/capacity.js) plans by them.
 */
export const JOB_TYPES = {
  service: 'Service', repair: 'Repair', diagnostic: 'Diagnostic',
  bodywork: 'Bodywork', accident: 'Accident', other: 'Other',
};

// ── The workshop's job types (client feedback: "add it from Settings") ──────
// settings row: workshop_id, `key` = 'job_types', `value` = JSON
// [{ key, label, active }] in the order the workshop lists them.

export const JOB_TYPES_SETTING = 'job_types';
export const DEFAULT_JOB_TYPES = Object.entries(JOB_TYPES).map(([key, label]) => ({ key, label, active: true, builtin: true }));
/** A job type key: lower case a–z, 0–9 and _, at most 30 characters (job_card_tasks.service_type is VARCHAR(30)). */
export const isJobTypeKey = k => typeof k === 'string' && /^[a-z0-9_]{1,30}$/.test(k);
const humanizeKey = k => { const s = String(k ?? '').replace(/_/g, ' ').trim(); return s ? s[0].toUpperCase() + s.slice(1) : ''; };
/** A label as stored: single-spaced, trimmed. */
export const cleanJobTypeLabel = v => String(v ?? '').replace(/\s+/g, ' ').trim();

/** A saved list merged with the built-ins: the saved order; a built-in missing from it is added (active). Bad rows are dropped. */
export function mergeJobTypes(saved) {
  const out = [], seen = new Set();
  for (const r of Array.isArray(saved) ? saved : []) {
    const key = String(r?.key ?? '').trim().toLowerCase();
    if (!isJobTypeKey(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, label: cleanJobTypeLabel(r?.label).slice(0, 60) || JOB_TYPES[key] || humanizeKey(key), active: r?.active !== false, builtin: !!JOB_TYPES[key] });
  }
  for (const d of DEFAULT_JOB_TYPES) if (!seen.has(d.key)) out.push({ ...d });
  return out;
}

// Per workshop: { at, list }. Read again after a minute; replaced on save (invalidateJobTypes).
const JOB_TYPES_TTL_MS = 60 * 1000;
const jobTypesCache = new Map();

/** The workshop's job types [{ key, label, active, builtin }] — its saved list merged with the built-ins. */
export async function jobTypesFor(workshopId, q = query) {
  const id = Number(workshopId) || 0;
  const hit = jobTypesCache.get(id);
  if (hit && Date.now() - hit.at < JOB_TYPES_TTL_MS) return hit.list;
  let saved = null;
  try {
    const [row] = await q('SELECT `value` FROM settings WHERE workshop_id = ? AND `key` = ?', [id, JOB_TYPES_SETTING]);
    if (row?.value) saved = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
  } catch (err) {
    if (hit) return hit.list; // a database hiccup: keep the last list
    console.error('[JobTypes] load failed:', err.message);
  }
  const list = mergeJobTypes(saved);
  jobTypesCache.set(id, { at: Date.now(), list });
  return list;
}

/** After a save: the next jobTypesFor() reads the database again. */
export const invalidateJobTypes = workshopId => { jobTypesCache.delete(Number(workshopId) || 0); };

/** A job type's label in a list (jobTypesFor), else the built-in label, else the key in words. */
export const jobTypeLabelIn = (list, key) =>
  !key ? '' : (Array.isArray(list) && list.find(t => t.key === key)?.label) || JOB_TYPES[key] || humanizeKey(key);

/** The same, synchronously, from the workshop's list as last loaded (jobTypesFor warms it). */
export const jobTypeLabelFor = (workshopId, key) => jobTypeLabelIn(jobTypesCache.get(Number(workshopId) || 0)?.list, key);

/** { key: label } of a list — every type, inactive ones too (for labels). */
export const jobTypeLabelMap = list => Object.fromEntries((list || []).map(t => [t.key, t.label]));

/**
 * The keys a new value may use: the active types, plus `keep` — the keys the
 * record already has (an inactive type stays on what it is on).
 */
export function allowedJobTypeKeys(list, keep = []) {
  const set = new Set((list || DEFAULT_JOB_TYPES).filter(t => t.active).map(t => t.key));
  for (const k of Array.isArray(keep) ? keep : []) if (isJobTypeKey(k)) set.add(k);
  return set;
}

/** Keys in the list's order; keys not in the list (kept ones) after, as given. */
export function orderJobTypeKeys(keys, list = DEFAULT_JOB_TYPES) {
  const want = new Set(keys);
  const known = list.map(t => t.key);
  return [...known.filter(k => want.has(k)), ...[...want].filter(k => !known.includes(k))];
}

/**
 * The key of a new type, from its label: lower case a–z / 0–9 / _, at most 30
 * characters, not one of `taken` (a set) — "Brakes & ABS" → brakes_abs,
 * brakes_abs_2… A label with no Latin letters or digits gets type, type_2…
 */
export function jobTypeKeyFromLabel(label, taken = new Set()) {
  const base = String(label ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30).replace(/_+$/, '') || 'type';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const tail = `_${n}`;
    const key = base.slice(0, 30 - tail.length).replace(/_+$/, '') + tail;
    if (!taken.has(key)) return key;
  }
}

/** "Service, Repair, …" — the active types' labels, for messages. */
export const activeJobTypeLabels = (list = DEFAULT_JOB_TYPES) => list.filter(t => t.active).map(t => t.label).join(', ');

/** Why these keys are refused: an inactive type is named as such, else the active ones are listed. */
export function jobTypeRefusal(bad, list = DEFAULT_JOB_TYPES, what = 'Job type') {
  const inactive = (list || []).find(t => !t.active && bad.includes(t.key));
  if (inactive) return `${inactive.label} is an inactive job type (Settings → Categories): it is no longer offered.`;
  return `${what} must be one of: ${activeJobTypeLabels(list)}.`;
}

/** A vehicle type key, null for blank; throws-style result { error } for an unknown one. */
export function parseVehicleType(v) {
  if (v === undefined) return { value: undefined };
  if (v === null || String(v).trim() === '') return { value: null };
  const key = String(v).trim().toLowerCase();
  return VEHICLE_TYPES[key] ? { value: key } : { error: `Vehicle type must be one of: ${Object.values(VEHICLE_TYPES).join(', ')}.` };
}

/** What a car booked in still lacks of the required details (VIN is checked separately). */
export function missingVehicleDetails(vehicle) {
  if (!vehicle) return [];
  const missing = [];
  if (!String(vehicle.plate_number || '').trim()) missing.push('plate number');
  if (!String(vehicle.plate_emirate || '').trim()) missing.push('emirate');
  if (!vehicle.year) missing.push('model year');
  return missing;
}
export const vehicleDetailsRequired = missing => ({
  code: 'VEHICLE_DETAILS_REQUIRED', missing,
  message: `The vehicle's ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} required. Add ${missing.length > 1 ? 'them' : 'it'} to the vehicle before booking it in.`,
});

export const ODOMETER_REQUIRED = { code: 'ODOMETER_REQUIRED', message: 'The odometer reading is required — read it from the dashboard.' };

/**
 * The car's previous reading: for a new visit the highest of the vehicle
 * record and its visits (not cancelled); for an existing work order the
 * highest on the car's EARLIER visits, so correcting this one's own reading
 * is not refused. { last, work_order_number } or null.
 */
export async function previousOdometer({ vehicleId, workshopId, workOrderId = null, q = query }) {
  if (!vehicleId) return null;
  const [visit] = await q(
    `SELECT odometer_in AS reading, work_order_number FROM work_orders
      WHERE vehicle_id = ? AND workshop_id = ? AND odometer_in IS NOT NULL AND status <> 'cancelled'
        ${workOrderId ? 'AND id < ?' : ''}
      ORDER BY odometer_in DESC LIMIT 1`,
    workOrderId ? [vehicleId, workshopId, workOrderId] : [vehicleId, workshopId]
  );
  let best = visit ? { last: Number(visit.reading), work_order_number: visit.work_order_number } : null;
  if (!workOrderId) {
    const [v] = await q('SELECT mileage FROM vehicles WHERE id = ? AND workshop_id = ?', [vehicleId, workshopId]);
    if (v?.mileage != null && (!best || Number(v.mileage) > best.last)) best = { last: Number(v.mileage), work_order_number: null };
  }
  return best;
}

/**
 * The odometer check: null when the reading may be saved, else
 * { status, body } to send. A lower reading is refused whoever enters it;
 * a missing reading is the caller's to judge.
 */
export async function checkOdometer({ reading, vehicleId, workshopId, workOrderId = null, q = query }) {
  if (reading == null || !vehicleId) return null;
  const prev = await previousOdometer({ vehicleId, workshopId, workOrderId, q });
  if (!prev || reading >= prev.last) return null;
  const fmt = n => Number(n).toLocaleString('en-US');
  const where = prev.work_order_number ? ` on ${prev.work_order_number}` : ' on the vehicle record';
  return { status: 400, body: { success: false, code: 'ODOMETER_BELOW_LAST', last_mileage: prev.last,
    message: `The odometer reading (${fmt(reading)} km) is below the car's previous reading (${fmt(prev.last)} km${where}). Check the dashboard — the new reading must be the same or higher.` } };
}

/** A parts preference from the body: an array or 'genuine,used'; undefined = not sent, null = cleared. */
export function parsePartsPreference(v) {
  if (v === undefined) return { value: undefined };
  if (v === null || v === '' || (Array.isArray(v) && !v.length)) return { value: null };
  const list = Array.isArray(v) ? v : String(v).split(',');
  const clean = list.map(s => String(s).trim().toLowerCase().replace('-', '_').replace('aftermarket', 'after_market'));
  if (clean.some(c => !PART_CATEGORIES.includes(c))) return { error: 'Parts preference must be Genuine, After-Market and/or Used.' };
  return { value: PART_CATEGORIES.filter(c => clean.includes(c)).join(',') };
}

/**
 * Job types from the body: an array of keys; [] / null clears.
 * `types` is the workshop's list (jobTypesFor) — the built-ins when not given;
 * `keep` the keys the work order already has: an inactive type it carries may
 * stay, a new one must be active.
 */
export function parseJobTypes(v, types = DEFAULT_JOB_TYPES, keep = []) {
  if (v === undefined) return { value: undefined };
  if (v === null || (Array.isArray(v) && !v.length)) return { value: null };
  const list = Array.isArray(v) ? v : String(v).split(',');
  const clean = [...new Set(list.map(s => String(s).trim().toLowerCase()))];
  const allowed = allowedJobTypeKeys(types, keep);
  const bad = clean.filter(c => !allowed.has(c));
  if (bad.length) return { error: jobTypeRefusal(bad, types) };
  return { value: JSON.stringify(orderJobTypeKeys(clean, types)) };
}

/** work_orders.job_types as an array. */
export const jobTypesOf = row => {
  try { const v = typeof row?.job_types === 'string' ? JSON.parse(row.job_types) : row?.job_types; return Array.isArray(v) ? v : []; }
  catch { return []; }
};
