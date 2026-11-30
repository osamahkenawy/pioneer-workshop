/**
 * Intake option lists from the client's review (2026-11-02) — the keys match
 * the backend's lib/intake-rules.js.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import api, { getToken } from './api';

export const VEHICLE_TYPES = [
  { value: 'sedan', label: 'Sedan' },
  { value: 'crossover', label: 'Crossover' },
  { value: 'suv', label: 'SUV' },
  { value: 'medium_bus', label: 'Medium Bus' },
  { value: 'large_bus', label: 'Large Bus' },
  { value: 'medium_truck', label: 'Medium Truck' },
  { value: 'large_truck', label: 'Large Truck' },
  { value: 'hydraulic_equipment', label: 'Hydraulic equipment' },
];
export const vehicleTypeLabel = v => VEHICLE_TYPES.find(o => o.value === v)?.label || '';

/**
 * The built-in job types. The workshop edits its own list in Settings →
 * Categories (GET /api/settings/job-types); screens that offer job types use
 * useJobTypes() below, which starts from these until the list has loaded.
 */
export const JOB_TYPES = [
  { value: 'service', label: 'Service' },
  { value: 'repair', label: 'Repair' },
  { value: 'diagnostic', label: 'Diagnostic' },
  { value: 'bodywork', label: 'Bodywork' },
  { value: 'accident', label: 'Accident' },
  { value: 'other', label: 'Other' },
];

// ── The workshop's job types: loaded once per page load, shared by every screen ──
const BUILT_IN_JOB_TYPES = JOB_TYPES.map(o => ({ ...o, active: true, builtin: true }));
let workshopJobTypes = null;   // [{ value, label, active, builtin }] once loaded
let jobTypesLoading = null;    // the request in flight
let jobTypesLoadedFor = null;  // the session token it was loaded with (a new login loads again)
let jobTypesFailedAt = 0;      // a failed load is tried again after a while, not on every render
const jobTypeSubscribers = new Set();
const humanizeKey = v => { const s = String(v ?? '').replace(/_/g, ' ').trim(); return s ? s[0].toUpperCase() + s.slice(1) : s; };
const fromApi = rows => (Array.isArray(rows) ? rows : [])
  .filter(r => r && r.key)
  .map(r => ({ value: r.key, label: r.label || humanizeKey(r.key), active: r.active !== false, builtin: !!r.builtin }));
const publishJobTypes = list => { workshopJobTypes = list; jobTypeSubscribers.forEach(fn => fn()); };

/** The list in use now: the workshop's once loaded, else the built-ins. */
export const currentJobTypes = () => workshopJobTypes || BUILT_IN_JOB_TYPES;

/**
 * Load the workshop's job types (once per page load and login; `force` to read
 * again). Without a staff session it does nothing (public pages never call the
 * staff API). A refusal (e.g. a technician's login) keeps the built-ins.
 */
export function loadJobTypes({ force = false } = {}) {
  const token = getToken();
  if (!token) return Promise.resolve(currentJobTypes());
  if (jobTypesLoading) return jobTypesLoading;
  if (!force && (jobTypesLoadedFor === token || Date.now() - jobTypesFailedAt < 30000)) return Promise.resolve(currentJobTypes());
  jobTypesLoading = api.get('/settings/job-types')
    .then(r => {
      if (r?.success && Array.isArray(r.data)) { jobTypesLoadedFor = token; publishJobTypes(fromApi(r.data)); }
      else if (r?.status === 403) jobTypesLoadedFor = token; // not this login's to read: the built-ins
      else jobTypesFailedAt = Date.now();
    })
    .catch(() => { jobTypesFailedAt = Date.now(); })
    .then(() => { jobTypesLoading = null; return currentJobTypes(); });
  return jobTypesLoading;
}

/** Settings saved the list (PUT /api/settings/job-types answers with it): every open screen uses it now. */
export function setJobTypes(rows) {
  jobTypesLoadedFor = getToken() || null;
  publishJobTypes(fromApi(rows));
}

const subscribeJobTypes = fn => { jobTypeSubscribers.add(fn); return () => jobTypeSubscribers.delete(fn); };

/**
 * A job type's label, synchronously: the workshop's list once loaded, else the
 * built-in label, else the key in words. Inactive types keep their label.
 * The first call starts loading the workshop's list (a screen shows it on its
 * next render; screens using useJobTypes() re-render when it arrives).
 */
export const jobTypeLabel = v => {
  if (!v) return v;
  if (!workshopJobTypes) loadJobTypes();
  return workshopJobTypes?.find(o => o.value === v)?.label || JOB_TYPES.find(o => o.value === v)?.label || humanizeKey(v);
};

/** Keys in the list's order (the order Settings gives them); keys not in the list after, as given. */
export const orderJobTypes = (keys, list = currentJobTypes()) => {
  const want = new Set(keys || []);
  const known = list.map(o => o.value);
  return [...known.filter(k => want.has(k)), ...[...want].filter(k => !known.includes(k))];
};

/**
 * The workshop's job types for a screen; re-renders when they load or change.
 *   all       every type, inactive ones too   [{ value, label, active, builtin }]
 *   active    the types offered for new choices
 *   choices(chosen)  what to offer where some are chosen already: the active
 *             types plus the inactive (or unknown) ones already chosen, so they
 *             still show — and can be unticked — but are not offered anew.
 */
export function useJobTypes() {
  const list = useSyncExternalStore(subscribeJobTypes, currentJobTypes, currentJobTypes);
  useEffect(() => { loadJobTypes(); }, []);
  return useMemo(() => {
    const active = list.filter(o => o.active);
    const choices = (chosen = []) => {
      const set = new Set(chosen || []);
      const out = list.filter(o => o.active || set.has(o.value));
      for (const k of set) if (k && !list.some(o => o.value === k)) out.push({ value: k, label: jobTypeLabel(k), active: false, builtin: false });
      return out;
    };
    return { all: list, active, choices, label: jobTypeLabel, order: keys => orderJobTypes(keys, list) };
  }, [list]);
}

/** The parts the customer accepts — any combination, at least one. */
export const PART_CATEGORIES = [
  { value: 'genuine', label: 'Genuine' },
  { value: 'after_market', label: 'After-Market' },
  { value: 'used', label: 'Used' },
];

/** 'genuine,used' / ['genuine','used'] / null → ['genuine','used'] (in the standard order). */
export const prefList = v => {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',').map(s => s.trim()) : [];
  return PART_CATEGORIES.map(c => c.value).filter(c => list.includes(c));
};
