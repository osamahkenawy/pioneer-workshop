/**
 * ═══════════════════════════════════════════════════════════════
 *  Online booking — the public website books a time itself
 *  /api/public/booking (no login; CORS and rate limits in server.js)
 *
 *  GET  /options                   is online booking on, the services with
 *                                  prices and booking lengths, how far ahead
 *  GET  /slots?date=&service=      the free start times that day for that
 *                                  service (HH:MM), from the capacity planner
 *  POST /                          book: { service, date, time, customerName,
 *                                  phone, email?, make?, model?, year?,
 *                                  plateNumber?, notes?, website (honeypot) }
 *
 *  Services, prices and rules: Capacity page → Online booking
 *  (lib/online-booking.js). A booking is saved as an appointment, source
 *  'self_service', status 'pending', and the Service Advisors are told; it is
 *  held to the same capacity checks as a front-desk booking.
 * ═══════════════════════════════════════════════════════════════
 */
import express from 'express';
import pool, { query, execute } from '../lib/database.js';
import { logAudit } from '../lib/audit.js';
import { notifyGroups } from '../lib/workflow.js';
import { findCustomerByContact } from '../lib/crm-cycle.js';
import { takeLatestName } from '../lib/customer-name.js';
import { stripMarkup, clampText } from '../lib/sanitize.js';
import { availableSlots, bookingCapacityCheck, addDays } from '../lib/capacity.js';
import { getOnlineBooking, priceLabel, priceBreakdown, uaeNow } from '../lib/online-booking.js';
import { publicBookingReadLimiter, publicBookingLimiter } from '../lib/rate-limits.js';

const router = express.Router();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const blank = v => v === undefined || v === null || String(v).trim() === '';
const toMin = hm => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };

/** The workshop that takes online bookings: ONLINE_BOOKING_WORKSHOP_ID, else the first. */
async function bookingWorkshop() {
  const id = parseInt(process.env.ONLINE_BOOKING_WORKSHOP_ID, 10);
  const [ws] = id
    ? await query('SELECT id, name FROM workshops WHERE id = ?', [id])
    : await query('SELECT id, name FROM workshops ORDER BY id ASC LIMIT 1');
  return ws || null;
}

/** The workshop and its settings, or a response already sent. */
async function load(res) {
  const ws = await bookingWorkshop();
  if (!ws) { res.status(503).json({ success: false, message: 'Online booking is not available right now.' }); return null; }
  const cfg = await getOnlineBooking(ws.id);
  if (!cfg.enabled) { res.status(503).json({ success: false, code: 'BOOKING_OFF', message: 'Online booking is not available right now. Please call or WhatsApp us.' }); return null; }
  return { ws, cfg };
}

const publicService = s => ({
  key: s.key, name: s.name, duration_min: s.duration_min,
  price_aed: s.price_aed, price_from: s.price_from, price_label: priceLabel(s), vat: priceBreakdown(s),
});

/** Free start times (HH:MM) on `date` for a booking of `dur` minutes, within the notice and window. */
async function freeTimes(ws, cfg, date, dur) {
  const now = uaeNow();
  const last = addDays(now.date, cfg.max_days_ahead);
  if (date < now.date || date > last) return { times: [], closed: false, out_of_range: true };
  const r = await availableSlots({ workshopId: ws.id, date, durationMin: dur });
  if (r.closed) return { times: [], closed: true };
  const earliest = date === now.date ? now.minute + Math.round(cfg.min_notice_hours * 60) : null;
  // Notice that runs past midnight closes the next day's early slots too.
  const spill = date === addDays(now.date, 1) ? now.minute + Math.round(cfg.min_notice_hours * 60) - 1440 : null;
  const times = r.slots
    .filter(s => s.is_available)
    .map(s => s.time.slice(0, 5))
    .filter(t => (earliest == null || toMin(t) >= earliest) && (spill == null || spill <= 0 || toMin(t) >= spill));
  return { times, closed: false, open: r.open, close: r.close };
}

// GET /api/public/booking/options
router.get('/options', publicBookingReadLimiter, async (_req, res) => {
  try {
    const ws = await bookingWorkshop();
    const cfg = ws ? await getOnlineBooking(ws.id) : null;
    if (!cfg?.enabled) return res.json({ success: true, enabled: false, services: [], message: 'Online booking is not available right now. Please call or WhatsApp us.' });
    const today = uaeNow().date;
    res.json({
      success: true, enabled: true, workshop: ws.name, currency: 'AED', timezone: 'Asia/Dubai',
      first_date: today, last_date: addDays(today, cfg.max_days_ahead), min_notice_hours: cfg.min_notice_hours,
      services: cfg.services.filter(s => s.active).map(publicService),
    });
  } catch (err) {
    console.error('[PublicBooking] options:', err.message);
    res.status(500).json({ success: false, message: 'Could not load the booking options.' });
  }
});

// GET /api/public/booking/slots?date=YYYY-MM-DD&service=<key>
router.get('/slots', publicBookingReadLimiter, async (req, res) => {
  try {
    const { date, service } = req.query;
    if (!DATE_RE.test(String(date || ''))) return res.status(422).json({ success: false, message: 'date is required as YYYY-MM-DD' });
    const ctx = await load(res); if (!ctx) return;
    const svc = ctx.cfg.services.find(s => s.active && s.key === service);
    if (!svc) return res.status(422).json({ success: false, message: 'Choose one of the services from /options' });
    const r = await freeTimes(ctx.ws, ctx.cfg, String(date), svc.duration_min);
    res.json({
      success: true, date, service: svc.key, duration_min: svc.duration_min, closed: r.closed, times: r.times,
      message: r.out_of_range ? `Choose a date from today up to ${ctx.cfg.max_days_ahead} days ahead.`
        : r.closed ? 'The workshop is closed on this day.'
        : r.times.length ? undefined : 'No free times on this day. Please choose another day.',
    });
  } catch (err) {
    console.error('[PublicBooking] slots:', err.message);
    res.status(500).json({ success: false, message: 'Could not load the free times.' });
  }
});

// POST /api/public/booking
router.post('/', publicBookingLimiter, async (req, res) => {
  const b = req.body || {};
  // Honeypot: hidden on the form, so only a bot fills it. Answer as if booked.
  if (typeof b.website === 'string' && b.website.trim() !== '') {
    return res.status(201).json({ success: true, message: 'Booking received' });
  }
  let conn = null; let lockName = null;
  try {
    const ctx = await load(res); if (!ctx) return;
    const { ws, cfg } = ctx;
    const name = b.customerName ?? b.customer?.name;
    const phone = b.phone ?? b.customer?.phone;
    const email = b.email ?? b.customer?.email;
    const v = b.vehicle && typeof b.vehicle === 'object' ? b.vehicle : {};
    const make = v.make ?? b.make, model = v.model ?? b.model, year = v.year ?? b.year, plate = v.plateNumber ?? b.plateNumber;
    const svc = cfg.services.find(s => s.active && s.key === b.service);

    const errors = [];
    if (!svc) errors.push({ field: 'service', message: 'Choose a service' });
    if (!DATE_RE.test(String(b.date || ''))) errors.push({ field: 'date', message: 'Use the format YYYY-MM-DD' });
    if (!TIME_RE.test(String(b.time || ''))) errors.push({ field: 'time', message: 'Use the format HH:MM' });
    if (blank(name)) errors.push({ field: 'customerName', message: 'Your name is required' });
    if (blank(phone)) errors.push({ field: 'phone', message: 'Your phone number is required' });
    else if (!/^\+?[\d\s\-()]{7,20}$/.test(String(phone).trim())) errors.push({ field: 'phone', message: 'That phone number does not look right' });
    if (!blank(email) && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email).trim())) errors.push({ field: 'email', message: 'That email address does not look right' });
    if (!blank(year) && !/^\d{4}$/.test(String(year).trim())) errors.push({ field: 'year', message: 'Use a 4-digit year' });
    if (errors.length) return res.status(422).json({ success: false, message: 'Please check the form', errors });

    const date = String(b.date); const time = String(b.time);
    const cleanName = stripMarkup(String(name).trim(), 200);
    const cleanPhone = stripMarkup(String(phone).trim(), 30);
    const cleanEmail = blank(email) ? null : stripMarkup(String(email).trim(), 190);

    // One online booking at a time per workshop, so two visitors cannot both take the last place.
    conn = await pool.getConnection();
    lockName = `online_booking_${ws.id}`;
    const [[{ got }]] = await conn.query('SELECT GET_LOCK(?, 10) AS got', [lockName]);
    if (got !== 1) { lockName = null; return res.status(503).json({ success: false, message: 'Busy right now — please try again.' }); }

    // The same phone already holds a booking that day.
    const [dup] = await query(
      `SELECT id, appointment_time FROM appointments
        WHERE workshop_id = ? AND appointment_date = ? AND customer_phone = ? AND status IN ('pending','confirmed') LIMIT 1`,
      [ws.id, date, cleanPhone]);
    if (dup) {
      return res.status(409).json({ success: false, code: 'ALREADY_BOOKED',
        message: `You already have a booking on ${date} at ${String(dup.appointment_time).slice(0, 5)}. Call or WhatsApp us to change it.` });
    }

    const free = await freeTimes(ws, cfg, date, svc.duration_min);
    if (!free.times.includes(time)) {
      return res.status(409).json({ success: false, code: 'SLOT_TAKEN',
        message: 'That time is no longer free. Please choose another.', times: free.times });
    }
    const check = await bookingCapacityCheck({ workshopId: ws.id, date, time: `${time}:00`, durationMin: svc.duration_min });
    if (check.problem) {
      return res.status(409).json({ success: false, code: 'SLOT_TAKEN', message: 'That time is no longer free. Please choose another.', times: free.times });
    }

    const customerId = await findCustomerByContact({ workshopId: ws.id, phone: cleanPhone, email: cleanEmail, name: cleanName }).catch(() => null);
    const car = [make, model, year].filter(x => !blank(x)).map(x => String(x).trim()).join(' ');
    const notes = clampText([
      `Online booking: ${svc.name} — ${priceLabel(svc)}`,
      car && `Car: ${stripMarkup(car, 120)}${blank(plate) ? '' : `, plate ${stripMarkup(String(plate).trim(), 30)}`}`,
      cleanEmail && `Email: ${cleanEmail}`,
      !blank(b.notes) && `Customer notes: ${String(b.notes).trim()}`,
    ].filter(Boolean).join('\n'));

    const result = await execute(
      `INSERT INTO appointments
         (workshop_id, customer_id, customer_name, customer_phone, appointment_date, appointment_time,
          slot_duration_min, service_category, notes, source, status)
       VALUES (?,?,?,?,?,?,?,?,?,'self_service','pending')`,
      [ws.id, customerId || null, cleanName, cleanPhone, date, `${time}:00`, svc.duration_min, svc.name.slice(0, 100), notes]);

    await conn.query('SELECT RELEASE_LOCK(?)', [lockName]); lockName = null;

    // The same phone under another name: the customer takes the latest name,
    // and the change shows on their history (client request, 9 Dec 2026).
    if (customerId) await takeLatestName({ workshopId: ws.id, customerId, name: cleanName, phone: cleanPhone, email: cleanEmail,
      source: 'online_booking', reference: `Booking #${result.insertId}` });

    logAudit(ws.id, null, 'CREATE', 'appointments', result.insertId, null,
      { source: 'online_booking', service: svc.key, appointment_date: date, appointment_time: time }).catch(() => {});
    notifyGroups(ws.id, ['service_advisor', 'manager'], {
      title: 'New online booking',
      body: `${cleanName} booked ${svc.name} for ${date} at ${time}. Confirm it with the customer.`,
      link: '/appointments', icon: '📅', type: `online_booking_${result.insertId}`,
    });

    return res.status(201).json({
      success: true,
      message: `Thanks, you're booked for ${svc.name} on ${date} at ${time}. We'll contact you to confirm.`,
      data: { bookingId: result.insertId, reference: `BK-${result.insertId}`, service: svc.name, date, time,
        duration_min: svc.duration_min, price_label: priceLabel(svc), status: 'pending' },
    });
  } catch (err) {
    console.error('[PublicBooking] book:', err.message);
    return res.status(500).json({ success: false, message: 'Could not save your booking. Please try again.' });
  } finally {
    if (conn) {
      if (lockName) await conn.query('SELECT RELEASE_LOCK(?)', [lockName]).catch(() => {});
      conn.release();
    }
  }
});

export default router;
