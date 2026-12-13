/**
 * website-bookings.js — bookings from pioneeruae.com (8 Dec 2026).
 *
 * The website books straight into Appointments through /api/v1
 * (routes/api-v1-bookings.js; contract in docs/Pioneer-Website-Booking-API.md).
 * Here: the service catalogue (the website's own 15 category codes), the
 * branches and which can be booked online, the Asia/Dubai clock, the booking
 * as the website sees it, the appointment.* webhooks and the customer's
 * booking messages.
 */
import { query, execute } from './database.js';
import { dispatchWebhook } from './webhook-dispatcher.js';
import { sendNotificationEmail } from './email.js';
import { sendSMS } from './sms.js';
import { customerStatusUrl } from './customer-link.js';
import config from '../config.js';

// ── service catalogue ────────────────────────────────────────────────
// code = the website's category slug. category = work_orders.service_category
// (lib/capacity.js WO_CATEGORIES); type = enquiries.enquiry_type.
export const SERVICES = Object.freeze([
  { code: 'periodic-services',            en: 'Periodic Services',              ar: 'الخدمات الدورية',                     slot_min: 60,  bookable: true,  category: 'general_maintenance', type: 'service' },
  { code: 'sos-services',                 en: 'SOS Services',                   ar: 'خدمات الطوارئ',                       slot_min: 60,  bookable: false, category: 'other',               type: 'repair', note: 'Urgent help: call 80077799' },
  { code: 'body-paint-repairs',           en: 'Body & Paint Repairs',           ar: 'إصلاح الهيكل والطلاء',                slot_min: 240, bookable: true,  category: 'bodywork',            type: 'bodywork' },
  { code: 'windshield-lights',            en: 'Windshield & Lights',            ar: 'الزجاج الأمامي والأضواء',             slot_min: 90,  bookable: true,  category: 'other',               type: 'repair' },
  { code: 'quick-mechanical-repairs',     en: 'Quick Mechanical Repairs',       ar: 'الإصلاحات الميكانيكية السريعة',       slot_min: 120, bookable: true,  category: 'general_maintenance', type: 'repair' },
  { code: 'car-evaluation',               en: 'Car Evaluation',                 ar: 'تقييم السيارة',                       slot_min: 90,  bookable: true,  category: 'diagnostic',          type: 'diagnostic' },
  { code: 'suspension-steering-repairs',  en: 'Suspension & Steering Repairs',  ar: 'إصلاح نظام التعليق والتوجيه',         slot_min: 120, bookable: true,  category: 'general_maintenance', type: 'repair' },
  { code: 'car-care-detailing',           en: 'Car Care & Detailing',           ar: 'العناية بالسيارة والتلميع',           slot_min: 180, bookable: true,  category: 'other',               type: 'service' },
  { code: 'electrical-software-services', en: 'Electrical & Software Services', ar: 'الخدمات الكهربائية والبرمجية',        slot_min: 90,  bookable: true,  category: 'electrical',          type: 'diagnostic' },
  { code: 'tyres-batteries',              en: 'Tyres & Batteries',              ar: 'الإطارات والبطاريات',                 slot_min: 60,  bookable: true,  category: 'tire_service',        type: 'service' },
  { code: 'ev-hybrid-vehicle-services',   en: 'EV & Hybrid Vehicle Services',   ar: 'خدمات السيارات الكهربائية والهجينة',  slot_min: 120, bookable: true,  category: 'electrical',          type: 'service' },
  { code: 'accident-collision-repairs',   en: 'Accident & Collision Repairs',   ar: 'إصلاح الحوادث والتصادم',              slot_min: 480, bookable: true,  category: 'bodywork',            type: 'accident' },
  { code: 'regular-maintenance',          en: 'Regular Maintenance',            ar: 'الصيانة المنتظمة',                    slot_min: 60,  bookable: true,  category: 'general_maintenance', type: 'service' },
  { code: 'ac-services',                  en: 'A/C Services',                   ar: 'خدمات التكييف',                       slot_min: 120, bookable: true,  category: 'electrical',          type: 'service' },
  { code: 'engine-transmission',          en: 'Engine & Transmission',          ar: 'المحرك وناقل الحركة',                 slot_min: 120, bookable: true,  category: 'engine_repair',       type: 'repair' },
]);
export const serviceByCode = code => SERVICES.find(s => s.code === String(code || '').trim().toLowerCase()) || null;
export const MAX_SLOT_MIN = 480;
/** The slot for several services: the longest of them, at most 480 minutes; 60 when none. */
export const slotFor = services => Math.min(MAX_SLOT_MIN, Math.max(60, ...services.map(s => s.slot_min)));

// ── branches and settings ────────────────────────────────────────────
export const BRANCHES = Object.freeze([
  { code: 'abu-dhabi', en: 'Abu Dhabi', ar: 'أبوظبي',   emirate: 'Abu Dhabi' },
  { code: 'dubai',     en: 'Dubai',     ar: 'دبي',      emirate: 'Dubai' },
  { code: 'sharjah',   en: 'Sharjah',   ar: 'الشارقة',  emirate: 'Sharjah' },
  { code: 'al-ain',    en: 'Al Ain',    ar: 'العين',    emirate: 'Abu Dhabi' },
]);
export const SETTINGS_KEY = 'website_booking';
/** Defaults (8 Dec 2026): Abu Dhabi only, pick-up everywhere, 60 min lead, 60 days ahead. */
export const DEFAULT_SETTINGS = Object.freeze({
  bookable_branches: ['abu-dhabi'],
  pickup_enabled: true,
  lead_min: 60,
  window_days: 60,
  phone: '80077799',
});

export async function getWebsiteBookingSettings(workshopId) {
  const [row] = await query('SELECT `value` FROM settings WHERE workshop_id = ? AND `key` = ?', [workshopId, SETTINGS_KEY]);
  let v = {};
  try { v = row ? (typeof row.value === 'string' ? JSON.parse(row.value) : row.value) || {} : {}; } catch { v = {}; }
  const codes = new Set(BRANCHES.map(b => b.code));
  return {
    bookable_branches: Array.isArray(v.bookable_branches) ? v.bookable_branches.filter(c => codes.has(c)) : [...DEFAULT_SETTINGS.bookable_branches],
    pickup_enabled: typeof v.pickup_enabled === 'boolean' ? v.pickup_enabled : DEFAULT_SETTINGS.pickup_enabled,
    lead_min: Number.isFinite(Number(v.lead_min)) ? Math.min(Math.max(Number(v.lead_min), 0), 1440) : DEFAULT_SETTINGS.lead_min,
    window_days: Number.isFinite(Number(v.window_days)) ? Math.min(Math.max(Number(v.window_days), 1), 120) : DEFAULT_SETTINGS.window_days,
    phone: typeof v.phone === 'string' && v.phone.trim() ? v.phone.trim() : DEFAULT_SETTINGS.phone,
  };
}

export async function saveWebsiteBookingSettings(workshopId, value) {
  const json = JSON.stringify(value);
  await execute(
    'INSERT INTO settings (workshop_id, `key`, `value`, `type`) VALUES (?, ?, ?, \'json\') ON DUPLICATE KEY UPDATE `value` = ?, `type` = \'json\'',
    [workshopId, SETTINGS_KEY, json, json]);
}

export function branchList(settings) {
  return BRANCHES.map(b => ({
    code: b.code, name: { en: b.en, ar: b.ar }, emirate: b.emirate,
    bookable: settings.bookable_branches.includes(b.code),
    pickup: !!settings.pickup_enabled,
    ...(settings.bookable_branches.includes(b.code) ? {} : { note: `Call ${settings.phone} to book at this branch` }),
  }));
}
export const branchByCode = code => BRANCHES.find(b => b.code === String(code || '').trim().toLowerCase()) || null;

// ── Asia/Dubai clock (UTC+4, no daylight saving) ─────────────────────
const DUBAI_OFFSET_MIN = 4 * 60;
/** { date: 'YYYY-MM-DD', minutes: minutes since midnight } in Dubai, now. */
export function dubaiNow(now = new Date()) {
  const d = new Date(now.getTime() + DUBAI_OFFSET_MIN * 60000);
  return { date: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
export const addDaysIso = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const toMinutes = hm => { const [h, m] = String(hm).split(':').map(Number); return (h || 0) * 60 + (m || 0); };
/** A DB date / datetime as ISO-8601 with the Dubai offset. */
export function dubaiIso(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return `${new Date(d.getTime() + DUBAI_OFFSET_MIN * 60000).toISOString().slice(0, 19)}+04:00`;
}
const ymd = v => {
  if (!v) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  // mysql2 returns DATE columns as a local-midnight Date
  return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
};

// ── the booking as the website sees it ───────────────────────────────
/** appointments.status → the website's booking status. */
export const BOOKING_STATUS = Object.freeze({
  pending: 'pending', confirmed: 'confirmed', arrived: 'checked_in', in_progress: 'in_progress',
  completed: 'completed', cancelled: 'cancelled', no_show: 'no_show',
});
/** The statuses a booking can no longer be moved or cancelled from. */
export const LOCKED_STATUSES = ['arrived', 'in_progress', 'completed', 'cancelled', 'no_show'];

export const bookingNumber = a => (a?.id ? `BK-${ymd(a.created_at || new Date()).replace(/-/g, '')}-${a.id}` : null);

export const SELECT_BOOKING = `
  SELECT a.*, wo.work_order_number, wo.status AS work_order_status, wo.service_status_token,
         enq.contact_email AS enquiry_email, enq.enquiry_number
    FROM appointments a
    LEFT JOIN work_orders wo ON wo.id = a.work_order_id AND wo.workshop_id = a.workshop_id
    LEFT JOIN enquiries enq ON enq.id = a.enquiry_id AND enq.workshop_id = a.workshop_id`;

export async function loadBookingByReference(workshopId, reference, conn = null) {
  const sql = `${SELECT_BOOKING} WHERE a.workshop_id = ? AND a.external_reference = ?`;
  const rows = conn ? (await conn.query(sql, [workshopId, reference]))[0] : await query(sql, [workshopId, reference]);
  return rows[0] || null;
}
export async function loadBookingById(workshopId, id) {
  const [row] = await query(`${SELECT_BOOKING} WHERE a.workshop_id = ? AND a.id = ?`, [workshopId, id]);
  return row || null;
}

const parseServices = v => {
  try { const j = typeof v === 'string' ? JSON.parse(v) : v; return j && typeof j === 'object' ? j : {}; } catch { return {}; }
};

/** GET /bookings/{reference} shape. */
export function bookingView(a) {
  const sv = parseServices(a.services_json);
  return {
    reference: a.external_reference,
    booking_id: a.id,
    booking_number: bookingNumber(a),
    status: BOOKING_STATUS[a.status] || a.status,
    date: ymd(a.appointment_date),
    time: String(a.appointment_time || '').slice(0, 5),
    slot_min: a.slot_duration_min,
    mode: a.service_mode === 'pickup' ? 'pickup' : 'branch',
    branch: a.service_mode === 'pickup' ? null : (a.branch_code || null),
    pickup: a.service_mode === 'pickup' ? { emirate: a.pickup_emirate, address: a.pickup_address } : null,
    services: Array.isArray(sv.services) ? sv.services : [],
    packages: Array.isArray(sv.packages) ? sv.packages : [],
    offer: sv.offer || null,
    work_order: a.work_order_number ? { number: a.work_order_number, status: a.work_order_status } : null,
    work_order_number: a.work_order_number || null,
    status_url: a.service_status_token ? customerStatusUrl(a.service_status_token) : null,
    cancel_reason: a.status === 'cancelled' ? (a.cancelled_reason || null) : null,
    received_at: dubaiIso(a.created_at),
    updated_at: dubaiIso(a.updated_at),
  };
}

// ── appointment.* webhooks ───────────────────────────────────────────
export const APPOINTMENT_EVENTS = ['appointment.confirmed', 'appointment.rescheduled', 'appointment.cancelled', 'appointment.checked_in'];

/** Send an appointment.* webhook for a booking (never throws, never blocks). */
export async function emitAppointmentEvent(workshopId, appointmentId, event) {
  try {
    const a = await loadBookingById(workshopId, appointmentId);
    // Only bookings made through the API: a phone or walk-in booking has no reference the website knows.
    if (!a || !a.external_reference) return;
    const v = bookingView(a);
    dispatchWebhook({ tenantId: workshopId, event, data: {
      reference: v.reference, booking_number: v.booking_number, status: v.status, date: v.date, time: v.time,
      mode: v.mode, branch: v.branch, work_order_number: v.work_order_number, cancel_reason: v.cancel_reason,
      source: a.source,
    } });
  } catch (e) {
    console.error('[website-bookings] webhook:', e.message);
  }
}

// ── the customer's booking messages ──────────────────────────────────
const MESSAGES = {
  received: {
    subject: n => `We have your booking ${n}`,
    title: 'Booking received',
    line: (v, where) => `Thank you — we have your booking for <b>${v.when}</b> ${where}. A Service Advisor will confirm it shortly.`,
    sms: (v, n) => `Pioneer: we have your booking ${n} for ${v.when}. A Service Advisor will confirm it shortly.`,
  },
  confirmed: {
    subject: n => `Booking ${n} confirmed`,
    title: 'Booking confirmed',
    line: (v, where) => `Your booking is confirmed for <b>${v.when}</b> ${where}. See you then.`,
    sms: (v, n) => `Pioneer: booking ${n} is confirmed for ${v.when}.`,
  },
  rescheduled: {
    subject: n => `Booking ${n} moved`,
    title: 'Booking moved',
    line: (v, where) => `Your booking has moved to <b>${v.when}</b> ${where}.`,
    sms: (v, n) => `Pioneer: booking ${n} has moved to ${v.when}.`,
  },
  cancelled: {
    subject: n => `Booking ${n} cancelled`,
    title: 'Booking cancelled',
    line: () => 'Your booking has been cancelled. Book again any time on pioneeruae.com or call 80077799.',
    sms: (v, n) => `Pioneer: booking ${n} has been cancelled. Call 80077799 to book again.`,
  },
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Tell a website customer about their booking: e-mail when they gave one,
 * SMS when an SMS provider is configured (lib/sms.js stubs it otherwise). Only
 * for website bookings. Never throws.
 */
export async function notifyBookingCustomer(workshopId, appointmentId, kind) {
  try {
    const m = MESSAGES[kind];
    if (!m) return;
    const a = await loadBookingById(workshopId, appointmentId);
    if (!a || a.source !== 'website') return;
    const v = bookingView(a);
    const n = v.booking_number;
    const dt = new Date(`${v.date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
    const when = { when: `${dt}, ${v.time}` };
    const branch = branchByCode(v.branch);
    const where = v.mode === 'pickup' ? `(we will collect the car from ${esc(v.pickup?.address)}, ${esc(v.pickup?.emirate)})` : `at our ${esc(branch?.en || '')} branch`;
    const email = a.enquiry_email;
    if (email) {
      await sendNotificationEmail({
        to: email, subject: m.subject(n), title: m.title, tenantId: workshopId,
        body: `<p>Dear ${esc(a.customer_name || 'customer')},</p><p>${m.line(when, where)}</p>`
          + `<p>Booking number: <b>${esc(n)}</b>${v.work_order_number ? `<br>Job reference: <b>${esc(v.work_order_number)}</b>` : ''}</p>`,
        ctaText: v.status_url && kind !== 'cancelled' ? 'Follow your car' : undefined,
        ctaUrl: v.status_url && kind !== 'cancelled' ? v.status_url : undefined,
      });
    }
    const sms = config?.sms;
    if (a.customer_phone && sms && sms.provider === 'twilio' && sms.accountSid && sms.authToken && sms.fromNumber) {
      await sendSMS({ to: a.customer_phone, message: m.sms(when, n) });
    }
  } catch (e) {
    console.error('[website-bookings] customer message:', e.message);
  }
}
