/**
 * nav-counts — the numbers beside the sidebar's pages (9 Dec 2026: "a chip
 * of the count under each module: if we received bookings it should show
 * 1 or 2 or 3 not opened").
 *
 * Like unread mail: each page counts what came in since this person last
 * opened it, and opening the page clears it (POST /seen). The first time a
 * person is counted, their clock starts now, so nobody begins with
 * thousands of old work orders.
 *
 *   GET  /api/nav/counts        → { '/website-bookings': 2, '/work-orders': 1, … }
 *   POST /api/nav/seen {page}   → that page's count goes to 0
 */
import express from 'express';
import { query, execute } from '../lib/database.js';
import { authMiddleware } from '../middleware/auth.js';

const router = express.Router();
router.use(authMiddleware);

/** page → what counts as a new item on it (created after the person's last visit). */
const SOURCES = {
  '/website-bookings': { sql: "SELECT COUNT(*) n FROM appointments WHERE workshop_id = ? AND source = 'website' AND created_at > ?" },
  '/appointments': { sql: "SELECT COUNT(*) n FROM appointments WHERE workshop_id = ? AND status NOT IN ('cancelled') AND created_at > ?" },
  '/work-orders': { sql: "SELECT COUNT(*) n FROM work_orders WHERE workshop_id = ? AND status <> 'cancelled' AND created_at > ?" },
  // A job card counts from the customer's approval (converted_at, 9 Dec 2026).
  '/job-cards': { sql: 'SELECT COUNT(*) n FROM job_cards WHERE workshop_id = ? AND parent_job_card_id IS NULL AND converted_at > ?' },
  '/estimates': { sql: 'SELECT COUNT(*) n FROM service_estimates WHERE workshop_id = ? AND created_at > ?' },
  '/customers?stage=enquiry': { sql: "SELECT COUNT(*) n FROM enquiries WHERE workshop_id = ? AND created_at > ?" },
};
export const NAV_PAGES = Object.keys(SOURCES);

router.get('/counts', async (req, res) => {
  try {
    const userId = req.user.id;
    const seenRows = await query('SELECT page_key, seen_at FROM nav_seen WHERE user_id = ?', [userId]);
    const seen = Object.fromEntries(seenRows.map(r => [r.page_key, r.seen_at]));
    const missing = NAV_PAGES.filter(p => !seen[p]);
    if (missing.length) {
      await execute(
        `INSERT IGNORE INTO nav_seen (user_id, page_key, seen_at) VALUES ${missing.map(() => '(?, ?, NOW())').join(',')}`,
        missing.flatMap(p => [userId, p]));
    }
    const out = {};
    await Promise.all(NAV_PAGES.map(async (page) => {
      if (!seen[page]) { out[page] = 0; return; }
      try {
        const [r] = await query(SOURCES[page].sql, [req.workshopId, seen[page]]);
        out[page] = Number(r?.n) || 0;
      } catch (e) {
        out[page] = 0;
        console.error(`[nav-counts] ${page}:`, e.message);
      }
    }));
    res.json({ success: true, data: out });
  } catch (err) {
    console.error('GET /nav/counts error:', err);
    res.status(500).json({ success: false, message: 'Failed to load counts' });
  }
});

/**
 * GET /api/nav/find?q= — the top search box finds jobs as well as pages
 * (9 Dec 2026: "add search by plate number … I cannot reach the data").
 * A plate matches whatever its spaces, dashes or slashes ("5050982" finds
 * "50 50982"); also the work order or job card number, the VIN, and the
 * customer's name or phone. The newest 8 jobs.
 */
const NORM = col => `REPLACE(REPLACE(REPLACE(UPPER(COALESCE(${col}, '')), ' ', ''), '-', ''), '/', '')`;
router.get('/find', async (req, res) => {
  try {
    if (req.user?.role === 'mechanic') return res.json({ success: true, data: [] });
    const raw = String(req.query.q || '').trim().slice(0, 60);
    const norm = raw.toUpperCase().replace(/[\s\-/]/g, '');
    if (norm.length < 2) return res.json({ success: true, data: [] });
    const like = `%${raw}%`;
    const nlike = `%${norm}%`;
    const digits = raw.replace(/\D/g, '');
    const rows = await query(
      `SELECT wo.id, wo.work_order_number, wo.status, wo.created_at, wo.customer_name,
              v.plate_number, v.make, v.model, v.year,
              (SELECT jc.job_card_number FROM job_cards jc WHERE jc.work_order_id = wo.id AND jc.main_for_work_order IS NOT NULL LIMIT 1) AS job_card_number
         FROM work_orders wo
         LEFT JOIN vehicles v ON v.id = wo.vehicle_id
        WHERE wo.workshop_id = ?
          AND (${NORM('v.plate_number')} LIKE ? OR ${NORM('v.vin')} LIKE ? OR wo.work_order_number LIKE ?
               OR wo.customer_name LIKE ?
               ${digits.length >= 6 ? "OR REPLACE(REPLACE(wo.customer_phone, ' ', ''), '+', '') LIKE ?" : ''}
               OR EXISTS (SELECT 1 FROM job_cards jc2 WHERE jc2.work_order_id = wo.id AND (jc2.job_card_number LIKE ? OR ${NORM('jc2.vehicle_plate')} LIKE ?)))
        ORDER BY wo.created_at DESC
        LIMIT 8`,
      [req.workshopId, nlike, nlike, like, like, ...(digits.length >= 6 ? [`%${digits.slice(-9)}%`] : []), like, nlike]
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    console.error('GET /nav/find error:', err);
    res.status(500).json({ success: false, message: 'Search failed' });
  }
});

router.post('/seen', async (req, res) => {
  const page = String(req.body?.page || '');
  if (!NAV_PAGES.includes(page)) return res.json({ success: true, ignored: true });
  try {
    await execute(
      'INSERT INTO nav_seen (user_id, page_key, seen_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE seen_at = NOW()',
      [req.user.id, page]);
    res.json({ success: true });
  } catch (err) {
    console.error('POST /nav/seen error:', err);
    res.status(500).json({ success: false });
  }
});

export default router;
