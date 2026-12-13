/**
 * routes/hr.js — the HR module (owner, 30 Nov 2026): "No payroll, no
 * recruitment. Only attendance and transfer, and an org chart where they can
 * add the technicians and the staff."
 *
 *   GET    /api/hr/org                       the chart: positions, everyone, departments
 *   POST   /api/hr/org/starter               build a first chart from the roles and teams (empty chart only)
 *   POST   /api/hr/positions                 { title, department, parent_id, person_type?, person_id? }
 *   PATCH  /api/hr/positions/:id             { title?, department?, parent_id? }
 *   DELETE /api/hr/positions/:id             its positions move up to its parent
 *   POST   /api/hr/positions/:id/assign      { person_type, person_id } — put someone not on the chart in a vacant position
 *   POST   /api/hr/positions/:id/vacate      take the person off the chart (the position stays, vacant)
 *   GET    /api/hr/transfers                 the history (?person_type=&person_id=)
 *   POST   /api/hr/transfers                 { person_type, person_id, to_position_id | new_position: { title, department, parent_id }, effective_date, reason }
 *   GET    /api/hr/attendance?date=          the day's register for everyone
 *   PUT    /api/hr/attendance                { date, records: [{ person_type, person_id, status, check_in, check_out, note }] }
 *   GET    /api/hr/attendance/month?month=   per person: days present, late, absent, on leave, off, half days
 *
 * People are the workshop's active staff users, active technicians
 * (mechanics), and staff with no login (hr_staff: cashier, security, driver…,
 * 13 Dec 2026). A technician with a login is listed once, as the technician.
 * Who may: the org chart and transfers need 'hr.manage' (managers);
 * attendance needs 'hr.attendance' (managers, Supervisor, Workshop Foreman,
 * Team Leader); reading needs either.
 */
import express from 'express';
import { query, execute } from '../lib/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { logAudit } from '../lib/audit.js';
import { can, effectiveRole, prettyRole } from '../lib/roles.js';

const router = express.Router();
router.use(authMiddleware);

const deny = (res, message) => res.status(403).json({ success: false, code: 'ROLE_NOT_ALLOWED', message });
const mayManage = req => can(req.user, 'hr.manage');
const mayAttend = req => can(req.user, 'hr.attendance');
const read = (req, res, next) => (mayManage(req) || mayAttend(req) ? next() : deny(res, "Your role can't open HR. Ask a manager."));
const manage = (req, res, next) => (mayManage(req) ? next() : deny(res, 'Only a manager can change the org chart or transfer people.'));
const attend = (req, res, next) => (mayAttend(req) ? next() : deny(res, "Your role can't record attendance."));
const fail = (res, where, err) => {
  console.error(`[HR] ${where}:`, err?.message || err);
  return res.status(err?.status || 500).json({ success: false, message: err?.status ? err.message : 'Something went wrong in HR' });
};
const bad = (message, status = 400) => Object.assign(new Error(message), { status });

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const STATUSES = ['present', 'late', 'absent', 'leave', 'off', 'half_day'];
const PERSON_TYPES = ['user', 'mechanic', 'staff'];
/** Branch codes → names (mechanics.branch_code, hr_staff.branch_code). */
const BRANCH_NAMES = { 'abu-dhabi': 'Abu Dhabi', dubai: 'Dubai', sharjah: 'Sharjah', 'al-ain': 'Al Ain' };
const clean = (v, max) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };
const today = () => new Date().toISOString().slice(0, 10);

/* Which department a role belongs to, for the starter chart and for people with no position. */
const DEPT_OF_ROLE = {
  general_manager: 'Management', workshop_manager: 'Management', admin: 'Management',
  service_advisor: 'Reception', supervisor: 'Workshop', workshop_foreman: 'Workshop', team_leader: 'Workshop', technician: 'Workshop',
  storekeeper: 'Store', part_advisor: 'Store', quality_analyst: 'Quality', security_guard: 'Security',
};

/** Everyone who can be on the chart: [{ type, id, key, name, role, role_key, phone, team_leader_id, user_id }]. */
async function people(workshopId) {
  const [users, mechanics, noLogin] = await Promise.all([
    query(`SELECT u.id, u.full_name, u.username, u.phone, u.role, u.is_owner, r.slug AS role_slug, r.name AS role_name
             FROM users u LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.workshop_id = ? AND u.is_active = 1 AND u.role NOT IN ('customer', 'super_admin')
            ORDER BY u.full_name`, [workshopId]),
    query(`SELECT m.id, m.full_name, m.phone, m.specialty, m.trade, m.branch_code, m.team_leader_id, m.user_id
             FROM mechanics m WHERE m.workshop_id = ? AND m.is_active = 1 ORDER BY m.full_name`, [workshopId]),
    // Staff with no login (13 Dec 2026). The table comes with migration 20261213_real_data.sql.
    query(`SELECT id, full_name, job_title, department, branch_code, phone
             FROM hr_staff WHERE workshop_id = ? AND is_active = 1 ORDER BY full_name`, [workshopId]).catch(() => []),
  ]);
  const techUserIds = new Set(mechanics.map(m => m.user_id).filter(Boolean));
  const staff = users
    .filter(u => !techUserIds.has(u.id) && effectiveRole(u) !== 'technician')
    .map(u => {
      const roleKey = effectiveRole(u) || 'staff';
      return { type: 'user', id: u.id, key: `user:${u.id}`, name: u.full_name || u.username, role_key: roleKey,
        role: u.role_name || (u.is_owner ? 'Owner' : prettyRole(roleKey)), phone: u.phone || null };
    });
  const techs = mechanics.map(m => ({
    type: 'mechanic', id: m.id, key: `mechanic:${m.id}`, name: m.full_name, role_key: 'technician',
    role: m.trade ? m.trade.charAt(0) + m.trade.slice(1).toLowerCase() : 'Technician', specialty: m.specialty || null,
    phone: m.phone || null, team_leader_id: m.team_leader_id || null, user_id: m.user_id || null,
    branch: BRANCH_NAMES[m.branch_code] || null,
  }));
  const others = noLogin.map(s => ({
    type: 'staff', id: s.id, key: `staff:${s.id}`, name: s.full_name, role_key: 'staff',
    role: s.job_title || 'Staff', department: s.department || null, phone: s.phone || null,
    branch: BRANCH_NAMES[s.branch_code] || null, no_login: true,
  }));
  return [...staff, ...techs, ...others];
}

const positionsOf = workshopId => query(
  'SELECT id, title, department, parent_id, person_type, person_id, sort_order FROM hr_positions WHERE workshop_id = ? ORDER BY sort_order, id',
  [workshopId]);

async function validPerson(workshopId, type, id) {
  if (!PERSON_TYPES.includes(type) || !(Number(id) > 0)) return null;
  return (await people(workshopId)).find(p => p.type === type && p.id === Number(id)) || null;
}

/** The position a person holds, or null. */
const heldBy = async (workshopId, type, id) => (await query(
  'SELECT * FROM hr_positions WHERE workshop_id = ? AND person_type = ? AND person_id = ?', [workshopId, type, id]))[0] || null;

/** The name of whoever holds a position (for the transfer history). */
async function holderName(workshopId, positionId) {
  if (!positionId) return null;
  const [p] = await query('SELECT person_type, person_id, title FROM hr_positions WHERE id = ? AND workshop_id = ?', [positionId, workshopId]);
  if (!p) return null;
  if (!p.person_id) return p.title;
  const table = { mechanic: 'mechanics', staff: 'hr_staff' }[p.person_type] || 'users';
  const [row] = await query(`SELECT full_name AS n FROM ${table} WHERE id = ?`, [p.person_id]);
  return row?.n ? `${row.n} (${p.title})` : p.title;
}

/**
 * A technician placed under a Team Leader's position joins that leader's team
 * (mechanics.team_leader_id — what the Team Board and job assignment read).
 */
async function followTeam(workshopId, type, personId, parentId) {
  if (type !== 'mechanic' || !parentId) return;
  const [parent] = await query('SELECT person_type, person_id FROM hr_positions WHERE id = ? AND workshop_id = ?', [parentId, workshopId]);
  if (!parent || parent.person_type !== 'user' || !parent.person_id) return;
  const [u] = await query(
    'SELECT u.id, u.role, r.slug AS role_slug FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = ? AND u.workshop_id = ?',
    [parent.person_id, workshopId]);
  if (u && effectiveRole(u) === 'team_leader') {
    await execute('UPDATE mechanics SET team_leader_id = ? WHERE id = ? AND workshop_id = ?', [u.id, personId, workshopId]);
  }
}

/* ── Org chart ─────────────────────────────────────────────────────── */

router.get('/org', read, async (req, res) => {
  try {
    const [positions, everyone] = await Promise.all([positionsOf(req.workshopId), people(req.workshopId)]);
    const byKey = new Map(everyone.map(p => [p.key, p]));
    const placed = new Map(positions.filter(p => p.person_id).map(p => [`${p.person_type}:${p.person_id}`, p.id]));
    res.json({ success: true, data: {
      positions: positions.map(p => {
        const who = p.person_id ? byKey.get(`${p.person_type}:${p.person_id}`) : null;
        return { ...p, person_name: who?.name || (p.person_id ? 'No longer active' : null), person_role: who?.role || null, person_active: !!who || !p.person_id };
      }),
      people: everyone.map(p => ({ ...p, position_id: placed.get(p.key) || null })),
      departments: [...new Set([...positions.map(p => p.department).filter(Boolean), ...Object.values(DEPT_OF_ROLE)])].sort(),
      can_manage: mayManage(req), can_attend: mayAttend(req),
    } });
  } catch (err) { fail(res, 'GET /org', err); }
});

/** A first chart from the roles and the teams: the manager on top, then each role, technicians under their Team Leader. */
router.post('/org/starter', manage, async (req, res) => {
  try {
    const W = req.workshopId;
    const [{ n }] = await query('SELECT COUNT(*) AS n FROM hr_positions WHERE workshop_id = ?', [W]);
    if (Number(n) > 0) throw bad('The org chart already has positions — add or move them by hand.', 409);
    const everyone = await people(W);
    const add = async (title, department, parentId, person = null, sort = 0) => (await execute(
      `INSERT INTO hr_positions (workshop_id, title, department, parent_id, person_type, person_id, sort_order, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [W, title.slice(0, 120), department, parentId, person?.type || null, person?.id || null, sort, req.user.id])).insertId;
    const ofRole = keys => everyone.filter(p => p.type === 'user' && keys.includes(p.role_key));
    const managers = ofRole(['general_manager', 'workshop_manager', 'admin']);
    // The top: the General Manager (or Workshop Manager), the others beneath.
    const top = managers.find(p => p.role_key === 'general_manager') || managers[0] || null;
    const topId = await add(top ? top.role : 'Workshop Manager', 'Management', null, top);
    let sort = 1;
    for (const m of managers.filter(p => p !== top)) await add(m.role, 'Management', topId, m, sort++);
    const under = async (keys, parentId) => {
      const ids = [];
      for (const p of ofRole(keys)) ids.push({ p, id: await add(p.role, DEPT_OF_ROLE[p.role_key] || 'Workshop', parentId, p, sort++) });
      return ids;
    };
    await under(['service_advisor'], topId);
    const supervisors = await under(['supervisor'], topId);
    const floorHead = supervisors[0]?.id || topId;
    const foremen = await under(['workshop_foreman'], floorHead);
    const leaderParent = foremen[0]?.id || floorHead;
    const leaders = await under(['team_leader'], leaderParent);
    await under(['quality_analyst'], floorHead);
    await under(['storekeeper', 'part_advisor'], topId);
    await under(['security_guard'], topId);
    // Everyone else on the staff, under the top.
    const done = new Set([top, ...managers].filter(Boolean).map(p => p.key));
    for (const l of [...supervisors, ...foremen, ...leaders]) done.add(l.p.key);
    for (const p of everyone.filter(x => x.type === 'user' && !done.has(x.key)
      && !['service_advisor', 'quality_analyst', 'storekeeper', 'part_advisor', 'security_guard'].includes(x.role_key))) {
      await add(p.role, DEPT_OF_ROLE[p.role_key] || 'Staff', topId, p, sort++);
    }
    // Technicians: under their Team Leader, else under the foreman / supervisor / top.
    const leaderPos = new Map(leaders.map(l => [l.p.id, l.id]));
    for (const t of everyone.filter(p => p.type === 'mechanic')) {
      await add(t.specialty ? `Technician — ${String(t.specialty).replace(/_/g, ' ')}` : 'Technician', 'Workshop',
        leaderPos.get(t.team_leader_id) || leaderParent, t, sort++);
    }
    await logAudit(W, req.user.id, 'CREATE', 'hr_positions', topId, null, { action: 'starter_chart' });
    res.status(201).json({ success: true, message: 'Org chart created from the roles and teams' });
  } catch (err) { fail(res, 'POST /org/starter', err); }
});

router.post('/positions', manage, async (req, res) => {
  try {
    const W = req.workshopId;
    const title = clean(req.body?.title, 120);
    if (!title) throw bad('Give the position a title, e.g. Service Advisor.');
    const department = clean(req.body?.department, 60);
    const parentId = req.body?.parent_id ? Number(req.body.parent_id) : null;
    if (parentId) {
      const [p] = await query('SELECT id FROM hr_positions WHERE id = ? AND workshop_id = ?', [parentId, W]);
      if (!p) throw bad('The position it reports to is not on the chart.');
    }
    let person = null;
    if (req.body?.person_type && req.body?.person_id) {
      person = await validPerson(W, req.body.person_type, req.body.person_id);
      if (!person) throw bad('That person is not an active member of staff or technician.');
      if (await heldBy(W, person.type, person.id)) throw bad(`${person.name} already has a position — use Transfer to move them.`, 409);
    }
    const [{ s }] = await query('SELECT COALESCE(MAX(sort_order), 0) + 1 AS s FROM hr_positions WHERE workshop_id = ?', [W]);
    const r = await execute(
      `INSERT INTO hr_positions (workshop_id, title, department, parent_id, person_type, person_id, sort_order, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [W, title, department, parentId, person?.type || null, person?.id || null, s, req.user.id]);
    if (person) await followTeam(W, person.type, person.id, parentId);
    await logAudit(W, req.user.id, 'CREATE', 'hr_positions', r.insertId, null, { title, department, parent_id: parentId, person: person?.key || null });
    res.status(201).json({ success: true, data: { id: r.insertId } });
  } catch (err) { fail(res, 'POST /positions', err); }
});

router.patch('/positions/:id', manage, async (req, res) => {
  try {
    const W = req.workshopId;
    const [pos] = await query('SELECT * FROM hr_positions WHERE id = ? AND workshop_id = ?', [req.params.id, W]);
    if (!pos) throw bad('Position not found.', 404);
    const sets = []; const params = [];
    if (req.body?.title !== undefined) {
      const title = clean(req.body.title, 120);
      if (!title) throw bad('The title cannot be empty.');
      sets.push('title = ?'); params.push(title);
    }
    if (req.body?.department !== undefined) { sets.push('department = ?'); params.push(clean(req.body.department, 60)); }
    if (req.body?.parent_id !== undefined) {
      const parentId = req.body.parent_id ? Number(req.body.parent_id) : null;
      if (parentId) {
        // Not under itself or under one of its own positions.
        const all = await positionsOf(W);
        if (!all.some(p => p.id === parentId)) throw bad('The position it reports to is not on the chart.');
        let cur = parentId; const seen = new Set();
        while (cur && !seen.has(cur)) {
          if (cur === pos.id) throw bad('A position cannot report to itself or to a position under it.');
          seen.add(cur); cur = all.find(p => p.id === cur)?.parent_id || null;
        }
      }
      sets.push('parent_id = ?'); params.push(parentId);
    }
    if (!sets.length) return res.json({ success: true });
    await execute(`UPDATE hr_positions SET ${sets.join(', ')} WHERE id = ? AND workshop_id = ?`, [...params, pos.id, W]);
    if (req.body?.parent_id !== undefined && pos.person_id) await followTeam(W, pos.person_type, pos.person_id, req.body.parent_id ? Number(req.body.parent_id) : null);
    await logAudit(W, req.user.id, 'UPDATE', 'hr_positions', pos.id, { title: pos.title, department: pos.department, parent_id: pos.parent_id }, req.body);
    res.json({ success: true });
  } catch (err) { fail(res, 'PATCH /positions/:id', err); }
});

router.delete('/positions/:id', manage, async (req, res) => {
  try {
    const W = req.workshopId;
    const [pos] = await query('SELECT * FROM hr_positions WHERE id = ? AND workshop_id = ?', [req.params.id, W]);
    if (!pos) throw bad('Position not found.', 404);
    await execute('UPDATE hr_positions SET parent_id = ? WHERE parent_id = ? AND workshop_id = ?', [pos.parent_id, pos.id, W]);
    await execute('DELETE FROM hr_positions WHERE id = ? AND workshop_id = ?', [pos.id, W]);
    await logAudit(W, req.user.id, 'DELETE', 'hr_positions', pos.id, pos, null);
    res.json({ success: true, message: 'Position removed — the positions under it now report one level up' });
  } catch (err) { fail(res, 'DELETE /positions/:id', err); }
});

router.post('/positions/:id/assign', manage, async (req, res) => {
  try {
    const W = req.workshopId;
    const [pos] = await query('SELECT * FROM hr_positions WHERE id = ? AND workshop_id = ?', [req.params.id, W]);
    if (!pos) throw bad('Position not found.', 404);
    if (pos.person_id) throw bad('This position is already held — use Transfer to move someone into it once it is vacant.', 409);
    const person = await validPerson(W, req.body?.person_type, req.body?.person_id);
    if (!person) throw bad('That person is not an active member of staff or technician.');
    if (await heldBy(W, person.type, person.id)) throw bad(`${person.name} already has a position — use Transfer to move them.`, 409);
    await execute('UPDATE hr_positions SET person_type = ?, person_id = ? WHERE id = ? AND workshop_id = ?', [person.type, person.id, pos.id, W]);
    await followTeam(W, person.type, person.id, pos.parent_id);
    await logAudit(W, req.user.id, 'UPDATE', 'hr_positions', pos.id, null, { assigned: person.key });
    res.json({ success: true, message: `${person.name} is now ${pos.title}` });
  } catch (err) { fail(res, 'POST /positions/:id/assign', err); }
});

router.post('/positions/:id/vacate', manage, async (req, res) => {
  try {
    const W = req.workshopId;
    const [pos] = await query('SELECT * FROM hr_positions WHERE id = ? AND workshop_id = ?', [req.params.id, W]);
    if (!pos) throw bad('Position not found.', 404);
    await execute('UPDATE hr_positions SET person_type = NULL, person_id = NULL WHERE id = ? AND workshop_id = ?', [pos.id, W]);
    await logAudit(W, req.user.id, 'UPDATE', 'hr_positions', pos.id, { person: `${pos.person_type}:${pos.person_id}` }, { vacated: true });
    res.json({ success: true, message: 'The position is vacant' });
  } catch (err) { fail(res, 'POST /positions/:id/vacate', err); }
});

/* ── Transfers ─────────────────────────────────────────────────────── */

router.get('/transfers', read, async (req, res) => {
  try {
    const where = ['t.workshop_id = ?']; const params = [req.workshopId];
    if (PERSON_TYPES.includes(req.query.person_type) && Number(req.query.person_id) > 0) {
      where.push('t.person_type = ? AND t.person_id = ?'); params.push(req.query.person_type, Number(req.query.person_id));
    }
    const rows = await query(
      `SELECT t.*, u.full_name AS created_by_name FROM hr_transfers t LEFT JOIN users u ON u.id = t.created_by
        WHERE ${where.join(' AND ')} ORDER BY t.effective_date DESC, t.id DESC LIMIT 500`, params);
    res.json({ success: true, data: rows });
  } catch (err) { fail(res, 'GET /transfers', err); }
});

router.post('/transfers', manage, async (req, res) => {
  try {
    const W = req.workshopId;
    const person = await validPerson(W, req.body?.person_type, req.body?.person_id);
    if (!person) throw bad('Choose an active member of staff or technician.');
    const date = String(req.body?.effective_date || today()).slice(0, 10);
    if (!DATE_RE.test(date)) throw bad('Give the date the transfer takes effect (YYYY-MM-DD).');
    const reason = clean(req.body?.reason, 500);
    const from = await heldBy(W, person.type, person.id);

    // Where to: a vacant position, or a new one.
    let to;
    if (req.body?.to_position_id) {
      [to] = await query('SELECT * FROM hr_positions WHERE id = ? AND workshop_id = ?', [Number(req.body.to_position_id), W]);
      if (!to) throw bad('The new position is not on the chart.');
      if (from && to.id === from.id) throw bad(`${person.name} already holds this position.`);
      if (to.person_id) throw bad(`${to.title} is held by someone else — choose a vacant position, or create a new one.`, 409);
    } else if (req.body?.new_position) {
      const np = req.body.new_position;
      const title = clean(np.title, 120);
      if (!title) throw bad('Give the new position a title.');
      const parentId = np.parent_id ? Number(np.parent_id) : null;
      if (parentId && !(await query('SELECT id FROM hr_positions WHERE id = ? AND workshop_id = ?', [parentId, W])).length) {
        throw bad('The position it reports to is not on the chart.');
      }
      const r = await execute(
        'INSERT INTO hr_positions (workshop_id, title, department, parent_id, sort_order, created_by) VALUES (?, ?, ?, ?, 0, ?)',
        [W, title, clean(np.department, 60), parentId, req.user.id]);
      [to] = await query('SELECT * FROM hr_positions WHERE id = ?', [r.insertId]);
    } else {
      throw bad('Choose the position they move to.');
    }

    const fromReports = from ? await holderName(W, from.parent_id) : null;
    const toReports = await holderName(W, to.parent_id);
    if (from) await execute('UPDATE hr_positions SET person_type = NULL, person_id = NULL WHERE id = ? AND workshop_id = ?', [from.id, W]);
    await execute('UPDATE hr_positions SET person_type = ?, person_id = ? WHERE id = ? AND workshop_id = ?', [person.type, person.id, to.id, W]);
    await followTeam(W, person.type, person.id, to.parent_id);
    const t = await execute(
      `INSERT INTO hr_transfers (workshop_id, person_type, person_id, person_name, from_position_id, from_title, from_department, from_reports_to,
                                 to_position_id, to_title, to_department, to_reports_to, effective_date, reason, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [W, person.type, person.id, person.name, from?.id || null, from?.title || null, from?.department || null, fromReports,
       to.id, to.title, to.department || null, toReports, date, reason, req.user.id]);
    await logAudit(W, req.user.id, 'CREATE', 'hr_transfers', t.insertId, from ? { position: from.title } : null, { position: to.title, effective_date: date });
    res.status(201).json({ success: true, message: `${person.name} moved to ${to.title}`, data: { id: t.insertId, to_position_id: to.id } });
  } catch (err) { fail(res, 'POST /transfers', err); }
});

/* ── Attendance ────────────────────────────────────────────────────── */

/** What a technician's attendance means for the capacity planner (technician_leave, source 'hr'). */
const LEAVE_FOR = { absent: ['other', null], leave: ['annual', null], off: ['day_off', null], half_day: ['other', 4] };
async function syncCapacity(workshopId, mechanicId, date, status, userId) {
  const ref = `att:${date}:${mechanicId}`;
  await execute("DELETE FROM technician_leave WHERE workshop_id = ? AND source = 'hr' AND external_ref = ?", [workshopId, ref]);
  const l = LEAVE_FOR[status];
  if (!l) return;
  await execute(
    `INSERT INTO technician_leave (workshop_id, mechanic_id, start_date, end_date, leave_type, hours_off, note, source, external_ref, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'hr', ?, ?)`,
    [workshopId, mechanicId, date, date, l[0], l[1], `From HR attendance (${status.replace('_', ' ')})`, ref, userId]);
}

router.get('/attendance', read, async (req, res) => {
  try {
    const W = req.workshopId;
    const date = DATE_RE.test(String(req.query.date || '')) ? req.query.date : today();
    const [everyone, records, positions, leave] = await Promise.all([
      people(W),
      query(`SELECT a.*, u.full_name AS recorded_by_name FROM hr_attendance a LEFT JOIN users u ON u.id = a.recorded_by
              WHERE a.workshop_id = ? AND a.att_date = ?`, [W, date]),
      positionsOf(W),
      // Leave booked in the capacity planner (not from this register), shown beside the technician.
      query(`SELECT mechanic_id, leave_type, hours_off FROM technician_leave
              WHERE workshop_id = ? AND ? BETWEEN start_date AND end_date AND NOT (source = 'hr' AND external_ref LIKE 'att:%')`, [W, date])
        .catch(() => []),
    ]);
    const rec = new Map(records.map(r => [`${r.person_type}:${r.person_id}`, r]));
    const pos = new Map(positions.filter(p => p.person_id).map(p => [`${p.person_type}:${p.person_id}`, p]));
    const lv = new Map(leave.map(l => [Number(l.mechanic_id), l]));
    const list = everyone.map(p => {
      const r = rec.get(p.key);
      const position = pos.get(p.key);
      return {
        ...p, title: position?.title || p.role, department: position?.department || DEPT_OF_ROLE[p.role_key] || 'Staff',
        record: r ? { status: r.status, check_in: r.check_in ? String(r.check_in).slice(0, 5) : null, check_out: r.check_out ? String(r.check_out).slice(0, 5) : null,
          note: r.note, recorded_by_name: r.recorded_by_name, updated_at: r.updated_at } : null,
        planned_leave: p.type === 'mechanic' && lv.get(p.id) ? { leave_type: lv.get(p.id).leave_type, hours_off: lv.get(p.id).hours_off } : null,
      };
    });
    const counts = Object.fromEntries(STATUSES.map(s => [s, list.filter(x => x.record?.status === s).length]));
    counts.not_recorded = list.filter(x => !x.record).length;
    res.json({ success: true, data: { date, people: list, counts, can_attend: mayAttend(req) } });
  } catch (err) { fail(res, 'GET /attendance', err); }
});

router.put('/attendance', attend, async (req, res) => {
  try {
    const W = req.workshopId;
    const date = String(req.body?.date || '').slice(0, 10);
    if (!DATE_RE.test(date)) throw bad('Give the day (YYYY-MM-DD).');
    if (date > today()) throw bad('Attendance cannot be recorded for a day that has not come yet.');
    const records = Array.isArray(req.body?.records) ? req.body.records.slice(0, 1000) : [];
    const everyone = new Map((await people(W)).map(p => [p.key, p]));
    let saved = 0, cleared = 0;
    for (const r of records) {
      const key = `${r?.person_type}:${Number(r?.person_id)}`;
      const p = everyone.get(key);
      if (!p) continue;
      const status = r.status ? String(r.status) : '';
      if (!status) {
        await execute('DELETE FROM hr_attendance WHERE workshop_id = ? AND person_type = ? AND person_id = ? AND att_date = ?', [W, p.type, p.id, date]);
        if (p.type === 'mechanic') await syncCapacity(W, p.id, date, '', req.user.id);
        cleared++;
        continue;
      }
      if (!STATUSES.includes(status)) throw bad(`Status must be one of: ${STATUSES.join(', ')}.`);
      const inT = r.check_in && TIME_RE.test(r.check_in) ? r.check_in : null;
      const outT = r.check_out && TIME_RE.test(r.check_out) ? r.check_out : null;
      if (inT && outT && outT < inT) throw bad(`${p.name}: the check-out time is before the check-in time.`);
      await execute(
        `INSERT INTO hr_attendance (workshop_id, person_type, person_id, att_date, status, check_in, check_out, note, recorded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE status = VALUES(status), check_in = VALUES(check_in), check_out = VALUES(check_out),
                                 note = VALUES(note), recorded_by = VALUES(recorded_by)`,
        [W, p.type, p.id, date, status, inT, outT, clean(r.note, 255), req.user.id]);
      if (p.type === 'mechanic') await syncCapacity(W, p.id, date, status, req.user.id);
      saved++;
    }
    await logAudit(W, req.user.id, 'UPDATE', 'hr_attendance', null, null, { date, saved, cleared });
    res.json({ success: true, message: `Attendance saved for ${date}`, data: { saved, cleared } });
  } catch (err) { fail(res, 'PUT /attendance', err); }
});

router.get('/attendance/month', read, async (req, res) => {
  try {
    const W = req.workshopId;
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? req.query.month : today().slice(0, 7);
    const [everyone, rows] = await Promise.all([
      people(W),
      query(`SELECT person_type, person_id, status, COUNT(*) AS n FROM hr_attendance
              WHERE workshop_id = ? AND att_date BETWEEN ? AND LAST_DAY(?) GROUP BY person_type, person_id, status`,
      [W, `${month}-01`, `${month}-01`]),
    ]);
    const by = new Map();
    for (const r of rows) {
      const k = `${r.person_type}:${r.person_id}`;
      if (!by.has(k)) by.set(k, Object.fromEntries(STATUSES.map(s => [s, 0])));
      by.get(k)[r.status] = Number(r.n);
    }
    res.json({ success: true, data: { month, people: everyone.map(p => ({ ...p, days: by.get(p.key) || Object.fromEntries(STATUSES.map(s => [s, 0])) })) } });
  } catch (err) { fail(res, 'GET /attendance/month', err); }
});

export default router;
