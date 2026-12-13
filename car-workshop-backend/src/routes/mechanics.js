import express from 'express';
import bcrypt from 'bcryptjs';
import { query, execute } from '../lib/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireManager } from '../lib/access.js';
import { getIO } from '../lib/socket.js';
import { sendNotificationEmail } from '../lib/email.js';
import { getUsageStats } from '../middleware/plan-gate.js';
import { config } from '../config.js';
import { validatePhone, validateStatus, VALID_MECHANIC_STATUSES } from '../lib/mechanic-validation.js';
import { clampText, stripMarkup } from '../lib/sanitize.js';
import { logAudit } from '../lib/audit.js';
import { requireCapability } from '../lib/roles.js';
import { newBadgeCode, parseSkills, skillsOf } from '../lib/job-tasks.js';
import { jobTypesFor } from '../lib/intake-rules.js';
import { generateTechnicianBadgePDF } from '../lib/technician-badge.js';

const router = express.Router();
router.use(authMiddleware);

// JUDGMENT CALL: dropped vehicle_type/vehicle_plate/vehicle_model/vehicle_color columns —
// those described the driver's OWN delivery vehicle, which doesn't apply to a mechanic.
// JUDGMENT CALL: total_deliveries -> total_jobs_completed.
// JUDGMENT CALL: kept zone_id -> service_bay_id as the mechanic's default/preferred service bay
// assignment (reinterpreted from "home delivery zone" to "usual bay they work in").
// Work order status values referenced here are reinterpreted for a workshop context:
// 'in_transit' -> 'in_progress' (job actively being worked), 'delivered' -> 'completed'.

/**
 * A technician row as the screens get it: skills as a list (null = not
 * recorded), and the badge code left out — it is what proves who is at the
 * scan station, so it is only on the printed badge (GET /:id/badge).
 */
const withoutBadge = ({ badge_code, ...m }) => ({ ...m, skills: skillsOf(m), has_badge: !!badge_code });

// Allowed sort columns for the mechanic list (F3). Whitelisted to avoid SQL injection.
// The courier sorts 'deliveries' and 'last_ping' (GPS) are gone; an unknown
// sort falls back to status, so an old bookmark still loads.
const MECHANIC_SORTS = {
  status:         "m.status = 'available' DESC, m.full_name ASC",
  name:           'm.full_name ASC',
  rating:         'm.rating DESC, m.full_name ASC',
  jobs_completed: 'completed_work_orders DESC, m.full_name ASC',
  joined:         'm.joined_at DESC',
  created:        'm.created_at DESC',
};


// GET /api/mechanics — list all mechanics for the workshop
// B1/P1 fix: replaced 5 correlated subqueries with a single LEFT JOIN to a per-mechanic aggregate.
// F2 fix: search now also matches m.email and u.username.
// F3 fix: optional ?sort= dropdown (whitelisted column map).
router.get('/', async (req, res) => {
  try {
    const { status, service_bay_id, search, page = 1, limit = 50, sort, is_active, branch } = req.query;
    const pg = parseInt(page, 10) || 1;
    const lim = Math.min(parseInt(limit, 10) || 50, 200); // hard cap 200
    const offset = (pg - 1) * lim;
    let where = 'WHERE m.workshop_id = ?';
    const params = [req.workshopId];

    if (status) { where += ' AND m.status = ?'; params.push(status); }
    if (service_bay_id) { where += ' AND m.service_bay_id = ?'; params.push(service_bay_id); }
    // Switched-on technicians unless asked (13 Dec 2026: the real staff list switched
    // 242 old profiles off, and the pickers must not offer them). ?is_active=all for every one.
    if (is_active === '0' || is_active === 'false') where += ' AND m.is_active = 0';
    else if (is_active !== 'all') where += ' AND m.is_active = 1';
    if (branch) { where += ' AND m.branch_code = ?'; params.push(String(branch)); }
    if (search) {
      where += ' AND (m.full_name LIKE ? OR m.phone LIKE ? OR m.email LIKE ? OR u.username LIKE ?)';
      const term = `%${search}%`;
      params.push(term, term, term, term);
    }

    const orderBy = MECHANIC_SORTS[sort] || MECHANIC_SORTS.status;

    const [{ total }] = await query(
      `SELECT COUNT(*) as total FROM mechanics m LEFT JOIN users u ON m.user_id = u.id ${where}`, params
    );

    const mechanics = await query(
      `SELECT m.*, b.name as service_bay_name, u.username as username,
              COALESCE(stats.active_work_orders, 0)    as active_work_orders,
              COALESCE(stats.total_work_orders, 0)     as total_work_orders,
              COALESCE(stats.completed_work_orders, 0) as completed_work_orders,
              COALESCE(stats.work_orders_today, 0)     as work_orders_today,
              COALESCE(stats.total_earned, 0)     as total_earned
       FROM mechanics m
       LEFT JOIN service_bays b ON m.service_bay_id = b.id
       LEFT JOIN users u ON m.user_id = u.id
       LEFT JOIN (
         SELECT mechanic_id,
                SUM(status = 'in_progress')                                          AS active_work_orders,
                COUNT(*)                                                              AS total_work_orders,
                SUM(status = 'completed')                                            AS completed_work_orders,
                SUM(DATE(created_at) = CURDATE())                                    AS work_orders_today,
                SUM(CASE WHEN status = 'completed' THEN service_fee ELSE 0 END)     AS total_earned
         FROM work_orders
         WHERE workshop_id = ? AND mechanic_id IS NOT NULL
         GROUP BY mechanic_id
       ) stats ON stats.mechanic_id = m.id
       ${where} ORDER BY ${orderBy} LIMIT ${lim} OFFSET ${offset}`,
      [req.workshopId, ...params]
    );
    // Workshop-wide status counts for the page's tiles — counting the rows of
    // one page told a 278-mechanic workshop it had 100.
    const statusRows = await query(
      'SELECT status, COUNT(*) AS n FROM mechanics WHERE workshop_id = ? AND is_active = 1 GROUP BY status',
      [req.workshopId]
    );
    const status_counts = Object.fromEntries(statusRows.map(r => [r.status, Number(r.n)]));
    return res.json({ success: true, data: mechanics.map(withoutBadge), pagination: { total: parseInt(total), page: pg, limit: lim }, status_counts });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ success: false, message: 'Failed to fetch mechanics' });
  }
});

// GET /live-locations and /locations/live (every technician's phone, GPS
// position and current customer, for the courier live map) were removed: no
// screen used them, and a workshop does not track its technicians' location.

// GET /api/mechanics/me — Current mechanic's own profile (for mobile app)
router.get('/me', async (req, res) => {
  try {
    // Find mechanic record linked to the authenticated user
    const [mechanic] = await query(
      `SELECT m.*, b.name as service_bay_name,
              (SELECT COUNT(*) FROM work_orders o WHERE o.mechanic_id = m.id AND o.status = 'in_progress') as active_work_orders,
              (SELECT COUNT(*) FROM work_orders o WHERE o.mechanic_id = m.id) as total_work_orders,
              (SELECT COUNT(*) FROM work_orders o WHERE o.mechanic_id = m.id AND o.status = 'completed') as completed_work_orders,
              (SELECT COUNT(*) FROM work_orders o WHERE o.mechanic_id = m.id AND DATE(o.created_at) = CURDATE()) as work_orders_today,
              (SELECT COALESCE(SUM(o.service_fee),0) FROM work_orders o WHERE o.mechanic_id = m.id AND o.status = 'completed') as total_earned,
              (SELECT recorded_at FROM mechanic_locations ml WHERE ml.mechanic_id = m.id ORDER BY ml.recorded_at DESC LIMIT 1) as last_ping,
              (SELECT lat FROM mechanic_locations ml WHERE ml.mechanic_id = m.id ORDER BY ml.recorded_at DESC LIMIT 1) as last_lat,
              (SELECT lng FROM mechanic_locations ml WHERE ml.mechanic_id = m.id ORDER BY ml.recorded_at DESC LIMIT 1) as last_lng
       FROM mechanics m
       LEFT JOIN service_bays b ON m.service_bay_id = b.id
       WHERE m.user_id = ? AND m.workshop_id = ?`,
      [req.user.id, req.workshopId]
    );
    if (!mechanic) return res.status(404).json({ success: false, message: 'Mechanic profile not found' });

    const recentWorkOrders = await query(
      `SELECT id, work_order_number, status, customer_name, service_fee, created_at, completed_at
       FROM work_orders WHERE mechanic_id = ? AND workshop_id = ? ORDER BY COALESCE(completed_at, created_at) DESC LIMIT 50`,
      [mechanic.id, req.workshopId]
    );
    return res.json({ success: true, data: { ...withoutBadge(mechanic), recent_work_orders: recentWorkOrders } });
  } catch (err) {
    console.error('Mechanic /me error:', err);
    return res.status(500).json({ success: false, message: 'Failed to fetch mechanic profile' });
  }
});

// GET /api/mechanics/:id
router.get('/:id', async (req, res) => {
  try {
    // P5 — hint to browsers/proxies that this is short-lived per-workshop data
    res.set('Cache-Control', 'private, max-age=30');
    const [mechanic] = await query(
      `SELECT m.*, b.name as service_bay_name,
              u.username as username,
              (SELECT COUNT(*) FROM work_orders o WHERE o.mechanic_id = m.id AND o.status = 'in_progress') as active_work_orders,
              (SELECT COUNT(*) FROM work_orders o WHERE o.mechanic_id = m.id) as total_work_orders,
              (SELECT COUNT(*) FROM work_orders o WHERE o.mechanic_id = m.id AND o.status = 'completed') as completed_work_orders,
              (SELECT COUNT(*) FROM work_orders o WHERE o.mechanic_id = m.id AND DATE(o.created_at) = CURDATE()) as work_orders_today,
              (SELECT COALESCE(SUM(o.service_fee),0) FROM work_orders o WHERE o.mechanic_id = m.id AND o.status = 'completed') as total_earned
       FROM mechanics m
       LEFT JOIN service_bays b ON m.service_bay_id = b.id
       LEFT JOIN users u ON m.user_id = u.id
       WHERE m.id = ? AND m.workshop_id = ?`,
      [req.params.id, req.workshopId]
    );
    if (!mechanic) return res.status(404).json({ success: false, message: 'Mechanic not found' });

    // The technician's recent jobs, as the Technicians page lists them: the
    // job card, the car and its status (customer_approved_at feeds the
    // "Approved — to assign" label). No GPS: a technician works in a bay.
    const recentWorkOrders = await query(
      `SELECT o.id, o.work_order_number, o.status, o.customer_approved_at, o.customer_name, o.service_fee,
              o.created_at, o.completed_at,
              v.plate_number AS vehicle_plate_number, v.make AS vehicle_make, v.model AS vehicle_model
       FROM work_orders o
       LEFT JOIN vehicles v ON v.id = o.vehicle_id
       WHERE o.mechanic_id = ? AND o.workshop_id = ? ORDER BY COALESCE(o.completed_at, o.created_at) DESC LIMIT 50`,
      [req.params.id, req.workshopId]
    );
    return res.json({ success: true, data: { ...withoutBadge(mechanic), recent_work_orders: recentWorkOrders } });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to fetch mechanic' });
  }
});

/* ── Helper: create a user account for a mechanic ── */
async function createMechanicAccount(workshopId, { full_name, phone, email, password }) {
  // Generate username from name: lowercase, no spaces, + random suffix
  const base = full_name.toLowerCase().replace(/[^a-z0-9]/g, '').substring(0, 15);
  const suffix = Math.floor(1000 + Math.random() * 9000);
  const username = `${base}${suffix}`;
  // Store the mechanic's real email so they can log in with it.
  // Fall back to an internal-only address only if a UNIQUE constraint error occurs
  // (e.g. same email used across workshops on a shared users table).
  const preferredEmail = email || `${username}@mechanic.local`;
  // Use the password set by admin; fall back to auto-generated default only if empty
  const rawPassword = password && password.trim() ? password.trim() : `Mechanic@${suffix}`;
  const isDefault = !(password && password.trim());
  const hashed = await bcrypt.hash(rawPassword, 12);

  let storedEmail = preferredEmail;
  let result;
  try {
    result = await execute(
      `INSERT INTO users (workshop_id, full_name, username, email, phone, password, role)
       VALUES (?, ?, ?, ?, ?, ?, 'mechanic')`,
      [workshopId, full_name, username, preferredEmail, phone || null, hashed]
    );
  } catch (e) {
    if (e.code !== 'ER_DUP_ENTRY') throw e;
    // UNIQUE constraint on email — fall back to internal-only address
    storedEmail = `${username}@mechanic.local`;
    result = await execute(
      `INSERT INTO users (workshop_id, full_name, username, email, phone, password, role)
       VALUES (?, ?, ?, ?, ?, ?, 'mechanic')`,
      [workshopId, full_name, username, storedEmail, phone || null, hashed]
    );
  }
  return { userId: result.insertId, username, password: rawPassword, email: storedEmail, isDefault };
}

// POST /api/mechanics
router.post('/', async (req, res) => {
  try {
    // Validate body shape FIRST so a 400 (bad request) takes precedence over a
    // 403 (plan limit) — clients shouldn't be told to "upgrade" when their
    // payload is malformed.
    const {
      phone, service_bay_id, joined_at, status
    } = req.body;
    // SR-16 — identity fields can never legitimately contain markup, so it is
    // stripped here rather than pattern-matched. Notes keep their text verbatim.
    const full_name     = stripMarkup(req.body.full_name);
    const email         = stripMarkup(req.body.email);
    const national_id   = stripMarkup(req.body.national_id, 64);
    const license_number = stripMarkup(req.body.license_number, 64);
    const notes         = clampText(req.body.notes);
    if (!full_name || !phone) {
      return res.status(400).json({ success: false, message: 'Name and phone required' });
    }
    // B3 — strict E.164 phone validation
    const ph = validatePhone(phone);
    if (!ph.ok) return res.status(400).json({ success: false, message: ph.message });
    const normalizedPhone = ph.value;
    // Email format (if provided)
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Invalid email format' });
    }

    // D.2 — Check user limit before creating (mechanics count as users)
    if (req.subscription && !req.subscription.bypass) {
      const workshopId = req.workshopId || req.user?.workshop_id;
      const usage = await getUsageStats(workshopId);
      const maxUsers = req.subscription.limits?.max_users || 5;
      if (usage.active_users >= maxUsers) {
        return res.status(403).json({
          success: false,
          upgrade_required: true,
          limit_type: 'max_users',
          current_usage: usage.active_users,
          limit: maxUsers,
          current_plan: req.subscription.plan,
          message: `User limit reached (${usage.active_users}/${maxUsers}). Mechanics count as users. Upgrade your plan to add more.`,
        });
      }
    }

    const safeStatus = VALID_MECHANIC_STATUSES.includes(status) ? status : 'offline';
    // B9 — duplicate phone check across ALL rows (not only active),
    // so soft-deleted mechanics don't allow phone reuse without an explicit restore.
    const [dupCheck] = await query(
      'SELECT id, is_active FROM mechanics WHERE workshop_id = ? AND phone = ? LIMIT 1', [req.workshopId, normalizedPhone]
    );
    if (dupCheck) {
      const msg = dupCheck.is_active
        ? 'A mechanic with this phone number already exists'
        : 'A previously deactivated mechanic has this phone number. Restore that record from the inactive list instead of creating a duplicate.';
      return res.status(409).json({ success: false, message: msg, existing_mechanic_id: dupCheck.id, is_active: !!dupCheck.is_active });
    }

    // 1. Auto-create a user account for the mechanic
    const { password } = req.body;
    let account = null;
    try {
      account = await createMechanicAccount(req.workshopId, { full_name, phone, email, password });
    } catch (accErr) {
      console.error('[Mechanic] Failed to create user account:', accErr.message);
    }

    // 2. Create the mechanic record with user_id link
    const result = await execute(
      `INSERT INTO mechanics (workshop_id, full_name, phone, email,
        service_bay_id, national_id, license_number, notes, joined_at, status, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [req.workshopId, full_name, normalizedPhone, email || null,
       service_bay_id || null, national_id || null, license_number || null, notes || null, joined_at || null,
       safeStatus, account?.userId || null]
    );
    const [mechanic] = await query('SELECT * FROM mechanics WHERE id = ?', [result.insertId]);

    // Send welcome email with credentials
    if (account && email) {
      const loginUrl = `${config.frontendUrl}/login`;
      sendNotificationEmail({
        to: email,
        workshopId: req.workshopId,
        subject: 'Your technician account is ready',
        title: 'Welcome to the Team! 🔧',
        body: `
          <p>Hi <strong>${full_name}</strong>,</p>
          <p>Your technician account has been created. Use the credentials below to sign in to My Jobs, where you start, pause and finish your job cards:</p>
          <table style="width:100%;border-collapse:collapse;margin:16px 0;">
            <tr>
              <td style="padding:10px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px 0 0 0;font-weight:600;color:#374151;width:120px;">Username</td>
              <td style="padding:10px 14px;background:#fff;border:1px solid #e2e8f0;font-family:monospace;color:#1e293b;">${account.username}</td>
            </tr>
            <tr>
              <td style="padding:10px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:0 0 0 8px;font-weight:600;color:#374151;">Password</td>
              <td style="padding:10px 14px;background:#fff;border:1px solid #e2e8f0;font-family:monospace;color:#1e293b;">${account.password}</td>
            </tr>
          </table>
          <p style="color:#f97316;font-weight:600;">&#9888; Please change your password after your first login.</p>
        `,
        ctaText: 'Sign in to My Jobs',
        ctaUrl: loginUrl,
      }).catch(err => console.error('[Mechanic] Welcome email error:', err.message));
    }

    return res.status(201).json({
      success: true, data: withoutBadge(mechanic),
      account: account ? { username: account.username, password: account.password, email: account.email, isDefault: account.isDefault } : null,
      message: account
        ? `Mechanic created! Credentials are in the account field (also emailed if address provided).`
        : 'Mechanic created (no account — create manually in Settings)',
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ success: false, message: 'Failed to create mechanic' });
  }
});

// PUT /api/mechanics/:id
router.put('/:id', async (req, res) => {
  try {
    const {
      phone, service_bay_id, status, notes, is_active
    } = req.body;
    const full_name      = stripMarkup(req.body.full_name);
    const email          = stripMarkup(req.body.email);
    const national_id    = stripMarkup(req.body.national_id, 64);
    const license_number = stripMarkup(req.body.license_number, 64);
    // B3 — validate phone if provided
    let normalizedPhone = phone;
    if (phone) {
      const ph = validatePhone(phone);
      if (!ph.ok) return res.status(400).json({ success: false, message: ph.message });
      normalizedPhone = ph.value;
    }
    // B4 — whitelist status
    const safeStatus = VALID_MECHANIC_STATUSES.includes(status) ? status : 'offline';
    // SR-16 — the old hand-rolled blocklist here missed unquoted handlers such
    // as <img src=x onerror=alert(1)>. lib/sanitize.js uses an allow-list
    // parser instead. Notes keep their text verbatim ("worn < 2mm" must
    // survive); identity fields have markup removed outright.
    const safeNotes = clampText(notes);
    await execute(
      `UPDATE mechanics SET full_name=?, phone=?, email=?,
       service_bay_id=?, status=?, national_id=?, license_number=?,
       notes=?, is_active=? WHERE id = ? AND workshop_id = ?`,
      [full_name, normalizedPhone, email || null, service_bay_id || null, safeStatus,
       national_id || null, license_number || null, safeNotes,
       is_active !== undefined ? is_active : true, req.params.id, req.workshopId]
    );
    const [mechanic] = await query('SELECT * FROM mechanics WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    return res.json({ success: true, data: mechanic && withoutBadge(mechanic) });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to update mechanic' });
  }
});

// ── Skills and the scan-station badge (client meeting, 3 Nov 2026) ─────────
// Set by whoever assigns the work (job.assign: Team Leader, Supervisor,
// Foreman, managers). lib/job-tasks.js offers a job only to technicians
// qualified for its service type.

// PATCH /api/mechanics/:id/skills — { skills: ['service','repair', …] } (the workshop's job type keys, Settings —
// lib/intake-rules.js jobTypesFor; a new skill must be an active type, one the technician has may stay; [] = none)
router.patch('/:id/skills', requireCapability('job.assign'), async (req, res) => {
  try {
    if (!Array.isArray(req.body?.skills)) return res.status(400).json({ success: false, code: 'SKILLS_INVALID', message: 'skills must be a list of service types.' });
    const [m] = await query('SELECT id, skills FROM mechanics WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    if (!m) return res.status(404).json({ success: false, message: 'Mechanic not found' });
    const parsed = parseSkills(req.body.skills, await jobTypesFor(req.workshopId), skillsOf(m) || []);
    if (parsed.error) return res.status(400).json({ success: false, code: 'SKILLS_INVALID', message: parsed.error });
    await execute('UPDATE mechanics SET skills = ? WHERE id = ? AND workshop_id = ?', [parsed.value, m.id, req.workshopId]);
    const skills = JSON.parse(parsed.value);
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'SKILLS', entityType: 'mechanics', entityId: m.id,
      oldValue: { skills: skillsOf(m) }, newValue: { skills } });
    return res.json({ success: true, data: { id: m.id, skills } });
  } catch (err) {
    console.error('PATCH /mechanics/:id/skills error:', err);
    return res.status(500).json({ success: false, message: 'Failed to save the skills' });
  }
});

/** Give the technician a badge code (a new one with `replace`: the old badge stops working). */
async function ensureBadgeCode(mechanicId, workshopId, { replace = false } = {}) {
  const [m] = await query('SELECT id, full_name, badge_code FROM mechanics WHERE id = ? AND workshop_id = ?', [mechanicId, workshopId]);
  if (!m || (m.badge_code && !replace)) return m || null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newBadgeCode();
    try {
      await execute('UPDATE mechanics SET badge_code = ? WHERE id = ? AND workshop_id = ?', [code, m.id, workshopId]);
      return { ...m, badge_code: code };
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
    }
  }
  throw new Error('Could not allocate a badge code');
}

// GET /api/mechanics/:id/badge — the printable badge (PDF); the code is made on first print
router.get('/:id/badge', requireCapability('job.assign'), async (req, res) => {
  try {
    const m = await ensureBadgeCode(req.params.id, req.workshopId);
    if (!m) return res.status(404).json({ success: false, message: 'Mechanic not found' });
    const [workshop] = await query('SELECT name FROM workshops WHERE id = ?', [req.workshopId]);
    await generateTechnicianBadgePDF(res, { mechanic: m, workshop });
  } catch (err) {
    console.error('GET /mechanics/:id/badge error:', err);
    if (!res.headersSent) res.status(500).json({ success: false, message: 'Failed to print the badge' });
  }
});

// POST /api/mechanics/:id/badge/reset — a lost badge: a new code, the old badge stops working
router.post('/:id/badge/reset', requireCapability('job.assign'), async (req, res) => {
  try {
    const m = await ensureBadgeCode(req.params.id, req.workshopId, { replace: true });
    if (!m) return res.status(404).json({ success: false, message: 'Mechanic not found' });
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'BADGE_RESET', entityType: 'mechanics', entityId: m.id });
    return res.json({ success: true, message: `New badge for ${m.full_name} — print it; the old one no longer works.` });
  } catch (err) {
    console.error('POST /mechanics/:id/badge/reset error:', err);
    return res.status(500).json({ success: false, message: 'Failed to replace the badge' });
  }
});

// PATCH /api/mechanics/bulk-status — set status on multiple mechanics in one call (F5)
// Body: { ids: [1,2,3], status: 'on_break', force: false }
router.patch('/bulk-status', async (req, res) => {
  try {
    const { ids, status, force } = req.body || {};
    if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ success: false, message: 'ids[] required' });
    if (ids.length > 200) {
      return res.status(400).json({ success: false, message: 'Max 200 ids per bulk-status request' });
    }
    const v = validateStatus(status);
    if (!v.ok) return res.status(400).json({ success: false, message: v.message });
    const safeIds = ids.map(n => parseInt(n, 10)).filter(Boolean);
    if (!safeIds.length) return res.status(400).json({ success: false, message: 'ids[] required' });

    // Confirm workshop ownership
    const placeholders = safeIds.map(() => '?').join(',');
    const owned = await query(
      `SELECT id FROM mechanics WHERE id IN (${placeholders}) AND workshop_id = ?`,
      [...safeIds, req.workshopId]
    );
    const ownedIds = owned.map(r => r.id);
    if (!ownedIds.length) return res.status(404).json({ success: false, message: 'No matching mechanics' });

    // Optional safety: skip mechanics with active work orders unless force=true
    let blocked = [];
    if (status === 'offline' && !force) {
      const active = await query(
        `SELECT mechanic_id, COUNT(*) as cnt FROM work_orders
         WHERE mechanic_id IN (${ownedIds.map(() => '?').join(',')}) AND workshop_id = ?
           AND status IN ('assigned','accepted','in_progress')
         GROUP BY mechanic_id`,
        [...ownedIds, req.workshopId]
      );
      blocked = active.map(r => r.mechanic_id);
    }
    const toUpdate = ownedIds.filter(id => !blocked.includes(id));
    if (toUpdate.length) {
      const ph2 = toUpdate.map(() => '?').join(',');
      await execute(
        `UPDATE mechanics SET status = ? WHERE id IN (${ph2}) AND workshop_id = ?`,
        [status, ...toUpdate, req.workshopId]
      );
    }
    return res.json({
      success: true,
      updated: toUpdate.length,
      blocked,
      message: `${toUpdate.length} mechanic(s) updated${blocked.length ? `, ${blocked.length} skipped (active work orders)` : ''}`,
    });
  } catch (err) {
    console.error('[mechanics] bulk-status error:', err);
    return res.status(500).json({ success: false, message: 'Failed to bulk update' });
  }
});

// PATCH /api/mechanics/:id/status
// B4 fix: whitelist status, prevent setting 'offline' while active work orders exist
// (unless ?force=1 is passed by an explicit admin override).
router.patch('/:id/status', async (req, res) => {
  try {
    const { status, force } = req.body || {};
    const v = validateStatus(status);
    if (!v.ok) return res.status(400).json({ success: false, message: v.message });

    // Verify mechanic belongs to this workshop
    const [mechanic] = await query(
      'SELECT id, status FROM mechanics WHERE id = ? AND workshop_id = ?',
      [req.params.id, req.workshopId]
    );
    if (!mechanic) return res.status(404).json({ success: false, message: 'Mechanic not found' });

    if (status === 'offline' && !force) {
      const [active] = await query(
        "SELECT COUNT(*) as cnt FROM work_orders WHERE mechanic_id = ? AND workshop_id = ? AND status IN ('assigned','accepted','in_progress')",
        [mechanic.id, req.workshopId]
      );
      if (active && active.cnt > 0) {
        return res.status(409).json({
          success: false,
          message: `Cannot set offline — mechanic has ${active.cnt} active work order(s). Reassign first or pass { force: true } to override.`,
          active_work_orders: active.cnt,
        });
      }
    }

    await execute(
      'UPDATE mechanics SET status = ? WHERE id = ? AND workshop_id = ?',
      [status, mechanic.id, req.workshopId]
    );
    return res.json({ success: true, message: 'Status updated', status });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to update status' });
  }
});

// S2 fix: assert the :id in the URL belongs to the authenticated user + workshop
// to prevent forged-JWT GPS spoofing of other mechanics.
async function assertOwnMechanic(req, res, next) {
  try {
    const mechId = parseInt(req.params.id, 10);
    if (!mechId) return res.status(400).json({ success: false, message: 'Invalid mechanic id' });
    // Admin/manager roles may update any mechanic in their workshop; mechanics may only update their own row.
    const role = req.user?.role;
    const isAdminish = ['admin', 'super_admin', 'manager', 'dispatcher'].includes(role);
    let row;
    if (isAdminish) {
      [row] = await query('SELECT id FROM mechanics WHERE id = ? AND workshop_id = ?', [mechId, req.workshopId]);
    } else {
      [row] = await query('SELECT id FROM mechanics WHERE id = ? AND user_id = ? AND workshop_id = ?', [mechId, req.user.id, req.workshopId]);
    }
    if (!row) return res.status(403).json({ success: false, message: 'Forbidden — you cannot update this mechanic' });
    next();
  } catch (e) {
    console.error('[mechanics] assertOwnMechanic error:', e.message);
    return res.status(500).json({ success: false, message: 'Authorization check failed' });
  }
}

// PATCH /api/mechanics/:id/location — mechanic GPS ping (e.g. mobile service van / on-site visit)
router.patch('/:id/location', assertOwnMechanic, async (req, res) => {
  try {
    const { lat, lng, speed, heading, work_order_id } = req.body;
    if (lat == null || lng == null) return res.status(400).json({ success: false, message: 'lat and lng required' });

    await execute(
      'INSERT INTO mechanic_locations (mechanic_id, work_order_id, lat, lng, speed, heading) VALUES (?, ?, ?, ?, ?, ?)',
      [req.params.id, work_order_id || null, lat, lng, speed ?? null, heading ?? null]
    );

    // S9: a ping no longer rewrites the technician's default bay. The old
    // detectZone() call returned the nearest *workshop branch* id and wrote it
    // into service_bay_id; the bay is set by staff on the Technicians page.

    // Emit real-time location update — staff only (the workshop room).
    // S9: nothing goes to the customer's track:{token} room any more; a
    // customer never sees where a technician is.
    try {
      const io = getIO();
      const locationData = {
        mechanic_id: parseInt(req.params.id),
        lat: parseFloat(lat),
        lng: parseFloat(lng),
        speed: speed ?? null,
        heading: heading ?? null,
        work_order_id: work_order_id || null,
        timestamp: new Date().toISOString(),
      };
      io.to(`workshop:${req.workshopId}`).emit('mechanic:location', locationData);
    } catch (_) { /* socket not critical */ }

    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to update location' });
  }
});

// POST /api/mechanics/:id/location — alias so mobile apps can use POST
router.post('/:id/location', assertOwnMechanic, async (req, res) => {
  try {
    const { latitude, longitude, lat, lng, accuracy, speed, heading, work_order_id } = req.body;
    const dLat = lat ?? latitude;
    const dLng = lng ?? longitude;
    if (dLat == null || dLng == null) return res.status(400).json({ success: false, message: 'lat/latitude and lng/longitude required' });

    await execute(
      'INSERT INTO mechanic_locations (mechanic_id, work_order_id, lat, lng, speed, heading) VALUES (?, ?, ?, ?, ?, ?)',
      [req.params.id, work_order_id || null, dLat, dLng, speed ?? null, heading ?? null]
    );

    try {
      const io = getIO();
      const locationData = {
        mechanic_id: parseInt(req.params.id),
        lat: parseFloat(dLat), lng: parseFloat(dLng),
        speed: speed ?? null, heading: heading ?? null,
        work_order_id: work_order_id || null, timestamp: new Date().toISOString(),
      };
      // Staff only (S9 — no track:{token} broadcast to customers).
      io.to(`workshop:${req.workshopId}`).emit('mechanic:location', locationData);
    } catch (_) { /* socket not critical */ }

    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to update location' });
  }
});

// GET /api/mechanics/:id/location — latest location
router.get('/:id/location', async (req, res) => {
  try {
    const [loc] = await query(
      'SELECT * FROM mechanic_locations WHERE mechanic_id = ? ORDER BY recorded_at DESC LIMIT 1',
      [req.params.id]
    );
    return res.json({ success: true, data: loc || null });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to get location' });
  }
});

// GET /api/mechanics/:id/location-history — GPS trail for a time range (for path replay)
// B7 fix: enforce workshop scoping so cross-workshop guess of mechanic_id can't leak GPS history.
// B11 fix: cap limit at 500 (was 2000) and support cursor-based pagination via ?cursor= (id).
router.get('/:id/location-history', async (req, res) => {
  try {
    // Workshop scope check: mechanic must belong to req.workshopId
    const [workshopMechanic] = await query(
      'SELECT id FROM mechanics WHERE id = ? AND workshop_id = ?',
      [req.params.id, req.workshopId]
    );
    if (!workshopMechanic) return res.status(404).json({ success: false, message: 'Mechanic not found' });

    const { from, to, cursor } = req.query;
    const lim = Math.min(Math.max(parseInt(req.query.limit) || 500, 1), 500);

    let where = 'WHERE mechanic_id = ?';
    const params = [req.params.id];

    if (from)   { where += ' AND recorded_at >= ?'; params.push(from); }
    if (to)     { where += ' AND recorded_at <= ?'; params.push(to); }
    if (cursor) { where += ' AND id > ?';           params.push(parseInt(cursor) || 0); }

    const trail = await query(
      `SELECT id, mechanic_id, work_order_id, lat, lng, speed, heading, recorded_at
       FROM mechanic_locations ${where}
       ORDER BY recorded_at ASC
       LIMIT ${lim}`,
      params
    );
    const nextCursor = trail.length === lim ? trail[trail.length - 1].id : null;
    return res.json({ success: true, data: trail, count: trail.length, next_cursor: nextCursor });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to fetch location history' });
  }
});

// PATCH /api/mechanics/:id/toggle-active — flip is_active boolean
router.patch('/:id/toggle-active', async (req, res) => {
  try {
    const [mechanic] = await query(
      'SELECT id, is_active, full_name FROM mechanics WHERE id = ? AND workshop_id = ?',
      [req.params.id, req.workshopId]
    );
    if (!mechanic) return res.status(404).json({ success: false, message: 'Mechanic not found' });

    const newState = mechanic.is_active ? 0 : 1;
    await execute(
      'UPDATE mechanics SET is_active = ? WHERE id = ? AND workshop_id = ?',
      [newState, req.params.id, req.workshopId]
    );
    return res.json({
      success: true,
      message: `Mechanic ${mechanic.full_name} ${newState ? 'activated' : 'deactivated'}`,
      is_active: Boolean(newState),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to toggle mechanic status' });
  }
});

// POST /api/mechanics/sync-accounts — create user accounts for all mechanics that don't have one
router.post('/sync-accounts', async (req, res) => {
  try {
    const mechanicsWithoutAccount = await query(
      'SELECT id, full_name, phone, email FROM mechanics WHERE workshop_id = ? AND user_id IS NULL AND is_active = TRUE',
      [req.workshopId]
    );
    if (!mechanicsWithoutAccount.length) {
      return res.json({ success: true, message: 'All mechanics already have accounts', created: 0, accounts: [] });
    }

    const created = [];
    for (const m of mechanicsWithoutAccount) {
      try {
        const account = await createMechanicAccount(req.workshopId, m);
        await execute('UPDATE mechanics SET user_id = ? WHERE id = ?', [account.userId, m.id]);
        created.push({ mechanic_id: m.id, mechanic_name: m.full_name, username: account.username, password: account.password, email: account.email });
      } catch (e) {
        console.error(`Failed to create account for mechanic ${m.id}:`, e.message);
      }
    }

    return res.json({
      success: true,
      message: `Created ${created.length} account(s)`,
      created: created.length,
      accounts: created,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ success: false, message: 'Failed to sync accounts' });
  }
});

// DELETE /api/mechanics/:id
router.delete('/:id', requireManager, async (req, res) => {
  try {
    // Also deactivate the linked user account
    const [mechanic] = await query('SELECT user_id FROM mechanics WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    if (mechanic?.user_id) {
      await execute('UPDATE users SET is_active = FALSE WHERE id = ?', [mechanic.user_id]);
    }
    await execute(
      'UPDATE mechanics SET is_active = FALSE WHERE id = ? AND workshop_id = ?',
      [req.params.id, req.workshopId]
    );
    return res.json({ success: true, message: 'Mechanic deactivated' });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to deactivate mechanic' });
  }
});

// GET /api/mechanics/:id/ratings — get all ratings for a mechanic with work order details
router.get('/:id/ratings', async (req, res) => {
  try {
    const [mechanic] = await query(
      'SELECT id, full_name, rating FROM mechanics WHERE id = ? AND workshop_id = ?',
      [req.params.id, req.workshopId]
    );
    if (!mechanic) return res.status(404).json({ success: false, message: 'Mechanic not found' });

    const ratings = await query(
      `SELECT o.id as work_order_id, o.work_order_number, o.mechanic_rating as rating,
              o.review_comment as comment, o.mechanic_rated_at as rated_at,
              o.customer_name, o.completed_at
       FROM work_orders o
       WHERE o.mechanic_id = ? AND o.mechanic_rating IS NOT NULL AND o.workshop_id = ?
       ORDER BY o.mechanic_rated_at DESC`,
      [req.params.id, req.workshopId]
    );

    // Star distribution
    const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
    for (const r of ratings) {
      distribution[r.rating] = (distribution[r.rating] || 0) + 1;
    }

    return res.json({
      success: true,
      mechanic: { id: mechanic.id, full_name: mechanic.full_name, rating: parseFloat(mechanic.rating) || 0 },
      total_ratings: ratings.length,
      distribution,
      ratings,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to fetch ratings' });
  }
});

export default router;
