/**
 * ═══════════════════════════════════════════════════════════════
 *  Appointments (bookings) — SOW Section B1
 *  Covers: req 60 (service reception queue + advisor assignment),
 *          req 61 (capacity-aware booking, no overbooking),
 *          req 63 (appointment-to-bay scheduling, capacity planning)
 *
 *  The BOOK stage of the customer cycle:
 *    lead (enquiry) → quote (estimate) → BOOK (appointment) →
 *    visit (job card) → after the visit → service due.
 *  A booking can be made from an enquiry or a quote (enquiry_id /
 *  estimate_id), and POST /:id/check-in turns it into the visit: the
 *  enquiry's work order (opened when it was submitted) or a new one, and
 *  its main job card — at once for an internal customer, after the
 *  physical inspection for an external one (lib/physical-inspection.js).
 *
 *  Reads are open to staff; making, changing and checking in bookings
 *  is front-desk work (capability 'job.open': Service Advisor,
 *  Supervisor, managers).
 *
 *  Capacity (23 Nov 2026, lib/capacity.js — the same model as the Capacity
 *  page): the free times offered (GET /available-slots) and the check on
 *  saving or moving a booking agree. A booking must fall on an open day and
 *  start within its opening hours, find a free bay place and a free
 *  technician at that time, and fit in the day's labour hours (technicians
 *  on duty × shift × efficiency). Past the labour capacity it is refused
 *  (409 OVER_CAPACITY / NO_TECHNICIAN_FREE — a manager may book anyway with
 *  override_capacity: true); into the booking buffer it is saved with a
 *  capacity_warning.
 * ═══════════════════════════════════════════════════════════════
 */
import express from 'express';
import pool, { query, execute } from '../lib/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { logAudit } from '../lib/audit.js';
import { requireCapability } from '../lib/roles.js';
import { openJobCardIfReady } from '../lib/physical-inspection.js';
import { fulfilReminders, assignDefaultAdvisor } from '../lib/workflow.js';
import { serviceStatusToken } from '../lib/tokens.js';
import {
  customerForEnquiry, vehicleForEnquiry, customerForContact, notePlateConflict,
  intakeChannelFor, payerTypeForClass, snapshotIntakeClass,
} from '../lib/crm-cycle.js';
import { woCategory, availableSlots, bookingCapacityCheck, canManageCapacity } from '../lib/capacity.js';
import { capacityProblem, withBookingLock } from '../lib/appointment-capacity.js';
import {
  emitAppointmentEvent, notifyBookingCustomer, getWebsiteBookingSettings, saveWebsiteBookingSettings, branchList, BRANCHES,
  serviceByCode, bookingNumber,
} from '../lib/website-bookings.js';
import { closeTasks, closeEnquiryWorkOrder } from '../lib/crm-cycle.js';
import { uaeNow } from '../lib/online-booking.js';

const router = express.Router();
router.use(authMiddleware);

const canBook = requireCapability('job.open');

const SOURCES = ['call_centre', 'self_service', 'walk_in', 'app'];
const STATUSES = ['pending', 'confirmed', 'arrived', 'in_progress', 'completed', 'cancelled', 'no_show'];
const CLOSED_WO = ['completed', 'cancelled'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const normTime = t => (String(t).length === 5 ? `${t}:00` : String(t));

// work_orders.service_category is an ENUM; appointments.service_category is
// free text (older bookings say things like "Tyre replacement") — woCategory()
// in lib/capacity.js maps one onto the other.
const CATEGORY_LABEL = {
  oil_change: 'Oil change', brake_repair: 'Brake repair', diagnostic: 'Diagnostic', bodywork: 'Bodywork',
  tire_service: 'Tyre service', engine_repair: 'Engine repair', transmission: 'Transmission',
  electrical: 'Electrical', general_maintenance: 'General maintenance', other: 'Other',
};

// One SELECT for the list and the detail, so the page gets the same shape
// from both: the booking plus the enquiry / quote / job card it is tied to.
const SELECT_APPT = `
  SELECT a.*,
         c.full_name AS customer_full_name, c.phone AS customer_phone_db,
         v.plate_number, v.plate_number AS vehicle_plate_db, v.make, v.model, v.year AS vehicle_year,
         v.mileage AS vehicle_mileage,
         sb.name AS bay_name,
         u.full_name AS advisor_full_name,
         wo.work_order_number, wo.status AS work_order_status,
         se.estimate_number, se.status AS estimate_status,
         enq.enquiry_number, enq.status AS enquiry_status,
         wof.title_en AS offer_title, wof.slug AS offer_slug
    FROM appointments a
    LEFT JOIN customers c  ON a.customer_id   = c.id
    LEFT JOIN vehicles  v  ON a.vehicle_id     = v.id
    LEFT JOIN service_bays sb ON a.service_bay_id = sb.id
    LEFT JOIN users     u  ON a.booked_by_user_id = u.id
    LEFT JOIN work_orders wo ON wo.id = a.work_order_id AND wo.workshop_id = a.workshop_id
    LEFT JOIN service_estimates se ON se.id = a.estimate_id AND se.workshop_id = a.workshop_id
    LEFT JOIN enquiries enq ON enq.id = a.enquiry_id AND enq.workshop_id = a.workshop_id
    LEFT JOIN website_offers wof ON wof.id = a.offer_id AND wof.workshop_id = a.workshop_id`;

/** A website booking's services and packages as names (services_json holds the codes). */
function withWebsiteServices(row) {
  if (!row?.services_json && !row?.branch_code) return row;
  const br = row.branch_code ? BRANCHES.find(b => b.code === row.branch_code) : null;
  if (br) row = { ...row, branch_label: { en: br.en, ar: br.ar } };
  if (!row.services_json) return row;
  let j = row.services_json;
  if (typeof j === 'string') { try { j = JSON.parse(j); } catch { j = {}; } }
  const services = (Array.isArray(j?.services) ? j.services : [])
    .map(code => { const s = serviceByCode(code); return s ? { code, en: s.en, ar: s.ar } : { code, en: code, ar: code }; });
  return { ...row, website_services: services, website_packages: Array.isArray(j?.packages) ? j.packages : [] };
}

async function loadAppointment(id, workshopId) {
  const [row] = await query(`${SELECT_APPT} WHERE a.id = ? AND a.workshop_id = ?`, [id, workshopId]);
  return row ? withWebsiteServices(row) : null;
}

// capacityProblem (bays) lives in lib/appointment-capacity.js, shared with
// the website booking API (routes/api-v1-bookings.js).

/**
 * The labour side, as the Capacity page counts it (lib/capacity.js): open
 * day and hours, a bay place and a technician free at that time, room in
 * the day's labour. Returns { problem } (send it) or { warning, day }.
 */
async function labourCheck(req, { bayId, date, time, duration, excludeId = null }) {
  const override = req.body?.override_capacity === true && canManageCapacity(req.user);
  const r = await bookingCapacityCheck({ workshopId: req.workshopId, date, time, durationMin: duration, bayId, excludeAppointmentId: excludeId, override });
  if (r.problem) {
    const { status, ...body } = r.problem;
    return { problem: { status, body: { success: false, ...body, can_override: !!body.overridable && canManageCapacity(req.user) } } };
  }
  return { warning: r.warning, day: r.day, override: override && !!r.warning };
}

// ══════════════════════════════════════════════════════════════
// GET /api/appointments/available-slots
// Returns capacity-aware available slots for a given date range
// Params: date (YYYY-MM-DD), service_bay_id?, duration_min?
// (req 61 — prevents overbooking beyond defined capacity)
// ══════════════════════════════════════════════════════════════
router.get('/available-slots', async (req, res) => {
  try {
    const { date, service_bay_id, duration_min = 60 } = req.query;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return res.status(400).json({ success: false, message: 'date required (YYYY-MM-DD)' });
    const slotDurationMin = Math.min(Math.max(parseInt(duration_min, 10) || 60, 15), 600);

    // The day's opening hours, bays, technicians and labour, as the Capacity page sees them.
    const r = await availableSlots({ workshopId: req.workshopId, date, durationMin: slotDurationMin, bayId: service_bay_id || null });
    const base = { success: true, date, closed: r.closed, open: r.open, close: r.close, capacity: r.capacity, settings: r.settings, can_override: canManageCapacity(req.user) };
    if (r.closed) return res.json({ ...base, slots: [], message: 'The workshop is closed on this day.' });
    if (!r.bays_n) return res.json({ ...base, slots: [], message: 'No active service bays found' });
    res.json({ ...base, slots: r.slots });
  } catch (err) {
    console.error('GET /appointments/available-slots error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch available slots' });
  }
});

// ══════════════════════════════════════════════════════════════
// GET / PUT /api/appointments/website-settings — the website booking API
// (8 Dec 2026): which branches pioneeruae.com may book online, whether
// pick-up is offered, the lead time and how far ahead. Managers change it.
// Body: { bookable_branches: ['abu-dhabi', …], pickup_enabled, lead_min, window_days }
// ══════════════════════════════════════════════════════════════
router.get('/website-settings', async (req, res) => {
  try {
    const s = await getWebsiteBookingSettings(req.workshopId);
    res.json({ success: true, settings: s, branches: branchList(s), can_edit: canManageCapacity(req.user) });
  } catch (err) {
    console.error('GET /appointments/website-settings error:', err);
    res.status(500).json({ success: false, message: 'Failed to load the website booking settings' });
  }
});

router.put('/website-settings', async (req, res) => {
  try {
    if (!canManageCapacity(req.user)) return res.status(403).json({ success: false, message: 'Only a manager can change the website booking settings' });
    const b = req.body || {};
    const cur = await getWebsiteBookingSettings(req.workshopId);
    const codes = BRANCHES.map(x => x.code);
    const next = { ...cur };
    if (b.bookable_branches !== undefined) {
      if (!Array.isArray(b.bookable_branches) || b.bookable_branches.some(c => !codes.includes(c))) {
        return res.status(400).json({ success: false, message: `bookable_branches: any of ${codes.join(', ')}` });
      }
      next.bookable_branches = [...new Set(b.bookable_branches)];
    }
    if (b.pickup_enabled !== undefined) next.pickup_enabled = !!b.pickup_enabled;
    if (b.lead_min !== undefined) {
      const n = parseInt(b.lead_min, 10);
      if (!(n >= 0 && n <= 1440)) return res.status(400).json({ success: false, message: 'lead_min: 0 to 1440 minutes' });
      next.lead_min = n;
    }
    if (b.window_days !== undefined) {
      const n = parseInt(b.window_days, 10);
      if (!(n >= 1 && n <= 120)) return res.status(400).json({ success: false, message: 'window_days: 1 to 120 days' });
      next.window_days = n;
    }
    await saveWebsiteBookingSettings(req.workshopId, next);
    await logAudit(req.workshopId, req.user?.id, 'UPDATE', 'settings', null, cur, next);
    res.json({ success: true, settings: next, branches: branchList(next) });
  } catch (err) {
    console.error('PUT /appointments/website-settings error:', err);
    res.status(500).json({ success: false, message: 'Failed to save the website booking settings' });
  }
});

// ══════════════════════════════════════════════════════════════
// GET /api/appointments/stats — the booking funnel
// KPI matrix rows 1-3: bookings received, confirmed, show-up rate.
// Registered ahead of GET /:id, which would otherwise swallow "stats" as an id.
// ══════════════════════════════════════════════════════════════
router.get('/stats', async (req, res) => {
  try {
    const { from, to } = req.query;
    const where = ['a.workshop_id = ?'];
    const params = [req.workshopId];
    if (from) { where.push('a.appointment_date >= ?'); params.push(from); }
    if (to)   { where.push('a.appointment_date <= ?'); params.push(to); }
    const clause = where.join(' AND ');

    // "Confirmed" means the booking moved past pending, whichever way it then
    // resolved — a no-show was still a confirmed booking that did not arrive.
    // Show-up rate is arrived/completed against that confirmed base, not
    // against everything received, so a lot of stale pending requests cannot
    // make the show-up rate look artificially bad.
    const [totals] = await query(
      `SELECT
         COUNT(*) AS received,
         SUM(a.status <> 'pending' AND a.status <> 'cancelled') AS confirmed,
         SUM(a.status IN ('arrived','in_progress','completed')) AS arrived_or_completed,
         SUM(a.status = 'no_show')  AS no_show,
         SUM(a.status = 'cancelled') AS cancelled
       FROM appointments a WHERE ${clause}`,
      params
    );
    const received = Number(totals.received) || 0;
    const confirmed = Number(totals.confirmed) || 0;
    const arrived = Number(totals.arrived_or_completed) || 0;

    const byChannel = await query(
      `SELECT a.source AS channel, COUNT(*) AS received,
              SUM(a.status <> 'pending' AND a.status <> 'cancelled') AS confirmed,
              SUM(a.status IN ('arrived','in_progress','completed')) AS arrived_or_completed
         FROM appointments a WHERE ${clause}
        GROUP BY a.source ORDER BY received DESC`,
      params
    );

    // Fleet bookings tracked separately per the KPI note - a no-show driver
    // is a different problem from a retail customer no-show. LEFT JOIN so a
    // walk-in with no linked customer record still shows up, under Unlinked.
    const byCustomerType = await query(
      `SELECT COALESCE(c.type, 'unlinked') AS customer_type, COUNT(*) AS received,
              SUM(a.status <> 'pending' AND a.status <> 'cancelled') AS confirmed,
              SUM(a.status IN ('arrived','in_progress','completed')) AS arrived_or_completed
         FROM appointments a LEFT JOIN customers c ON c.id = a.customer_id
        WHERE ${clause}
        GROUP BY customer_type ORDER BY received DESC`,
      params
    );

    const pct = (num, den) => (den ? Math.round((num / den) * 100) : null);

    return res.json({
      success: true,
      data: {
        from: from || null, to: to || null,
        totals: {
          received, confirmed, arrived_or_completed: arrived,
          no_show: Number(totals.no_show) || 0,
          cancelled: Number(totals.cancelled) || 0,
          conversion_rate_pct: pct(confirmed, received),
          show_up_rate_pct: pct(arrived, confirmed),
        },
        by_channel: byChannel.map(r => ({
          channel: r.channel,
          received: Number(r.received),
          confirmed: Number(r.confirmed),
          arrived_or_completed: Number(r.arrived_or_completed),
          conversion_rate_pct: pct(Number(r.confirmed), Number(r.received)),
          show_up_rate_pct: pct(Number(r.arrived_or_completed), Number(r.confirmed)),
        })),
        by_customer_type: byCustomerType.map(r => ({
          customer_type: r.customer_type,
          received: Number(r.received),
          confirmed: Number(r.confirmed),
          arrived_or_completed: Number(r.arrived_or_completed),
          conversion_rate_pct: pct(Number(r.confirmed), Number(r.received)),
          show_up_rate_pct: pct(Number(r.arrived_or_completed), Number(r.confirmed)),
        })),
      },
    });
  } catch (err) {
    console.error('[Appointments] stats error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch appointment stats' });
  }
});

// ══════════════════════════════════════════════════════════════
// GET /api/appointments — list appointments
// Supports: date, from, to, status, advisor_id, customer_id, enquiry_id,
//           estimate_id, search
// Each row carries enquiry_number / estimate_number / work_order_number
// and the vehicle's plate, make and model.
// ══════════════════════════════════════════════════════════════
router.get('/', async (req, res) => {
  try {
    const { date, from, to, status, advisor_id, customer_id, enquiry_id, estimate_id, search, page = 1, limit = 50 } = req.query;
    const lim = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);
    const pg = Math.max(parseInt(page, 10) || 1, 1);
    const offset = (pg - 1) * lim;

    let sql = `${SELECT_APPT} WHERE a.workshop_id = ?`;
    const params = [req.workshopId];

    if (date)     { sql += ' AND a.appointment_date = ?'; params.push(date); }
    if (from)     { sql += ' AND a.appointment_date >= ?'; params.push(from); }
    if (to)       { sql += ' AND a.appointment_date <= ?'; params.push(to); }
    if (status)   { sql += ' AND a.status = ?'; params.push(status); }
    if (advisor_id) { sql += ' AND a.booked_by_user_id = ?'; params.push(advisor_id); }
    if (customer_id) { sql += ' AND a.customer_id = ?'; params.push(customer_id); }
    if (enquiry_id)  { sql += ' AND a.enquiry_id = ?'; params.push(enquiry_id); }
    if (estimate_id) { sql += ' AND a.estimate_id = ?'; params.push(estimate_id); }
    if (search) {
      sql += ' AND (a.customer_name LIKE ? OR a.customer_phone LIKE ? OR c.full_name LIKE ? OR v.plate_number LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }

    sql += ' ORDER BY a.appointment_date ASC, a.appointment_time ASC, a.id ASC LIMIT ? OFFSET ?';
    params.push(lim, offset);

    const rows = await query(sql, params);
    res.json({ success: true, appointments: rows.map(withWebsiteServices), page: pg, limit: lim });
  } catch (err) {
    console.error('GET /appointments error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch appointments' });
  }
});

// ══════════════════════════════════════════════════════════════
// GET /api/appointments/website — the Website bookings page (Customers menu)
// The bookings pioneeruae.com sent (source = 'website'), one tab at a time,
// with the counts for the page's summary tiles. Dates are UAE dates.
// Query: tab = to_confirm | upcoming | in_workshop | past | cancelled | all,
//        search (name, phone, plate, BK number or the website's reference)
// ══════════════════════════════════════════════════════════════
/**
 * Checked in while still waiting to confirm (9 Dec 2026: "once I click
 * checked in it should by default be confirmed"): the car is here, so the
 * booking was confirmed. The website hears appointment.confirmed before
 * appointment.checked_in, and the "Confirm" call-back is done. The customer
 * gets no "booking confirmed" message — they are at the counter.
 */
function confirmedByCheckIn(workshopId, appt, userId) {
  const fail = e => console.error('[appointments] confirm on check-in:', e?.message);
  Promise.resolve().then(() => emitAppointmentEvent(workshopId, appt.id, 'appointment.confirmed')).catch(fail);
  if (appt.enquiry_id) {
    Promise.resolve().then(() => closeTasks({ workshopId, relatedType: 'enquiry', relatedId: appt.enquiry_id, taskType: 'call_back',
      outcome: 'Booking confirmed (checked in)', userId: userId || null })).catch(fail);
  }
}

const WEBSITE_TABS = {
  to_confirm:  { where: "a.status = 'pending' AND a.appointment_date >= ?", today: true, order: 'ASC' },
  upcoming:    { where: "a.status = 'confirmed' AND a.appointment_date >= ?", today: true, order: 'ASC' },
  in_workshop: { where: "a.status IN ('arrived','in_progress')", order: 'ASC' },
  past:        { where: "(a.status = 'completed' OR (a.status IN ('pending','confirmed') AND a.appointment_date < ?))", today: true, order: 'DESC' },
  cancelled:   { where: "a.status IN ('cancelled','no_show')", order: 'DESC' },
  all:         { where: '1=1', order: 'DESC' },
};

router.get('/website', async (req, res) => {
  try {
    const today = uaeNow().date;
    const in7 = new Date(`${today}T00:00:00Z`); in7.setUTCDate(in7.getUTCDate() + 6);
    const week = in7.toISOString().slice(0, 10);
    const monthStart = `${today.slice(0, 7)}-01`;

    const [counts] = await query(
      `SELECT
         SUM(status = 'pending' AND appointment_date >= ?)                                  AS to_confirm,
         SUM(status = 'confirmed' AND appointment_date >= ?)                                AS upcoming,
         SUM(status IN ('arrived','in_progress'))                                           AS in_workshop,
         SUM(status = 'completed' OR (status IN ('pending','confirmed') AND appointment_date < ?)) AS past,
         SUM(status IN ('cancelled','no_show'))                                             AS cancelled,
         COUNT(*)                                                                           AS all_bookings,
         SUM(appointment_date = ? AND status NOT IN ('cancelled','no_show'))               AS today,
         SUM(appointment_date BETWEEN ? AND ? AND status NOT IN ('cancelled','no_show'))   AS next_7_days,
         SUM(DATE(CONVERT_TZ(created_at, @@session.time_zone, '+04:00')) >= ?)             AS received_this_month,
         SUM(service_mode = 'pickup' AND appointment_date >= ? AND status IN ('pending','confirmed')) AS pickups_ahead
       FROM appointments WHERE workshop_id = ? AND source = 'website'`,
      [today, today, today, today, today, week, monthStart, today, req.workshopId]
    );

    const tabKey = WEBSITE_TABS[req.query.tab] ? req.query.tab : 'to_confirm';
    const tab = WEBSITE_TABS[tabKey];
    let sql = `${SELECT_APPT} WHERE a.workshop_id = ? AND a.source = 'website' AND ${tab.where}`;
    const params = [req.workshopId];
    if (tab.today) params.push(today);

    const search = String(req.query.search || '').trim().slice(0, 80);
    if (search) {
      // BK-20261208-12 is the booking number the website shows: its last part is the id.
      const bk = /^BK-?\d{8}-(\d+)$/i.exec(search.replace(/\s/g, ''));
      if (bk) { sql += ' AND a.id = ?'; params.push(Number(bk[1])); }
      else {
        const like = `%${search}%`;
        sql += ` AND (a.customer_name LIKE ? OR a.customer_phone LIKE ? OR c.full_name LIKE ? OR v.plate_number LIKE ?
                      OR a.external_reference LIKE ? OR wo.work_order_number LIKE ?)`;
        params.push(like, like, like, like, like, like);
      }
    }
    sql += ` ORDER BY a.appointment_date ${tab.order}, a.appointment_time ${tab.order}, a.id ${tab.order} LIMIT 300`;

    const rows = await query(sql, params);
    const num = v => Number(v) || 0;
    // Has this car (or customer) been here before? (9 Dec 2026)
    const seen = await carHistoryCounts(req.workshopId, rows.map(r => r.id));
    res.json({
      success: true,
      today,
      tab: tabKey,
      counts: Object.fromEntries(Object.entries(counts || {}).map(([k, v]) => [k === 'all_bookings' ? 'all' : k, num(v)])),
      bookings: rows.map(r => ({ ...withWebsiteServices(r), booking_number: bookingNumber(r), history: seen[r.id] || null })),
    });
  } catch (err) {
    console.error('GET /appointments/website error:', err);
    res.status(500).json({ success: false, message: 'Failed to load website bookings' });
  }
});

// ── Car history for a booking (9 Dec 2026: "in website-booking we can
// check the history of the car if it's registered before") ──
// The car is matched by the booking's vehicle, or by its plate (the website
// sends it on the enquiry) against every vehicle on file, spaces and dashes
// ignored. A visit is a work order whose car was received (a booking that
// never arrived is not a visit), not cancelled, other than this booking's.
const NORM_PLATE = col => `REPLACE(REPLACE(REPLACE(UPPER(${col}), ' ', ''), '-', ''), '/', '')`;
const CAR_MATCH = `(v2.id = a.vehicle_id OR (COALESCE(enq.vehicle_plate, '') <> '' AND ${NORM_PLATE('v2.plate_number')} = ${NORM_PLATE('enq.vehicle_plate')}))`;
const VISIT = `w2.workshop_id = a.workshop_id AND w2.vehicle_received_at IS NOT NULL AND w2.status <> 'cancelled'
               AND (a.work_order_id IS NULL OR w2.id <> a.work_order_id)`;

async function carHistoryCounts(workshopId, ids) {
  if (!ids.length) return {};
  const rows = await query(
    `SELECT a.id,
            (SELECT COUNT(*) FROM vehicles v2
              WHERE v2.workshop_id = a.workshop_id AND ${CAR_MATCH} AND v2.created_at < a.created_at - INTERVAL 1 MINUTE) AS car_known,
            (SELECT COUNT(*) FROM work_orders w2 JOIN vehicles v2 ON v2.id = w2.vehicle_id
              WHERE ${VISIT} AND ${CAR_MATCH}) AS car_visits,
            (SELECT COUNT(*) FROM work_orders w2
              WHERE ${VISIT} AND a.customer_id IS NOT NULL AND w2.customer_id = a.customer_id) AS customer_visits,
            (SELECT MAX(w2.vehicle_received_at) FROM work_orders w2 JOIN vehicles v2 ON v2.id = w2.vehicle_id
              WHERE ${VISIT} AND ${CAR_MATCH}) AS last_visit
       FROM appointments a
       LEFT JOIN enquiries enq ON enq.id = a.enquiry_id AND enq.workshop_id = a.workshop_id
      WHERE a.workshop_id = ? AND a.id IN (${ids.map(() => '?').join(',')})`,
    [workshopId, ...ids]
  );
  return Object.fromEntries(rows.map(r => [r.id, {
    car_known: Number(r.car_known) > 0,
    car_visits: Number(r.car_visits) || 0,
    customer_visits: Number(r.customer_visits) || 0,
    last_visit: r.last_visit || null,
  }]));
}

// GET /api/appointments/:id/history — the car's and the customer's past visits
router.get('/:id/history', async (req, res) => {
  try {
    const [a] = await query(
      `SELECT a.id, a.workshop_id, a.customer_id, a.vehicle_id, a.work_order_id, a.created_at,
              enq.vehicle_plate, enq.vehicle_make, enq.vehicle_model, enq.vehicle_year,
              c.full_name AS customer_name, c.created_at AS customer_since
         FROM appointments a
         LEFT JOIN enquiries enq ON enq.id = a.enquiry_id AND enq.workshop_id = a.workshop_id
         LEFT JOIN customers c ON c.id = a.customer_id
        WHERE a.id = ? AND a.workshop_id = ?`,
      [req.params.id, req.workshopId]
    );
    if (!a) return res.status(404).json({ success: false, message: 'Booking not found' });

    const vehicles = await query(
      `SELECT v2.id, v2.plate_number, v2.plate_emirate, v2.make, v2.model, v2.year, v2.mileage, v2.created_at,
              v2.customer_id, c.full_name AS owner_name,
              (v2.created_at < ? - INTERVAL 1 MINUTE) AS registered_before
         FROM vehicles v2
         JOIN appointments a ON a.id = ?
         LEFT JOIN enquiries enq ON enq.id = a.enquiry_id AND enq.workshop_id = a.workshop_id
         LEFT JOIN customers c ON c.id = v2.customer_id
        WHERE v2.workshop_id = ? AND ${CAR_MATCH}
        ORDER BY v2.created_at`,
      [a.created_at, a.id, req.workshopId]
    );
    const carIds = vehicles.map(v => v.id);

    const visits = await query(
      `SELECT w2.id, w2.work_order_number, w2.status, w2.vehicle_received_at, w2.completed_at, w2.odometer_in,
              LEFT(w2.description, 240) AS description, w2.vehicle_id, w2.customer_id,
              v.plate_number, v.make, v.model, v.year,
              (SELECT SUM(i.total_amount) FROM invoices i WHERE i.work_order_id = w2.id AND i.workshop_id = w2.workshop_id
                  AND i.status NOT IN ('cancelled','void','draft')) AS invoiced
         FROM work_orders w2
         JOIN appointments a ON a.id = ?
         LEFT JOIN vehicles v ON v.id = w2.vehicle_id
        WHERE ${VISIT}
          AND (${carIds.length ? `w2.vehicle_id IN (${carIds.map(() => '?').join(',')})` : '0'}
               OR (a.customer_id IS NOT NULL AND w2.customer_id = a.customer_id))
        ORDER BY w2.vehicle_received_at DESC
        LIMIT 50`,
      [a.id, ...carIds]
    );
    const [bk] = await query(
      `SELECT COUNT(*) AS n FROM appointments WHERE workshop_id = ? AND id <> ? AND customer_id = ? AND customer_id IS NOT NULL`,
      [req.workshopId, a.id, a.customer_id || 0]
    );

    res.json({
      success: true,
      data: {
        booking_car: { plate: a.vehicle_plate || null, make: a.vehicle_make || null, model: a.vehicle_model || null, year: a.vehicle_year || null },
        customer: a.customer_id ? { id: a.customer_id, name: a.customer_name, since: a.customer_since, other_bookings: Number(bk?.n) || 0 } : null,
        vehicles: vehicles.map(v => ({ ...v, registered_before: !!Number(v.registered_before) })),
        visits: visits.map(v => ({ ...v, same_car: carIds.includes(v.vehicle_id), invoiced: v.invoiced == null ? null : Number(v.invoiced) })),
      },
    });
  } catch (err) {
    console.error('GET /appointments/:id/history error:', err);
    res.status(500).json({ success: false, message: 'Failed to load the car history' });
  }
});

// ══════════════════════════════════════════════════════════════
// GET /api/appointments/:id
// ══════════════════════════════════════════════════════════════
router.get('/:id', async (req, res) => {
  try {
    const appt = await loadAppointment(req.params.id, req.workshopId);
    if (!appt) return res.status(404).json({ success: false, message: 'Appointment not found' });
    res.json({ success: true, appointment: appt });
  } catch (err) {
    console.error('GET /appointments/:id error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch appointment' });
  }
});

// ══════════════════════════════════════════════════════════════
// POST /api/appointments — book an appointment (req 61)
// Body: { customer_id?, customer_name?, customer_phone?, vehicle_id?,
//         enquiry_id?, estimate_id?,
//         service_bay_id?, appointment_date, appointment_time,
//         slot_duration_min, service_category, notes, source,
//         booked_by_user_id? }
// From a quote: customer/vehicle (and the enquiry behind it) are taken
// from the estimate, and if the quote already became a job card the
// booking is tied to it. From an enquiry: customer/vehicle/name/phone.
// Response: { success, appointmentId, appointment }
// ══════════════════════════════════════════════════════════════
router.post('/', canBook, async (req, res) => {
  try {
    const body = req.body || {};
    let { customer_id, vehicle_id, customer_name, customer_phone, enquiry_id, estimate_id } = body;
    const {
      service_bay_id, appointment_date, appointment_time,
      slot_duration_min = 60, service_category, notes,
      source = 'call_centre', booked_by_user_id,
    } = body;

    if (!appointment_date || !appointment_time) {
      return res.status(400).json({ success: false, message: 'appointment_date and appointment_time required' });
    }
    if (!DATE_RE.test(String(appointment_date)) || !TIME_RE.test(String(appointment_time))) {
      return res.status(400).json({ success: false, message: 'Use a date as YYYY-MM-DD and a time as HH:MM' });
    }
    const duration = parseInt(slot_duration_min, 10);
    if (!duration || duration < 15 || duration > 600) {
      return res.status(400).json({ success: false, message: 'slot_duration_min must be between 15 and 600' });
    }
    const time = normTime(appointment_time);
    customer_name = customer_name ? String(customer_name).trim() : '';
    customer_phone = customer_phone ? String(customer_phone).trim() : '';
    let work_order_id = null;

    const openWorkOrder = async id => {
      if (!id) return null;
      const [wo] = await query('SELECT id, status FROM work_orders WHERE id = ? AND workshop_id = ?', [id, req.workshopId]);
      return wo && !CLOSED_WO.includes(wo.status) ? wo.id : null;
    };

    // ── From a quote ──
    if (estimate_id) {
      const [est] = await query('SELECT * FROM service_estimates WHERE id = ? AND workshop_id = ?', [estimate_id, req.workshopId]);
      if (!est) return res.status(404).json({ success: false, message: 'Quote not found' });
      customer_id = customer_id || est.customer_id || null;
      vehicle_id = vehicle_id || est.vehicle_id || null;
      customer_name = customer_name || est.customer_name || '';
      work_order_id = await openWorkOrder(est.work_order_id);
      // The enquiry the quote was raised from, so check-in can close it.
      if (!enquiry_id && est.enquiry_id) {
        const [enq] = await query('SELECT id FROM enquiries WHERE id = ? AND workshop_id = ?', [est.enquiry_id, req.workshopId]);
        if (enq) enquiry_id = enq.id;
      }
    }

    // ── From an enquiry ──
    if (enquiry_id) {
      const [enq] = await query('SELECT * FROM enquiries WHERE id = ? AND workshop_id = ?', [enquiry_id, req.workshopId]);
      if (!enq) return res.status(404).json({ success: false, message: 'Enquiry not found' });
      // The booking needs a real customer and car (the reminder and the
      // after-visit follow-up hang off them): the ones on file with the same
      // phone / plate, else new records from the enquiry — as Quote does.
      customer_id = customer_id || await customerForEnquiry(enq);
      if (!vehicle_id) {
        const info = {};
        vehicle_id = await vehicleForEnquiry(enq, customer_id, { info });
        if (info.conflict) await notePlateConflict({ enq: { ...enq, customer_id }, conflict: info.conflict, userId: req.user?.id });
      }
      customer_name = customer_name || enq.contact_name || '';
      customer_phone = customer_phone || enq.contact_phone || '';
      // The enquiry's work order, opened when it was submitted.
      if (!work_order_id) work_order_id = await openWorkOrder(enq.converted_work_order_id) || await openWorkOrder(enq.work_order_id);
    }

    if (customer_id) {
      const [cust] = await query('SELECT id, full_name, phone FROM customers WHERE id = ? AND workshop_id = ?', [customer_id, req.workshopId]);
      if (!cust) return res.status(400).json({ success: false, message: 'Customer not found' });
      customer_name = customer_name || cust.full_name || '';
      customer_phone = customer_phone || (cust.phone && cust.phone !== '-' ? cust.phone : '');
    }
    if (vehicle_id) {
      const [veh] = await query('SELECT id FROM vehicles WHERE id = ? AND workshop_id = ?', [vehicle_id, req.workshopId]);
      if (!veh) return res.status(400).json({ success: false, message: 'Vehicle not found' });
    }
    if (!customer_id && (!customer_name || !customer_phone)) {
      return res.status(400).json({ success: false, message: 'Choose a customer, or give a name and phone number' });
    }

    let bookedBy = req.user?.id || null;
    if (booked_by_user_id && Number(booked_by_user_id) !== Number(bookedBy)) {
      const [adv] = await query('SELECT id FROM users WHERE id = ? AND workshop_id = ?', [booked_by_user_id, req.workshopId]);
      if (!adv) return res.status(400).json({ success: false, message: 'Advisor not found' });
      bookedBy = adv.id;
    }

    // One live booking per quote / enquiry — move the existing one instead.
    if (estimate_id || enquiry_id) {
      const cond = []; const p = [req.workshopId];
      if (estimate_id) { cond.push('estimate_id = ?'); p.push(estimate_id); }
      if (enquiry_id) { cond.push('enquiry_id = ?'); p.push(enquiry_id); }
      const [dup] = await query(
        `SELECT id, appointment_date, appointment_time FROM appointments
          WHERE workshop_id = ? AND status IN ('pending','confirmed') AND (${cond.join(' OR ')}) LIMIT 1`, p);
      if (dup) {
        return res.status(409).json({
          success: false, code: 'ALREADY_BOOKED', appointment_id: dup.id,
          message: `Already booked for ${dup.appointment_date} at ${String(dup.appointment_time).slice(0, 5)} — reschedule or cancel that booking first.`,
        });
      }
    }

    // Capacity check — prevent overbooking (req 61): the bay, then the labour,
    // then the insert, under the day's booking lock (lib/appointment-capacity.js)
    // so a website booking cannot take the same last place in between.
    const saved = await withBookingLock(req.workshopId, appointment_date, async () => {
    const problem = await capacityProblem({
      workshopId: req.workshopId, bayId: service_bay_id || null, date: appointment_date, time, duration,
    });
    if (problem) return { send: [problem.status, { success: false, message: problem.message }] };
    const labour = await labourCheck(req, { bayId: service_bay_id || null, date: appointment_date, time, duration });
    if (labour.problem) return { send: [labour.problem.status, labour.problem.body] };

    const result = await execute(
      `INSERT INTO appointments
         (workshop_id, customer_id, vehicle_id, customer_name, customer_phone,
          service_bay_id, appointment_date, appointment_time, slot_duration_min,
          service_category, notes, source, booked_by_user_id, status,
          enquiry_id, estimate_id, work_order_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?)`,
      [req.workshopId, customer_id || null, vehicle_id || null,
       customer_name || null, customer_phone || null, service_bay_id || null,
       appointment_date, time, duration,
       service_category ? String(service_category).slice(0, 100) : null, notes || null,
       SOURCES.includes(source) ? source : 'call_centre',
       bookedBy, enquiry_id || null, estimate_id || null, work_order_id]
    );
    return { result, labour };
    });
    if (saved.send) return res.status(saved.send[0]).json(saved.send[1]);
    const { result, labour } = saved;

    await logAudit(req.workshopId, req.user?.id, 'CREATE', 'appointments', result.insertId, null,
      { appointment_date, appointment_time: time, service_bay_id, enquiry_id: enquiry_id || null, estimate_id: estimate_id || null,
        ...(labour.override ? { over_capacity_override: true } : {}) });

    const appointment = await loadAppointment(result.insertId, req.workshopId);
    res.status(201).json({ success: true, appointmentId: result.insertId, appointment, message: 'Booking saved',
      capacity_warning: labour.warning || null, capacity: labour.day || null });
  } catch (err) {
    console.error('POST /appointments error:', err);
    res.status(500).json({ success: false, message: 'Failed to create appointment' });
  }
});

// ══════════════════════════════════════════════════════════════
// POST /api/appointments/:id/check-in — the car has arrived
// Body: { odometer_in, complaint? }
// Turns the booking into the visit: the work order (job card) and its
// main job card, opened the same way as every other intake — the job card
// at once for an internal customer, after the physical inspection for an
// external one. A booking already tied to an open work order (the
// enquiry's, an approved quote) arrives on that one. Safe to repeat: a
// second check-in returns the same work order.
//
// The odometer reading is optional (recorded when given). The job
// card carries the reported issue — the booking's notes ("what the customer
// reported"), else the enquiry's description, else the booked service —
// and the channel the request came through (the enquiry's WhatsApp /
// website / social media, an online booking as the website).
// Response: { success, work_order_id, work_order_number, job_card_number,
//             physical_inspection_required, created, message }
// ══════════════════════════════════════════════════════════════
router.post('/:id/check-in', canBook, async (req, res) => {
  const raw = req.body?.odometer_in;
  const blank = raw === undefined || raw === null || String(raw).trim() === '';
  // Digits only (Arabic-Indic digits accepted); '12.5', '1e5' or '-500' are
  // refused rather than silently rewritten into a different reading.
  const typed = blank ? '' : String(raw).trim()
    .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0))
    .replace(/[,\s]/g, '');
  // work_orders.odometer_in and vehicles.mileage are INT
  if (!blank && !/^\d{1,7}$/.test(typed)) {
    return res.status(400).json({ success: false, message: 'Mileage looks wrong — enter the reading in km, digits only.' });
  }
  const odometer = blank ? null : Number(typed);
  const typedComplaint = req.body?.complaint ? String(req.body.complaint).trim().slice(0, 5000) : '';

  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();

    // Locked so two people checking the same car in cannot open two job cards.
    const [[appt]] = await conn.query(
      'SELECT * FROM appointments WHERE id = ? AND workshop_id = ? FOR UPDATE',
      [req.params.id, req.workshopId]
    );
    if (!appt) {
      await conn.rollback();
      return res.status(404).json({ success: false, message: 'Appointment not found' });
    }
    if (['cancelled', 'completed'].includes(appt.status)) {
      await conn.rollback();
      return res.status(409).json({ success: false, message: `This booking is ${appt.status} and cannot be checked in.` });
    }

    const lockWo = async id => {
      if (!id) return null;
      const [[wo]] = await conn.query(
        `SELECT id, work_order_number, status, customer_id, vehicle_id, description, enquiry_id,
                service_category, scheduled_at, service_bay_id
           FROM work_orders WHERE id = ? AND workshop_id = ? FOR UPDATE`,
        [id, req.workshopId]
      );
      return wo || null;
    };

    let wo = null;
    if (appt.work_order_id) {
      wo = await lockWo(appt.work_order_id);
      // Already checked in: hand back the same visit, whatever became of it.
      // Otherwise a job card that closed before the car came in is not this visit.
      if (wo && CLOSED_WO.includes(wo.status) && !['arrived', 'in_progress'].includes(appt.status)) wo = null;
    }

    let est = null;
    if (appt.estimate_id) {
      [[est]] = await conn.query(
        'SELECT id, estimate_number, status, work_order_id, intake_work_order_id FROM service_estimates WHERE id = ? AND workshop_id = ? FOR UPDATE',
        [appt.estimate_id, req.workshopId]
      );
      // The quote may have been approved (and become a job card) after it was booked.
      if (!wo && est?.work_order_id) {
        const w = await lockWo(est.work_order_id);
        if (w && !CLOSED_WO.includes(w.status)) wo = w;
      }
    }

    let enq = null;
    if (appt.enquiry_id) {
      [[enq]] = await conn.query(
        'SELECT * FROM enquiries WHERE id = ? AND workshop_id = ? FOR UPDATE',
        [appt.enquiry_id, req.workshopId]
      );
      // The enquiry's own work order, opened when it was submitted.
      for (const id of [enq?.converted_work_order_id, enq?.work_order_id]) {
        if (wo || !id) continue;
        const w = await lockWo(id);
        if (w && !CLOSED_WO.includes(w.status)) wo = w;
      }
    }

    let workOrderId, workOrderNumber, created = false;
    let vehicleId = wo?.vehicle_id || appt.vehicle_id || null;
    let plateConflict = null;

    if (wo) {
      // (a) The visit already exists — record the reading on it.
      workOrderId = wo.id;
      workOrderNumber = wo.work_order_number;
      if (!CLOSED_WO.includes(wo.status) && odometer != null) {
        await conn.query('UPDATE work_orders SET odometer_in = ? WHERE id = ? AND workshop_id = ?', [odometer, wo.id, req.workshopId]);
      }
      // A work order opened with the enquiry may still lack the car and the
      // reported issue: the booking and the check-in fill them in.
      if (!CLOSED_WO.includes(wo.status)) {
        const issue = typedComplaint || String(appt.notes || '').trim();
        if (!String(wo.description || '').trim() && issue) {
          await conn.query('UPDATE work_orders SET description = ? WHERE id = ?', [issue.slice(0, 5000), wo.id]);
        }
        if (!wo.vehicle_id && appt.vehicle_id) {
          const [[own]] = await conn.query('SELECT id FROM vehicles WHERE id = ? AND workshop_id = ? AND customer_id <=> ?', [appt.vehicle_id, req.workshopId, wo.customer_id]);
          if (own) { await conn.query('UPDATE work_orders SET vehicle_id = ? WHERE id = ?', [own.id, wo.id]); vehicleId = own.id; }
        }
        // …and the booked service, slot and bay, as a work order opened at
        // check-in gets them: the service due reminder after the visit reads
        // the category. Only over the defaults of a job not started yet.
        if (['pending', 'confirmed', 'estimate_approved'].includes(wo.status)) {
          const booked = appt.service_category ? woCategory(appt.service_category) : null;
          const category = booked && booked !== wo.service_category && [null, 'general_maintenance'].includes(wo.service_category) ? booked : null;
          await conn.query(
            `UPDATE work_orders SET service_category = COALESCE(?, service_category), scheduled_at = COALESCE(scheduled_at, ?),
                    service_bay_id = COALESCE(service_bay_id, ?) WHERE id = ?`,
            [category, `${appt.appointment_date} ${normTime(appt.appointment_time)}`, appt.service_bay_id || null, wo.id]);
        }
      }
    } else {
      // (b) Open the work order, as routes/enquiries.js convert does.
      // Step 1 needs a customer record: the booking's, else the enquiry's
      // (found or created as Convert does), else one found or created from
      // the name and phone the booking was made with.
      let customerId = appt.customer_id || null;
      if (!customerId && enq) customerId = await customerForEnquiry(enq, { conn });
      if (!customerId && appt.customer_name && appt.customer_phone) {
        customerId = await customerForContact({ workshopId: req.workshopId, name: appt.customer_name, phone: appt.customer_phone,
          note: `From booking #${appt.id}` }, { conn });
      }
      if (!customerId) {
        await conn.rollback();
        return res.status(400).json({ success: false, code: 'CUSTOMER_REQUIRED', message: 'This booking has no customer. Add the customer to the booking before checking the car in.' });
      }
      const [[cust]] = await conn.query(
        'SELECT full_name, phone, email, customer_class, customer_subcategory, is_active FROM customers WHERE id = ? AND workshop_id = ?',
        [customerId, req.workshopId]);
      if (!cust) {
        await conn.rollback();
        return res.status(400).json({ success: false, message: 'Customer not found' });
      }
      if (!cust.is_active) {
        await conn.rollback();
        return res.status(400).json({ success: false, code: 'CUSTOMER_INACTIVE', message: `${cust.full_name} is deactivated. Reactivate the customer before checking the car in.` });
      }
      if (customerId !== appt.customer_id) {
        await conn.query('UPDATE appointments SET customer_id = ? WHERE id = ?', [customerId, appt.id]);
      }
      // The car must be this customer's; a booking from an enquiry finds it
      // (or adds it) the way Convert does.
      if (vehicleId) {
        const [[own]] = await conn.query('SELECT id FROM vehicles WHERE id = ? AND workshop_id = ? AND customer_id = ?', [vehicleId, req.workshopId, customerId]);
        if (!own) vehicleId = null;
      }
      if (!vehicleId && enq) {
        const info = {};
        vehicleId = await vehicleForEnquiry({ ...enq, customer_id: customerId }, customerId, { conn, info });
        plateConflict = info.conflict || null;
      }
      if (vehicleId && vehicleId !== appt.vehicle_id) {
        await conn.query('UPDATE appointments SET vehicle_id = ? WHERE id = ?', [vehicleId, appt.id]);
      }

      const name = cust.full_name || appt.customer_name || null;
      const realPhone = p => (/\d{5,}/.test(String(p || '').replace(/\D/g, '')) ? p : null);
      const phone = realPhone(cust.phone) || appt.customer_phone || enq?.contact_phone || null;
      const category = woCategory(appt.service_category);
      const what = appt.service_category
        ? (CATEGORY_LABEL[String(appt.service_category).toLowerCase()] || appt.service_category)
        : null;
      // Step 2, the reported issue. Not padded with the booked category, and
      // never a 'Booked visit' placeholder standing in for what is wrong.
      const description = typedComplaint || String(appt.notes || '').trim() || String(enq?.description || '').trim() || what || '';
      if (!description) {
        await conn.rollback();
        return res.status(400).json({ success: false, code: 'COMPLAINT_REQUIRED', message: 'Record what the customer reported (the complaint) before opening the job card.' });
      }
      // Step 2, "Received via": the enquiry's channel; an online booking came
      // through the website; a phone or walk-in booking was keyed by the advisor.
      const channel = enq ? intakeChannelFor(enq.contact_method)
        : (['app', 'self_service'].includes(appt.source) ? 'website' : 'advisor');
      const payer = enq?.payer_type && enq.payer_type !== 'self_pay'
        ? enq.payer_type : payerTypeForClass(cust.customer_class, cust.customer_subcategory);
      const hhmm = String(appt.appointment_time).slice(0, 5);

      for (let attempt = 0; attempt < 6 && !workOrderId; attempt++) {
        const d = new Date();
        const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
        const number = `WO-${stamp}-${Math.floor(Math.random() * 9000) + 1000}`;
        try {
          const [ins] = await conn.query(
            `INSERT INTO work_orders
               (workshop_id, work_order_number, customer_id, vehicle_id, service_bay_id,
                customer_name, customer_phone, customer_email, description, service_category,
                service_tier, payer_type, enquiry_id, scheduled_at, odometer_in, intake_channel,
                status, service_status_token, notes, parts_preference)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'pending', ?, ?, ?)`,
            [req.workshopId, number, customerId, vehicleId || null, appt.service_bay_id || null,
             name, phone, cust.email || enq?.contact_email || null, description.slice(0, 5000), category,
             enq?.service_tier || null, payer, enq?.id || null,
             `${appt.appointment_date} ${normTime(appt.appointment_time)}`, odometer, channel, serviceStatusToken(),
             `Booked visit #${appt.id} (${appt.appointment_date} ${hhmm})` +
               (plateConflict ? ` | Plate ${plateConflict.plate} is on file for ${plateConflict.owner_name || 'another customer'} — not attached; confirm the owner.` : ''),
             // The parts the customer accepts, as asked at the enquiry (2 Nov 2026).
             enq?.parts_preference || null]
          );
          workOrderId = ins.insertId;
          workOrderNumber = number;
        } catch (e) {
          if (e.code !== 'ER_DUP_ENTRY' || !/work_order_number/.test(e.message)) throw e; // a number collision: draw another
        }
      }
      if (!workOrderId) throw new Error('Could not allocate a work order number');
      created = true;
      appt.customer_id = customerId;

      await conn.query(
        'INSERT INTO work_order_status_logs (work_order_id, status, changed_by, note) VALUES (?, ?, ?, ?)',
        [workOrderId, 'pending', req.user?.id || null, `Checked in from booking #${appt.id}`]
      );
      await snapshotIntakeClass(workOrderId, { conn });

      // A quote not yet approved: this visit becomes its intake, so approving
      // it later puts the work on this job card instead of opening a second.
      if (est && !est.work_order_id && !est.intake_work_order_id && !['rejected', 'expired', 'converted'].includes(est.status)) {
        await conn.query(
          'UPDATE service_estimates SET intake_work_order_id = ? WHERE id = ? AND intake_work_order_id IS NULL AND work_order_id IS NULL',
          [workOrderId, est.id]
        );
      }
    }

    // Same monotonic guard as the counter: never wind a vehicle's mileage back.
    if (vehicleId && odometer != null) {
      await conn.query(
        'UPDATE vehicles SET mileage = ? WHERE id = ? AND workshop_id = ? AND (mileage IS NULL OR mileage < ?)',
        [odometer, vehicleId, req.workshopId, odometer]
      );
    }

    // The lead is won: the enquiry converts to this visit (once).
    if (enq) {
      await conn.query(
        `UPDATE enquiries
            SET status = 'converted', converted_work_order_id = ?, converted_at = NOW(),
                work_order_id = COALESCE(work_order_id, ?), customer_id = COALESCE(customer_id, ?)
          WHERE id = ? AND workshop_id = ? AND converted_work_order_id IS NULL`,
        [workOrderId, workOrderId, appt.customer_id || null, enq.id, req.workshopId]
      );
      await conn.query('UPDATE work_orders SET enquiry_id = ? WHERE id = ? AND enquiry_id IS NULL', [enq.id, workOrderId]);
    }

    await conn.query(
      `UPDATE appointments
          SET work_order_id = ?,
              status = CASE WHEN status IN ('in_progress','completed') THEN status ELSE 'arrived' END
        WHERE id = ? AND workshop_id = ?`,
      [workOrderId, appt.id, req.workshopId]
    );

    await conn.commit();

    // After the commit (as fleet-intake and estimates do): the main job card
    // reads the work order through the pool, and a failure here must not
    // undo a visit the workshop can already see.
    // An external customer's job card waits for the physical inspection.
    let jobCard = null; let inspectionFirst = false;
    try {
      // Checked in: the vehicle is here (client feedback, 27 Nov 2026, point 4),
      // and the job has its Service Advisor (point 3).
      await execute('UPDATE work_orders SET vehicle_received_at = NOW(), vehicle_received_by = ? WHERE id = ? AND vehicle_received_at IS NULL',
        [req.user?.id || null, workOrderId]);
      await assignDefaultAdvisor({ workOrderId, workshopId: req.workshopId, userId: req.user?.id || null });
      const r = await openJobCardIfReady({ workOrderId, workshopId: req.workshopId, userId: req.user?.id || null });
      jobCard = r.jobCard;
      inspectionFirst = r.reason === 'PHYSICAL_INSPECTION_REQUIRED';
      if (!r.opened) fulfilReminders({ workshopId: req.workshopId, workOrderId });
    } catch (e) {
      console.error('[Appointments] main job card:', e.message);
    }
    if (plateConflict && enq) {
      await notePlateConflict({ enq: { ...enq, customer_id: appt.customer_id }, conflict: plateConflict, userId: req.user?.id });
    }
    logAudit(req.workshopId, req.user?.id, 'CHECK_IN', 'appointments', appt.id,
      { status: appt.status, work_order_id: appt.work_order_id || null },
      { status: 'arrived', work_order_id: workOrderId, created, odometer_in: odometer })
      .catch(() => {});

    if (appt.status === 'pending') confirmedByCheckIn(req.workshopId, appt, req.user?.id);
    if (appt.status !== 'arrived') emitAppointmentEvent(req.workshopId, appt.id, 'appointment.checked_in');

    return res.status(created ? 201 : 200).json({
      success: true,
      work_order_id: workOrderId,
      work_order_number: workOrderNumber,
      job_card_number: jobCard?.job_card_number || null,
      physical_inspection_required: inspectionFirst,
      created,
      message: `${created ? `Checked in — job card ${workOrderNumber} opened` : `Checked in to job card ${workOrderNumber}`}`
        + (inspectionFirst ? '. Next: the physical inspection with the customer.' : ''),
    });
  } catch (err) {
    if (conn) { try { await conn.rollback(); } catch { /* connection gone */ } }
    console.error('POST /appointments/:id/check-in error:', err);
    return res.status(500).json({ success: false, message: 'Failed to check in' });
  } finally {
    if (conn) conn.release();
  }
});

// ══════════════════════════════════════════════════════════════
// PUT /api/appointments/:id — reschedule appointment
// ══════════════════════════════════════════════════════════════
router.put('/:id', canBook, async (req, res) => {
  try {
    const { appointment_date, appointment_time, service_bay_id, slot_duration_min, notes, service_category } = req.body;

    const [appt] = await query('SELECT * FROM appointments WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    if (!appt) return res.status(404).json({ success: false, message: 'Appointment not found' });
    if (['cancelled', 'completed', 'arrived', 'in_progress'].includes(appt.status)) {
      return res.status(400).json({ success: false, message: `Cannot reschedule a ${appt.status} appointment` });
    }
    if (appointment_date && !DATE_RE.test(String(appointment_date))) {
      return res.status(400).json({ success: false, message: 'Use a date as YYYY-MM-DD' });
    }
    if (appointment_time && !TIME_RE.test(String(appointment_time))) {
      return res.status(400).json({ success: false, message: 'Use a time as HH:MM' });
    }

    // Moving it must not overbook the new slot either.
    const date = appointment_date || appt.appointment_date;
    const time = appointment_time ? normTime(appointment_time) : normTime(appt.appointment_time);
    const duration = parseInt(slot_duration_min, 10) || appt.slot_duration_min || 60;
    const bayId = service_bay_id || appt.service_bay_id || null;
    const moving = !!(appointment_date || appointment_time || service_bay_id || slot_duration_min);
    // The check and the move under the new day's booking lock (lib/appointment-capacity.js).
    const saved = await withBookingLock(req.workshopId, date, async () => {
    let labour = {};
    if (moving) {
      const problem = await capacityProblem({ workshopId: req.workshopId, bayId, date, time, duration, excludeId: appt.id });
      if (problem) return { send: [problem.status, { success: false, message: problem.message }] };
      labour = await labourCheck(req, { bayId, date, time, duration, excludeId: appt.id });
      if (labour.problem) return { send: [labour.problem.status, labour.problem.body] };
    }

    await execute(
      `UPDATE appointments SET
         appointment_date = COALESCE(?, appointment_date),
         appointment_time = COALESCE(?, appointment_time),
         service_bay_id   = COALESCE(?, service_bay_id),
         slot_duration_min = COALESCE(?, slot_duration_min),
         notes            = COALESCE(?, notes),
         service_category = COALESCE(?, service_category)
       WHERE id = ? AND workshop_id = ?`,
      [appointment_date || null, appointment_time ? normTime(appointment_time) : null, service_bay_id || null,
       parseInt(slot_duration_min, 10) || null, notes || null, service_category || null,
       req.params.id, req.workshopId]
    );
    return { labour };
    });
    if (saved.send) return res.status(saved.send[0]).json(saved.send[1]);
    const { labour } = saved;

    // A new day or time: the website (appointment.rescheduled) and a website customer are told.
    const dayOf = v => (v instanceof Date ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}` : String(v || '').slice(0, 10));
    if ((appointment_date && dayOf(appointment_date) !== dayOf(appt.appointment_date))
        || (appointment_time && normTime(appointment_time) !== normTime(appt.appointment_time))) {
      emitAppointmentEvent(req.workshopId, appt.id, 'appointment.rescheduled');
      notifyBookingCustomer(req.workshopId, appt.id, 'rescheduled');
    }

    await logAudit(req.workshopId, req.user?.id, 'UPDATE', 'appointments', req.params.id, null,
      { appointment_date, appointment_time, ...(labour.override ? { over_capacity_override: true } : {}) });
    res.json({ success: true, message: 'Appointment updated', capacity_warning: labour.warning || null, capacity: labour.day || null });
  } catch (err) {
    console.error('PUT /appointments/:id error:', err);
    res.status(500).json({ success: false, message: 'Failed to update appointment' });
  }
});

// ══════════════════════════════════════════════════════════════
// PATCH /api/appointments/:id/status
// Body: { status, cancelled_reason? }
// ══════════════════════════════════════════════════════════════
router.patch('/:id/status', canBook, async (req, res) => {
  try {
    const { status, cancelled_reason } = req.body;
    if (!STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }

    const [appt] = await query(
      `SELECT a.id, a.status, a.source, a.work_order_id, a.enquiry_id, wo.status AS work_order_status, wo.work_order_number
         FROM appointments a LEFT JOIN work_orders wo ON wo.id = a.work_order_id AND wo.workshop_id = a.workshop_id
        WHERE a.id = ? AND a.workshop_id = ?`,
      [req.params.id, req.workshopId]
    );
    if (!appt) return res.status(404).json({ success: false, message: 'Appointment not found' });

    // Checked in: the visit is the job card now. Undoing the booking while
    // its job card is still open would leave the card with no booking.
    if (['arrived', 'in_progress'].includes(appt.status) && ['pending', 'confirmed', 'cancelled', 'no_show'].includes(status)
        && appt.work_order_id && appt.work_order_status && appt.work_order_status !== 'cancelled') {
      return res.status(409).json({
        success: false,
        message: `This booking is checked in to job card ${appt.work_order_number}. Cancel the job card first.`,
      });
    }

    await execute(
      `UPDATE appointments SET status = ?,
       cancelled_reason = CASE WHEN ? = 'cancelled' THEN ? ELSE cancelled_reason END
       WHERE id = ? AND workshop_id = ?`,
      [status, status, cancelled_reason || null, req.params.id, req.workshopId]
    );

    await logAudit(req.workshopId, req.user?.id, 'STATUS_CHANGE', 'appointments', req.params.id, { status: appt.status }, { status });

    // Website bookings (8 Dec 2026): the website hears of it (appointment.*),
    // the customer is told, and a confirmed booking closes its "Confirm" task.
    if (status !== appt.status) {
      const event = { confirmed: 'appointment.confirmed', cancelled: 'appointment.cancelled', no_show: 'appointment.cancelled',
        arrived: 'appointment.checked_in' }[status];
      if (appt.status === 'pending' && ['arrived', 'in_progress', 'completed'].includes(status)) confirmedByCheckIn(req.workshopId, appt, req.user?.id);
      if (event) emitAppointmentEvent(req.workshopId, appt.id, event);
      if (status === 'confirmed' || status === 'cancelled') notifyBookingCustomer(req.workshopId, appt.id, status);
      if (status === 'confirmed' && appt.enquiry_id) {
        closeTasks({ workshopId: req.workshopId, relatedType: 'enquiry', relatedId: appt.enquiry_id, taskType: 'call_back',
          outcome: 'Booking confirmed', userId: req.user?.id || null });
      }
      // A website booking that will not happen: its unstarted work order closes and its call-back is done.
      if (['cancelled', 'no_show'].includes(status) && appt.source === 'website' && appt.enquiry_id) {
        const why = status === 'no_show' ? 'the customer did not arrive' : 'booking cancelled by the workshop';
        closeEnquiryWorkOrder({ workshopId: req.workshopId, enquiryId: appt.enquiry_id, reason: why, userId: req.user?.id || null })
          .catch(e => console.error('[appointments] close work order:', e.message));
        closeTasks({ workshopId: req.workshopId, relatedType: 'enquiry', relatedId: appt.enquiry_id,
          outcome: status === 'no_show' ? 'No-show' : 'Booking cancelled', userId: req.user?.id || null });
      }
    }
    res.json({ success: true, message: `Appointment ${status}` });
  } catch (err) {
    console.error('PATCH /appointments/:id/status error:', err);
    res.status(500).json({ success: false, message: 'Failed to update appointment status' });
  }
});

// ══════════════════════════════════════════════════════════════
// PATCH /api/appointments/:id/assign-advisor — assign advisor (req 60)
// ══════════════════════════════════════════════════════════════
router.patch('/:id/assign-advisor', canBook, async (req, res) => {
  try {
    const { advisor_id } = req.body;
    if (!advisor_id) return res.status(400).json({ success: false, message: 'advisor_id required' });
    const [adv] = await query('SELECT id FROM users WHERE id = ? AND workshop_id = ?', [advisor_id, req.workshopId]);
    if (!adv) return res.status(400).json({ success: false, message: 'Advisor not found' });

    await execute(
      `UPDATE appointments SET booked_by_user_id = ?, status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END
       WHERE id = ? AND workshop_id = ?`,
      [advisor_id, req.params.id, req.workshopId]
    );

    res.json({ success: true, message: 'Advisor assigned and appointment confirmed' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to assign advisor' });
  }
});

// ══════════════════════════════════════════════════════════════
// GET /api/appointments/queue/today — service reception queue (req 60)
// ══════════════════════════════════════════════════════════════
router.get('/queue/today', async (req, res) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const rows = await query(
      `SELECT a.*,
              c.full_name AS customer_full_name, c.phone AS customer_phone_db,
              v.plate_number, v.make, v.model,
              sb.name AS bay_name,
              u.full_name AS advisor_name
       FROM appointments a
       LEFT JOIN customers c  ON a.customer_id   = c.id
       LEFT JOIN vehicles  v  ON a.vehicle_id     = v.id
       LEFT JOIN service_bays sb ON a.service_bay_id = sb.id
       LEFT JOIN users u      ON a.booked_by_user_id = u.id
       WHERE a.workshop_id = ? AND a.appointment_date = ?
         AND a.status NOT IN ('cancelled','no_show')
       ORDER BY a.appointment_time ASC, a.status ASC`,
      [req.workshopId, today]
    );
    res.json({ success: true, queue: rows, date: today, total: rows.length });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to fetch queue' });
  }
});

// ══════════════════════════════════════════════════════════════
// GET /api/appointments/capacity/week — bay capacity view (req 63)
// ══════════════════════════════════════════════════════════════
router.get('/capacity/week', async (req, res) => {
  try {
    const { from } = req.query;
    const startDate = from || new Date().toISOString().split('T')[0];

    const bays = await query(
      'SELECT id, name, capacity FROM service_bays WHERE workshop_id = ? AND is_active = 1',
      [req.workshopId]
    );

    // Build 7-day view
    const result = [];
    for (let d = 0; d < 7; d++) {
      const date = new Date(startDate);
      date.setDate(date.getDate() + d);
      const dateStr = date.toISOString().split('T')[0];

      const dayBookings = await query(
        `SELECT service_bay_id, COUNT(*) AS booked
         FROM appointments
         WHERE workshop_id = ? AND appointment_date = ? AND status NOT IN ('cancelled','no_show')
         GROUP BY service_bay_id`,
        [req.workshopId, dateStr]
      );

      const bayUtil = bays.map(bay => {
        const booked = dayBookings.find(b => b.service_bay_id === bay.id)?.booked || 0;
        return {
          bay_id:    bay.id,
          bay_name:  bay.name,
          capacity:  bay.capacity || 1,
          booked,
          available: Math.max(0, (bay.capacity || 1) - booked),
          utilization_pct: bay.capacity ? Math.round((booked / bay.capacity) * 100) : 0,
        };
      });

      result.push({ date: dateStr, bays: bayUtil });
    }

    res.json({ success: true, capacity: result });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to fetch capacity' });
  }
});

export default router;
