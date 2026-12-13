/**
 * NewEstimateModal — staff-side estimate builder, sent to a customer for
 * per-line approval (routes/estimates.js: POST /, PUT /:id, POST /:id/send).
 *
 * Deliberately separate from NewWorkOrderModal, not a replacement for it.
 * "New Job Card" still creates a job card immediately — a walk-in whose car
 * is on the ramp right now cannot wait on an email round-trip. This is for
 * the case the workshop actually asked for: build the estimate, the
 * customer approves or rejects each line from their phone, and the job card
 * appears automatically the moment every line is decided
 * (estimates.js: applyLineDecision → convertEstimateToWorkOrder).
 *
 * Process Steps 4–5: lines are grouped into JOBS ("AC compressor", "Brake
 * pads"), each with its labour line(s) and part line(s). The Service Advisor
 * chooses the customer's parts preference (Genuine / After-Market / Used,
 * any combination) and prices labour; the Storekeeper prices every part line
 * in each category of the preference, or marks it not available. So a part
 * line has no price input here unless the user is allowed to price parts;
 * the server ignores an advisor's part price anyway and notifies the Store.
 *
 * Props:
 *   open, onClose, onSent        — as before (WorkOrders.jsx, Estimates.jsx)
 *   onSaved({ estimateId, … })   — after a create or an edit
 *   intakeWorkOrder              — { id, work_order_number, customer_id, customer_name,
 *                                    vehicle_id, plate_number }: the estimate is for an
 *                                    existing job card; customer & vehicle are locked to it.
 *                                    When its technical report (Step 4) is completed, a new
 *                                    estimate starts from the report's service lines: one job
 *                                    each, a labour line to price, its parts for the Store
 *   editEstimate                 — the GET /estimates/:id payload ({ estimate, lines }):
 *                                    edit mode (PUT), line ids sent back so Store prices carry over
 *   kind                         — 'supplementary' to raise one (Estimates: "Supplementary
 *                                    estimate", the job card's "Raise a supplementary estimate");
 *                                    left out: whichever the work order needs next
 *
 * Client decisions (3 Nov 2026): an estimate is raised for a work order once
 * its technical inspection is completed. The form asks the server first
 * (GET /estimates/raise-check) and says up front what it would refuse — no
 * technical inspection yet (with the way to it), an estimate already open —
 * instead of failing at Save. Opened without a work order (the Estimates
 * page, a quote from an enquiry) it offers the work orders that are ready
 * (GET /estimates/ready-jobs) instead of a customer: a quote from an enquiry
 * or for a customer alone has no technical inspection, so it is not raised.
 * Work beyond the main estimate is a SUPPLEMENTARY estimate (SEST-…): at a
 * fixed cost — its parts priced by the Store in ONE type (the type the
 * customer took on the main estimate unless changed here; with no main
 * estimate, the first they asked for), so every line has one firm price —
 * approved by the customer with their consent. Client feedback (16 Nov 2026,
 * point 7): it shares the technical report with the customer even when the
 * main estimate is empty, so it can be raised as soon as the technical
 * inspection is completed (main estimate decided, open or not raised; one
 * supplementary estimate open at a time). Its form lists the report's jobs
 * with tick boxes ("From the technical report", GET /raise-check `report`):
 * ticking one adds it — its labour line with the report's hours, and its
 * parts — unticking takes it off; a job already on another estimate of the
 * job (pending or approved there) is marked ("On main estimate EST-…") and
 * cannot be ticked, so nothing is billed twice. Lines can still be added
 * and changed by hand. The main estimate is still pre-filled from the
 * report — without the jobs already on a supplementary estimate.
 *
 * Also exports the parts-category helpers and SendEstimatePanel (the
 * preference with its totals + channel picker) shared with pages/Estimates.jsx
 * and pages/Store.jsx.
 */
import { useState, useEffect, useContext, useMemo, useRef } from 'react';
import {
  Xmark, Wrench, Cube, Plus, Trash, SendMail, FloppyDisk, Label, Mail, Whatsapp, WarningCircle, Copy, Check,
} from 'iconoir-react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import api from '../lib/api';
// Labour codes and the item master as suggestions on the lines (13 Dec 2026)
import CatalogueInput from './CatalogueInput';
import RecipientsPicker from './RecipientsPicker';
import { AuthContext } from '../context/AuthContext';
import { serverTime } from '../lib/serverTime';

const ORANGE = '#cf3f26';
const NAVY = '#244066';

/* ── Who may price what (mirrors lib/workflow.js ROLE_GROUPS) ─────────── */
const MANAGER_ROLES = ['admin', 'super_admin', 'general_manager', 'workshop_manager'];
const MANAGER_SLUGS = ['general_manager', 'workshop_manager'];
function isManager(u) {
  return !!u && (u.is_owner === true || Number(u.is_owner) === 1
    || MANAGER_ROLES.includes(u.role) || MANAGER_SLUGS.includes(u.role_slug));
}
/** Storekeeper / part advisor, or a manager: may enter Genuine / After-Market prices. */
export function mayPriceParts(u) {
  return !!u && (isManager(u) || ['storekeeper', 'part_advisor'].includes(u.role_slug) || u.role === 'part_advisor');
}
/** Service Advisor, or a manager: may price labour. */
export function mayPriceLabour(u) {
  return !!u && (isManager(u) || u.role_slug === 'service_advisor' || u.role === 'service_advisor');
}

/* ── Parts categories (mirror lib/workflow.js, client changes D4) ────────
 * The customer's parts preference is any combination of Genuine,
 * After-Market and Used. The Store prices each part line in every category
 * of the preference (available or not, price, expected delivery) and may
 * offer an alternative category when a requested one is not available —
 * it counts only once the customer approves it. No automatic fallback.
 */
const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
/** *_available is 1 / 0 / null; 0 means "not available". */
export const isNA = v => v !== null && v !== undefined && v !== '' && Number(v) === 0;

export const PART_CATEGORIES = ['genuine', 'after_market', 'used'];
export const DEFAULT_PREFERENCE = ['genuine', 'after_market'];
const CATEGORY_EN = { genuine: 'Genuine', after_market: 'After-Market', used: 'Used' };
/** A category's name on screen. */
export const categoryLabel = (t, c) => t(`estimates.cat_${c}`, CATEGORY_EN[c] || c);
/** "Genuine and Used" */
export function categoryWords(t, pref) {
  const names = (pref || []).map(c => categoryLabel(t, c));
  return names.length > 1 ? t('estimates.cat_list', '{{a}} and {{b}}', { a: names.slice(0, -1).join(', '), b: names.at(-1) }) : names[0] || '';
}
const COL = { genuine: 'genuine', after_market: 'aftermarket', used: 'used' };
/** The estimate_lines columns of a category. */
export const catCols = c => ({ price: `${COL[c]}_price`, available: `${COL[c]}_available`, expected: `${COL[c]}_expected_date` });

/** The estimate's parts preference (old estimates: from the format they were sent in). */
export function preferenceOf(e) {
  const raw = Array.isArray(e?.preference) ? e.preference : e?.parts_preference;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const pref = PART_CATEGORIES.filter(c => list.includes(c));
  if (pref.length) return pref;
  if (e?.estimate_format === 'genuine') return ['genuine'];
  if (e?.estimate_format === 'after_market') return ['after_market'];
  return DEFAULT_PREFERENCE;
}

/** One category of a part line: price (null = none), available true/false/null, expected_date, decided, usable. */
export function partCategory(l, c) {
  const col = catCols(c);
  const na = isNA(l[col.available]);
  const price = na ? null : num(l[col.price]);
  return { option: c, price, available: na ? false : price != null ? true : null,
    expected_date: !na && l[col.expected] ? String(l[col.expected]).slice(0, 10) : null, decided: na || price != null, usable: price != null };
}

/** False for a line priced as one unit price before categories existed. */
export function hasCategoryPricing(l) {
  return PART_CATEGORIES.some(c => { const col = catCols(c); return (l[col.price] ?? null) !== null || (l[col.available] ?? null) !== null; });
}

/** The part types ticked on a line (9 Dec 2026: tick boxes on each part; one job-wide type from 30 Nov). Mirrors lib/workflow.js lineTypes. */
export function lineTypes(l) {
  const raw = Array.isArray(l?.part_type) ? l.part_type : String(l?.part_type ?? '').split(',');
  const set = new Set(raw.map(x => String(x).trim()));
  return PART_CATEGORIES.filter(c => set.has(c));
}
/** The categories a line is priced in: the types ticked on it, else the estimate's preference. */
export const linePreference = (l, pref) => { const own = lineTypes(l); return own.length ? own : pref; };

/** The requested categories and the alternative (priced, outside the preference) of a part line. */
export function partOptions(l, estimatePref) {
  const pref = linePreference(l, estimatePref);
  const requested = pref.map(c => partCategory(l, c));
  let alternative = null;
  const alt = l.alternative_option;
  if (alt && PART_CATEGORIES.includes(alt) && !pref.includes(alt)) {
    const o = partCategory(l, alt);
    if (o.usable) {
      alternative = { ...o, alternative: true,
        for: pref.includes(l.alternative_for) ? l.alternative_for : (requested.find(r => r.available === false)?.option || null),
        approved: l.alternative_approved === null || l.alternative_approved === undefined ? null : Number(l.alternative_approved) === 1 };
    }
  }
  return { requested, alternative };
}

/** The option a part line counts at: the customer's choice while on offer, else the first priced, available requested one. */
export function effectiveOption(l, pref) {
  const { requested, alternative } = partOptions(l, pref);
  const usable = requested.filter(o => o.usable);
  if (l.part_option) {
    const chosen = usable.find(o => o.option === l.part_option) || (alternative?.option === l.part_option && alternative.approved ? alternative : null);
    if (chosen) return chosen;
  }
  return usable[0] || null;
}

/** A part line the Store has still to price: a requested category neither priced nor marked not available. */
export function partUnpriced(l, pref) {
  if (l.line_type !== 'parts') return false;
  if (!hasCategoryPricing(l)) return !(Number(l.unit_price) > 0);
  return partOptions(l, pref).requested.some(o => !o.decided);
}

/** The grouping key the server uses for a job. */
export const jobKeyOf = l => String(l.job_name || l.description || 'Job').trim() || 'Job';

/**
 * Per job and per category of the preference (before VAT) — the same
 * arithmetic as lib/workflow.js summariseEstimatePricing: a part counts in
 * a category only when priced and available in it (else the job is flagged
 * na), alternatives are listed apart and in no total.
 */
export function summarisePricing(lines, basePref = DEFAULT_PREFERENCE) {
  // The preference, plus any job part type outside it (30 Nov 2026).
  const pref = PART_CATEGORIES.filter(c => basePref.includes(c) || (lines || []).some(l => lineTypes(l).includes(c)));
  const jobs = new Map();
  const alternatives = [];
  let unpricedParts = 0, unpricedLabour = 0, partLines = 0;
  for (const l of lines || []) {
    if (l.line_type === 'discount') continue;
    const key = jobKeyOf(l);
    if (!jobs.has(key)) jobs.set(key, { job: key, labour: 0, other: 0, parts: Object.fromEntries(pref.map(c => [c, 0])), na: {}, alternative: 0, partLines: 0, waiting: 0, type: null, mixed: false });
    const j = jobs.get(key);
    // The job's one type: every part of it quoted in the same single type.
    const own = lineTypes(l);
    if (l.line_type === 'parts' || own.length) {
      if (own.length !== 1 || (j.type && j.type !== own[0])) j.mixed = true;
      else j.type = own[0];
    }
    const qty = Number(l.quantity) || 1;
    if (l.line_type === 'labour') {
      if (!(Number(l.unit_price) > 0)) unpricedLabour++;
      j.labour += qty * Number(l.unit_price || 0);
    } else if (l.line_type === 'parts') {
      partLines++; j.partLines++;
      if (partUnpriced(l, pref)) { unpricedParts++; j.waiting++; }
      if (!hasCategoryPricing(l)) { for (const c of pref) j.parts[c] += qty * Number(l.unit_price || 0); continue; }
      const { requested, alternative } = partOptions(l, pref);
      // In a type the part was ticked for, its price there; in another, its
      // first priced type (lib/workflow.js summariseEstimatePricing).
      const fallback = requested.find(o => o.usable) || null;
      const noneAvailable = requested.length > 0 && requested.every(r => r.available === false);
      for (const c of pref) {
        const o = requested.find(r => r.option === c);
        const at = o || fallback;
        if (at?.usable) j.parts[c] += qty * at.price;
        else if (o ? o.available === false : noneAvailable) j.na[c] = true;
      }
      if (alternative) {
        j.alternative += qty * alternative.price;
        alternatives.push({ line_id: l.id ?? null, job: key, description: l.description, ...alternative, quantity: qty, amount: qty * alternative.price });
      }
    } else {
      j.other += qty * Number(l.unit_price || 0);
    }
  }
  const r2 = n => Math.round(n * 100) / 100;
  for (const j of jobs.values()) if (j.mixed) j.type = null;
  const out = [...jobs.values()].map(j => ({
    job: j.job, part_type: j.type, labour: r2(j.labour), other: r2(j.other), part_lines: j.partLines, waiting: j.waiting, na: j.na,
    parts: Object.fromEntries(pref.map(c => [c, r2(j.parts[c])])),
    totals: Object.fromEntries(pref.map(c => [c, r2(j.labour + j.parts[c] + j.other)])),
    alternative_parts: r2(j.alternative),
  }));
  return {
    preference: pref, jobs: out, alternatives,
    // Every job has its own part type: one total, no column per type.
    per_job_type: out.length > 0 && out.every(j => j.part_type),
    totals: Object.fromEntries(pref.map(c => [c, r2(out.reduce((s, j) => s + j.totals[c], 0))])),
    unpricedParts, unpricedLabour, partLines,
  };
}

const money = v => `AED ${Number(v || 0).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/* ── Form rows ────────────────────────────────────────────────────────── */
let seq = 0;
const uid = () => `r${++seq}`;
const perCategory = v => Object.fromEntries(PART_CATEGORIES.map(c => [c, v]));
// price / na: the Store's price and "not available" per category (only shown to whoever prices parts).
const blankLine = () => ({
  key: uid(), id: null, description: '', quantity: 1, unit_price: '', part_number: '', urgency: 'now', operation_id: null, code: '',
  price: perCategory(''), na: perCategory(false), orig: null,
  types: null,   // a part's ticked types (9 Dec 2026); null = the form's default
});
const blankJob = (name = '') => ({ key: uid(), name, labour: [blankLine()], parts: [blankLine()] });

/** Edit mode: the estimate's lines back into job blocks. Other line types are kept aside, untouched. */
function jobsFromLines(lines) {
  const byName = new Map();
  const extras = [];
  for (const l of lines || []) {
    if (!['labour', 'parts'].includes(l.line_type)) { extras.push(l); continue; }
    const name = String(l.job_name || '').trim();
    if (!byName.has(name)) byName.set(name, { key: uid(), name, labour: [], parts: [] });
    if (!byName.get(name).type && PART_CATEGORIES.includes(l.part_type)) byName.get(name).type = l.part_type;
    byName.get(name)[l.line_type].push({
      key: uid(), id: l.id, description: l.description || '', quantity: Number(l.quantity) || 1,
      unit_price: num(l.unit_price) ?? '', part_number: l.part_number || '', urgency: l.urgency || 'now',
      operation_id: l.operation_id || null, code: l.operation_code || '',
      price: Object.fromEntries(PART_CATEGORIES.map(c => [c, num(l[catCols(c).price]) ?? ''])),
      na: Object.fromEntries(PART_CATEGORIES.map(c => [c, isNA(l[catCols(c).available])])),
      orig: l,
      types: l.line_type === 'parts' && lineTypes(l).length ? lineTypes(l) : null,
    });
  }
  const jobs = [...byName.values()];
  return { jobs: jobs.length ? jobs : [blankJob()], extras };
}

/**
 * A new estimate from the work order's technical report (Step 4, completed
 * by the Supervisor / Foreman): each service line a job — one labour line
 * (the report's labour, else the job; its hours as the quantity) with no
 * price, the advisor prices it — and its parts, which go to the Store for
 * pricing as usual.
 */
function jobsFromReport(lines) {
  const jobs = (lines || []).filter(l => String(l?.job || '').trim()).map(l => jobFromReport(l));
  return jobs.length ? jobs : [blankJob()];
}
/** One service line of the report as a job block; `reportKey`: the report job it was ticked from (a supplementary estimate). */
function jobFromReport(l, reportKey = null) {
  return {
    key: uid(), name: String(l.job).trim(), reportKey,
    labour: [{ ...blankLine(), description: String(l.labour || l.job).trim(), quantity: Number(l.hours) || 1 }],
    parts: (l.parts || []).length
      ? l.parts.map(p => ({ ...blankLine(), description: String(p.description || '').trim(), part_number: p.part_number || '', quantity: Number(p.quantity) || 1 }))
      : [blankLine()],
  };
}
/** A job's name as the server matches it to the report (routes/estimates.js jobMatchKey). */
const jobMatchKey = v => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
/** Edit mode: the job blocks that are report jobs, ticked (matched by name, each report job once). */
function linkReport(jobs, report) {
  if (!report?.jobs?.length) return jobs;
  const used = new Set();
  return jobs.map(j => {
    const k = jobMatchKey(j.name || j.labour[0]?.description || j.parts[0]?.description);
    const rj = k ? report.jobs.find(r => !used.has(r.key) && jobMatchKey(r.job) === k) : null;
    if (!rj) return j;
    used.add(rj.key);
    return { ...j, reportKey: rj.key };
  });
}
/** Nothing typed yet: the one empty job a new estimate starts with. */
const untouched = jobs => jobs.length === 1 && !jobs[0].name.trim()
  && [...jobs[0].labour, ...jobs[0].parts].every(r => !r.description.trim() && !String(r.part_number || '').trim());

/** A form part row as an estimate line (the shape partUnpriced() reads): the saved line, with the form's prices when they can be edited here. */
function rowAsPart(r, pref, editable) {
  const l = { ...(r.orig || {}), line_type: 'parts', unit_price: r.orig?.unit_price || 0 };
  if (editable) {
    for (const c of pref) {
      const col = catCols(c);
      l[col.price] = r.na[c] ? null : r.price[c];
      l[col.available] = r.na[c] ? 0 : num(r.price[c]) != null ? 1 : null;
    }
  }
  return l;
}

// Fields this form doesn't edit, carried over on an existing line so the PUT keeps them.
const CARRY = ['unit_cost', 'discount_pct', 'payer_direction', 'operation_id', 'insurance_ref', 'warranty_ref', 'customer_status', 'part_option'];
const carry = o => Object.fromEntries(CARRY.filter(k => o && o[k] !== undefined && o[k] !== null).map(k => [k, o[k]]));

const URGENCY = [
  { value: 'now', label: 'Now' },
  { value: 'soon', label: 'Soon' },
  { value: 'can_wait', label: 'Can wait' },
];

const CUSTOMER_TYPES = [
  { value: 'retail_cash', label: 'Retail / cash' },
  { value: 'credit', label: 'Credit account' },
  { value: 'insurance', label: 'Insurance' },
  // Stored as internal_fleet for every internal account (Fleet, Insurance or
  // Asset); shown as "Internal" with the Step 1 subcategory.
  { value: 'internal_fleet', label: 'Internal' },
];
const SUB_LABELS = { fleet: 'Fleet', insurance: 'Insurance', asset: 'Asset', staff: 'Staff', walkin: 'Walk-in' };

/** The account type that follows from Step 1 (main category + subcategory). */
function typeFromClass(k) {
  if (!k) return 'retail_cash';
  if (k.cls === 'internal') return 'internal_fleet';
  if (k.sub === 'insurance') return 'insurance';
  if (k.sub === 'fleet') return 'credit';
  return 'retail_cash';
}

export default function NewEstimateModal({ open, onClose, onSent, onSaved, intakeWorkOrder = null, editEstimate = null, enquiry = null, kind: requestedKind = null }) {
  const { t } = useTranslation();
  const { user } = useContext(AuthContext) || {};
  const canParts = mayPriceParts(user);
  const canLabour = mayPriceLabour(user);
  const editE = editEstimate?.estimate || null;
  const isEdit = !!editE;
  // The work order the estimate is for: as given, or chosen here from the ones ready for an estimate.
  const [pickedWo, setPickedWo] = useState(null);
  const intakeWo = intakeWorkOrder || pickedWo;
  // The car's make and model: the labour codes are per model, and parts rank the car's first (13 Dec 2026).
  const [car, setCar] = useState({ make: '', model: '' });
  const carVehicleId = editE?.vehicle_id || intakeWo?.vehicle_id || null;
  useEffect(() => {
    if (editE?.make || editE?.model) { setCar({ make: editE.make || '', model: editE.model || '' }); return undefined; }
    if (!carVehicleId) { setCar({ make: '', model: '' }); return undefined; }
    let live = true;
    api.get(`/vehicles/${carVehicleId}`).then(r => {
      const v = r?.data?.vehicle || r?.data || {};
      if (live && r?.success) setCar({ make: v.make || '', model: v.model || '' });
    }).catch(() => {});
    return () => { live = false; };
  }, [carVehicleId, editE?.make, editE?.model]);
  const locked = isEdit || !!intakeWo;
  // GET /estimates/raise-check for the work order: { ok, kind, code, message, main, technical_inspection, fixed_type }.
  const [check, setCheck] = useState(null);
  const [wantKind, setWantKind] = useState(requestedKind);
  const [readyJobs, setReadyJobs] = useState(null);
  // A supplementary estimate: its one part type (the fixed cost).
  const [fixedType, setFixedType] = useState(null);
  const supp = isEdit ? editE.kind === 'supplementary' : check?.ok && check.kind === 'supplementary';
  // Nothing can be saved until the server has said this work order can take an estimate.
  const blocked = !isEdit && (!intakeWo || !check?.ok);

  const [customerType, setCustomerType] = useState('retail_cash');
  const [typeTouched, setTypeTouched] = useState(false);
  // Step 1 classification of the job card (its snapshot, else the customer's
  // account): { cls, sub } or null while unknown.
  const [klass, setKlass] = useState(null);
  // Insurer's claim / policy number (or a fleet's LPO), kept on every line (estimate_lines.insurance_ref).
  const [claimRef, setClaimRef] = useState('');
  const manager = isManager(user);
  const [jobs, setJobs] = useState(() => [blankJob()]);
  const [extras, setExtras] = useState([]);
  // Client feedback (18 Nov 2026), point 4: a supplementary estimate's tick box
  // for the workshop's fixed cost (Settings), one line the customer approves.
  const [fixedOn, setFixedOn] = useState(false);
  // The customer's parts preference: which categories the Store prices and the customer chooses from.
  // A supplementary estimate has one: its fixed type.
  const [prefState, setPref] = useState(DEFAULT_PREFERENCE);
  // As the customer asked at the enquiry / work order (client review,
  // 2 Nov 2026): then the estimate offers only those categories.
  const [askedPref, setAskedPref] = useState(null);
  // Part types on each part (client feedback, 9 Dec 2026; one per job from
  // 30 Nov): tick boxes Genuine / After-Market / Used on every part line, any
  // combination. A new part starts at the types the customer asked for (else
  // Genuine); the Parts Advisor prices a unit price in each ticked type, and
  // the estimate's preference is the types its parts use. An estimate saved
  // before job types existed keeps its one preference.
  const legacyPref = isEdit && !supp && !(editEstimate?.lines || []).some(l => lineTypes(l).length);
  const perPart = !supp && !legacyPref;
  const defaultTypes = askedPref?.length ? askedPref : ['genuine'];
  const typesOf = r => (r?.types?.length ? PART_CATEGORIES.filter(c => r.types.includes(c)) : defaultTypes);
  const usedTypes = PART_CATEGORIES.filter(c => jobs.some(j => j.parts.some(r => r.description.trim() && typesOf(r).includes(c))));
  const pref = supp ? [fixedType || prefState[0] || 'genuine'] : perPart ? (usedTypes.length ? usedTypes : defaultTypes) : prefState;
  // Every part in one type: the totals show one price, not a column per type.
  const oneType = perPart && pref.length === 1;
  const [submitting, setSubmitting] = useState(null); // null | 'draft' | 'store' | 'send' | 'save'
  const [error, setError] = useState('');
  const [result, setResult] = useState(null); // { kind, estimateId, estimate_number, … }
  const [sendData, setSendData] = useState(null); // GET /estimates/:id payload for the send step
  // The jobs came from the work order's technical report: { by, at } for the note.
  const [fromReport, setFromReport] = useState(null);
  const jobsRef = useRef(jobs);
  useEffect(() => { jobsRef.current = jobs; }, [jobs]);

  const editKey = editE ? `${editE.id}:${editE.version}` : '';
  useEffect(() => {
    if (!open) return;
    setCustomerType('retail_cash'); setTypeTouched(false); setKlass(null); setClaimRef('');
    setFromReport(null); setPickedWo(null); setCheck(null); setWantKind(requestedKind); setReadyJobs(null);
    setFixedType(editE?.kind === 'supplementary' ? preferenceOf(editE)[0] : null);
    const fromEnquiry = !editE ? PART_CATEGORIES.filter(c => String(enquiry?.parts_preference || '').split(',').includes(c)) : [];
    setAskedPref(fromEnquiry.length ? fromEnquiry : null);
    setPref(editE ? preferenceOf(editE) : fromEnquiry.length ? fromEnquiry : DEFAULT_PREFERENCE);
    setFixedOn(!!editEstimate?.lines?.some(l => Number(l.is_fixed_fee) === 1));
    if (editEstimate?.lines) {
      const r = jobsFromLines(editEstimate.lines.filter(l => Number(l.is_fixed_fee) !== 1));
      // A supplementary estimate's jobs that are the report's show ticked (GET /estimates/:id `report`).
      setJobs(editE?.kind === 'supplementary' ? linkReport(r.jobs, editEstimate.report) : r.jobs); setExtras(r.extras);
    } else {
      setJobs([blankJob()]); setExtras([]);
    }
    setSubmitting(null); setError(''); setResult(null); setSendData(null);
  }, [open, editKey, intakeWorkOrder?.id, enquiry?.id, requestedKind]); // eslint-disable-line react-hooks/exhaustive-deps

  // Can the work order take an estimate now, and which kind? Asked before
  // anything is typed, so a refusal is said up front.
  useEffect(() => {
    if (!open || isEdit || !intakeWo?.id) { setCheck(null); return; }
    let live = true;
    setCheck(null);
    const q = new URLSearchParams({ work_order_id: String(intakeWo.id) });
    if (wantKind) q.set('kind', wantKind);
    api.get(`/estimates/raise-check?${q}`).then(r => {
      if (!live) return;
      if (r?.success) {
        setCheck(r.data);
        if (r.data?.kind === 'supplementary' && r.data.fixed_type) setFixedType(r.data.fixed_type);
      } else setCheck({ ok: false, code: 'CHECK_FAILED', message: r?.message || t('estimates.err_check', 'Could not check the work order — try again.') });
    }).catch(() => { if (live) setCheck({ ok: false, code: 'CHECK_FAILED', message: t('estimates.err_check', 'Could not check the work order — try again.') }); });
    return () => { live = false; };
  }, [open, isEdit, intakeWo?.id, wantKind]); // eslint-disable-line react-hooks/exhaustive-deps

  // Opened without a work order: the ones ready for an estimate, to choose from.
  useEffect(() => {
    if (!open || isEdit || intakeWorkOrder) return;
    let live = true;
    api.get('/estimates/ready-jobs').then(r => { if (live) setReadyJobs(r?.success ? (r.data || []) : []); })
      .catch(() => { if (live) setReadyJobs([]); });
    return () => { live = false; };
  }, [open, isEdit, intakeWorkOrder]);

  // The job card's classification decides the account type ("From the job
  // card") and whether the external-customer approval applies.
  useEffect(() => {
    if (!open || !intakeWo?.id || isEdit) return;
    let live = true;
    (async () => {
      try {
        const [w, c] = await Promise.all([
          api.get(`/work-orders/${intakeWo.id}`).catch(() => null),
          intakeWo.customer_id ? api.get(`/customers/${intakeWo.customer_id}`).catch(() => null) : null,
        ]);
        if (!live) return;
        const wo = w?.success ? w.data : {};
        const cu = c?.success ? c.data : {};
        const cls = wo.intake_customer_class || cu.customer_class || null;
        const sub = wo.intake_customer_subcategory || cu.customer_subcategory || null;
        setKlass(cls ? { cls, sub } : { cls: 'external', sub: null });
        const asked = PART_CATEGORIES.filter(c => String(wo.parts_preference || '').split(',').includes(c));
        if (asked.length) { setAskedPref(asked); setPref(asked); }
      } catch { if (live) setKlass({ cls: 'external', sub: null }); }
    })();
    return () => { live = false; };
  }, [open, intakeWo?.id, isEdit]); // eslint-disable-line react-hooks/exhaustive-deps

  // Step 4: a new main estimate on a work order whose technical report is
  // completed starts from the report's service lines (GET /raise-check
  // `report`) — unless the advisor has typed something meanwhile — leaving
  // out a job already on a supplementary estimate raised before it.
  // Everything stays editable. A supplementary estimate starts empty: its
  // report jobs are ticked onto it (ReportPicker).
  const mainReady = !!check?.ok && check.kind === 'main';
  const checkReport = check?.ok ? check.report || null : null;
  useEffect(() => {
    if (!open || !intakeWo?.id || isEdit || !mainReady) return;
    if (!checkReport?.jobs?.length || !untouched(jobsRef.current)) return;
    const free = checkReport.jobs.filter(j => !j.on_estimate);
    if (free.length) setJobs(jobsFromReport(free));
    setFromReport({ by: checkReport.completed_by_name || '', at: checkReport.completed_at, none: !free.length,
      left: checkReport.jobs.filter(j => j.on_estimate).map(j => ({ job: j.job, estimate_number: j.on_estimate.estimate_number })) });
  }, [open, intakeWo?.id, isEdit, mainReady, checkReport]);

  // A supplementary estimate's "From the technical report": the report's
  // jobs to tick (new: GET /raise-check; edit: GET /estimates/:id).
  const report = supp ? (isEdit ? editEstimate?.report || null : checkReport) : null;
  /** Tick a report job: its job block (labour at the report's hours, its parts) joins the form; untick: it leaves. */
  const toggleReportJob = rj => setJobs(prev => {
    if (prev.some(j => j.reportKey === rj.key)) {
      const rest = prev.filter(j => j.reportKey !== rj.key);
      return rest.length ? rest : [blankJob()];
    }
    const added = jobFromReport(rj, rj.key);
    return untouched(prev) ? [added] : [...prev, added];
  });

  if (!open) return null;

  const vatRate = Number(editE?.vat_rate ?? 5);

  /* ── account type ── */
  // Internal removes the Supervisor / Workshop Manager approval, so for an
  // external customer only a manager may choose it.
  const fromClass = typeFromClass(klass);
  const typeOptions = CUSTOMER_TYPES.filter(o => o.value !== 'internal_fleet' || manager || klass?.cls === 'internal');
  const typeLabel = v => (v === 'internal_fleet' && klass?.cls === 'internal' && klass.sub
    ? `${t('estimates.ctype_internal_fleet', 'Internal')} · ${t(`workflow.val.sub_${klass.sub}`, SUB_LABELS[klass.sub] || klass.sub)}`
    : t(`estimates.ctype_${v}`, (CUSTOMER_TYPES.find(o => o.value === v) || {}).label || v));
  const effectiveType = intakeWo ? (typeTouched ? customerType : fromClass) : customerType;

  /* ── edits ── */
  const patchJob = (jobKey, fn) => setJobs(prev => prev.map(j => (j.key === jobKey ? fn(j) : j)));
  const setJobName = (jobKey, name) => patchJob(jobKey, j => ({ ...j, name }));
  const updateLine = (jobKey, kind, rowKey, field, value) =>
    patchJob(jobKey, j => ({ ...j, [kind]: j[kind].map(r => (r.key === rowKey ? { ...r, [field]: value } : r)) }));
  const addLine = (jobKey, kind) => patchJob(jobKey, j => ({ ...j, [kind]: [...j[kind], blankLine()] }));
  /** Several fields of a line at once (a labour code or a catalogue part picked). */
  const patchRow = (jobKey, kind, rowKey, patch) =>
    patchJob(jobKey, j => ({ ...j, [kind]: j[kind].map(r => (r.key === rowKey ? { ...r, ...patch } : r)) }));
  const removeLine = (jobKey, kind, rowKey) => patchJob(jobKey, j => ({ ...j, [kind]: j[kind].filter(r => r.key !== rowKey) }));
  const addJob = () => setJobs(prev => [...prev, blankJob()]);
  const removeJob = jobKey => setJobs(prev => (prev.length > 1 ? prev.filter(j => j.key !== jobKey) : prev));

  /* ── what's on the form ── */
  const filled = rows => rows.filter(r => r.description.trim());
  const allLabour = jobs.flatMap(j => filled(j.labour));
  const allParts = jobs.flatMap(j => filled(j.parts));
  // The fixed cost set up in Settings (GET /raise-check, or GET /estimates/:id when editing).
  const fixedFee = supp ? (isEdit ? editE?.fixed_fee : check?.fixed_fee) || null : null;
  const fixedAmount = fixedOn && fixedFee?.amount > 0 ? Number(fixedFee.amount) : 0;
  const labourTotal = allLabour.reduce((s, r) => s + (Number(r.quantity) || 0) * (Number(r.unit_price) || 0), 0) + fixedAmount;
  // Parts per category of the preference — no fallback to another category.
  const partsByCat = summarisePricing(jobs.flatMap(j => filled(j.parts).map(r => ({
    ...rowAsPart(r, perPart ? typesOf(r) : pref, canParts), ...(perPart ? { part_type: typesOf(r).join(',') } : {}),
    quantity: Number(r.quantity) || 0, job_name: 'all' }))), pref);
  const catParts = c => partsByCat.jobs.reduce((sum, x) => sum + (x.parts[c] || 0), 0);
  const partsWaiting = partsByCat.unpricedParts;
  const labourUnpriced = allLabour.filter(r => !(Number(r.unit_price) > 0)).length;
  const withVat = n => n * (1 + vatRate / 100);
  const togglePref = c => setPref(p => (p.includes(c) ? (p.length > 1 ? p.filter(x => x !== c) : p) : PART_CATEGORIES.filter(x => x === c || p.includes(x))));

  function buildLines() {
    const out = [];
    for (const j of jobs) {
      const rows = [...filled(j.labour).map(r => ['labour', r]), ...filled(j.parts).map(r => ['parts', r])];
      const jobName = (j.name.trim() || rows[0]?.[1].description.trim() || '').slice(0, 200);
      for (const [type, r] of rows) {
        const o = r.orig || {};
        const line = {
          ...carry(o),
          ...(r.id ? { id: r.id } : {}),
          line_type: type,
          job_name: jobName || null,
          description: r.description.trim(),
          quantity: Number(r.quantity) || 1,
          unit_cost: Number(o.unit_cost) || 0,
          urgency: r.urgency,
          ...(perPart && type === 'parts' ? { part_type: typesOf(r).join(',') } : {}),
        };
        if (type === 'labour') {
          line.unit_price = Number(r.unit_price) || 0;
          line.operation_id = r.operation_id || null;
        } else {
          line.part_number = r.part_number.trim() || undefined;
          // Ignored by the server unless the user prices parts; kept for legacy single-price lines.
          line.unit_price = Number(o.unit_price) || 0;
          // The categories of the preference only; a delivery date or an
          // alternative set on the Estimates screen is kept by the server.
          if (canParts) {
            for (const c of (perPart ? typesOf(r) : pref)) {
              if (!r.na[c] && num(r.price[c]) == null) continue;
              const col = catCols(c);
              line[col.price] = r.na[c] ? null : num(r.price[c]);
              line[col.available] = !r.na[c];
            }
          }
        }
        out.push(line);
      }
    }
    // The fixed cost: priced and worded by the server from Settings.
    if (fixedAmount > 0) {
      const old = editEstimate?.lines?.find(l => Number(l.is_fixed_fee) === 1);
      out.push({ ...(old ? { id: old.id } : {}), is_fixed_fee: true, line_type: 'labour', job_name: fixedFee.label, description: fixedFee.label, quantity: 1, unit_price: fixedAmount, unit_cost: 0, urgency: 'now' });
    }
    // Sublet / consumable / discount lines this form doesn't show — sent back as they are.
    for (const x of extras) {
      out.push({
        ...carry(x), id: x.id, line_type: x.line_type, job_name: x.job_name || null, description: x.description,
        part_number: x.part_number || undefined, quantity: Number(x.quantity) || 1,
        unit_cost: Number(x.unit_cost) || 0, unit_price: Number(x.unit_price) || 0, urgency: x.urgency || 'now',
      });
    }
    // New estimate on an insurance / fleet account: the claim, policy or LPO
    // reference goes with each line (printed on the estimate and invoice).
    if (!isEdit && claimRef.trim()) for (const l of out) l.insurance_ref = claimRef.trim().slice(0, 200);
    return out;
  }

  function validate() {
    if (blocked) return check?.message || t('estimates.err_choose_wo', 'Choose the work order the estimate is for.');
    if (!isEdit && !supp && !manager && effectiveType === 'internal_fleet' && klass?.cls !== 'internal') {
      return t('estimates.err_internal_manager', 'This customer is External: only a manager can raise the estimate as Internal.');
    }
    if (!allLabour.length && !allParts.length && !fixedAmount) {
      return report?.jobs?.length
        ? t('estimates.err_no_lines_report', 'Tick a job from the technical report, or add a labour or part line with a description.')
        : t('estimates.err_no_lines', 'Add at least one labour or part line with a description.');
    }
    if (!pref.length) return t('estimates.err_pref', 'Choose the customer’s parts preference — at least one of Genuine, After-Market or Used.');
    for (const r of [...allLabour, ...allParts]) {
      if (!(Number(r.quantity) > 0)) return t('estimates.err_qty', '"{{d}}" needs a quantity above zero.', { d: r.description.trim() });
    }
    for (const r of allLabour) {
      if (r.unit_price !== '' && !(Number(r.unit_price) >= 0)) return t('estimates.err_price', '"{{d}}" needs a valid price.', { d: r.description.trim() });
    }
    if (canParts) {
      for (const r of allParts) {
        if (pref.some(c => !r.na[c] && r.price[c] !== '' && !(Number(r.price[c]) >= 0))) {
          return t('estimates.err_price', '"{{d}}" needs a valid price.', { d: r.description.trim() });
        }
      }
    }
    return '';
  }

  async function submit(kind) {
    const msg = validate();
    if (msg) { setError(msg); return; }
    setSubmitting(kind); setError('');
    try {
      if (isEdit) {
        const res = await api.put(`/estimates/${editE.id}`, { lines: buildLines(), parts_preference: pref });
        if (!res.success) { setError(res.message || t('estimates.err_save', 'Could not save the estimate.')); return; }
        onSaved?.({ estimateId: editE.id, estimate_number: editE.estimate_number, edited: true });
        // Save & send (9 Dec 2026: "why do I have to open it again to click
        // send?"): straight on to the send step.
        if (kind === 'send') {
          const d = await api.get(`/estimates/${editE.id}`).catch(() => null);
          if (d?.success) {
            setSendData(d);
            setResult({ estimateId: editE.id, estimate_number: editE.estimate_number, parts_to_price: 0, pref, kind: 'send' });
            return;
          }
        }
        onClose?.();
        return;
      }
      // Always for a work order (the estimate follows its technical inspection).
      const body = {
        vat_rate: 5,
        kind: supp ? 'supplementary' : 'main',
        parts_preference: pref,
        lines: buildLines(),
        intake_work_order_id: Number(intakeWo.id),
      };
      if (intakeWo.customer_id) body.customer_id = Number(intakeWo.customer_id);
      if (intakeWo.vehicle_id) body.vehicle_id = Number(intakeWo.vehicle_id);
      // "From the work order": the type that follows from its classification
      // (Retail, Credit for a fleet, Insurance, Internal). Unknown → the server
      // decides. A supplementary estimate is on its main estimate's account.
      if (!supp) {
        if (typeTouched) body.customer_type = customerType;
        else if (klass) body.customer_type = fromClass;
      }
      const res = await api.post('/estimates', body);
      if (!res.success) {
        setError(res.message || t('estimates.err_save', 'Could not save the estimate.'));
        // Refused for the work order's state (no technical inspection, an
        // estimate opened meanwhile …): show it as the form's notice too.
        if (res.code && !['PARTS_PREFERENCE_REQUIRED', 'FIXED_COST_ONE_TYPE', 'ROLE_NOT_ALLOWED'].includes(res.code)) {
          setCheck(c => ({ ...(c || {}), ok: false, code: res.code, message: res.message, main: res.main_estimate || c?.main || null }));
        }
        return;
      }
      const base = { estimateId: res.estimateId, estimate_number: res.estimate_number, parts_to_price: Number(res.parts_to_price) || 0, pref: res.parts_preference || pref,
        supplementary: res.kind === 'supplementary' };
      onSaved?.(base);
      // From here on the estimate exists: never show an error that invites a
      // retry from this form, which would create a second copy.
      if (kind === 'send' && !base.parts_to_price) {
        const d = await api.get(`/estimates/${res.estimateId}`).catch(() => null);
        if (d?.success) { setSendData(d); setResult({ ...base, kind: 'send' }); return; }
      }
      setResult({ ...base, kind: base.parts_to_price ? 'store' : (labourUnpriced ? 'labour' : 'draft') });
    } catch (e) {
      setError(e?.message || t('estimates.err_save', 'Could not save the estimate.'));
    } finally {
      setSubmitting(null);
    }
  }

  const lockedName = isEdit ? (editE.customer_full_name || editE.customer_name) : intakeWo?.customer_name;
  const lockedPlate = isEdit
    ? [editE.plate_number || editE.vehicle_plate, [editE.make, editE.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ')
    : intakeWo?.plate_number;
  const woNumber = intakeWo?.work_order_number || (isEdit && (editE.intake_work_order_number || editE.intake_work_order_id)
    ? editE.intake_work_order_number || `#${editE.intake_work_order_id}` : '');
  // The main estimate a supplementary one adds to.
  const mainNumber = isEdit ? editE.parent_estimate?.estimate_number : check?.main?.estimate_number;
  /** Choosing the work order here: a fresh form for it (pre-filled from its report when it is ready). */
  const pickWo = j => {
    setPickedWo(j ? { id: j.id, work_order_number: j.work_order_number, customer_id: j.customer_id, customer_name: j.customer_name,
      vehicle_id: j.vehicle_id, plate_number: [j.plate_number, [j.make, j.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ') } : null);
    setJobs([blankJob()]); setExtras([]); setFromReport(null); setKlass(null); setTypeTouched(false); setAskedPref(null); setPref(DEFAULT_PREFERENCE);
    // The kind the list offers it for: a job with its main estimate takes a supplementary one.
    setWantKind(requestedKind || j?.kind || null); setError('');
  };

  return (
    <div style={st.overlay} onClick={onClose}>
      <div style={st.modal} onClick={e => e.stopPropagation()}>
        <div style={st.header}>
          <div style={{ minWidth: 0 }}>
            <h2 style={st.title}>
              {isEdit
                ? (supp ? t('estimates.edit_supp_title', 'Edit supplementary estimate {{n}}', { n: editE.estimate_number }) : t('estimates.edit_title', 'Edit estimate {{n}}', { n: editE.estimate_number }))
                : supp ? t('estimates.new_supp_title', 'New supplementary estimate') : t('estimates.new_title', 'New Estimate')}
            </h2>
            <div style={st.chips}>
              {woNumber ? (
                <p style={st.woChip}>{t('estimates.for_job_card', 'For work order {{wo}}', { wo: woNumber })}</p>
              ) : enquiry?.enquiry_number ? (
                <p style={st.woChip}>{t('estimates.for_enquiry', 'For enquiry {{n}}', { n: enquiry.enquiry_number })}</p>
              ) : (
                <p style={st.subtitle}>
                  {t('estimates.new_sub_wo', 'An estimate is raised for a work order once its technical inspection is completed. Group the work into jobs — labour and parts for each; the Store prices the parts, then it goes to the customer for approval line by line.')}
                </p>
              )}
              {supp && (
                <p style={st.suppChip}>{mainNumber
                  ? t('estimates.supp_chip', 'Supplementary to {{n}} · fixed cost', { n: mainNumber })
                  : t('estimates.supp_chip_plain', 'Supplementary · fixed cost')}</p>
              )}
            </div>
          </div>
          <button style={st.closeBtn} onClick={onClose} aria-label={t('estimates.close', 'Close')}><Xmark width={18} height={18} /></button>
        </div>

        <div style={st.body}>
          {error && <div style={st.error}>{error}</div>}

          {result ? (
            <ResultView
              t={t} result={result} sendData={sendData} onClose={onClose}
              onSendDone={res => {
                if (res.held) { setResult(r => ({ ...r, kind: 'held', heldMsg: res.message })); return; }
                setResult(r => ({ ...r, kind: 'sent', sentTo: res.message, approval_url: res.approval_url, whatsapp_url: res.whatsapp_url, channel: res.channel }));
                onSent?.({ estimateId: result.estimateId, estimate_number: result.estimate_number });
              }}
              onSendCancel={() => setResult(r => ({ ...r, kind: 'draft' }))}
            />
          ) : (
            <>
              {/* No work order given: choose one of those ready for an estimate. */}
              {!isEdit && !intakeWorkOrder && (
                <WorkOrderPicker t={t} jobs={readyJobs} value={pickedWo?.id} enquiry={enquiry} onPick={pickWo} />
              )}
              {!isEdit && intakeWo && (
                <RaiseNotice t={t} check={check} woId={intakeWo.id} onClose={onClose}
                  onKind={intakeWorkOrder ? k => { setWantKind(k); setJobs([blankJob()]); setFromReport(null); setError(''); } : null} />
              )}
            </>
          )}
          {!result && !blocked && (
            <>
              {isEdit && editE.status === 'sent_to_customer' && (
                <div style={st.warn}>
                  <WarningCircle width={16} height={16} style={{ flexShrink: 0 }} />
                  <span>{t('estimates.edit_sent_warn', 'This estimate is with the customer. Saving changes takes it back to draft (and clears any manager approval) — send it again afterwards.')}</span>
                </div>
              )}

              {locked && (
                <div style={st.lockedBox}>
                  <div style={{ minWidth: 0 }}>
                    <div style={st.fieldLabel}>{t('estimates.customer', 'Customer')}</div>
                    <div style={st.lockedVal}>{lockedName || '—'}</div>
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={st.fieldLabel}>{t('estimates.vehicle', 'Vehicle')}</div>
                    <div style={st.lockedVal}>{lockedPlate || t('estimates.no_vehicle', 'No vehicle')}</div>
                  </div>
                  {!isEdit && !supp && (
                    <Field label={t('estimates.account_type', 'Account type')}>
                      <select style={st.input} value={typeTouched ? customerType : ''} onChange={e => { setCustomerType(e.target.value); setTypeTouched(!!e.target.value); }}>
                        <option value="">{t('estimates.account_from_wo', 'From the work order')}{klass ? ` (${typeLabel(fromClass)})` : ''}</option>
                        {typeOptions.map(o => <option key={o.value} value={o.value}>{typeLabel(o.value)}</option>)}
                      </select>
                    </Field>
                  )}
                  {!isEdit && !supp && ['insurance', 'credit'].includes(effectiveType) && (
                    <Field label={effectiveType === 'insurance' ? t('estimates.claim_ref', 'Claim / policy no. (optional)') : t('estimates.lpo_ref', 'LPO / PO no. (optional)')}>
                      <input style={st.input} value={claimRef} maxLength={200} onChange={e => setClaimRef(e.target.value)} />
                    </Field>
                  )}
                </div>
              )}

              {supp && (
                <div style={st.suppNote} role="note">
                  <Label width={15} height={15} style={{ flexShrink: 0, marginTop: 2 }} />
                  <span>{mainNumber
                    ? t('estimates.supp_note_report', 'Supplementary estimate — work on this job beyond the main estimate {{n}}, at a fixed cost: tick the technical report’s jobs below, or add lines. The Store prices every part in the one type below, so each line has one firm price; the customer approves it with their consent. Approved work goes onto the same job card.', { n: mainNumber })
                    : t('estimates.supp_note_alone', 'Supplementary estimate — raised on its own (this job has no main estimate; one can still be raised), at a fixed cost: tick the technical report’s jobs below, or add lines. The Store prices every part in the one type below, so each line has one firm price; the customer approves it with their consent. Approved work goes onto the same job card.')}</span>
                </div>
              )}

              {supp ? (
                <div style={st.prefBox}>
                  <div style={st.prefHead}>
                    <span style={st.fieldLabel} id="est-fixed-label">{t('estimates.fixed_type_label', 'Part type — fixed cost')}</span>
                    <span style={st.prefHint}>{t('estimates.fixed_type_hint', 'One type for every part, so each line has one price — the customer does not choose between types.')}</span>
                  </div>
                  <div style={st.prefChips} role="radiogroup" aria-labelledby="est-fixed-label">
                    {PART_CATEGORIES.map(c => {
                      const on = pref[0] === c;
                      return (
                        <button key={c} type="button" role="radio" aria-checked={on} style={{ ...st.prefChip, ...(on ? st.prefChipOn : null) }}
                          onClick={() => setFixedType(c)}>
                          {on ? <Check width={14} height={14} /> : null} {categoryLabel(t, c)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : legacyPref && (
              <div style={st.prefBox}>
                <div style={st.prefHead}>
                  <span style={st.fieldLabel} id="est-pref-label">{t('estimates.pref_label', 'Customer’s parts preference')}</span>
                  <span style={st.prefHint}>{askedPref
                    ? t('estimates.pref_hint_asked', 'As the customer asked on the work order — the Store prices only these, and the customer chooses between them.')
                    : t('estimates.pref_hint', 'The Store prices these for every part; the customer chooses between them. Pick at least one.')}</span>
                </div>
                <div style={st.prefChips} role="group" aria-labelledby="est-pref-label">
                  {askedPref ? askedPref.map(c => (
                    <span key={c} style={{ ...st.prefChip, ...st.prefChipOn, cursor: 'default' }}>
                      <Check width={14} height={14} /> {categoryLabel(t, c)}
                    </span>
                  )) : PART_CATEGORIES.map(c => {
                    const on = pref.includes(c);
                    return (
                      <button key={c} type="button" aria-pressed={on} style={{ ...st.prefChip, ...(on ? st.prefChipOn : null) }}
                        title={on && pref.length === 1 ? t('estimates.pref_keep_one', 'At least one category is needed') : undefined}
                        onClick={() => togglePref(c)}>
                        {on ? <Check width={14} height={14} /> : <Plus width={14} height={14} />} {categoryLabel(t, c)}
                      </button>
                    );
                  })}
                </div>
              </div>
              )}

              {fromReport && (
                <div style={st.reportNote} role="status">
                  <Wrench width={15} height={15} style={{ flexShrink: 0 }} />
                  {fromReport.none ? (
                    <span>{t('estimates.from_report_none', 'Every job of the technical report is already on a supplementary estimate ({{list}}) — add the main estimate’s lines by hand.', {
                      list: fromReport.left.map(x => `${x.job}: ${x.estimate_number}`).join(', '),
                    })}</span>
                  ) : (
                    <span>{t('estimates.from_report', 'Pre-filled from the technical report (completed by {{name}} on {{date}}).', {
                      name: fromReport.by || '—',
                      date: fromReport.at ? serverTime(fromReport.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—',
                    })}{fromReport.left?.length > 0 && ` ${t('estimates.from_report_left', 'Left out — already on a supplementary estimate: {{list}}.', {
                      list: fromReport.left.map(x => `${x.job} (${x.estimate_number})`).join(', '),
                    })}`}</span>
                  )}
                </div>
              )}

              {supp && (
                <FixedFeeBox t={t} fee={fixedFee} on={fixedOn} onChange={setFixedOn} money={money} vatRate={vatRate}
                  mainEmpty={!isEdit && check?.main_empty === true} manager={manager} />
              )}

              {supp && report && (
                <ReportPicker t={t} report={report} jobs={jobs} onToggle={toggleReportJob} />
              )}

              {jobs.map((j, ji) => (
                <JobBlock
                  key={j.key} t={t} job={j} index={ji} canRemove={jobs.length > 1} pref={pref} fromReport={supp && j.reportKey != null}
                  typesOf={perPart ? typesOf : null}
                  canParts={canParts} canLabour={canLabour}
                  onName={v => setJobName(j.key, v)}
                  onRemove={() => removeJob(j.key)}
                  onLine={(kind, rowKey, f, v) => updateLine(j.key, kind, rowKey, f, v)}
                  onRow={(kind, rowKey, patch) => patchRow(j.key, kind, rowKey, patch)} car={car}
                  onAdd={kind => addLine(j.key, kind)}
                  onDel={(kind, rowKey) => removeLine(j.key, kind, rowKey)}
                />
              ))}
              <button style={st.addJobBtn} onClick={addJob}><Plus width={15} height={15} /> {t('estimates.add_job', 'Add job')}</button>

              {extras.length > 0 && (
                <p style={st.note}>
                  {t('estimates.extras_kept', '{{n}} other line(s) (sublet, consumables, discount) are kept as they are.', { n: extras.length })}
                </p>
              )}

              <div style={st.totalsBox}>
                <Row label={t('estimates.labour', 'Labour')} value={money(labourTotal - fixedAmount)} />
                {fixedAmount > 0 && <Row label={t('estimates.fixed_fee_row', 'Fixed cost — {{label}}', { label: fixedFee.label })} value={money(fixedAmount)} />}
                {allParts.length > 0 && (partsWaiting === allParts.length ? (
                  <Row label={t('estimates.parts', 'Parts')} value={t('estimates.priced_by_store', 'Priced by the Store')} muted />
                ) : pref.map(c => (
                  <Row key={c} label={oneType ? t('estimates.parts', 'Parts') : t('estimates.parts_cat', 'Parts — {{cat}}', { cat: categoryLabel(t, c) })} value={money(catParts(c))} />
                )))}
                <div style={st.totalDivider} />
                {allParts.length > 0 && partsWaiting < allParts.length ? pref.map(c => (
                  <Row key={c} label={oneType ? t('estimates.total_vat', 'Estimate total (incl. {{v}}% VAT)', { v: vatRate }) : t('estimates.total_cat_vat', 'Total with {{cat}} parts (incl. {{v}}% VAT)', { cat: categoryLabel(t, c), v: vatRate })}
                    value={money(withVat(labourTotal + catParts(c)))} strong />
                )) : (
                  <Row label={allParts.length ? t('estimates.labour_vat', 'Labour (incl. {{v}}% VAT)', { v: vatRate }) : t('estimates.total_vat', 'Estimate total (incl. {{v}}% VAT)', { v: vatRate })}
                    value={money(withVat(labourTotal))} strong />
                )}
                {partsWaiting > 0 && (
                  <p style={st.waitNote}>
                    <Label width={14} height={14} style={{ flexShrink: 0 }} />
                    {canParts
                      ? t('estimates.parts_unpriced_self_cat', '{{n}} part line(s) have no price yet — enter {{cats}} or mark it not available.', { n: partsWaiting, cats: categoryWords(t, pref) })
                      : perPart ? t('estimates.parts_to_store_job', '{{n}} part line(s) will go to the Store for pricing when you save.', { n: partsWaiting })
                      : t('estimates.parts_to_store_cat', '{{n}} part line(s) will go to the Store for pricing ({{cats}}) when you save.', { n: partsWaiting, cats: categoryWords(t, pref) })}
                  </p>
                )}
              </div>
            </>
          )}
        </div>

        {!result && (
          <div style={st.footer}>
            <button style={st.ghostBtn} onClick={onClose}>{blocked ? t('estimates.close', 'Close') : t('estimates.cancel', 'Cancel')}</button>
            {!blocked && <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {isEdit ? (
                <>
                  <button style={{ ...(partsWaiting > 0 || labourUnpriced > 0 ? st.primaryBtn : st.ghostBtn), opacity: submitting ? 0.7 : 1 }} disabled={!!submitting} onClick={() => submit('save')}>
                    <FloppyDisk width={15} height={15} /> {submitting === 'save' ? t('estimates.saving', 'Saving…') : t('estimates.save_changes', 'Save changes')}
                  </button>
                  {/* Everything priced: save and send in one go. */}
                  {partsWaiting === 0 && labourUnpriced === 0 && canLabour && (
                    <button style={{ ...st.primaryBtn, opacity: submitting ? 0.7 : 1 }} disabled={!!submitting} onClick={() => submit('send')}>
                      <SendMail width={15} height={15} /> {submitting === 'send' ? t('estimates.saving', 'Saving…') : t('estimates.save_and_send', 'Save & send…')}
                    </button>
                  )}
                </>
              ) : partsWaiting > 0 ? (
                <button style={{ ...st.primaryBtn, opacity: submitting ? 0.7 : 1 }} disabled={!!submitting} onClick={() => submit('store')}>
                  <Label width={15} height={15} /> {submitting ? t('estimates.saving', 'Saving…') : t('estimates.send_to_store', 'Save & send to the Store for pricing')}
                </button>
              ) : labourUnpriced > 0 ? (
                <button style={{ ...st.primaryBtn, opacity: submitting ? 0.7 : 1 }} disabled={!!submitting} onClick={() => submit('draft')}>
                  <FloppyDisk width={15} height={15} /> {submitting ? t('estimates.saving', 'Saving…') : t('estimates.save_estimate', 'Save estimate')}
                </button>
              ) : (
                <>
                  <button style={{ ...st.ghostBtn, opacity: submitting ? 0.6 : 1 }} disabled={!!submitting} onClick={() => submit('draft')}>
                    <FloppyDisk width={15} height={15} /> {submitting === 'draft' ? t('estimates.saving', 'Saving…') : t('estimates.save_draft', 'Save as draft')}
                  </button>
                  {canLabour && (
                    <button style={{ ...st.primaryBtn, opacity: submitting ? 0.7 : 1 }} disabled={!!submitting} onClick={() => submit('send')}>
                      <SendMail width={15} height={15} /> {submitting === 'send' ? t('estimates.saving', 'Saving…') : t('estimates.save_and_send', 'Save & send…')}
                    </button>
                  )}
                </>
              )}
            </div>}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Which work order, and can it take an estimate now ─────────────────── */

/**
 * The form opened without a work order: the open work orders whose technical
 * inspection is completed and that can take an estimate now — a main one, or
 * a supplementary one when the job has its main estimate (decided or not)
 * and no supplementary one open.
 */
function WorkOrderPicker({ t, jobs, value, enquiry, onPick }) {
  const label = j => [
    j.work_order_number, [j.plate_number, [j.make, j.model].filter(Boolean).join(' ')].filter(Boolean).join(' '), j.customer_name,
  ].filter(Boolean).join(' · ') + ' — ' + (j.kind === 'supplementary'
    ? t('estimates.wo_kind_supp', 'supplementary estimate (to {{n}})', { n: j.main?.estimate_number || '—' })
    : t('estimates.wo_kind_main', 'main estimate'));
  return (
    <div style={{ marginBottom: 16 }}>
      {enquiry && (
        <div style={st.warn}>
          <WarningCircle width={16} height={16} style={{ flexShrink: 0 }} />
          <span>{t('estimates.enquiry_no_quote', 'A quote is no longer raised from an enquiry: the estimate follows the work order\'s technical inspection. Open the work order for this car, do the physical and technical inspections, then raise the estimate — or choose its work order below if it is ready.')}</span>
        </div>
      )}
      <Field label={t('estimates.choose_wo', 'Work order *')}>
        <select style={st.input} value={value ? String(value) : ''} disabled={!jobs}
          onChange={e => onPick((jobs || []).find(j => String(j.id) === e.target.value) || null)}>
          <option value="">{!jobs ? t('estimates.loading', 'Loading…')
            : jobs.length ? t('estimates.choose_wo_ph', 'Choose the work order…') : t('estimates.no_ready_wo', 'No work order is ready for an estimate')}</option>
          {(jobs || []).map(j => <option key={j.id} value={j.id}>{label(j)}</option>)}
        </select>
      </Field>
      <p style={{ ...st.note, margin: '6px 0 0' }}>
        {t('estimates.choose_wo_hint_supp', 'Listed: open work orders whose technical inspection is completed — the estimate follows it. A job that already has its main estimate takes a supplementary estimate. To share the report on a supplementary estimate before raising the main one, use “Raise a supplementary estimate” on the job card.')}
      </p>
    </div>
  );
}

/**
 * What GET /estimates/raise-check said for the work order, before anything
 * is typed: checking…, or why no estimate can be raised now and the way on —
 * the technical inspection, the physical inspection, the estimate already
 * open, or a supplementary estimate instead of a second main one (whether
 * the main estimate is decided or still open, when no supplementary one is
 * open: check.can_supplementary).
 */
function RaiseNotice({ t, check, woId, onClose, onKind }) {
  if (!check) return <div style={st.checking}>{t('estimates.checking_wo', 'Checking the work order…')}</div>;
  if (check.ok) return null;
  const est = check.code === 'SUPPLEMENTARY_OPEN' ? check.open_supplementary : check.main;
  const go = {
    TECHNICAL_INSPECTION_REQUIRED: { to: `/work-orders/${woId}/technical-inspection`, label: t('estimates.open_tech_insp', 'Open the technical inspection') },
    PHYSICAL_INSPECTION_REQUIRED: { to: `/work-orders/${woId}/inspection?type=intake`, label: t('estimates.open_phys_insp', 'Open the physical inspection') },
    ESTIMATE_OPEN: est && { to: `/estimates?id=${est.id}`, label: t('estimates.open_est_n', 'Open {{n}}', { n: est.estimate_number }) },
    SUPPLEMENTARY_OPEN: est && { to: `/estimates?id=${est.id}`, label: t('estimates.open_est_n', 'Open {{n}}', { n: est.estimate_number }) },
  }[check.code];
  const title = {
    TECHNICAL_INSPECTION_REQUIRED: t('estimates.tech_first_title', 'The technical inspection comes first'),
    PHYSICAL_INSPECTION_REQUIRED: t('estimates.phys_first_title', 'The physical inspection comes first'),
    MAIN_ESTIMATE_DECIDED: t('estimates.main_decided_title', 'The main estimate is decided'),
    ESTIMATE_OPEN: t('estimates.main_open_title', 'This job already has its main estimate'),
    SUPPLEMENTARY_OPEN: t('estimates.supp_open_title', 'A supplementary estimate is already open'),
  }[check.code] || t('estimates.cannot_raise_title', 'No estimate can be raised for this work order now');
  // A second main estimate is refused; a supplementary one can be raised instead while none is open.
  const suppInstead = ['MAIN_ESTIMATE_DECIDED', 'ESTIMATE_OPEN'].includes(check.code) && check.can_supplementary !== false;
  return (
    <div style={st.notice} role="alert">
      <WarningCircle width={18} height={18} style={{ flexShrink: 0, marginTop: 1 }} />
      <div style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 800, marginBottom: 2 }}>{title}</div>
        <div>{check.message}</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          {go && <Link to={go.to} onClick={onClose} style={{ ...st.ghostBtn, textDecoration: 'none', padding: '7px 12px', fontSize: 12.5 }}>{go.label}</Link>}
          {suppInstead && onKind && (
            <button type="button" style={{ ...st.primaryBtn, padding: '7px 14px', fontSize: 12.5 }} onClick={() => onKind('supplementary')}>
              <Plus width={14} height={14} /> {t('estimates.raise_supp_instead', 'Raise a supplementary estimate')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── A supplementary estimate: the technical report's jobs to tick ─────── */

/**
 * "From the technical report" (client feedback, 16 Nov 2026, point 7): each
 * job of the completed report with a tick box. Ticked = its job block is on
 * the form (job.reportKey). A job already on another estimate of the job
 * (pending or approved there) says which and cannot be ticked — it would be
 * billed twice.
 */
/**
 * Point 4 (18 Nov 2026): "If the main estimation is empty, we should have an
 * option in the sup estimation to check the box, and it adds the fixed cost
 * which goes to the customer for approval." The amount and its wording are
 * the workshop's (Settings → Estimates); the server prices the line.
 */
function FixedFeeBox({ t, fee, on, onChange, money, vatRate, mainEmpty, manager }) {
  const ready = fee?.amount > 0;
  return (
    <label style={{ ...st.reportRow, ...(on ? st.reportRowOn : null), ...(ready ? null : st.reportRowOff), marginBottom: 12, alignItems: 'flex-start' }}>
      <input type="checkbox" checked={on && ready} disabled={!ready} onChange={e => onChange(e.target.checked)} style={st.reportCheck} />
      <span style={st.reportMain}>
        <span style={st.reportJob}>
          {ready
            ? t('estimates.fixed_fee_tick', 'Add the fixed cost — {{label}}: {{amount}} (+{{v}}% VAT)', { label: fee.label, amount: money(fee.amount), v: vatRate })
            : t('estimates.fixed_fee_unset', 'Add the fixed cost')}
        </span>
        <span style={st.reportMeta}>
          {!ready
            ? (manager
              ? t('estimates.fixed_fee_unset_mgr', 'Not set up yet — set the amount in Settings → Estimates.')
              : t('estimates.fixed_fee_unset_staff', 'Not set up yet — ask a manager to set the amount in Settings → Estimates.'))
            : mainEmpty
              ? t('estimates.fixed_fee_main_empty', 'The main estimate is empty: tick to share the technical report at the fixed cost. The customer approves it with their consent.')
              : t('estimates.fixed_fee_hint', 'One line at the fixed cost; the customer approves it with their consent. It is a charge, not a job for a technician.')}
        </span>
      </span>
    </label>
  );
}

function ReportPicker({ t, report, jobs, onToggle }) {
  const ticked = new Set(jobs.map(j => j.reportKey).filter(k => k !== null && k !== undefined));
  const free = report.jobs.filter(rj => !rj.on_estimate || ticked.has(rj.key)).length;
  const when = report.completed_at ? serverTime(report.completed_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
  return (
    <div style={st.reportBox} role="group" aria-labelledby="est-report-label">
      <div style={st.prefHead}>
        <span style={{ ...st.fieldLabel, display: 'inline-flex', alignItems: 'center', gap: 6 }} id="est-report-label">
          <Wrench width={14} height={14} /> {t('estimates.sest_report_title', 'From the technical report')}
          {ticked.size > 0 && <span style={st.reportCount}>{t('estimates.sest_report_ticked', '{{n}} ticked', { n: ticked.size })}</span>}
        </span>
        <span style={st.prefHint}>
          {t('estimates.sest_report_hint', 'Tick a job to add it — its labour at the report’s hours, and its parts — at the fixed cost for the customer’s approval. Untick it to take it off. You can still add or change lines by hand.')}
          {(report.completed_by_name || when) && ` ${t('estimates.sest_report_by', 'Report completed by {{name}} on {{date}}.', { name: report.completed_by_name || '—', date: when || '—' })}`}
        </span>
      </div>
      {report.jobs.length === 0 ? (
        <p style={{ ...st.note, margin: 0 }}>{t('estimates.sest_report_empty', 'The technical report has no jobs — add the lines by hand.')}</p>
      ) : (
        <ul style={st.reportList}>
          {report.jobs.map(rj => {
            const on = ticked.has(rj.key);
            const elsewhere = rj.on_estimate;
            const blocked = !!elsewhere && !on;
            const parts = (rj.parts || []).length;
            const meta = [
              rj.hours ? t('estimates.sest_report_hours', '{{h}} h labour', { h: rj.hours }) : t('estimates.sest_report_labour', 'Labour'),
              parts ? t('estimates.sest_report_parts', '{{n}} part(s)', { n: parts }) : t('estimates.sest_report_no_parts', 'no parts'),
            ].join(' · ');
            return (
              <li key={rj.key}>
                <label style={{ ...st.reportRow, ...(on ? st.reportRowOn : null), ...(blocked ? st.reportRowOff : null) }}
                  title={blocked ? t('estimates.sest_report_blocked', 'Already on {{n}} — it would be billed twice. Take it off there first to put it here.', { n: elsewhere.estimate_number }) : undefined}>
                  <input type="checkbox" checked={on} disabled={blocked} onChange={() => onToggle(rj)} style={st.reportCheck} />
                  <span style={st.reportMain}>
                    <span style={st.reportJob}>{rj.job}</span>
                    <span style={st.reportMeta}>{meta}</span>
                  </span>
                  {elsewhere && (
                    <span style={st.reportTag}>{elsewhere.kind === 'supplementary'
                      ? t('estimates.on_supp_n', 'On supplementary estimate {{n}}', { n: elsewhere.estimate_number })
                      : t('estimates.on_main_n', 'On main estimate {{n}}', { n: elsewhere.estimate_number })}</span>
                  )}
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {report.jobs.length > 0 && free === 0 && (
        <p style={{ ...st.note, margin: '8px 0 0' }}>{t('estimates.sest_report_all_on', 'Every job of the report is already on an estimate — add any further work by hand.')}</p>
      )}
    </div>
  );
}

/* ── One job: name + labour lines + part lines ─────────────────────────── */
function JobBlock({ t, job, index, canRemove, pref: estimatePref, canParts, canLabour, onName, onRemove, onLine, onRow, car = {}, onAdd, onDel, fromReport = false, typesOf = null }) {
  const lab = job.labour.filter(r => r.description.trim());
  const par = job.parts.filter(r => r.description.trim());
  const labour = lab.reduce((s, r) => s + (Number(r.quantity) || 0) * (Number(r.unit_price) || 0), 0);
  // `typesOf(row)`: the part types ticked on a part (9 Dec 2026) — it is priced in those only.
  const rowPref = r => (typesOf ? typesOf(r) : estimatePref);
  // This job's columns: the types its parts are quoted in.
  const pref = typesOf ? (PART_CATEGORIES.filter(c => par.some(r => typesOf(r).includes(c))).length
    ? PART_CATEGORIES.filter(c => par.some(r => typesOf(r).includes(c))) : typesOf(null)) : estimatePref;
  const asLine = r => ({ ...rowAsPart(r, rowPref(r), canParts), ...(typesOf ? { part_type: typesOf(r).join(',') } : {}) });
  const sum = summarisePricing(par.map(r => ({ ...asLine(r), quantity: Number(r.quantity) || 0, job_name: 'job' })), pref);
  // A tick box on or off; a part keeps at least one type.
  const toggleType = (r, c) => {
    const now = typesOf(r);
    const next = now.includes(c) ? now.filter(x => x !== c) : PART_CATEGORIES.filter(x => x === c || now.includes(x));
    if (next.length) onLine('parts', r.key, 'types', next);
  };
  const waiting = sum.unpricedParts;
  const parts = c => sum.jobs[0]?.parts[c] || 0;
  return (
    <div style={st.jobCard}>
      <div style={st.jobHead}>
        <span style={st.jobNo}>{t('estimates.job_n', 'Job {{n}}', { n: index + 1 })}</span>
        {fromReport && <span style={st.jobFromReport}><Wrench width={12} height={12} /> {t('estimates.job_from_report', 'Technical report')}</span>}
        <input style={{ ...st.input, flex: 1, minWidth: 160, fontWeight: 700 }} value={job.name}
          placeholder={t('estimates.job_name_ph', 'Job name, e.g. AC compressor')}
          onChange={e => onName(e.target.value)} />
        {canRemove && (
          <button style={st.lineDel} onClick={onRemove} title={t('estimates.remove_job', 'Remove job')} aria-label={t('estimates.remove_job', 'Remove job')}>
            <Trash width={15} height={15} />
          </button>
        )}
      </div>

      <div style={st.sectionLabel}><Wrench width={13} height={13} /> {t('estimates.labour', 'Labour')}</div>
      {job.labour.map(r => (
        <div key={r.key} style={st.lineRow}>
          {/* A labour code for the car's model fills the description, hours and rate (13 Dec 2026). */}
          <CatalogueInput kind="labour" car={car} style={{ ...st.input, flex: '2 1 180px' }}
            placeholder={t('estimates.labour_desc_ph2', 'Labour: type or pick a labour code')}
            value={r.description} picked={r.code ? `${r.code}` : null}
            onChange={v => onRow('labour', r.key, { description: v, ...(r.operation_id ? { operation_id: null, code: '' } : {}) })}
            onPick={op => onRow('labour', r.key, {
              description: op.name, operation_id: op.id, code: op.act_id,
              ...(op.line ? { quantity: op.line.quantity, ...(canLabour ? { unit_price: op.line.unit_price } : {}) } : {}),
            })} />
          <input style={{ ...st.input, width: 70 }} type="number" min="0" step="0.25" placeholder={t('estimates.hours', 'Hrs')}
            title={t('estimates.qty_hours', 'Quantity / hours')}
            value={r.quantity} onChange={e => onLine('labour', r.key, 'quantity', e.target.value)} />
          {canLabour ? (
            <input style={{ ...st.input, width: 100 }} type="number" min="0" step="0.01" placeholder={t('estimates.price', 'Price')}
              value={r.unit_price} onChange={e => onLine('labour', r.key, 'unit_price', e.target.value)} />
          ) : (
            <span style={st.hintChip} title={t('estimates.labour_hint_tip', 'Labour is priced by the Service Advisor')}>
              {Number(r.unit_price) > 0 ? money(r.unit_price) : t('estimates.priced_by_sa', 'Priced by the Service Advisor')}
            </span>
          )}
          <button style={st.lineDel} onClick={() => onDel('labour', r.key)} aria-label={t('estimates.remove_line', 'Remove line')}><Trash width={15} height={15} /></button>
        </div>
      ))}
      <button style={st.addLineBtn} onClick={() => onAdd('labour')}><Plus width={14} height={14} /> {t('estimates.add_labour', 'Labour line')}</button>

      <div style={{ ...st.sectionLabel, marginTop: 12 }}>
        <Cube width={13} height={13} /> {t('estimates.parts', 'Parts')}
        {!canParts && <span style={st.storeTag}><Label width={12} height={12} /> {t('estimates.priced_by_store', 'Priced by the Store')}</span>}
      </div>
      {job.parts.map(r => (
        <div key={r.key} style={st.partBlock}>
          <div style={{ ...st.lineRow, marginBottom: 0 }}>
            {/* Search the item master by name or part number (13 Dec 2026); typing freely still works. */}
            <CatalogueInput kind="parts" car={car} style={{ ...st.input, flex: '2 1 180px' }}
              placeholder={canParts ? t('estimates.part_desc_ph2', 'Part: name or part number') : t('estimates.part_name_ph', 'Part needed, e.g. Front brake pads')}
              value={r.description} picked={r.part_number || null}
              onChange={v => onLine('parts', r.key, 'description', v)}
              onPick={p => onRow('parts', r.key, { description: p.short_desc || p.long_desc || '', part_number: p.part_number || '' })} />
            {/* The part's name and quantity only (client feedback, 27 Nov 2026, point 11; owner,
                30 Nov 2026: "no part number for now") — the Store prices it, and may note the
                part number while pricing on the Estimates screen. No urgency (point 12). */}
            <input style={{ ...st.input, width: 62 }} type="number" min="0" step="1" placeholder={t('estimates.qty', 'Qty')}
              value={r.quantity} onChange={e => onLine('parts', r.key, 'quantity', e.target.value)} />
            <button style={st.lineDel} onClick={() => onDel('parts', r.key)} aria-label={t('estimates.remove_line', 'Remove line')}><Trash width={15} height={15} /></button>
          </div>
          {/* Which types this part is quoted in (client feedback, 9 Dec 2026). */}
          {typesOf && (
            <div style={st.typeRow} role="group" aria-label={t('estimates.part_types_for', 'Part types for {{part}}', { part: r.description || t('estimates.this_part', 'this part') })}>
              <span style={st.typeLbl}>{t('estimates.part_type_short', 'Part type')}</span>
              {PART_CATEGORIES.map(c => {
                const on = typesOf(r).includes(c);
                return (
                  <label key={c} style={{ ...st.typeCheck, ...(on ? st.typeCheckOn : null) }}
                    title={on && typesOf(r).length === 1 ? t('estimates.type_keep_one', 'At least one type is needed') : undefined}>
                    <input type="checkbox" checked={on} onChange={() => toggleType(r, c)} style={{ margin: 0 }} />
                    {categoryLabel(t, c)}
                  </label>
                );
              })}
            </div>
          )}
          {canParts ? (
            <div style={st.priceRow}>
              {rowPref(r).map(c => (
                <PriceInput key={c} t={t} label={categoryLabel(t, c)} value={r.price[c]} na={r.na[c]}
                  onValue={v => onLine('parts', r.key, 'price', { ...r.price, [c]: v })}
                  onNA={v => onLine('parts', r.key, 'na', { ...r.na, [c]: v })} />
              ))}
            </div>
          ) : r.orig ? (
            <div style={st.priceReadonly}><StorePrices t={t} line={typesOf ? { ...r.orig, part_type: typesOf(r).join(',') } : r.orig} pref={rowPref(r)} /></div>
          ) : null}
        </div>
      ))}
      <button style={st.addLineBtn} onClick={() => onAdd('parts')}><Plus width={14} height={14} /> {t('estimates.add_part', 'Part line')}</button>

      {(lab.length > 0 || par.length > 0) && (
        <div style={st.jobFoot}>
          <span>{t('estimates.labour', 'Labour')} <b>{money(labour)}</b></span>
          {par.length > 0 && (waiting === par.length
            ? <span>{t('estimates.parts', 'Parts')} <b style={{ color: '#b45309' }}>{t('estimates.waiting_store', 'Waiting for the Store')}</b></span>
            : pref.map(c => (
              <span key={c}>{t('estimates.total_cat', 'Total {{cat}}', { cat: categoryLabel(t, c) })} <b>{money(labour + parts(c))}</b></span>
            )))}
        </div>
      )}
    </div>
  );
}

function PriceInput({ t, label, value, na, onValue, onNA }) {
  // The price of one part (× the quantity on the estimate) — entered by the
  // Parts Advisor, never the Service Advisor (client feedback, 9 Dec 2026).
  return (
    <div style={st.priceCell}>
      <span style={st.priceLbl}>{label}<br /><span style={{ fontWeight: 500, fontSize: 11, color: '#64748b' }}>{t('estimates.unit_price', 'Unit price')}</span></span>
      <input style={{ ...st.input, width: 104, background: na ? '#f1f5f9' : '#fff' }} type="number" min="0" step="0.01"
        placeholder={na ? t('estimates.not_available_short', 'Not available') : 'AED'} disabled={na} aria-label={label}
        value={na ? '' : value} onChange={e => onValue(e.target.value)} />
      <label style={st.naToggle}>
        <input type="checkbox" checked={na} onChange={e => onNA(e.target.checked)} /> {t('estimates.not_available_short', 'Not available')}
      </label>
    </div>
  );
}

/** Read-only Store prices of an existing part line, per category of the preference, and its alternative. */
function StorePrices({ t, line, pref }) {
  if (partUnpriced(line, pref)) return <span style={{ color: '#b45309', fontWeight: 600 }}>{t('estimates.waiting_store', 'Waiting for the Store')}</span>;
  if (!hasCategoryPricing(line)) return <span>{money(line.unit_price)}</span>;
  const { requested, alternative } = partOptions(line, pref);
  return (
    <span>
      {requested.map((o, i) => (
        <span key={o.option}>{i > 0 ? ' · ' : ''}{categoryLabel(t, o.option)} <b>{o.usable ? money(o.price) : t('estimates.not_available_short', 'Not available')}</b></span>
      ))}
      {alternative && (
        <span> · {t('estimates.alt_short', 'Alternative')}: {categoryLabel(t, alternative.option)} <b>{money(alternative.price)}</b></span>
      )}
    </span>
  );
}

function UrgencySelect({ t, value, onChange }) {
  return (
    <select style={{ ...st.input, width: 98 }} value={value} onChange={e => onChange(e.target.value)} title={t('estimates.urgency', 'Urgency')}>
      {URGENCY.map(u => <option key={u.value} value={u.value}>{t(`estimates.urgency_${u.value}`, u.label)}</option>)}
    </select>
  );
}

/* ── After saving ──────────────────────────────────────────────────────── */
function ResultView({ t, result, sendData, onClose, onSendDone, onSendCancel }) {
  if (result.kind === 'send' && sendData) {
    return (
      <div>
        <div style={st.savedStrip}><Check width={16} height={16} /> {t('estimates.saved_choose_send', 'Estimate {{n}} saved — choose how to send it.', { n: result.estimate_number })}</div>
        <SendEstimatePanel data={sendData} onDone={onSendDone} onCancel={onSendCancel} cancelLabel={t('estimates.not_now', 'Not now')} />
      </div>
    );
  }
  return (
    <div style={result.kind === 'held' ? { ...st.resultBox, background: '#fdf4e5', borderColor: '#f3d9a8' } : st.resultBox}>
      <div style={{ ...st.resultTitle, color: result.kind === 'held' ? '#b45309' : '#15803d' }}>✓ {t('estimates.estimate_n', 'Estimate {{n}}', { n: result.estimate_number })}</div>
      {result.kind === 'sent' ? (
        <>
          <p>{result.channel === 'whatsapp'
            ? t('estimates.sent_whatsapp', 'WhatsApp has opened with the message — press Send there. The customer can approve or reject each line from their phone.')
            : t('estimates.sent_email', '{{to}}. The customer can approve or reject each line from their phone.', { to: result.sentTo })}</p>
          {result.whatsapp_url && (
            <p><a href={result.whatsapp_url} target="_blank" rel="noreferrer" style={st.waLink}><Whatsapp width={15} height={15} /> {t('estimates.open_whatsapp', 'Open WhatsApp again')}</a></p>
          )}
          {result.approval_url && (
            <p style={st.approvalLink}>{t('estimates.link_manual', 'Approval link:')} <a href={result.approval_url} target="_blank" rel="noreferrer">{result.approval_url}</a></p>
          )}
        </>
      ) : result.kind === 'held' ? (
        <p>{result.heldMsg || t('estimates.held_msg', 'Saved. A supervisor or workshop manager has to approve it before it goes to the customer — they have been notified.')} {t('estimates.held_where', 'It is waiting under Estimates → Needs approval.')}</p>
      ) : result.kind === 'store' ? (
        <p>{t('estimates.saved_store_cat', 'Saved. {{n}} part line(s) are with the Store for pricing ({{cats}}) — the Storekeeper has been notified. You will be notified when they are priced; then send it to the customer from Estimates.', { n: result.parts_to_price, cats: categoryWords(t, result.pref) })}</p>
      ) : result.kind === 'labour' ? (
        <p>{t('estimates.saved_labour', 'Saved. The labour still needs a price from the Service Advisor before it can be sent to the customer.')}</p>
      ) : (
        <p>{t('estimates.saved_draft', 'Saved as a draft. Open it from the Estimates screen to send it when ready.')}</p>
      )}
      <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 12, flexWrap: 'wrap' }}>
        {result.estimateId && (
          <Link to={`/estimates?id=${result.estimateId}`} style={{ ...st.ghostBtn, textDecoration: 'none' }} onClick={onClose}>
            {t('estimates.open_in_estimates', 'Open in Estimates')}
          </Link>
        )}
        <button style={st.primaryBtn} onClick={onClose}>{t('estimates.done', 'Done')}</button>
      </div>
    </div>
  );
}

/* ── Send: the parts preference with its totals + channel ─────────────── */

/** Plain-words explanation of a failed POST /estimates/:id/send. */
export function sendErrorText(t, res) {
  switch (res?.code) {
    case 'PARTS_NOT_PRICED':
      return {
        title: t('estimates.err_parts_title', 'The Store has not priced every part yet'),
        body: `${res.message || ''} ${t('estimates.err_parts_body_cat', 'Each part needs a price, or “not available”, in every category the customer asked for before they can see it.')}`.trim(),
      };
    case 'LABOUR_NOT_PRICED':
      return {
        title: t('estimates.err_labour_title', 'Labour has no price yet'),
        body: t('estimates.err_labour_body', 'The Service Advisor has to enter the labour price before this can go to the customer. Use Edit to add it.'),
      };
    case 'FIXED_COST_INCOMPLETE':
      // A supplementary estimate goes out at a fixed cost: every part needs its price.
      return {
        title: t('estimates.err_fixed_title', 'Not every line has a fixed price'),
        body: res.message || t('estimates.err_fixed_body', 'A part is not available in the estimate’s type — change or remove it with Edit, then send.'),
      };
    case 'EMAIL_FAILED':
      // The estimate is marked sent and its link is live; only the e-mail failed.
      return {
        title: t('estimates.err_email_failed_title', 'The e-mail was not sent'),
        body: res.message,
        noEmail: true,
        link: res.approval_url,
      };
    case 'MANAGER_APPROVAL_REQUIRED':
      return {
        title: t('estimates.err_signoff_title', 'Waiting for a manager’s approval'),
        body: res.message || t('estimates.held_msg', 'Saved. A supervisor or workshop manager has to approve it before it goes to the customer — they have been notified.'),
        held: true,
      };
    default:
      if (res?.status === 400 && /email/i.test(res?.message || '')) {
        return {
          title: t('estimates.err_no_email_title', 'No email address for this customer'),
          body: t('estimates.err_no_email_body', 'Type an email address, or send it by WhatsApp instead.'),
          noEmail: true,
        };
      }
      return { title: t('estimates.err_send_title', 'It was not sent'), body: res?.message || t('estimates.err_try_again', 'Please try again.') };
  }
}

/**
 * The send form. `data` is the GET /estimates/:id payload. Calls
 * onDone({ ...serverResponse, channel }) on success, or onDone({ held: true,
 * message }) when the estimate is waiting for a manager's sign-off.
 */
export function SendEstimatePanel({ data, onDone, onCancel, cancelLabel }) {
  const { t } = useTranslation();
  const e = data.estimate;
  const lines = useMemo(() => data.lines || [], [data.lines]);
  const pref = useMemo(() => preferenceOf(e), [e]);
  const summary = useMemo(() => summarisePricing(lines, pref), [lines, pref]);
  const parts = lines.filter(l => l.line_type === 'parts');
  const vat = Number(e.vat_rate ?? 5);

  const [channel, setChannel] = useState(() => (!e.customer_email && e.customer_phone ? 'whatsapp' : 'email'));
  const [email, setEmail] = useState(e.customer_email || '');
  const [phone, setPhone] = useState(e.customer_phone || '');
  // Several people at the customer's entity (client feedback, 27 Nov 2026, point 14).
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  const needsSignOff = !!e.needs_internal_approval && !data.can_approve;
  // A supplementary estimate: one type, one firm price per part, approved with the customer's consent.
  const fixed = e.kind === 'supplementary';
  const blocked = summary.unpricedParts > 0 || summary.unpricedLabour > 0;
  // Parts with nothing on offer in the preference and no alternative: the customer can only reject them.
  const unavailable = parts.filter(l => hasCategoryPricing(l) && !partUnpriced(l, pref)
    && !partOptions(l, pref).requested.some(o => o.usable) && !partOptions(l, pref).alternative).length;

  async function send() {
    setBusy(true); setErr(null);
    // Opened inside the click so a popup blocker lets it through; pointed at
    // WhatsApp once the server has built the message.
    let win = null;
    if (channel === 'whatsapp' && !needsSignOff) { try { win = window.open('', '_blank'); } catch { win = null; } }
    try {
      // The estimate goes out in its parts preference (set when it was raised; Edit changes it).
      const extra = channel === 'email' ? email.trim() : phone.trim();
      const many = [...new Set([...(e.customer_id ? picked : []), ...(extra ? [extra] : [])])];
      const res = await api.post(`/estimates/${e.id}/send`, {
        channel,
        email: channel === 'email' ? (email.trim() || undefined) : undefined,
        phone: channel === 'whatsapp' ? (phone.trim() || undefined) : undefined,
        ...(many.length ? (channel === 'email' ? { emails: many } : { phones: many }) : {}),
      });
      if (res.success) {
        const links = Array.isArray(res.whatsapp_urls) && res.whatsapp_urls.length ? res.whatsapp_urls.map(w => w.url) : (res.whatsapp_url ? [res.whatsapp_url] : []);
        if (links.length) {
          if (win && !win.closed) { try { win.opener = null; } catch { /* ignore */ } win.location.href = links[0]; }
          else window.open(links[0], '_blank', 'noopener');
          links.slice(1).forEach(u => window.open(u, '_blank', 'noopener'));
        } else if (win) win.close();
        onDone?.({ ...res, channel });
        return;
      }
      if (win) win.close();
      const info = sendErrorText(t, res);
      if (info.held) { onDone?.({ held: true, message: info.body }); return; }
      setErr(info);
    } catch {
      if (win) win.close();
      setErr({ title: t('estimates.err_send_title', 'It was not sent'), body: t('estimates.err_network', 'Network error — please try again.') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={sp.wrap}>
      {needsSignOff && (
        <div style={{ ...sp.note, ...sp.noteHold }}>
          <WarningCircle width={16} height={16} style={{ flexShrink: 0 }} />
          <span>{t('estimates.send_needs_signoff', 'This is an external customer, so a supervisor or workshop manager must approve it first. Sending now asks them to approve — it will not reach the customer yet.')}</span>
        </div>
      )}
      {summary.unpricedParts > 0 && (
        <div style={{ ...sp.note, ...sp.noteBad }}>
          <Label width={16} height={16} style={{ flexShrink: 0 }} />
          <span>{t('estimates.send_parts_waiting_cat', '{{n}} part line(s) are still waiting for the Store’s price ({{cats}}).', { n: summary.unpricedParts, cats: categoryWords(t, pref) })}</span>
        </div>
      )}
      {summary.unpricedLabour > 0 && (
        <div style={{ ...sp.note, ...sp.noteBad }}>
          <Wrench width={16} height={16} style={{ flexShrink: 0 }} />
          <span>{t('estimates.send_labour_waiting', 'Labour has no price yet — the Service Advisor prices it with Edit.')}</span>
        </div>
      )}

      {parts.length > 0 && summary.per_job_type && !fixed && (
        /* One part type per job (30 Nov 2026): each job at its type, one total. */
        <>
          <div style={sp.h}>{t('estimates.send_jobs', 'Jobs')}</div>
          <div style={sp.formats}>
            {summary.jobs.map(j => (
              <div key={j.job} style={sp.fmt}>
                <span style={sp.fmtLabel}>{j.job}</span>
                <span style={sp.fmtSub}>{categoryLabel(t, j.part_type)}</span>
                <span style={sp.fmtAmt}>{money(j.totals[pref[0]])}</span>
              </div>
            ))}
          </div>
          <p style={sp.vatNote}>{t('estimates.send_total_excl', 'Total {{amt}} before {{v}}% VAT.', { amt: money(summary.totals[pref[0]]), v: vat })}</p>
        </>
      )}
      {parts.length > 0 && !(summary.per_job_type && !fixed) && (
        <>
          <div style={sp.h}>{fixed ? t('estimates.send_fixed', 'Fixed cost') : t('estimates.send_pref', 'Customer’s parts preference')}</div>
          <div style={sp.formats}>
            {pref.map(c => (
              <div key={c} style={sp.fmt}>
                <span style={sp.fmtLabel}>{categoryLabel(t, c)}</span>
                <span style={sp.fmtSub}>{fixed ? t('estimates.send_fixed_sub', 'One price per part — the customer approves it with their consent')
                  : pref.length > 1 ? t('estimates.send_cat_sub_choose', 'The customer chooses per part') : t('estimates.send_cat_sub_only', 'Every part in this category')}</span>
                <span style={sp.fmtAmt}>{money(summary.totals[c])}</span>
              </div>
            ))}
          </div>
          {summary.alternatives.length > 0 && (
            <p style={sp.altNote}>
              {t('estimates.send_alternatives', '{{n}} part(s) not available as asked: the Store offered an alternative. The customer sees it as “Alternative — needs your approval”; it is in no total until they choose it.', { n: summary.alternatives.length })}
            </p>
          )}
          {unavailable > 0 && (
            <p style={sp.altNote}>{t('estimates.send_unavailable', '{{n}} part(s) are not available in any category asked for — the customer can only reject them.', { n: unavailable })}</p>
          )}
          <p style={sp.vatNote}>{t('estimates.excl_vat_note_cat', 'Amounts before {{v}}% VAT. A part not available in a category is left out of that total — it is never swapped for another type.', { v: vat })} {t('estimates.send_pref_edit', 'To change the preference, use Edit.')}</p>
        </>
      )}

      <div style={sp.h}>{t('estimates.send_by', 'Send by')}</div>
      <div style={sp.channels}>
        <button type="button" style={{ ...sp.chan, ...(channel === 'email' ? sp.chanOn : null) }} onClick={() => { setChannel('email'); setErr(null); }}>
          <Mail width={16} height={16} /> {t('estimates.email', 'Email')}
        </button>
        <button type="button" style={{ ...sp.chan, ...(channel === 'whatsapp' ? sp.chanWa : null) }} onClick={() => { setChannel('whatsapp'); setErr(null); }}>
          <Whatsapp width={16} height={16} /> {t('estimates.whatsapp', 'WhatsApp')}
        </button>
      </div>
      {e.customer_id && (
        <div style={{ marginBottom: 8 }}>
          <RecipientsPicker customerId={e.customer_id} channel={channel} onChange={setPicked} />
        </div>
      )}
      {channel === 'email' ? (
        <input style={st.input} type="email" value={email} onChange={ev => setEmail(ev.target.value)}
          placeholder={e.customer_id ? t('estimates.email_ph_more', 'Another e-mail (optional)') : t('estimates.email_ph', 'Customer email (blank = the one on file)')} />
      ) : (
        <input style={st.input} type="tel" value={phone} onChange={ev => setPhone(ev.target.value)}
          placeholder={e.customer_id ? t('estimates.phone_ph_more', 'Another mobile (optional)') : t('estimates.phone_ph', 'Customer mobile (blank = the one on file)')} />
      )}

      {err && (
        <div style={{ ...sp.note, ...sp.noteBad, marginTop: 12 }}>
          <WarningCircle width={16} height={16} style={{ flexShrink: 0 }} />
          <span>
            <b>{err.title}.</b> {err.body}
            {err.noEmail && (
              <button type="button" style={sp.inlineBtn} onClick={() => { setChannel('whatsapp'); setErr(null); }}>
                {t('estimates.use_whatsapp', 'Send by WhatsApp instead')}
              </button>
            )}
            {err.link && <CopyButton text={err.link} label={t('estimates.copy_link', 'Copy link')} style={sp.inlineBtn} />}
          </span>
        </div>
      )}

      <div style={sp.actions}>
        {onCancel && <button type="button" style={st.ghostBtn} onClick={onCancel}>{cancelLabel || t('estimates.cancel', 'Cancel')}</button>}
        <button type="button" style={{ ...st.primaryBtn, opacity: busy || blocked ? 0.6 : 1, cursor: busy || blocked ? 'not-allowed' : 'pointer', ...(channel === 'whatsapp' && !needsSignOff ? sp.waBtn : null) }}
          disabled={busy || blocked} onClick={send}>
          {channel === 'whatsapp' ? <Whatsapp width={15} height={15} /> : <SendMail width={15} height={15} />}
          {busy ? t('estimates.sending', 'Sending…')
            : needsSignOff ? t('estimates.ask_approval', 'Ask for approval')
            : e.needs_internal_approval ? t('estimates.approve_and_send', 'Approve & send')
            : channel === 'whatsapp' ? t('estimates.send_whatsapp', 'Open in WhatsApp')
            : t('estimates.send_email', 'Send email')}
        </button>
      </div>
    </div>
  );
}

/** Small copy-to-clipboard button, shared with the Estimates page. */
export function CopyButton({ text, label, style, className }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" style={style} className={className} onClick={() => {
      navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1800); }).catch(() => {});
    }}>
      {done ? <Check width={14} height={14} /> : <Copy width={14} height={14} />} {label}
    </button>
  );
}

function Field({ label, children }) {
  return <label style={st.field}><span style={st.fieldLabel}>{label}</span>{children}</label>;
}
function Row({ label, value, strong, muted }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '4px 0', fontSize: 13.5, fontWeight: strong ? 800 : 500, color: strong ? NAVY : muted ? '#94a3b8' : '#475569' }}>
      <span>{label}</span><span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{value}</span>
    </div>
  );
}

const st = {
  overlay: { position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000, padding: 16 },
  modal: { background: '#fff', borderRadius: 18, width: '100%', maxWidth: 820, maxHeight: '92vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 60px rgba(0,0,0,0.3)' },
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, padding: '20px 24px 16px', borderBottom: '1px solid #eef1f5' },
  title: { margin: 0, fontSize: 20, fontWeight: 800, color: NAVY },
  subtitle: { margin: '4px 0 0', fontSize: 13, color: '#64748b', maxWidth: 560, lineHeight: 1.45 },
  chips: { display: 'flex', flexWrap: 'wrap', gap: '0 8px', alignItems: 'center' },
  suppChip: { display: 'inline-block', margin: '6px 0 0', fontSize: 12.5, fontWeight: 700, color: NAVY, background: '#eef2f8', border: '1px solid #c9d4e8', borderRadius: 999, padding: '3px 10px' },
  suppNote: { display: 'flex', gap: 8, alignItems: 'flex-start', background: '#eef2f8', border: '1px solid #c9d4e8', color: '#244066', padding: '10px 12px', borderRadius: 10, fontSize: 13, marginBottom: 14, lineHeight: 1.45 },
  notice: { display: 'flex', gap: 10, alignItems: 'flex-start', background: '#fdf4e5', border: '1px solid #f3d9a8', color: '#92400e', padding: '12px 14px', borderRadius: 12, fontSize: 13.5, marginBottom: 14, lineHeight: 1.5 },
  checking: { padding: '18px 4px', textAlign: 'center', color: '#94a3b8', fontSize: 13.5 },
  woChip: { display: 'inline-block', margin: '6px 0 0', fontSize: 12.5, fontWeight: 700, color: '#9a3412', background: '#fef4f1', border: '1px solid #f5a393', borderRadius: 999, padding: '3px 10px' },
  closeBtn: { background: '#f1f5f9', border: 'none', borderRadius: 10, width: 32, height: 32, cursor: 'pointer', color: '#475569', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' },
  body: { padding: '18px 24px', overflowY: 'auto', flex: 1 },
  error: { background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', padding: '10px 14px', borderRadius: 10, fontSize: 13, marginBottom: 14, fontWeight: 500 },
  warn: { display: 'flex', gap: 8, alignItems: 'flex-start', background: '#fdf4e5', border: '1px solid #f3d9a8', color: '#92400e', padding: '10px 14px', borderRadius: 10, fontSize: 13, marginBottom: 14, lineHeight: 1.45 },
  grid2: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 14, marginBottom: 16 },
  lockedBox: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14, alignItems: 'end', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 12, padding: '12px 14px', marginBottom: 16 },
  lockedVal: { fontSize: 14.5, fontWeight: 700, color: '#1e293b', marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  field: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 },
  fieldLabel: { fontSize: 12, fontWeight: 700, color: '#475569' },
  input: { border: '1.5px solid #e2e8f0', borderRadius: 10, padding: '9px 11px', fontSize: 13.5, outline: 'none', color: '#1e293b', background: '#fff', fontFamily: 'inherit', minWidth: 0, boxSizing: 'border-box' },
  prefBox: { border: '1.5px solid #fac8bf', background: '#fffaf5', borderRadius: 14, padding: '12px 14px', marginBottom: 14 },
  reportBox: { border: '1.5px solid #bae6fd', background: '#f5fbff', borderRadius: 14, padding: '12px 14px', marginBottom: 14 },
  reportCount: { fontSize: 11, fontWeight: 800, color: '#075985', background: '#e0f2fe', borderRadius: 999, padding: '1px 8px' },
  reportList: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 },
  reportRow: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 10px', borderRadius: 10, borderWidth: 1, borderStyle: 'solid', borderColor: '#e2e8f0', background: '#fff', cursor: 'pointer' },
  reportRowOn: { borderColor: '#38bdf8', background: '#f0f9ff' },
  reportRowOff: { cursor: 'not-allowed', background: '#f8fafc', color: '#94a3b8' },
  reportCheck: { width: 17, height: 17, accentColor: ORANGE, flexShrink: 0, margin: 0 },
  reportMain: { display: 'flex', flexDirection: 'column', gap: 1, flex: '1 1 180px', minWidth: 0 },
  reportJob: { fontSize: 13.5, fontWeight: 700, color: 'inherit', overflowWrap: 'anywhere' },
  reportMeta: { fontSize: 12, color: '#64748b' },
  reportTag: { fontSize: 11.5, fontWeight: 700, color: '#92400e', background: '#fef3c7', border: '1px solid #fde68a', borderRadius: 999, padding: '2px 9px', maxWidth: '100%', overflowWrap: 'anywhere' },
  jobFromReport: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 700, color: '#075985', background: '#e0f2fe', borderRadius: 999, padding: '3px 9px', flexShrink: 0 },
  reportNote: { display: 'flex', gap: 8, alignItems: 'center', background: '#f0f9ff', border: '1px solid #bae6fd', color: '#075985', padding: '9px 12px', borderRadius: 10, fontSize: 13, marginBottom: 14, lineHeight: 1.45 },
  prefHead: { display: 'flex', flexDirection: 'column', gap: 2, marginBottom: 10 },
  prefHint: { fontSize: 12, color: '#64748b', lineHeight: 1.4 },
  prefChips: { display: 'flex', flexWrap: 'wrap', gap: 8 },
  prefChip: { display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 36, padding: '6px 14px', borderRadius: 999, borderWidth: 1.5, borderStyle: 'solid', borderColor: '#e2e8f0', background: '#fff', color: '#475569', fontSize: 13.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' },
  prefChipOn: { borderColor: ORANGE, background: '#fef4f1', color: '#a3311b' },
  // The job's part type (30 Nov 2026): one small segmented choice under the job name
  typeRow: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', margin: '-2px 0 10px' },
  typeLbl: { fontSize: 12, fontWeight: 700, color: '#64748b', marginInlineEnd: 2 },
  typeBtn: { padding: '4px 11px', borderRadius: 999, border: '1px solid #e2e8f0', background: '#fff', color: '#475569', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' },
  typeBtnOn: { border: `1px solid ${NAVY}`, background: NAVY, color: '#fff' },
  typeCheck: { display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999, border: '1px solid #e2e8f0', background: '#fff', color: '#475569', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' },
  typeCheckOn: { border: `1px solid ${NAVY}`, background: '#eef2f8', color: NAVY },
  jobCard: { border: '1.5px solid #e2e8f0', borderRadius: 14, padding: '12px 14px 14px', marginBottom: 12, background: '#fff' },
  jobHead: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' },
  jobNo: { fontSize: 11, fontWeight: 800, color: '#fff', background: NAVY, borderRadius: 999, padding: '3px 10px', textTransform: 'uppercase', letterSpacing: '0.05em', flexShrink: 0 },
  sectionLabel: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, textTransform: 'uppercase', letterSpacing: '0.05em', color: NAVY, fontWeight: 800, marginBottom: 8, flexWrap: 'wrap' },
  storeTag: { display: 'inline-flex', alignItems: 'center', gap: 4, textTransform: 'none', letterSpacing: 0, fontSize: 11.5, fontWeight: 700, color: '#b45309', background: '#fdf4e5', borderRadius: 999, padding: '2px 9px' },
  hintChip: { fontSize: 12, fontWeight: 600, color: '#64748b', background: '#f1f5f9', borderRadius: 8, padding: '8px 10px', whiteSpace: 'nowrap' },
  lineRow: { display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center', flexWrap: 'wrap' },
  partBlock: { marginBottom: 8, padding: '8px', background: '#fafbfc', border: '1px solid #eef1f5', borderRadius: 10 },
  priceRow: { display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 8, paddingTop: 8, borderTop: '1px dashed #e2e8f0' },
  priceReadonly: { marginTop: 6, fontSize: 12.5, color: '#475569' },
  priceCell: { display: 'flex', alignItems: 'center', gap: 8 },
  priceLbl: { fontSize: 12, fontWeight: 700, color: '#475569', minWidth: 78 },
  naToggle: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 700, color: '#64748b', cursor: 'pointer' },
  lineDel: { width: 32, height: 32, borderRadius: 8, border: 'none', background: '#fef2f2', color: '#dc2626', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  addLineBtn: { display: 'inline-flex', alignItems: 'center', gap: 6, border: '1.5px dashed #cbd5e1', background: '#f8fafc', color: NAVY, borderRadius: 10, padding: '7px 12px', cursor: 'pointer', fontSize: 12.5, fontWeight: 600 },
  addJobBtn: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, width: '100%', border: `1.5px dashed ${ORANGE}`, background: '#fef4f1', color: '#a3311b', borderRadius: 12, padding: '11px 12px', cursor: 'pointer', fontSize: 13.5, fontWeight: 700, marginBottom: 14 },
  jobFoot: { display: 'flex', gap: 16, flexWrap: 'wrap', justifyContent: 'flex-end', marginTop: 10, paddingTop: 8, borderTop: '1px solid #f1f5f9', fontSize: 12.5, color: '#64748b' },
  note: { fontSize: 12.5, color: '#64748b', margin: '0 0 12px' },
  waitNote: { display: 'flex', alignItems: 'center', gap: 6, margin: '8px 0 0', fontSize: 12.5, color: '#b45309', fontWeight: 600 },
  totalsBox: { background: '#f8fafc', borderRadius: 12, padding: '14px 16px', marginTop: 4 },
  totalDivider: { height: 1, background: '#e2e8f0', margin: '6px 0' },
  footer: { display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', padding: '14px 24px', borderTop: '1px solid #eef1f5' },
  ghostBtn: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '10px 18px', borderRadius: 10, border: '1.5px solid #e2e8f0', background: '#fff', color: '#475569', cursor: 'pointer', fontSize: 13.5, fontWeight: 600, fontFamily: 'inherit' },
  primaryBtn: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '10px 20px', borderRadius: 10, border: 'none', background: `linear-gradient(135deg,${ORANGE},#b9381f)`, color: '#fff', cursor: 'pointer', fontSize: 13.5, fontWeight: 700, boxShadow: '0 4px 14px rgba(207, 63, 38,0.3)', fontFamily: 'inherit' },
  resultBox: { background: '#ecfdf3', border: '1px solid #bbf7d0', borderRadius: 12, padding: '20px 22px', textAlign: 'center', fontSize: 14, color: '#334155', lineHeight: 1.5 },
  resultTitle: { fontSize: 16, fontWeight: 800, color: '#15803d', marginBottom: 8 },
  approvalLink: { fontSize: 12, color: '#64748b', wordBreak: 'break-all', marginTop: 8 },
  waLink: { display: 'inline-flex', alignItems: 'center', gap: 6, color: '#128c4b', fontWeight: 700 },
  savedStrip: { display: 'flex', alignItems: 'center', gap: 8, background: '#ecfdf3', border: '1px solid #bbf7d0', color: '#15803d', borderRadius: 10, padding: '10px 14px', fontSize: 13.5, fontWeight: 700, marginBottom: 14 },
};

// SendEstimatePanel
const sp = {
  wrap: { display: 'flex', flexDirection: 'column' },
  h: { fontSize: 11.5, fontWeight: 800, color: NAVY, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '6px 0 8px' },
  formats: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8 },
  fmt: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, textAlign: 'start', padding: '11px 12px', borderRadius: 12, border: `1.5px solid ${ORANGE}`, background: '#fef4f1' },
  fmtLabel: { fontSize: 14.5, fontWeight: 800, color: '#1e293b' },
  fmtSub: { fontSize: 12, color: '#64748b', lineHeight: 1.35 },
  fmtAmt: { fontSize: 12.5, fontWeight: 700, color: NAVY, marginTop: 4, fontVariantNumeric: 'tabular-nums' },
  altNote: { fontSize: 12.5, color: '#92400e', background: '#fdf4e5', border: '1px solid #f3d9a8', borderRadius: 10, padding: '8px 10px', margin: '8px 0 0', lineHeight: 1.45 },
  vatNote: { fontSize: 11.5, color: '#94a3b8', margin: '6px 0 8px' },
  channels: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 },
  chan: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, padding: '10px 12px', borderRadius: 10, border: '1.5px solid #e2e8f0', background: '#fff', color: '#334155', fontSize: 13.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' },
  chanOn: { borderColor: ORANGE, background: '#fef4f1', color: '#a3311b' },
  chanWa: { borderColor: '#25d366', background: '#ecfdf3', color: '#128c4b' },
  note: { display: 'flex', gap: 8, alignItems: 'flex-start', padding: '10px 12px', borderRadius: 10, fontSize: 13, lineHeight: 1.45, marginBottom: 10, border: '1px solid' },
  noteHold: { background: '#fdf4e5', borderColor: '#f3d9a8', color: '#92400e' },
  noteBad: { background: '#fdecec', borderColor: '#f4c4c4', color: '#b2242b' },
  inlineBtn: { marginLeft: 6, border: 'none', background: 'none', padding: 0, color: '#128c4b', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' },
  actions: { display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap', marginTop: 16 },
  waBtn: { background: 'linear-gradient(135deg,#25d366,#128c4b)', boxShadow: '0 4px 14px rgba(18,140,75,0.25)' },
};
