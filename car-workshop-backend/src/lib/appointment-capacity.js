/**
 * appointment-capacity.js — the booking capacity checks, shared by the staff
 * Appointments routes (routes/appointments.js) and the website booking API
 * (routes/api-v1-bookings.js), so both refuse the same overbooking.
 *
 *   capacityProblem()   the bays: a free bay place at that time
 *   bookingCapacityCheck() (lib/capacity.js) the labour: open day and hours,
 *                       a free technician, room in the day's labour
 *   slotProblem()       both, in that order, as one answer
 *   withBookingLock()   one booking at a time per workshop and day, so two
 *                       requests cannot both take the last place (8 Dec 2026)
 */
import pool, { query } from './database.js';
import { bookingCapacityCheck } from './capacity.js';

/**
 * Would this booking overbook? (req 61) With a bay: that bay's capacity.
 * Without one: the workshop's total active bay capacity, so unassigned
 * bookings cannot pile up past what the floor can take.
 * Returns null when it fits, else { status, message }.
 */
export async function capacityProblem({ workshopId, bayId, date, time, duration, excludeId = null }) {
  const overlap = `appointment_time < ADDTIME(?, SEC_TO_TIME(? * 60))
                   AND ADDTIME(appointment_time, SEC_TO_TIME(slot_duration_min * 60)) > ?`;
  const exclude = excludeId ? ' AND id <> ?' : '';
  const tail = excludeId ? [excludeId] : [];

  if (bayId) {
    const [bay] = await query('SELECT id, capacity FROM service_bays WHERE id = ? AND workshop_id = ?', [bayId, workshopId]);
    if (!bay) return { status: 400, message: 'Service bay not found' };
    const bayCapacity = bay.capacity || 1;
    const [{ booked }] = await query(
      `SELECT COUNT(*) AS booked FROM appointments
        WHERE workshop_id = ? AND service_bay_id = ? AND appointment_date = ?
          AND status NOT IN ('cancelled','no_show') AND ${overlap}${exclude}`,
      [workshopId, bayId, date, time, duration, time, ...tail]
    );
    if (Number(booked) >= bayCapacity) {
      return { status: 409, message: `Bay is fully booked for this slot (capacity: ${bayCapacity}). Please choose a different time.` };
    }
    return null;
  }

  const [{ total }] = await query(
    'SELECT COALESCE(SUM(COALESCE(NULLIF(capacity, 0), 1)), 0) AS total FROM service_bays WHERE workshop_id = ? AND is_active = 1',
    [workshopId]
  );
  if (!Number(total)) return null; // no bays set up: nothing to measure against
  const [{ booked }] = await query(
    `SELECT COUNT(*) AS booked FROM appointments
      WHERE workshop_id = ? AND appointment_date = ?
        AND status NOT IN ('cancelled','no_show') AND ${overlap}${exclude}`,
    [workshopId, date, time, duration, time, ...tail]
  );
  if (Number(booked) >= Number(total)) {
    return { status: 409, message: `The workshop is fully booked for this slot (${total} bays). Please choose a different time.` };
  }
  return null;
}

/**
 * Bays, then labour, for one booking. Returns null when it fits, else
 * { status, code, message, alternatives } (alternatives: the next free
 * times, [{ date, time }]).
 */
export async function slotProblem({ workshopId, bayId = null, date, time, duration, excludeId = null }) {
  const bay = await capacityProblem({ workshopId, bayId, date, time, duration, excludeId });
  const labour = await bookingCapacityCheck({ workshopId, date, time, durationMin: duration, bayId, excludeAppointmentId: excludeId, override: false });
  if (bay) {
    return { status: bay.status, code: bay.status === 409 ? 'BAY_FULL' : 'BAD_BAY', message: bay.message,
      alternatives: labour.problem?.alternatives || [] };
  }
  if (labour.problem) {
    const { status, code, message, alternatives } = labour.problem;
    return { status, code, message, alternatives: alternatives || [] };
  }
  return null;
}

/**
 * Run fn(conn) holding a MySQL named lock for the workshop's day, on one
 * pooled connection (GET_LOCK belongs to the connection). Everything that
 * checks capacity and then saves a booking for that day goes through here,
 * so the check and the insert cannot interleave with another booking's.
 * Throws { code: 'BOOKING_BUSY' } when the lock is not had within 10 s.
 */
export async function withBookingLock(workshopId, date, fn) {
  const conn = await pool.getConnection();
  const day = date instanceof Date
    ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    : String(date).slice(0, 10);
  const name = `pioneer_booking_${workshopId}_${day}`; // MySQL lock names: at most 64 characters
  let locked = false;
  try {
    const [[r]] = await conn.query('SELECT GET_LOCK(?, 10) AS got', [name]);
    locked = Number(r?.got) === 1;
    if (!locked) { const e = new Error('Another booking for this day is being saved — try again.'); e.code = 'BOOKING_BUSY'; throw e; }
    return await fn(conn);
  } finally {
    if (locked) { try { await conn.query('SELECT RELEASE_LOCK(?)', [name]); } catch { /* connection gone */ } }
    conn.release();
  }
}
