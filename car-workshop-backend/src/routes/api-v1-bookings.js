/**
 * Website booking API (8 Dec 2026) — mounted inside /api/v1 (routes/api-v1.js),
 * so every call has passed apiKeyAuth and the per-key rate limit.
 *
 *   GET  /services                          bookings:read
 *   GET  /branches                          bookings:read
 *   GET  /availability                      bookings:read
 *   POST /bookings                          bookings:write
 *   GET  /bookings/:reference               bookings:read
 *   POST /bookings/:reference/reschedule    bookings:write
 *   POST /bookings/:reference/cancel        bookings:write
 *   GET  /offers                            bookings:read (or offers:read)
 *   GET  /offers/:slug                      bookings:read (or offers:read)
 *
 * The contract for the website team: docs/Pioneer-Website-Booking-API.md.
 *
 * A booking is an enquiry (the lead, attributed to the website) and an
 * appointment (the held slot), saved in one transaction under the day's
 * booking lock after the same capacity checks staff bookings pass
 * (lib/appointment-capacity.js). Then, as for every enquiry, its work order
 * opens ("Received via Website") and the Service Advisors are told; a
 * "Confirm website booking" call-back task is raised; the customer is
 * e-mailed. The booking stays pending until an advisor confirms it on the
 * Appointments page (appointment.confirmed webhook).
 */
import express from 'express';
import config from '../config.js';
import { query, execute } from '../lib/database.js';
import { requireApiPermission } from '../middleware/api-key-auth.js';
import { stripMarkup, clampText } from '../lib/sanitize.js';
import { availableSlots } from '../lib/capacity.js';
import { slotProblem, withBookingLock } from '../lib/appointment-capacity.js';
import {
  customerForEnquiry, vehicleForEnquiry, notePlateConflict,
  createTask, closeTasks, closeEnquiryWorkOrder, parseEmirate, parseVehicleYear,
} from '../lib/crm-cycle.js';
import { bookingCreateLimiter } from '../lib/rate-limits.js';
import {
  SERVICES, serviceByCode, slotFor, branchList, branchByCode, getWebsiteBookingSettings,
  dubaiNow, addDaysIso, toMinutes, loadBookingByReference, bookingView, bookingNumber,
  LOCKED_STATUSES, emitAppointmentEvent, notifyBookingCustomer,
} from '../lib/website-bookings.js';
import { liveOffers, liveOfferBySlug, publicOffer } from '../lib/website-offers.js';

const router = express.Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const FUELS = ['petrol', 'diesel', 'hybrid', 'plugin_hybrid', 'electric'];
const PARTS = ['genuine', 'after_market', 'used'];
const blank = v => v === undefined || v === null || String(v).trim() === '';
const str = (v, max) => (blank(v) ? null : stripMarkup(String(v).trim(), max));
const validDate = d => DATE_RE.test(String(d || '')) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`))
  && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

/** The error envelope: { success:false, code, message, errors?, …extra }. */
const fail = (res, status, code, message, extra = {}) => res.status(status).json({ success: false, code, message, ...extra });

/** Website booking calls must come over HTTPS in production (nginx sets X-Forwarded-Proto). */
function httpsOnly(req, res, next) {
  if (config.env === 'production' && req.protocol !== 'https') {
    return fail(res, 403, 'HTTPS_REQUIRED', 'Use https:// for this API.');
  }
  next();
}
const canRead = [httpsOnly, requireApiPermission('bookings:read')];
const canWrite = [httpsOnly, requireApiPermission('bookings:write')];
/** Offers are read with the booking key (bookings:read) or a key given offers:read alone. */
function offersPermission(req, res, next) {
  const perms = req.apiPermissions || [];
  if (perms.includes('bookings:read') || perms.includes('offers:read')) return next();
  return fail(res, 403, 'INSUFFICIENT_PERMISSIONS', 'API key lacks required permissions: offers:read');
}
const canReadOffers = [httpsOnly, offersPermission];

/** +971… from what a person typed (050…, 971…, 00971…, spaces, dashes). Null when it cannot be a number. */
function normalisePhone(raw) {
  let s = String(raw || '').replace(/[\s\-().]/g, '');
  if (!s) return null;
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  else if (s.startsWith('971')) s = `+${s}`;
  else if (s.startsWith('0')) s = `+971${s.slice(1)}`;
  else if (!s.startsWith('+')) s = `+971${s}`;
  return /^\+\d{8,15}$/.test(s) ? s : null;
}

/** The services of a request: [service], or an error. */
function servicesOf(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
  const codes = [...new Set(list.map(c => String(c || '').trim().toLowerCase()).filter(Boolean))];
  const out = []; const unknown = []; const notBookable = [];
  for (const c of codes) {
    const s = serviceByCode(c);
    if (!s) unknown.push(c); else if (!s.bookable) notBookable.push(s); else out.push(s);
  }
  return { services: out, unknown, notBookable };
}

/** Date in the booking window and the time far enough ahead (Asia/Dubai). Returns an error message or null. */
function windowProblem(settings, date, time = null) {
  const now = dubaiNow();
  const last = addDaysIso(now.date, settings.window_days);
  if (date < now.date) return 'That date has passed.';
  if (date > last) return `Bookings open up to ${settings.window_days} days ahead (until ${last}).`;
  if (time && date === now.date && toMinutes(time) < now.minutes + settings.lead_min) {
    return `Book at least ${settings.lead_min} minutes ahead.`;
  }
  return null;
}

/** Where the car goes: { mode, branch, pickup, emirate } or { errors }. */
function whereOf(body, settings) {
  const errors = [];
  const mode = String(body.mode || '').trim().toLowerCase();
  if (!['branch', 'pickup'].includes(mode)) {
    errors.push({ field: 'mode', message: "mode must be 'branch' or 'pickup'" });
    return { errors };
  }
  if (mode === 'branch') {
    const b = branchByCode(body.branch);
    if (!b) { errors.push({ field: 'branch', message: 'Unknown branch code (see GET /branches)' }); return { errors }; }
    if (!settings.bookable_branches.includes(b.code)) {
      return { notBookable: b };
    }
    return { mode, branch: b, pickup: null, emirate: b.emirate, errors };
  }
  if (!settings.pickup_enabled) return { pickupOff: true };
  const p = body.pickup && typeof body.pickup === 'object' ? body.pickup : {};
  const em = parseEmirate(p.emirate);
  if (blank(p.emirate) || em.error || !em.value) errors.push({ field: 'pickup.emirate', message: em.error || 'pickup.emirate is required: one of the seven emirates' });
  if (blank(p.address)) errors.push({ field: 'pickup.address', message: 'pickup.address is required: where should we collect the car?' });
  else if (String(p.address).trim().length > 300) errors.push({ field: 'pickup.address', message: 'pickup.address is at most 300 characters' });
  return { mode, branch: null, pickup: { emirate: em.value || null, address: str(p.address, 300) }, emirate: em.value || null, errors };
}

const nextAvailable = alternatives => (alternatives || []).map(a => ({ date: a.date, time: String(a.time).slice(0, 5) }));

// ════════════════════════════════════════════════════════════════
//  GET /services
// ════════════════════════════════════════════════════════════════
router.get('/services', ...canRead, async (req, res) => {
  const settings = await getWebsiteBookingSettings(req.workshopId).catch(() => null);
  res.json({
    success: true,
    data: SERVICES.map(s => ({
      code: s.code, name: { en: s.en, ar: s.ar }, slot_min: s.slot_min, bookable: s.bookable,
      ...(s.bookable ? {} : { note: `Call ${settings?.phone || '80077799'}` }),
    })),
  });
});

// ════════════════════════════════════════════════════════════════
//  GET /branches
// ════════════════════════════════════════════════════════════════
router.get('/branches', ...canRead, async (req, res) => {
  try {
    const settings = await getWebsiteBookingSettings(req.workshopId);
    res.json({ success: true, data: branchList(settings) });
  } catch (err) {
    console.error('[api/v1/branches]', err.message);
    fail(res, 500, 'SERVER_ERROR', 'Could not load the branches');
  }
});

// ════════════════════════════════════════════════════════════════
//  GET /availability?date=&service=&branch= | &pickup=true
// ════════════════════════════════════════════════════════════════
router.get('/availability', ...canRead, async (req, res) => {
  try {
    const { date, service, branch, pickup } = req.query;
    const settings = await getWebsiteBookingSettings(req.workshopId);
    const errors = [];
    if (!validDate(date)) errors.push({ field: 'date', message: 'date is required as YYYY-MM-DD' });
    const sv = servicesOf(service);
    if (blank(service)) errors.push({ field: 'service', message: 'service is required: one or more service codes, comma-separated' });
    if (sv.unknown.length) errors.push({ field: 'service', message: `Unknown service code: ${sv.unknown.join(', ')} (see GET /services)` });
    const isPickup = String(pickup || '').toLowerCase() === 'true';
    let b = null;
    if (!isPickup) {
      if (blank(branch)) errors.push({ field: 'branch', message: 'Give branch, or pickup=true' });
      else if (!(b = branchByCode(branch))) errors.push({ field: 'branch', message: 'Unknown branch code (see GET /branches)' });
    }
    if (errors.length) return fail(res, 422, 'VALIDATION_FAILED', 'Please check the request', { errors });
    if (sv.notBookable.length) {
      return fail(res, 422, 'SERVICE_NOT_BOOKABLE', `${sv.notBookable.map(s => s.en).join(', ')} cannot be booked online. Call ${settings.phone}.`);
    }
    if (isPickup && !settings.pickup_enabled) return fail(res, 422, 'BRANCH_NOT_BOOKABLE', `Pick-up cannot be booked online. Call ${settings.phone}.`);
    if (b && !settings.bookable_branches.includes(b.code)) {
      return fail(res, 422, 'BRANCH_NOT_BOOKABLE', `${b.en} cannot be booked online yet. Call ${settings.phone}.`);
    }
    const w = windowProblem(settings, date);
    if (w) return fail(res, 422, 'VALIDATION_FAILED', w, { errors: [{ field: 'date', message: w }] });

    const slotMin = slotFor(sv.services);
    const r = await availableSlots({ workshopId: req.workshopId, date, durationMin: slotMin });
    const now = dubaiNow();
    const slots = r.closed ? [] : (r.slots || []).map(s => {
      const t = String(s.time).slice(0, 5);
      const tooSoon = date === now.date && toMinutes(t) < now.minutes + settings.lead_min;
      return { time: t, available: !!s.is_available && !tooSoon };
    });
    res.json({
      success: true,
      data: {
        date, branch: isPickup ? null : b.code, pickup: isPickup, closed: !!r.closed,
        open: r.open || null, close: r.close || null, slot_min: slotMin, slots,
      },
    });
  } catch (err) {
    console.error('[api/v1/availability]', err.message);
    fail(res, 500, 'SERVER_ERROR', 'Could not load availability');
  }
});

// ════════════════════════════════════════════════════════════════
//  POST /bookings
// ════════════════════════════════════════════════════════════════
router.post('/bookings', bookingCreateLimiter, ...canWrite, async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const workshopId = req.workshopId;
  try {
    const settings = await getWebsiteBookingSettings(workshopId);
    const c = body.customer && typeof body.customer === 'object' ? body.customer : {};
    const v = body.vehicle && typeof body.vehicle === 'object' ? body.vehicle : {};
    const errors = [];

    const reference = blank(body.reference) ? null : String(body.reference).trim();
    if (!reference) errors.push({ field: 'reference', message: 'reference is required: your unique id for this booking' });
    else if (!REF_RE.test(reference)) errors.push({ field: 'reference', message: 'reference: up to 100 letters, digits and . _ : -' });

    // Idempotency first: a reference already booked returns that booking.
    if (reference && REF_RE.test(reference)) {
      const existing = await loadBookingByReference(workshopId, reference);
      if (existing) return res.status(200).json({ success: true, duplicate: true, data: bookingView(existing) });
    }

    if (blank(c.name)) errors.push({ field: 'customer.name', message: 'customer.name is required' });
    else if (String(c.name).trim().length > 200) errors.push({ field: 'customer.name', message: 'customer.name is at most 200 characters' });
    const phone = normalisePhone(c.phone);
    if (blank(c.phone)) errors.push({ field: 'customer.phone', message: 'customer.phone is required' });
    else if (!phone) errors.push({ field: 'customer.phone', message: 'Phone number format is invalid (use +9715XXXXXXXX)' });
    const email = blank(c.email) ? null : String(c.email).trim();
    if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 190)) errors.push({ field: 'customer.email', message: 'Email format is invalid' });
    if (!blank(c.language) && !['en', 'ar'].includes(String(c.language))) errors.push({ field: 'customer.language', message: "customer.language is 'en' or 'ar'" });

    if (blank(v.make)) errors.push({ field: 'vehicle.make', message: 'vehicle.make is required' });
    if (blank(v.model)) errors.push({ field: 'vehicle.model', message: 'vehicle.model is required' });
    const year = parseVehicleYear(v.year);
    if (year.error) errors.push({ field: 'vehicle.year', message: year.error });
    if (!blank(v.fuel) && !FUELS.includes(String(v.fuel))) errors.push({ field: 'vehicle.fuel', message: `vehicle.fuel is one of ${FUELS.join(', ')}` });
    if (!blank(v.plate) && String(v.plate).trim().length > 30) errors.push({ field: 'vehicle.plate', message: 'vehicle.plate is at most 30 characters' });
    let plateEmirate = null;
    if (!blank(v.plate_emirate)) {
      const pe = parseEmirate(v.plate_emirate);
      if (pe.error) errors.push({ field: 'vehicle.plate_emirate', message: pe.error }); else plateEmirate = pe.value;
    }

    const sv = servicesOf(body.services || []);
    if (body.services !== undefined && !Array.isArray(body.services)) errors.push({ field: 'services', message: 'services is an array of service codes' });
    if (sv.unknown.length) errors.push({ field: 'services', message: `Unknown service code: ${sv.unknown.join(', ')} (see GET /services)` });
    const notes = blank(body.notes) ? null : String(body.notes).trim();
    if (notes && notes.length > 2000) errors.push({ field: 'notes', message: 'notes is at most 2000 characters' });
    if (!sv.services.length && !sv.notBookable.length && !notes) errors.push({ field: 'services', message: 'Give at least one service, or describe the problem in notes' });
    const packages = Array.isArray(body.packages)
      ? body.packages.map(p => stripMarkup(String(p || '').trim(), 80)).filter(Boolean).slice(0, 20) : [];
    if (body.packages !== undefined && !Array.isArray(body.packages)) errors.push({ field: 'packages', message: 'packages is an array of strings' });

    // The offer the customer booked from (13 Dec 2026): its slug, from GET /offers.
    let offer = null;
    if (!blank(body.offer)) {
      offer = await liveOfferBySlug(workshopId, body.offer);
      if (!offer) errors.push({ field: 'offer', message: 'Unknown or ended offer (see GET /offers)' });
    }

    const where = whereOf(body, settings);
    if (where.errors) errors.push(...where.errors);

    const date = blank(body.date) ? null : String(body.date).trim();
    const time = blank(body.time) ? null : String(body.time).trim();
    if (!validDate(date)) errors.push({ field: 'date', message: 'date is required as YYYY-MM-DD' });
    if (!TIME_RE.test(time || '')) errors.push({ field: 'time', message: 'time is required as HH:MM (24-hour)' });

    let parts = [];
    if (body.parts_preference !== undefined && body.parts_preference !== null) {
      if (!Array.isArray(body.parts_preference) || body.parts_preference.some(p => !PARTS.includes(String(p)))) {
        errors.push({ field: 'parts_preference', message: `parts_preference is an array of ${PARTS.join(', ')}` });
      } else parts = [...new Set(body.parts_preference.map(String))];
    }
    if (body.consent !== true) errors.push({ field: 'consent', message: 'consent must be true: the customer accepted the terms and to be contacted' });
    const source = blank(body.source) ? 'Website booking' : stripMarkup(String(body.source).trim(), 120);

    if (errors.length) return fail(res, 422, 'VALIDATION_FAILED', 'Please check the booking', { errors });
    if (sv.notBookable.length) {
      return fail(res, 422, 'SERVICE_NOT_BOOKABLE', `${sv.notBookable.map(s => s.en).join(', ')} cannot be booked online. Call ${settings.phone}.`);
    }
    if (where.notBookable) return fail(res, 422, 'BRANCH_NOT_BOOKABLE', `${where.notBookable.en} cannot be booked online yet. Call ${settings.phone}.`);
    if (where.pickupOff) return fail(res, 422, 'BRANCH_NOT_BOOKABLE', `Pick-up cannot be booked online. Call ${settings.phone}.`);
    const wp = windowProblem(settings, date, time);
    if (wp) return fail(res, 422, 'VALIDATION_FAILED', wp, { errors: [{ field: date < dubaiNow().date || /days ahead/.test(wp) ? 'date' : 'time', message: wp }] });

    const slotMin = slotFor(sv.services);
    const serviceNames = sv.services.map(s => s.en);
    const main = [...sv.services].sort((a, b) => b.slot_min - a.slot_min)[0] || null;
    const name = stripMarkup(String(c.name).trim(), 200);
    const make = stripMarkup(String(v.make).trim(), 100);
    const model = stripMarkup(String(v.model).trim(), 100);
    const plate = str(v.plate, 30);
    const whereText = where.mode === 'branch'
      ? `Drop-off at the ${where.branch.en} branch`
      : `Pick-up and drop-off from: ${where.pickup.address} (${where.pickup.emirate})`;
    const description = [
      'Online booking from pioneeruae.com.',
      `Services: ${serviceNames.length ? serviceNames.join('; ') : 'not sure — see the customer note'}`,
      packages.length ? `Packages: ${packages.join('; ')}` : null,
      offer ? `Offer: ${offer.title_en} (${offer.slug})` : null,
      `Slot: ${date} ${time} (${slotMin} min)`,
      whereText,
      `Car: ${[make, model, year.value].filter(Boolean).join(' ')}${v.fuel ? `, ${v.fuel}` : ''}${plate ? `, plate ${plate}` : ''}`,
      notes ? `Customer note: ${notes}` : null,
    ].filter(Boolean).join('\n');

    // ── hold the slot and save, one booking at a time for the day ──
    const outcome = await withBookingLock(workshopId, date, async conn => {
      // A retry that raced the first request: the first one won.
      const dup = await loadBookingByReference(workshopId, reference, conn);
      if (dup) return { duplicate: dup };

      const problem = await slotProblem({ workshopId, date, time: `${time}:00`, duration: slotMin });
      if (problem) return { problem };

      await conn.beginTransaction();
      try {
        // The lead. A reference the website already sent as a plain enquiry
        // (the old form) is that enquiry: the booking attaches to it.
        const [[old]] = await conn.query(
          'SELECT * FROM enquiries WHERE workshop_id = ? AND external_reference = ? FOR UPDATE', [workshopId, reference]);
        let enquiryId = old?.id || null;
        if (!enquiryId) {
          const d = new Date();
          const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
          for (let attempt = 0; attempt < 6 && !enquiryId; attempt++) {
            try {
              const [r] = await conn.query(
                `INSERT INTO enquiries
                   (workshop_id, enquiry_number, external_reference, contact_name, contact_phone, contact_email, emirate,
                    vehicle_description, vehicle_make, vehicle_model, vehicle_year, vehicle_plate,
                    enquiry_type, description, parts_preference, source_channel, source_detail, contact_method,
                    branch, service_requested, preferred_date, intake_origin, raw_payload, status, follow_up_at)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'website_form', ?,?,?, 'api', ?, 'new', DATE_ADD(NOW(), INTERVAL 2 HOUR))`,
                [workshopId, `ENQ-${stamp}-${Math.floor(Math.random() * 9000) + 1000}`, reference, name, phone, email, where.emirate,
                  [make, model, year.value].filter(Boolean).join(' ').slice(0, 255), make, model, year.value ?? null, plate,
                  main?.type || 'service', clampText(description), parts.length ? parts.join(',') : null,
                  'search_discovery',
                  source,
                  where.mode === 'branch' ? where.branch.en : `Pick-up and drop-off (${where.pickup.emirate})`,
                  (serviceNames.join('; ') || 'See the customer note').slice(0, 200), date,
                  JSON.stringify({ ...body, consent_at: new Date().toISOString(), received_via: 'api/v1/bookings' }),
                ]);
              enquiryId = r.insertId;
            } catch (e) {
              if (e.code !== 'ER_DUP_ENTRY' || !/enquiry_number/.test(e.message)) throw e;
            }
          }
          if (!enquiryId) throw new Error('Could not allocate an enquiry number');
        }
        const [[enq]] = await conn.query('SELECT * FROM enquiries WHERE id = ?', [enquiryId]);
        const customerId = await customerForEnquiry(enq, { conn });
        const info = {};
        const vehicleId = await vehicleForEnquiry({ ...enq, customer_id: customerId }, customerId, { conn, info });
        if (vehicleId && (plateEmirate || v.fuel)) {
          // Fill what the car record lacks; never overwrite what staff entered.
          const fuel = v.fuel ? (v.fuel === 'plugin_hybrid' ? 'hybrid' : v.fuel) : null;
          await conn.query(
            'UPDATE vehicles SET plate_emirate = COALESCE(plate_emirate, ?), fuel_type = COALESCE(fuel_type, ?) WHERE id = ? AND workshop_id = ?',
            [plateEmirate, fuel, vehicleId, workshopId]);
        }
        const [ins] = await conn.query(
          `INSERT INTO appointments
             (workshop_id, customer_id, vehicle_id, customer_name, customer_phone, service_bay_id, branch_code, service_mode,
              pickup_emirate, pickup_address, appointment_date, appointment_time, slot_duration_min, service_category,
              services_json, notes, source, status, enquiry_id, external_reference, offer_id)
           VALUES (?,?,?,?,?,NULL,?,?,?,?,?,?,?,?,?,?, 'website', 'pending', ?, ?, ?)`,
          [workshopId, customerId, vehicleId || null, name, phone,
            where.mode === 'branch' ? where.branch.code : null, where.mode === 'pickup' ? 'pickup' : 'drop_off',
            where.pickup?.emirate || null, where.pickup?.address || null,
            date, `${time}:00`, slotMin, main?.category || 'general_maintenance',
            JSON.stringify({ services: sv.services.map(s => s.code), packages, fuel: v.fuel || null, language: c.language || 'en', offer: offer?.slug || null }),
            description, enquiryId, reference, offer?.id || null]);
        await conn.commit();
        return { appointmentId: ins.insertId, enquiryId, enq: { ...enq, customer_id: customerId }, conflict: info.conflict || null };
      } catch (e) {
        try { await conn.rollback(); } catch { /* gone */ }
        throw e;
      }
    });

    if (outcome.duplicate) return res.status(200).json({ success: true, duplicate: true, data: bookingView(outcome.duplicate) });
    if (outcome.problem) {
      const p = outcome.problem;
      return fail(res, 409, 'SLOT_UNAVAILABLE', `${time} on ${date} is not available: ${p.message}`,
        { reason: p.code, next_available: nextAvailable(p.alternatives) });
    }

    // ── after the commit: the work order, the advisors, the customer ──
    const { appointmentId, enquiryId, enq, conflict } = outcome;
    if (conflict) await notePlateConflict({ enq, conflict, userId: null });
    // No work order yet (9 Dec 2026: "I have to click Check in first"): a
    // website booking opens its work order at check-in (POST
    // /appointments/:id/check-in), not when the booking arrives or is confirmed.
    const booking = await loadBookingByReference(workshopId, reference);
    await createTask({
      workshopId, taskType: 'call_back', priority: 'high',
      title: `Confirm website booking ${bookingNumber(booking)} — ${name}, ${date} ${time}`,
      details: description, customerId: booking.customer_id, vehicleId: booking.vehicle_id,
      relatedType: 'enquiry', relatedId: enquiryId, dueAt: new Date(Date.now() + 2 * 3600e3),
    });
    notifyBookingCustomer(workshopId, appointmentId, 'received');
    return res.status(201).json({ success: true, duplicate: false, data: bookingView(booking) });
  } catch (err) {
    if (err?.code === 'BOOKING_BUSY') return fail(res, 409, 'SLOT_UNAVAILABLE', err.message, { next_available: [] });
    if (err?.code === 'ER_DUP_ENTRY' && /uq_appt_external_ref/.test(err.message || '')) {
      const existing = await loadBookingByReference(workshopId, String(body.reference || '').trim()).catch(() => null);
      if (existing) return res.status(200).json({ success: true, duplicate: true, data: bookingView(existing) });
    }
    console.error('[api/v1/bookings POST]', err.message);
    return fail(res, 500, 'SERVER_ERROR', 'Could not save the booking. Retry with the same reference.');
  }
});

// ════════════════════════════════════════════════════════════════
//  GET /offers?lang=en|ar   ·   GET /offers/:slug?lang=en|ar
//  The offers on pioneeruae.com/offers, kept on Customers → Offers.
// ════════════════════════════════════════════════════════════════
const langOf = q => (['en', 'ar'].includes(String(q || '')) ? String(q) : null);

router.get('/offers', ...canReadOffers, async (req, res) => {
  try {
    const lang = langOf(req.query.lang);
    const rows = await liveOffers(req.workshopId);
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ success: true, data: rows.map(o => publicOffer(o, lang)) });
  } catch (err) {
    console.error('[api/v1/offers]', err.message);
    fail(res, 500, 'SERVER_ERROR', 'Could not load the offers');
  }
});

router.get('/offers/:slug', ...canReadOffers, async (req, res) => {
  try {
    const o = await liveOfferBySlug(req.workshopId, req.params.slug);
    if (!o) return fail(res, 404, 'OFFER_NOT_FOUND', 'No such offer, or it has ended');
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ success: true, data: publicOffer(o, langOf(req.query.lang)) });
  } catch (err) {
    console.error('[api/v1/offers/:slug]', err.message);
    fail(res, 500, 'SERVER_ERROR', 'Could not load the offer');
  }
});

// ════════════════════════════════════════════════════════════════
//  GET /bookings/:reference
// ════════════════════════════════════════════════════════════════
router.get('/bookings/:reference', ...canRead, async (req, res) => {
  try {
    const b = await loadBookingByReference(req.workshopId, String(req.params.reference));
    if (!b) return fail(res, 404, 'NOT_FOUND', 'No booking for that reference');
    res.json({ success: true, data: bookingView(b) });
  } catch (err) {
    console.error('[api/v1/bookings GET]', err.message);
    fail(res, 500, 'SERVER_ERROR', 'Could not load the booking');
  }
});

// ════════════════════════════════════════════════════════════════
//  POST /bookings/:reference/reschedule
// ════════════════════════════════════════════════════════════════
router.post('/bookings/:reference/reschedule', ...canWrite, async (req, res) => {
  const workshopId = req.workshopId;
  const reference = String(req.params.reference);
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const settings = await getWebsiteBookingSettings(workshopId);
    const current = await loadBookingByReference(workshopId, reference);
    if (!current) return fail(res, 404, 'NOT_FOUND', 'No booking for that reference');
    if (LOCKED_STATUSES.includes(current.status)) {
      return fail(res, 409, 'NOT_CHANGEABLE', `This booking is ${bookingView(current).status} and can no longer be moved.`);
    }
    const errors = [];
    const date = blank(body.date) ? null : String(body.date).trim();
    const time = blank(body.time) ? null : String(body.time).trim();
    if (!validDate(date)) errors.push({ field: 'date', message: 'date is required as YYYY-MM-DD' });
    if (!TIME_RE.test(time || '')) errors.push({ field: 'time', message: 'time is required as HH:MM (24-hour)' });
    let where = null;
    if (body.mode !== undefined || body.branch !== undefined) {
      where = whereOf({ mode: body.mode || (body.branch ? 'branch' : current.service_mode === 'pickup' ? 'pickup' : 'branch'), branch: body.branch, pickup: body.pickup }, settings);
      if (where.errors) errors.push(...where.errors);
    }
    if (errors.length) return fail(res, 422, 'VALIDATION_FAILED', 'Please check the request', { errors });
    if (where?.notBookable) return fail(res, 422, 'BRANCH_NOT_BOOKABLE', `${where.notBookable.en} cannot be booked online yet. Call ${settings.phone}.`);
    if (where?.pickupOff) return fail(res, 422, 'BRANCH_NOT_BOOKABLE', `Pick-up cannot be booked online. Call ${settings.phone}.`);
    const wp = windowProblem(settings, date, time);
    if (wp) return fail(res, 422, 'VALIDATION_FAILED', wp, { errors: [{ field: 'date', message: wp }] });

    const outcome = await withBookingLock(workshopId, date, async conn => {
      const [[a]] = await conn.query('SELECT * FROM appointments WHERE id = ? AND workshop_id = ?', [current.id, workshopId]);
      if (!a || LOCKED_STATUSES.includes(a.status)) return { locked: a };
      const problem = await slotProblem({ workshopId, bayId: a.service_bay_id || null, date, time: `${time}:00`, duration: a.slot_duration_min || 60, excludeId: a.id });
      if (problem) return { problem };
      const sets = ['appointment_date = ?', 'appointment_time = ?', "status = 'pending'"];
      const params = [date, `${time}:00`];
      if (where) {
        sets.push('service_mode = ?', 'branch_code = ?', 'pickup_emirate = ?', 'pickup_address = ?');
        params.push(where.mode === 'pickup' ? 'pickup' : 'drop_off', where.branch?.code || null, where.pickup?.emirate || null, where.pickup?.address || null);
      }
      await conn.query(`UPDATE appointments SET ${sets.join(', ')} WHERE id = ? AND workshop_id = ?`, [...params, a.id, workshopId]);
      if (a.enquiry_id) await conn.query('UPDATE enquiries SET preferred_date = ? WHERE id = ? AND workshop_id = ?', [date, a.enquiry_id, workshopId]);
      return { ok: true };
    });
    if (outcome.locked) return fail(res, 409, 'NOT_CHANGEABLE', 'This booking can no longer be moved.');
    if (outcome.problem) {
      return fail(res, 409, 'SLOT_UNAVAILABLE', `${time} on ${date} is not available: ${outcome.problem.message}`,
        { reason: outcome.problem.code, next_available: nextAvailable(outcome.problem.alternatives) });
    }
    emitAppointmentEvent(workshopId, current.id, 'appointment.rescheduled');
    notifyBookingCustomer(workshopId, current.id, 'rescheduled');
    const b = await loadBookingByReference(workshopId, reference);
    res.json({ success: true, data: bookingView(b) });
  } catch (err) {
    if (err?.code === 'BOOKING_BUSY') return fail(res, 409, 'SLOT_UNAVAILABLE', err.message, { next_available: [] });
    console.error('[api/v1/bookings reschedule]', err.message);
    fail(res, 500, 'SERVER_ERROR', 'Could not move the booking');
  }
});

// ════════════════════════════════════════════════════════════════
//  POST /bookings/:reference/cancel
// ════════════════════════════════════════════════════════════════
router.post('/bookings/:reference/cancel', ...canWrite, async (req, res) => {
  const workshopId = req.workshopId;
  const reference = String(req.params.reference);
  try {
    const reasonRaw = req.body?.reason;
    if (!blank(reasonRaw) && String(reasonRaw).trim().length > 500) {
      return fail(res, 422, 'VALIDATION_FAILED', 'Please check the request', { errors: [{ field: 'reason', message: 'reason is at most 500 characters' }] });
    }
    const reason = blank(reasonRaw) ? 'Cancelled by the customer on the website' : stripMarkup(String(reasonRaw).trim(), 500);
    const a = await loadBookingByReference(workshopId, reference);
    if (!a) return fail(res, 404, 'NOT_FOUND', 'No booking for that reference');
    if (a.status === 'cancelled') return res.json({ success: true, data: bookingView(a) });
    if (LOCKED_STATUSES.includes(a.status)) {
      const { phone } = await getWebsiteBookingSettings(workshopId);
      return fail(res, 409, 'NOT_CHANGEABLE', `This booking is ${bookingView(a).status} and can no longer be cancelled online. Call ${phone}.`);
    }
    const r = await execute(
      `UPDATE appointments SET status = 'cancelled', cancelled_reason = ?
        WHERE id = ? AND workshop_id = ? AND status IN ('pending','confirmed')`,
      [reason, a.id, workshopId]);
    if (!r.affectedRows) return fail(res, 409, 'NOT_CHANGEABLE', 'This booking can no longer be cancelled online.');
    if (a.enquiry_id) {
      // The visit is off: its unstarted work order closes, the lead is lost (timing), its call-back is done.
      await closeEnquiryWorkOrder({ workshopId, enquiryId: a.enquiry_id, reason: 'cancelled by the customer on the website' });
      await execute(
        `UPDATE enquiries SET status = 'lost', lost_reason = 'timing', lost_notes = ?
          WHERE id = ? AND workshop_id = ? AND status IN ('new','quoted','nurture')`,
        [`Website booking cancelled: ${reason}`.slice(0, 1000), a.enquiry_id, workshopId]);
      await closeTasks({ workshopId, relatedType: 'enquiry', relatedId: a.enquiry_id, outcome: 'Booking cancelled on the website' });
    }
    emitAppointmentEvent(workshopId, a.id, 'appointment.cancelled');
    notifyBookingCustomer(workshopId, a.id, 'cancelled');
    const b = await loadBookingByReference(workshopId, reference);
    res.json({ success: true, data: bookingView(b) });
  } catch (err) {
    console.error('[api/v1/bookings cancel]', err.message);
    fail(res, 500, 'SERVER_ERROR', 'Could not cancel the booking');
  }
});

export default router;
