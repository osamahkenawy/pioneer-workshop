/**
 * Labour codes and the parts catalogue (13 Dec 2026): the client's LABOR
 * CODE.xlsx (operations_master) and item master (parts_catalogue), loaded by
 * scripts/import-real-data/. Staff with a login read; managers edit labour codes.
 *
 *   GET /api/catalogue/labour?make=&model=&q=&all=1&review=1&page=&limit=
 *        For a car: its model's codes (make and model matched loosely, so a
 *        "CAMRY HYBRID" finds the Camry list). all=1: every model.
 *   GET /api/catalogue/labour/models     the makes and models that have codes
 *   PUT /api/catalogue/labour/:id        { name, std_minutes, price_aed, needs_review, is_active } (managers)
 *   GET /api/catalogue/parts?q=&make=&model=&limit=
 *        By part number or description; the car's make and model rank first.
 */
import express from 'express';
import { query, execute } from '../lib/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { managerForWrites } from '../lib/access.js';
import { logAudit } from '../lib/audit.js';
import { stripMarkup } from '../lib/sanitize.js';

const router = express.Router();
router.use(authMiddleware);
router.use(managerForWrites);

const fail = (res, where, err) => {
  console.error(`[catalogue] ${where}:`, err?.message || err);
  return res.status(500).json({ success: false, message: 'Could not load the catalogue' });
};
const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const like = v => `%${clean(v).replace(/[\\%_]/g, c => `\\${c}`)}%`;

/** A labour row as the screens use it: hours and an hourly rate that give its price. */
function labourView(o) {
  const mins = o.std_minutes != null ? Number(o.std_minutes) : null;
  const price = o.price_aed != null ? Number(o.price_aed) : null;
  const hours = mins ? Math.round((mins / 60) * 100) / 100 : null;
  return {
    id: o.id, act_id: o.act_id || o.code, name: o.name, make: o.vehicle_make, model: o.vehicle_model,
    vehicle_type: o.vehicle_type, department: o.category, division: o.division, vehicle_system: o.vehicle_system,
    repair_group: o.repair_group, bill_type: o.bill_type, std_minutes: mins, hours, price_aed: price,
    // The line on an estimate: quantity × unit price = the list price.
    line: hours && price != null ? { quantity: hours, unit_price: Math.round((price / hours) * 100) / 100 }
      : price != null ? { quantity: 1, unit_price: price } : null,
    needs_review: !!o.needs_review, is_active: !!o.is_active,
  };
}

router.get('/labour/models', async (req, res) => {
  try {
    const rows = await query(
      `SELECT vehicle_make AS make, vehicle_model AS model, COUNT(*) AS codes, SUM(needs_review) AS to_review
         FROM operations_master WHERE workshop_id = ? AND is_active = 1
        GROUP BY vehicle_make, vehicle_model ORDER BY vehicle_make, vehicle_model`, [req.workshopId]);
    res.json({ success: true, data: rows.map(r => ({ ...r, codes: Number(r.codes), to_review: Number(r.to_review || 0) })) });
  } catch (err) { fail(res, 'GET /labour/models', err); }
});

router.get('/labour', async (req, res) => {
  try {
    const where = ['workshop_id = ?']; const params = [req.workshopId];
    if (req.query.inactive !== '1') where.push('is_active = 1');
    const make = clean(req.query.make); const model = clean(req.query.model);
    let matched = true;
    if (req.query.all !== '1' && (make || model)) {
      // Loose match: the list's model inside the car's model ("Camry" in "CAMRY HYBRID") or the reverse.
      const carWhere = []; const carParams = [];
      if (make) { carWhere.push('LOWER(vehicle_make) = LOWER(?)'); carParams.push(make); }
      if (model) {
        carWhere.push('(LOCATE(LOWER(vehicle_model), LOWER(?)) > 0 OR LOCATE(LOWER(?), LOWER(vehicle_model)) > 0)');
        carParams.push(model, model);
      }
      const [{ n }] = await query(`SELECT COUNT(*) AS n FROM operations_master WHERE ${[...where, ...carWhere].join(' AND ')}`, [...params, ...carParams]);
      // No codes for this car: every model's codes, flagged so the screen can say so.
      if (Number(n) > 0) { where.push(...carWhere); params.push(...carParams); } else matched = false;
    }
    if (req.query.model_exact) { where.push('vehicle_model = ?'); params.push(clean(req.query.model_exact)); }
    const q = clean(req.query.q);
    if (q) { where.push('(name LIKE ? OR act_id LIKE ? OR code LIKE ?)'); params.push(like(q), like(q), like(q)); }
    if (req.query.review === '1') where.push('needs_review = 1');
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 500);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const [{ total }] = await query(`SELECT COUNT(*) AS total FROM operations_master WHERE ${where.join(' AND ')}`, params);
    const rows = await query(
      `SELECT * FROM operations_master WHERE ${where.join(' AND ')}
        ORDER BY needs_review ASC, vehicle_make, vehicle_model, act_id LIMIT ? OFFSET ?`, [...params, limit, (page - 1) * limit]);
    res.json({ success: true, data: rows.map(labourView), total: Number(total), page, matched_car: matched });
  } catch (err) { fail(res, 'GET /labour', err); }
});

router.put('/labour/:id', async (req, res) => {
  try {
    const [old] = await query('SELECT * FROM operations_master WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    if (!old) return res.status(404).json({ success: false, message: 'Labour code not found' });
    const b = req.body || {};
    const name = b.name !== undefined ? stripMarkup(clean(b.name), 200) : old.name;
    if (!name) return res.status(422).json({ success: false, message: 'Give the job a name' });
    const mins = b.std_minutes !== undefined ? (b.std_minutes === '' || b.std_minutes === null ? null : Number(b.std_minutes)) : old.std_minutes;
    const price = b.price_aed !== undefined ? (b.price_aed === '' || b.price_aed === null ? null : Number(b.price_aed)) : old.price_aed;
    if (mins !== null && (!Number.isFinite(mins) || mins < 0 || mins > 100000)) return res.status(422).json({ success: false, message: 'Minutes must be a number' });
    if (price !== null && (!Number.isFinite(price) || price < 0 || price > 1e6)) return res.status(422).json({ success: false, message: 'Price must be an amount in AED' });
    const review = b.needs_review !== undefined ? (b.needs_review ? 1 : 0) : old.needs_review;
    const active = b.is_active !== undefined ? (b.is_active ? 1 : 0) : old.is_active;
    const hours = mins ? Math.round((mins / 60) * 100) / 100 : null;
    await execute(
      `UPDATE operations_master SET name = ?, std_minutes = ?, standard_hours = ?, price_aed = ?,
              labour_rate_override = ?, needs_review = ?, is_active = ? WHERE id = ? AND workshop_id = ?`,
      [name, mins, hours, price, hours && price != null ? Math.round((price / hours) * 100) / 100 : null, review, active, old.id, req.workshopId]);
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'labour_code.update', entityType: 'operations_master',
      entityId: old.id, oldValue: { name: old.name, std_minutes: old.std_minutes, price_aed: old.price_aed, needs_review: old.needs_review, is_active: old.is_active },
      newValue: { name, std_minutes: mins, price_aed: price, needs_review: review, is_active: active } }).catch(() => {});
    const [row] = await query('SELECT * FROM operations_master WHERE id = ?', [old.id]);
    res.json({ success: true, data: labourView(row) });
  } catch (err) {
    console.error('[catalogue] PUT /labour:', err.message);
    res.status(500).json({ success: false, message: 'Could not save the labour code' });
  }
});

router.get('/parts', async (req, res) => {
  try {
    const q = clean(req.query.q);
    if (q.length < 2) return res.json({ success: true, data: [] });
    const make = clean(req.query.make); const model = clean(req.query.model);
    const limit = Math.min(parseInt(req.query.limit, 10) || 20, 100);
    // Part numbers ignore dashes and spaces ("04465-33450" = "0446533450").
    const compact = q.replace(/[\s-]/g, '');
    const words = q.split(' ').filter(Boolean).slice(0, 6);
    const descWhere = words.map(() => '(short_desc LIKE ? OR long_desc LIKE ?)').join(' AND ');
    const rows = await query(
      `SELECT id, orbits_id, part_number, short_desc, long_desc, vehicle_make, vehicle_model, vehicle_system,
              item_type, origin, model_from, model_to, stock_unit, stock_type,
              (CASE WHEN part_number = ? THEN 0 WHEN REPLACE(REPLACE(part_number, '-', ''), ' ', '') LIKE ? THEN 1 ELSE 2 END)
              + (CASE WHEN ? <> '' AND LOWER(vehicle_make) = LOWER(?) THEN 0 ELSE 1 END)
              + (CASE WHEN ? <> '' AND vehicle_model IS NOT NULL AND LOCATE(LOWER(vehicle_model), LOWER(?)) > 0 THEN 0 ELSE 1 END) AS score
         FROM parts_catalogue
        WHERE workshop_id = ? AND is_active = 1
          AND (part_number LIKE ? OR orbits_id = ? OR REPLACE(REPLACE(part_number, '-', ''), ' ', '') LIKE ? OR (${descWhere}))
        ORDER BY score, short_desc LIMIT ?`,
      [q, `${compact.replace(/[\\%_]/g, c => `\\${c}`)}%`, make, make, model, model,
        req.workshopId, like(q), q, like(compact), ...words.flatMap(w => [like(w), like(w)]), limit]);
    res.json({ success: true, data: rows.map(({ score, ...r }) => r) });
  } catch (err) { fail(res, 'GET /parts', err); }
});

export default router;
