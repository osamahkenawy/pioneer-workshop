/**
 * Customers → Offers (13 Dec 2026): the offers shown on pioneeruae.com/offers.
 * Staff with a login read; managers add, change, hide, reorder and delete.
 *
 *   GET    /api/offers                 every offer, with its state and bookings
 *   GET    /api/offers/meta            the bookable services, for the picker
 *   POST   /api/offers                 add
 *   PUT    /api/offers/order           { ids: [..] } the website's order
 *   PUT    /api/offers/:id             change
 *   PATCH  /api/offers/:id/active      { is_active }
 *   DELETE /api/offers/:id             delete (bookings keep their link as history)
 *   POST   /api/offers/image           upload an image (multipart "file") → { url }
 *
 * The website reads the live ones from GET /api/v1/offers (lib/website-offers.js).
 */
import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { query, execute } from '../lib/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { managerForWrites } from '../lib/access.js';
import { logAudit } from '../lib/audit.js';
import { stripMarkup } from '../lib/sanitize.js';
import { validateUpload, IMAGE_KINDS } from '../lib/file-validate.js';
import { SERVICES, serviceByCode } from '../lib/website-bookings.js';
import { SLUG_RE, offerState, publicOffer, parseCodes, absoluteImage, ymd } from '../lib/website-offers.js';

const router = express.Router();
router.use(authMiddleware);
router.use(managerForWrites);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const blank = v => v === undefined || v === null || String(v).trim() === '';
const text = (v, max) => (blank(v) ? null : stripMarkup(String(v).trim(), max));

const OFFERS_DIR = path.resolve('uploads', 'offers');
if (!fs.existsSync(OFFERS_DIR)) fs.mkdirSync(OFFERS_DIR, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, OFFERS_DIR),
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => (/\.(jpe?g|png|webp)$/i.test(file.originalname)
    ? cb(null, true) : cb(new Error('Only JPG, PNG or WEBP images are allowed'))),
});

const slugify = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '')
  .trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80);

/** The staff view: the row, its state today, how it looks on the website, bookings made from it. */
function staffView(o) {
  return {
    ...o,
    starts_on: ymd(o.starts_on), ends_on: ymd(o.ends_on),
    price_aed: o.price_aed === null ? null : Number(o.price_aed),
    was_price_aed: o.was_price_aed === null ? null : Number(o.was_price_aed),
    service_codes: parseCodes(o.service_codes),
    is_active: !!o.is_active,
    image_full_url: absoluteImage(o.image_url),
    state: offerState(o),
    bookings: Number(o.bookings || 0),
    website: publicOffer(o),
  };
}

/** Checks a body; returns { row, errors }. `partial` is never used: the form sends every field. */
async function readBody(body, workshopId, id = null) {
  const errors = [];
  const row = {
    title_en: text(body.title_en, 160), title_ar: text(body.title_ar, 160),
    tag_en: text(body.tag_en, 80), tag_ar: text(body.tag_ar, 80),
    description_en: text(body.description_en, 2000), description_ar: text(body.description_ar, 2000),
    terms_en: text(body.terms_en, 500), terms_ar: text(body.terms_ar, 500),
    image_url: text(body.image_url, 500),
    cta_type: body.cta_type === 'link' ? 'link' : 'book',
    cta_label_en: text(body.cta_label_en, 60), cta_label_ar: text(body.cta_label_ar, 60),
    cta_url: text(body.cta_url, 500),
    starts_on: blank(body.starts_on) ? null : String(body.starts_on).trim(),
    ends_on: blank(body.ends_on) ? null : String(body.ends_on).trim(),
    is_active: body.is_active === false || body.is_active === 0 ? 0 : 1,
  };
  if (!row.title_en) errors.push({ field: 'title_en', message: 'Give the offer a title' });

  let slug = blank(body.slug) ? slugify(row.title_en) : String(body.slug).trim().toLowerCase();
  if (!slug || !SLUG_RE.test(slug) || slug.length > 80) {
    errors.push({ field: 'slug', message: 'Web address: lowercase letters, digits and dashes, e.g. summer-ac' });
  } else {
    const [dup] = await query('SELECT id FROM website_offers WHERE workshop_id = ? AND slug = ? AND id <> ?', [workshopId, slug, id || 0]);
    if (dup) errors.push({ field: 'slug', message: 'Another offer already uses this web address' });
  }
  row.slug = slug;

  for (const k of ['price_aed', 'was_price_aed']) {
    if (blank(body[k])) { row[k] = null; continue; }
    const n = Number(body[k]);
    if (!Number.isFinite(n) || n < 0 || n > 1e6) errors.push({ field: k, message: 'Enter an amount in AED' });
    else row[k] = Math.round(n * 100) / 100;
  }
  if (row.was_price_aed !== null && row.price_aed === null) errors.push({ field: 'price_aed', message: 'Give the offer price too, or clear the "was" price' });
  if (row.was_price_aed !== null && row.price_aed !== null && row.was_price_aed <= row.price_aed) {
    errors.push({ field: 'was_price_aed', message: 'The "was" price must be higher than the offer price' });
  }

  for (const k of ['starts_on', 'ends_on']) {
    if (row[k] && !DATE_RE.test(row[k])) errors.push({ field: k, message: 'Use a date' });
  }
  if (row.starts_on && row.ends_on && row.ends_on < row.starts_on) errors.push({ field: 'ends_on', message: 'The end date is before the start date' });

  if (row.image_url && !/^\/uploads\/offers\/[\w.-]+$/.test(row.image_url) && !/^https:\/\/[^\s]+$/i.test(row.image_url)) {
    errors.push({ field: 'image_url', message: 'Upload an image or give an https:// address' });
  }

  const codes = Array.isArray(body.service_codes) ? [...new Set(body.service_codes.map(c => String(c).trim().toLowerCase()))] : [];
  const bad = codes.filter(c => !serviceByCode(c)?.bookable);
  if (bad.length) errors.push({ field: 'service_codes', message: `Not a bookable service: ${bad.join(', ')}` });
  row.service_codes = row.cta_type === 'book' && codes.length ? JSON.stringify(codes.filter(c => !bad.includes(c))) : null;
  if (row.cta_type === 'link') {
    if (!row.cta_url) errors.push({ field: 'cta_url', message: 'Where should the button go? e.g. /fleet-management' });
    else if (!/^\/[^\s]*$/.test(row.cta_url) && !/^https:\/\/[^\s]+$/i.test(row.cta_url)) {
      errors.push({ field: 'cta_url', message: 'A path on the website (/fleet-management) or an https:// address' });
    }
  } else row.cta_url = null;

  return { row, errors };
}

const SELECT = `SELECT o.*, (SELECT COUNT(*) FROM appointments a WHERE a.offer_id = o.id AND a.workshop_id = o.workshop_id) AS bookings
                  FROM website_offers o`;

router.get('/', async (req, res) => {
  try {
    const rows = await query(`${SELECT} WHERE o.workshop_id = ? ORDER BY o.sort_order ASC, o.id ASC`, [req.workshopId]);
    res.json({ success: true, data: rows.map(staffView) });
  } catch (err) {
    console.error('[offers GET]', err.message);
    res.status(500).json({ success: false, message: 'Could not load the offers' });
  }
});

router.get('/meta', (_req, res) => {
  res.json({ success: true, data: { services: SERVICES.filter(s => s.bookable).map(s => ({ code: s.code, en: s.en, ar: s.ar })) } });
});

router.post('/image', upload.single('file'), validateUpload(IMAGE_KINDS), (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'No image received' });
  const url = `/uploads/offers/${req.file.filename}`;
  res.json({ success: true, data: { url, full_url: absoluteImage(url) } });
});

router.post('/', async (req, res) => {
  try {
    const { row, errors } = await readBody(req.body || {}, req.workshopId);
    if (errors.length) return res.status(422).json({ success: false, message: errors[0].message, errors });
    const [{ next }] = await query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS next FROM website_offers WHERE workshop_id = ?', [req.workshopId]);
    const cols = Object.keys(row);
    const r = await execute(
      `INSERT INTO website_offers (workshop_id, ${cols.join(', ')}, sort_order, created_by, updated_by)
       VALUES (?, ${cols.map(() => '?').join(', ')}, ?, ?, ?)`,
      [req.workshopId, ...cols.map(c => row[c]), next, req.user.id, req.user.id]);
    const id = r.insertId;
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'offer.create', entityType: 'website_offer', entityId: id, newValue: row }).catch(() => {});
    const [o] = await query(`${SELECT} WHERE o.id = ?`, [id]);
    res.status(201).json({ success: true, data: staffView(o) });
  } catch (err) {
    console.error('[offers POST]', err.message);
    res.status(500).json({ success: false, message: 'Could not save the offer' });
  }
});

router.put('/order', async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isInteger) : [];
  if (!ids.length) return res.status(422).json({ success: false, message: 'Send the offers in order: { ids: [..] }' });
  try {
    for (let i = 0; i < ids.length; i++) {
      await execute('UPDATE website_offers SET sort_order = ?, updated_by = ? WHERE id = ? AND workshop_id = ?', [(i + 1) * 10, req.user.id, ids[i], req.workshopId]);
    }
    res.json({ success: true });
  } catch (err) {
    console.error('[offers order]', err.message);
    res.status(500).json({ success: false, message: 'Could not save the order' });
  }
});

router.put('/:id', async (req, res) => {
  try {
    const [old] = await query('SELECT * FROM website_offers WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    if (!old) return res.status(404).json({ success: false, message: 'Offer not found' });
    const { row, errors } = await readBody(req.body || {}, req.workshopId, old.id);
    if (errors.length) return res.status(422).json({ success: false, message: errors[0].message, errors });
    const cols = Object.keys(row);
    await execute(`UPDATE website_offers SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_by = ? WHERE id = ? AND workshop_id = ?`,
      [...cols.map(c => row[c]), req.user.id, old.id, req.workshopId]);
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'offer.update', entityType: 'website_offer', entityId: old.id, oldValue: old, newValue: row }).catch(() => {});
    const [o] = await query(`${SELECT} WHERE o.id = ?`, [old.id]);
    res.json({ success: true, data: staffView(o) });
  } catch (err) {
    console.error('[offers PUT]', err.message);
    res.status(500).json({ success: false, message: 'Could not save the offer' });
  }
});

router.patch('/:id/active', async (req, res) => {
  try {
    const on = req.body?.is_active ? 1 : 0;
    const r = await execute('UPDATE website_offers SET is_active = ?, updated_by = ? WHERE id = ? AND workshop_id = ?', [on, req.user.id, req.params.id, req.workshopId]);
    if (!r.affectedRows) return res.status(404).json({ success: false, message: 'Offer not found' });
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: on ? 'offer.show' : 'offer.hide', entityType: 'website_offer', entityId: Number(req.params.id) }).catch(() => {});
    const [o] = await query(`${SELECT} WHERE o.id = ?`, [req.params.id]);
    res.json({ success: true, data: staffView(o) });
  } catch (err) {
    console.error('[offers PATCH]', err.message);
    res.status(500).json({ success: false, message: 'Could not change the offer' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const [old] = await query('SELECT * FROM website_offers WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    if (!old) return res.status(404).json({ success: false, message: 'Offer not found' });
    await execute('DELETE FROM website_offers WHERE id = ? AND workshop_id = ?', [old.id, req.workshopId]);
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'offer.delete', entityType: 'website_offer', entityId: old.id, oldValue: old }).catch(() => {});
    res.json({ success: true });
  } catch (err) {
    console.error('[offers DELETE]', err.message);
    res.status(500).json({ success: false, message: 'Could not delete the offer' });
  }
});

export default router;
