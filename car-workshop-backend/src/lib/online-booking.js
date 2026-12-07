/**
 * Online booking — the services, prices and rules the public website books
 * against (routes/public-booking.js), set by managers on the Capacity page
 * (GET/PUT /api/capacity/online-booking).
 *
 * The free times come from the capacity planner (lib/capacity.js), so an
 * online booking is held to the same opening hours, bays, technicians and
 * labour as one made at the front desk.
 *
 * settings row: `key` = 'online_booking', `value` = JSON
 *   { enabled, min_notice_hours, max_days_ahead, services: [
 *       { key, name, service_type, price_aed, price_from, duration_min, active } ] }
 * price_aed null = "price on inspection"; price_from = "from AED x".
 * price_aed is what the customer pays, including 5% VAT (UAE prices are shown
 * VAT-inclusive); the website also gets the VAT and net amounts (WS2 2B.2.1).
 */
import { query, execute } from './database.js';
import { JOB_TYPES } from './intake-rules.js';
import { getCapacitySettings } from './capacity.js';

export const ONLINE_BOOKING_KEY = 'online_booking';

const DEFAULT_SERVICES = [
  { key: 'periodic_service', name: 'Periodic service', service_type: 'service' },
  { key: 'oil_change', name: 'Oil & filter change', service_type: 'service' },
  { key: 'diagnostic', name: 'Diagnostic check', service_type: 'diagnostic' },
  { key: 'ac_service', name: 'AC service', service_type: 'repair' },
  { key: 'brake_service', name: 'Brake service', service_type: 'repair' },
  { key: 'tyre_service', name: 'Tyres & alignment', service_type: 'repair' },
  { key: 'bodywork', name: 'Bodywork & paint', service_type: 'bodywork' },
];

const parseJson = v => { if (typeof v !== 'string') return v || {}; try { return JSON.parse(v) || {}; } catch { return {}; } };
const KEY_RE = /^[a-z0-9_]{1,40}$/;
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);

export function defaultOnlineBooking(durations = {}) {
  return {
    enabled: false,
    min_notice_hours: 2,
    max_days_ahead: 30,
    services: DEFAULT_SERVICES.map(s => ({
      ...s, price_aed: null, price_from: true, duration_min: durations[s.service_type] || 60, active: true,
    })),
  };
}

/** Settings from a request (or storage) over `base`. { value } or { error }. */
export function parseOnlineBooking(input = {}, base) {
  const out = JSON.parse(JSON.stringify(base));
  if (input.enabled !== undefined) out.enabled = input.enabled === true || input.enabled === 'true';
  if (input.min_notice_hours !== undefined) {
    const n = Number(input.min_notice_hours);
    if (!Number.isFinite(n) || n < 0 || n > 168) return { error: 'Minimum notice must be 0 to 168 hours.' };
    out.min_notice_hours = Math.round(n * 4) / 4;
  }
  if (input.max_days_ahead !== undefined) {
    const n = parseInt(input.max_days_ahead, 10);
    if (!Number.isFinite(n) || n < 1 || n > 180) return { error: 'Book up to must be 1 to 180 days ahead.' };
    out.max_days_ahead = n;
  }
  if (input.services !== undefined) {
    if (!Array.isArray(input.services) || input.services.length > 60) return { error: 'Give up to 60 services.' };
    const seen = new Set();
    out.services = [];
    for (const raw of input.services) {
      const name = String(raw?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
      if (!name) return { error: 'Every service needs a name.' };
      let key = KEY_RE.test(raw?.key || '') ? raw.key : slug(name);
      if (!key) return { error: `"${name}": the name needs letters or numbers.` };
      for (let i = 2; seen.has(key); i++) key = `${slug(name).slice(0, 36)}_${i}`;
      seen.add(key);
      const type = JOB_TYPES[raw?.service_type] ? raw.service_type : 'service';
      let price = raw?.price_aed;
      if (price === '' || price === null || price === undefined) price = null;
      else {
        price = Number(price);
        if (!Number.isFinite(price) || price < 0 || price > 1e6) return { error: `"${name}": the price must be a number of AED, or blank.` };
        price = Math.round(price * 100) / 100;
      }
      const dur = parseInt(raw?.duration_min, 10);
      if (!Number.isFinite(dur) || dur < 15 || dur > 600) return { error: `"${name}": the booking length must be 15 to 600 minutes.` };
      out.services.push({
        key, name, service_type: type, price_aed: price, price_from: raw?.price_from !== false,
        duration_min: Math.round(dur / 5) * 5, active: raw?.active !== false,
      });
    }
  }
  return { value: out };
}

/** The workshop's online booking settings; `configured` says whether they were saved. */
export async function getOnlineBooking(workshopId) {
  const cap = await getCapacitySettings(workshopId);
  const base = defaultOnlineBooking(cap.durations);
  const rows = await query('SELECT `value` FROM settings WHERE workshop_id = ? AND `key` = ?', [workshopId, ONLINE_BOOKING_KEY]);
  if (!rows.length) return { ...base, configured: false };
  const parsed = parseOnlineBooking(parseJson(rows[0].value), base);
  return parsed.error ? { ...base, configured: false } : { ...parsed.value, configured: true };
}

export async function saveOnlineBooking(workshopId, value) {
  const { configured, ...clean } = value; // eslint-disable-line no-unused-vars
  const json = JSON.stringify(clean);
  await execute(
    'INSERT INTO settings (workshop_id, `key`, `value`, `type`) VALUES (?, ?, ?, \'json\') ON DUPLICATE KEY UPDATE `value` = ?, `type` = \'json\'',
    [workshopId, ONLINE_BOOKING_KEY, json, json]);
}

export const VAT_RATE = 5;

/** What the website shows for a service's price: VAT-inclusive, and says so. */
export function priceLabel(s) {
  if (s.price_aed == null) return 'Price on inspection';
  const n = Number(s.price_aed).toLocaleString('en-AE', { maximumFractionDigits: 2 });
  return `${s.price_from ? `From AED ${n}` : `AED ${n}`} incl. ${VAT_RATE}% VAT`;
}

/** The VAT inside a VAT-inclusive price: { vat_rate, price_incl_vat_aed, vat_aed, price_excl_vat_aed } or null. */
export function priceBreakdown(s) {
  if (s.price_aed == null || !Number.isFinite(Number(s.price_aed))) return null;
  const gross = Math.round(Number(s.price_aed) * 100) / 100;
  const net = Math.round((gross / (1 + VAT_RATE / 100)) * 100) / 100;
  return { vat_rate: VAT_RATE, price_incl_vat_aed: gross, vat_aed: Math.round((gross - net) * 100) / 100, price_excl_vat_aed: net };
}

/** Now in the UAE: { date: 'YYYY-MM-DD', minute: minutes since midnight }. */
export function uaeNow(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}
