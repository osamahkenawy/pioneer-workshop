import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { query, execute } from '../lib/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { saveBase64Signature } from './uploads.js';
import { validateUpload, DOC_KINDS, sniffKind } from '../lib/file-validate.js';
import { stripMarkup } from '../lib/sanitize.js';
import { sendNotificationEmail } from '../lib/email.js';
import { logAudit } from '../lib/audit.js';
import { can } from '../lib/roles.js';
import { isTechnician } from '../lib/access.js';
import { customerAppBase } from '../lib/customer-link.js';
import { woLabel } from '../lib/status-labels.js';
import { IMAGE_COORD, DAMAGE_CODES, damageCodeOf } from '../lib/inspection-marks.js';
import { openJobCardIfReady } from '../lib/physical-inspection.js';
import { checkOdometer, ODOMETER_REQUIRED } from '../lib/intake-rules.js';

/* The paper inspection form, uploaded instead of (or as well as) filling it
 * in on screen: scans, photos of the pages or a PDF. Kept out of the public
 * uploads folder — they carry the customer's details — and read back through
 * GET /:id/documents/:docId with the staff login, or from the customer's link
 * (public-inspections.js). */
export const DOCS_DIR = path.resolve('private-uploads', 'inspections');
fs.mkdirSync(DOCS_DIR, { recursive: true });
const MAX_DOCS = 10;
const DOC_MIME = { pdf: 'application/pdf', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const privateStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, DOCS_DIR),
  filename: (_req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${path.extname(file.originalname).toLowerCase()}`),
});
const docUpload = multer({
  storage: privateStorage,
  limits: { fileSize: 15 * 1024 * 1024, files: MAX_DOCS },
  fileFilter: (_req, file, cb) => (/\.(pdf|jpe?g|png|webp)$/i.test(file.originalname)
    ? cb(null, true) : cb(new Error('Upload a PDF or a photo (JPG, PNG, WEBP).'))),
});

/* Vehicle photos taken during the physical inspection, next to the diagram
 * (on-screen form): the phone or tablet camera, or files. Kept with the paper
 * forms — private, the same JSON shape in vehicle_inspections.photos — and
 * read back with the staff login (GET /:id/photos/:photoId), from the
 * customer's link and in the customer portal. Locked once completed. */
const MAX_PHOTOS = 10;
const PHOTO_KINDS = ['jpeg', 'png', 'webp'];
const photoUpload = multer({
  storage: privateStorage,
  limits: { fileSize: 15 * 1024 * 1024, files: MAX_PHOTOS },
  fileFilter: (_req, file, cb) => (/\.(jpe?g|png|webp)$/i.test(file.originalname)
    ? cb(null, true) : cb(new Error('Add a photo (JPG, PNG or WEBP).'))),
});

/**
 * ═══════════════════════════════════════════════════════════════════
 *  Vehicle Inspection Form — the walk-around damage check
 * ═══════════════════════════════════════════════════════════════════
 *
 * Backs the visual inspection form: a car diagram the inspector taps to mark
 * where there is damage (tap a marker again to remove it), with vehicle
 * photos, done with the customer present at drop-off — the physical
 * inspection, inspection_type 'intake' (Step 3) — and again at handover
 * (Step 7).
 *
 * Markers are stored in `vehicle_inspections.marks` as JSON —
 *   [{ id, view: top|left|right|front|rear, code?, x: 0..1, y: 0..1, coord?: 'img', note }]
 * — x/y normalised. There is no damage type since 3 Nov 2026 (client
 * review): a new marker has no `code`; older ones keep theirs (DS deep
 * scratch, DD dents/dings, ... — DAMAGE_CODES) and their note, and are still
 * named wherever they are shown. With coord 'img' (every marker placed since 2026-10) they
 * are relative to the car picture, so they land on the same spot of the car
 * at any size: the staff form, its print-out, the customer's link and the job
 * sheet PDF. Without it (older markers) they are relative to the staff form's
 * view box, and are drawn as they always were. The geometry is in
 * lib/inspection-marks.js and the front end's lib/inspectionMarks.js.
 *
 * Completing an intake inspection stamps work_orders.intake_inspection_at, and
 * a joint inspection stamps joint_inspection_at, so the Customer Journey
 * checklist on the work order stays in sync without a second manual step.
 *
 * The odometer (client review, 2026-11-02): required on the physical
 * inspection — the work order's reading is taken when the form has none —
 * and never below the car's previous reading (lib/intake-rules.js; a manager
 * may still confirm a lower one, and is warned). Completing it fills the work
 * order's odometer_in when that is empty and raises the car's mileage. The
 * handover inspection keeps the odometer optional; a reading saved on any
 * inspection gets the same check.
 *
 * The walk-around ends with the customer's sign-off: on the screen at the car,
 * or — when they could not stay — from the link POST /:id/share sends them
 * (the customer's page is public-inspections.js). The link is their copy
 * either way.
 *
 * That sign-off on the physical inspection is the customer's acknowledgement
 * of the vehicle's condition, and it opens an external customer's main job
 * card (lib/physical-inspection.js): at completion when signed at the car or
 * done on the paper form, else when they sign later (here at the car, from
 * the link or in the portal). Completing and signing answer with job_card:
 * { open, number, opened_now, waiting_for_signature }.
 */

const router = express.Router();
router.use(authMiddleware);
// The walk-around is the Service Advisor's (Step 4): it carries the
// customer's contact details and can be completed, signed, shared and
// deleted. Technicians work from My Jobs and never reach it.
router.use((req, res, next) => (isTechnician(req.user)
  ? res.status(403).json({ success: false, code: 'ROLE_NOT_ALLOWED', message: 'The vehicle inspection is done by the Service Advisor.' })
  : next()));

const VIEWS = ['top', 'left', 'right', 'front', 'rear'];
// The walk-arounds done with the customer; 'qc' is the workshop's own check.
const CUSTOMER_FACING = ['intake', 'joint'];

/* The physical inspection's header — who the customer is and which car — is
 * all required to complete it (client review, 2 Nov 2026); the e-mail and
 * the estimate fields stay optional. The header is the work order's and is
 * not edited on the inspection (syncHeader). "-" and "N/A" (imported
 * accounts) are not a value. */
const REQUIRED_DETAILS = [
  ['customer_name', 'name'], ['customer_phone', 'phone number'], ['vehicle_year', 'year'],
  ['vehicle_make', 'make'], ['vehicle_model', 'model'], ['vin', 'VIN'], ['plate_number', 'plate'],
];
const blankish = v => { const s = String(v ?? '').trim(); return !s || /^[-–—.\s]*$/.test(s) || s.toUpperCase() === 'N/A'; };
/* A number the link can go to: 7–20 digits with an optional +, the spaces,
 * dashes and brackets people type ignored (the customers route's rule). */
const phoneOk = v => /^\+?\d{7,20}$/.test(String(v ?? '')
  .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660))
  .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0))
  .replace(/[\s\-().]/g, ''));
const PHONE_INVALID = { code: 'PHONE_INVALID', fields: ['customer_phone'], message: "The customer's phone number on the work order isn't a valid number — correct it on the customer's record, then complete the inspection." };
const SHARE_CHANNELS = ['whatsapp', 'email', 'link'];

/**
 * Who records an inspection — fills it in, adds photos, signs, completes,
 * deletes: the roles that open job cards (job.open), since the physical
 * inspection is what opens the job card; the joint handover check also the
 * Step 7 desk (delivery.handover) and the workshop's own QC check the QC
 * roles. Every other staff role may read it.
 */
export const mayRecord = (user, type) => can(user, 'job.open')
  || (type === 'joint' && can(user, 'delivery.handover'))
  || (type === 'qc' && can(user, 'qc.perform'));
const READ_ONLY = { success: false, code: 'ROLE_NOT_ALLOWED', message: 'The vehicle inspection is recorded by the Service Advisor or the Supervisor — your role can view it.' };
const recordGuard = async (req, res, next) => {
  try {
    const [row] = await query('SELECT inspection_type FROM vehicle_inspections WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    if (!row) return res.status(404).json({ success: false, message: 'Inspection not found' });
    return mayRecord(req.user, row.inspection_type) ? next() : res.status(403).json(READ_ONLY);
  } catch (err) {
    console.error('[VehicleInspections] Role check error:', err);
    return res.status(500).json({ success: false, message: 'Failed to check the inspection' });
  }
};

const SIGNATURE_REQUIRED_MSG = "The customer hasn't signed yet. Ask them to sign above — or, if they aren't here, send them the link to sign (below the signature box).";

const toFlag = v => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);
// A signer's name: markup and runs of whitespace dropped; the caller checks the length.
export const cleanName = v => (stripMarkup(typeof v === 'string' ? v : '', 1000) || '').replace(/\s+/g, ' ').trim();

/* A signature as drawn on a pad is a PNG (or JPEG) of a few KB. The cap and
 * the content check keep the public sign route from being a way to park
 * arbitrary files in the uploads folder. Returns what is wrong, or null. */
const SIGNATURE_MAX_BYTES = 500 * 1024;
export function signatureError(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > SIGNATURE_MAX_BYTES * 1.4 + 64) {
    return typeof dataUrl === 'string' ? 'The signature image is too large.' : 'A signature image is required.';
  }
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) return 'The signature must be a PNG or JPEG image.';
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > SIGNATURE_MAX_BYTES) return 'The signature image is too large.';
  if (sniffKind(buf) !== m[1]) return 'The signature must be a PNG or JPEG image.';
  return null;
}

/** The customer's link to the inspection — on the same customer site as the
 *  status page (lib/customer-link.js: never a localhost address in production). */
export function inspectionLinkUrl(token) {
  return `${customerAppBase()}/inspection/${token}`;
}

// The damage types (lib/inspection-marks.js), re-exported for public-inspections.js.
export { DAMAGE_CODES };

// Keeps a stray click or a malformed payload from being persisted: a marker
// on an unknown view is dropped and coordinates are clamped, since a marker
// with a bad view or x=1e9 renders nowhere. A marker needs no damage type
// (client review, 3 Nov 2026): `code` is kept only when it is a known one —
// an older marker's — and is left off otherwise.
// `coord` survives only as 'img' (relative to the car picture); any other
// value means an older, box-relative marker and is left off.
function sanitizeMarks(marks) {
  if (!Array.isArray(marks)) return [];
  return marks
    .filter(m => m && VIEWS.includes(m.view))
    .map((m, i) => ({
      id: String(m.id || `m${i + 1}`).slice(0, 40),
      view: m.view,
      ...(damageCodeOf(m) ? { code: m.code } : {}),
      x: Math.min(1, Math.max(0, Number(m.x) || 0)),
      y: Math.min(1, Math.max(0, Number(m.y) || 0)),
      ...(m.coord === IMAGE_COORD ? { coord: IMAGE_COORD } : {}),
      note: (m.note || '').toString().slice(0, 500),
    }))
    .slice(0, 500);
}

function parseMarks(row) {
  if (!row) return row;
  if (typeof row.marks === 'string') {
    try { row.marks = JSON.parse(row.marks); } catch { row.marks = []; }
  }
  row.marks = row.marks || [];
  // Uploaded documents and photos: what the screen needs, never the file's place on disk.
  row.documents = readDocs(row).map(({ file, ...d }) => d);
  row.photos = readPhotos(row).map(({ file, ...p }) => p);
  // The customer's link is handed out by GET / POST /:id/share, to the roles that send it.
  delete row.share_token;
  return row;
}

/* ── The odometer ── */
const MAX_ODOMETER = 9999999;   // as routes/work-orders.js: a stray digit, not a reading

/**
 * The reading as typed, read as routes/work-orders.js parseOdometer does: a
 * whole number of km, Arabic-Indic digits and thousands separators accepted;
 * '12.5', '1e5' and '-500' are refused rather than stored as something else.
 * { value } (null when blank) or { error }.
 */
function parseReading(v) {
  if (v === undefined || v === null) return { value: null };
  let s = String(v).trim()
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0));
  if (!s) return { value: null };
  if (/^\d{1,3}([,٬ ]\d{3})+$/.test(s)) s = s.replace(/[,٬ ]/g, '');
  if (/^-\s*\d/.test(s)) return { error: 'The odometer reading cannot be negative.' };
  if (!/^\d+$/.test(s)) return { error: 'The odometer reading must be a whole number of kilometres.' };
  if (Number(s) > MAX_ODOMETER) return { error: 'The odometer reading looks wrong — check it on the dashboard.' };
  return { value: Number(s) };
}

/** The inspection's work order, as far as the odometer goes. */
async function workOrderOf(row) {
  const [wo] = await query('SELECT id, vehicle_id, odometer_in FROM work_orders WHERE id = ? AND workshop_id = ?',
    [row.work_order_id, row.workshop_id]);
  return wo || null;
}

/**
 * A draft inspection's header is the work order's, read again whenever the
 * inspection is opened or completed: the job's contact (else the customer's
 * record), the car's details from its record and, on the physical
 * inspection, this visit's reading. It is not edited on the inspection
 * (client review, 2 Nov 2026) — a correction is made on the work order, the
 * customer or the car, and the draft follows. A completed inspection is the
 * signed record and keeps what it had. Adds work_order_odometer: the screen
 * lets the reading be typed only while the work order has none.
 */
async function syncHeader(row) {
  if (!row || row.status !== 'draft' || !row.work_order_id) return row;
  const [w] = await query(
    `SELECT wo.customer_name, wo.customer_phone, wo.customer_email, wo.odometer_in,
            c.full_name AS c_name, c.phone AS c_phone, c.email AS c_email,
            v.year AS v_year, v.make AS v_make, v.model AS v_model, v.vin AS v_vin, v.plate_number AS v_plate
       FROM work_orders wo
       LEFT JOIN customers c ON c.id = wo.customer_id
       LEFT JOIN vehicles v ON v.id = wo.vehicle_id
      WHERE wo.id = ? AND wo.workshop_id = ?`,
    [row.work_order_id, row.workshop_id]
  );
  if (!w) return row;
  const first = (...vs) => vs.map(v => (v == null ? '' : String(v).trim())).find(v => !blankish(v)) || null;
  const next = {
    customer_name: first(w.customer_name, w.c_name),
    customer_phone: first(w.customer_phone, w.c_phone),
    customer_email: first(w.customer_email, w.c_email),
    vehicle_year: w.v_year != null ? String(w.v_year) : null,
    vehicle_make: first(w.v_make),
    vehicle_model: first(w.v_model),
    // The VIN may be typed on the inspection (9 Dec 2026) when the car has none on file.
    vin: first(w.v_vin, row.vin),
    plate_number: first(w.v_plate),
  };
  if (row.inspection_type === 'intake' && w.odometer_in != null) next.odometer = Number(w.odometer_in);
  const keys = Object.keys(next).filter(k => String(next[k] ?? '') !== String(row[k] ?? ''));
  if (keys.length) {
    await execute(`UPDATE vehicle_inspections SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ? AND status = 'draft'`,
      [...keys.map(k => next[k]), row.id]);
  }
  return { ...row, ...next, work_order_odometer: w.odometer_in ?? null };
}

/**
 * Not below the car's previous reading (lib/intake-rules.js): null when the
 * reading may be saved, else { status, body }. The work order's own reading
 * passed this check when the work order took it, so the same reading is not
 * questioned again here.
 */
async function odometerCheck(reading, row, wo) {
  if (reading == null) return null;
  if (wo?.odometer_in != null && Number(wo.odometer_in) === reading) return null;
  return checkOdometer({
    reading, vehicleId: wo?.vehicle_id || row.vehicle_id, workshopId: row.workshop_id,
    workOrderId: row.work_order_id,
  });
}

// GET /api/vehicle-inspections/codes — the damage types (single source of truth)
router.get('/codes', (req, res) => {
  return res.json({ success: true, data: DAMAGE_CODES });
});

// GET /api/vehicle-inspections?work_order_id=&status=&type=
router.get('/', async (req, res) => {
  try {
    const { work_order_id, status, type } = req.query;
    const params = [req.workshopId];
    let where = 'WHERE vi.workshop_id = ?';
    if (work_order_id) { where += ' AND vi.work_order_id = ?'; params.push(work_order_id); }
    if (status)        { where += ' AND vi.status = ?';        params.push(status); }
    if (type)          { where += ' AND vi.inspection_type = ?'; params.push(type); }

    const rows = await query(
      `SELECT vi.*, wo.work_order_number
         FROM vehicle_inspections vi
         LEFT JOIN work_orders wo ON wo.id = vi.work_order_id
         ${where}
        ORDER BY vi.created_at DESC
        LIMIT 200`,
      params
    );
    return res.json({ success: true, data: rows.map(parseMarks) });
  } catch (err) {
    console.error('[VehicleInspections] List error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load inspections' });
  }
});

// GET /api/vehicle-inspections/:id
router.get('/:id', async (req, res) => {
  try {
    const [row] = await query(
      `SELECT vi.*, wo.work_order_number
         FROM vehicle_inspections vi
         LEFT JOIN work_orders wo ON wo.id = vi.work_order_id
        WHERE vi.id = ? AND vi.workshop_id = ?`,
      [req.params.id, req.workshopId]
    );
    if (!row) return res.status(404).json({ success: false, message: 'Inspection not found' });
    return res.json({ success: true, data: parseMarks(await syncHeader(row)) });
  } catch (err) {
    console.error('[VehicleInspections] Get error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load inspection' });
  }
});

/**
 * POST /api/vehicle-inspections — start an inspection for a work order.
 *
 * The header fields are pre-filled from the work order + its vehicle/customer
 * so the inspector isn't retyping the plate and VIN at the car; anything passed
 * in the body wins over the pre-fill.
 */
router.post('/', async (req, res) => {
  try {
    const { work_order_id, inspection_type = 'intake', job_card_id = null } = req.body;
    if (!work_order_id) {
      return res.status(400).json({ success: false, message: 'work_order_id is required' });
    }
    if (!['intake', 'joint', 'qc'].includes(inspection_type)) {
      return res.status(400).json({ success: false, message: 'Invalid inspection_type' });
    }

    const [wo] = await query(
      `SELECT wo.*, v.year AS v_year, v.make AS v_make, v.model AS v_model,
              v.vin AS v_vin, v.plate_number AS v_plate, v.mileage AS v_mileage
         FROM work_orders wo
         LEFT JOIN vehicles v ON v.id = wo.vehicle_id
        WHERE wo.id = ? AND wo.workshop_id = ?`,
      [work_order_id, req.workshopId]
    );
    if (!wo) return res.status(404).json({ success: false, message: 'Work order not found' });

    // One inspection of a given type per work order — reopen the existing one
    // rather than creating duplicates if the page is opened twice. This check
    // alone isn't enough: React's dev StrictMode fires the effect twice, and
    // two concurrent requests both saw "none" and both inserted. A UNIQUE key
    // on (work_order_id, inspection_type) settles the race; the insert below
    // catches the duplicate-key error and returns the winner's row.
    const returnExisting = async () => {
      const [row] = await query(
        'SELECT * FROM vehicle_inspections WHERE work_order_id = ? AND inspection_type = ? AND workshop_id = ?',
        [work_order_id, inspection_type, req.workshopId]
      );
      return row ? res.json({ success: true, data: parseMarks(await syncHeader(row)), reused: true }) : null;
    };
    const [existing] = await query(
      'SELECT id FROM vehicle_inspections WHERE work_order_id = ? AND inspection_type = ? AND workshop_id = ?',
      [work_order_id, inspection_type, req.workshopId]
    );
    if (existing) return returnExisting();
    // Viewers read an inspection that exists; they don't start one.
    if (!mayRecord(req.user, inspection_type)) {
      return res.status(403).json({ ...READ_ONLY, code: 'NOT_STARTED', message: 'The inspection has not been started yet — the Service Advisor does it with the customer.' });
    }

    const b = req.body;
    const result = await execute(
      `INSERT INTO vehicle_inspections
         (workshop_id, work_order_id, job_card_id, vehicle_id, customer_id, inspection_type,
          estimate_date, original_estimate, customer_name, customer_phone, customer_email,
          vehicle_year, vehicle_make, vehicle_model, vin, plate_number, odometer,
          service_recommended, service_accepted, marks, notes, inspected_by, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft')`,
      [
        req.workshopId, work_order_id, job_card_id, wo.vehicle_id || null, wo.customer_id || null,
        inspection_type,
        b.estimate_date || new Date().toISOString().slice(0, 10),
        b.original_estimate ?? wo.service_fee ?? null,
        b.customer_name  ?? wo.customer_name  ?? null,
        b.customer_phone ?? wo.customer_phone ?? null,
        b.customer_email ?? wo.customer_email ?? null,
        b.vehicle_year   ?? (wo.v_year != null ? String(wo.v_year) : null),
        b.vehicle_make   ?? wo.v_make  ?? null,
        b.vehicle_model  ?? wo.v_model ?? null,
        b.vin            ?? wo.v_vin   ?? null,
        b.plate_number   ?? wo.v_plate ?? null,
        // The physical inspection starts from this visit's reading, else the car's last.
        b.odometer       ?? (inspection_type === 'intake' ? wo.odometer_in : null) ?? wo.v_mileage ?? null,
        b.service_recommended ?? wo.description ?? null,
        b.service_accepted ?? null,
        JSON.stringify(sanitizeMarks(b.marks)),
        b.notes || null,
        req.user.id,
      ]
    );

    const [row] = await query('SELECT * FROM vehicle_inspections WHERE id = ?', [result.insertId]);
    return res.status(201).json({ success: true, data: parseMarks(await syncHeader(row)) });
  } catch (err) {
    // Lost the race against a concurrent create for the same work order and
    // type — hand back the row that won instead of failing the request.
    if (err.code === 'ER_DUP_ENTRY') {
      try {
        const { work_order_id, inspection_type = 'intake' } = req.body;
        const [row] = await query(
          'SELECT * FROM vehicle_inspections WHERE work_order_id = ? AND inspection_type = ? AND workshop_id = ?',
          [work_order_id, inspection_type, req.workshopId]
        );
        if (row) return res.json({ success: true, data: parseMarks(row), reused: true });
      } catch (_) { /* fall through to the 500 below */ }
    }
    console.error('[VehicleInspections] Create error:', err);
    return res.status(500).json({ success: false, message: 'Failed to create inspection' });
  }
});

// PUT /api/vehicle-inspections/:id — save the form (marks + header fields)
router.put('/:id', recordGuard, async (req, res) => {
  try {
    const [row] = await query(
      `SELECT id, workshop_id, work_order_id, vehicle_id, inspection_type, status, odometer
         FROM vehicle_inspections WHERE id = ? AND workshop_id = ?`,
      [req.params.id, req.workshopId]
    );
    if (!row) return res.status(404).json({ success: false, message: 'Inspection not found' });
    if (row.status === 'completed') return res.status(409).json({ success: false, message: 'This inspection is completed; it can no longer be changed.' });

    // Not the header (customer, car, estimate date and amount): it is the
    // work order's (syncHeader), corrected there.
    const editable = ['service_recommended', 'service_accepted', 'notes', 'job_card_id'];
    // Not signature_url: the signature is written only by PATCH /:id/signature
    // and the customer's link, which check the image and stamp signed_at / signed_via.
    const fields = [];
    const values = [];
    for (const f of editable) {
      if (req.body[f] !== undefined) { fields.push(`${f} = ?`); values.push(req.body[f] === '' ? null : req.body[f]); }
    }
    // The odometer is the work order's too; it is typed here only on the
    // physical inspection of an older job that has no reading yet (completing
    // puts it on the work order). A whole number, never below the car's
    // previous reading; blank is allowed on a draft.
    const woNow = req.body.odometer !== undefined && row.inspection_type === 'intake' ? await workOrderOf(row) : null;
    if (woNow && woNow.odometer_in == null) {
      const odo = parseReading(req.body.odometer);
      if (odo.error) return res.status(400).json({ success: false, code: 'INVALID_ODOMETER', message: odo.error });
      if (odo.value != null && odo.value !== (row.odometer == null ? null : Number(row.odometer))) {
        const chk = await odometerCheck(odo.value, row, woNow);
        if (chk?.status) return res.status(chk.status).json(chk.body);
      }
      fields.push('odometer = ?'); values.push(odo.value);
    }
    // The VIN (9 Dec 2026: "missing VIN … we can edit it in the vehicle
    // inspection, it's mandatory"): typed here when the car has none, and
    // saved on the car itself so the work order shows it too. Letters and
    // digits, 11 to 17 of them (17 for every modern car), spaces ignored.
    if (req.body.vin !== undefined && CUSTOMER_FACING.includes(row.inspection_type)) {
      const vin = String(req.body.vin ?? '').toUpperCase().replace(/[\s-]/g, '');
      if (vin && !/^[A-Z0-9]{11,17}$/.test(vin)) {
        return res.status(400).json({ success: false, code: 'INVALID_VIN', fields: ['vin'],
          message: 'The VIN is 17 letters and digits (older cars 11 or more) — check it on the registration card or the windscreen.' });
      }
      const wo = await workOrderOf(row);
      const vehicleId = wo?.vehicle_id || row.vehicle_id;
      if (vin && vehicleId) {
        const [veh] = await query('SELECT vin FROM vehicles WHERE id = ? AND workshop_id = ?', [vehicleId, req.workshopId]);
        if (veh && String(veh.vin || '').toUpperCase() !== vin) {
          await execute('UPDATE vehicles SET vin = ? WHERE id = ? AND workshop_id = ?', [vin, vehicleId, req.workshopId]);
          logAudit(req.workshopId, req.user?.id, 'UPDATE', 'vehicles', vehicleId, { vin: veh.vin || null }, { vin, via: 'vehicle_inspection' })
            .catch(() => {});
        }
      }
      fields.push('vin = ?'); values.push(vin || null);
    }
    // Filled in on screen, or done on paper and uploaded.
    if (req.body.entry_mode !== undefined) {
      if (!['form', 'document'].includes(req.body.entry_mode)) return res.status(400).json({ success: false, message: 'entry_mode must be form or document' });
      fields.push('entry_mode = ?'); values.push(req.body.entry_mode);
    }
    if (req.body.marks !== undefined) {
      fields.push('marks = ?');
      values.push(JSON.stringify(sanitizeMarks(req.body.marks)));
    }
    // The signature card: who signs, or that the customer is not at the car
    // and will sign from the link.
    if (req.body.signed_by_name !== undefined) {
      const name = cleanName(req.body.signed_by_name);
      if (name.length > 150) return res.status(400).json({ success: false, message: 'The name can be up to 150 characters.' });
      fields.push('signed_by_name = ?'); values.push(name || null);
    }
    if (req.body.customer_present !== undefined) {
      fields.push('customer_present = ?'); values.push(toFlag(req.body.customer_present));
    }
    if (!fields.length) {
      // Only header fields were sent: nothing of them is saved, and that is not an error.
      const [same] = await query('SELECT * FROM vehicle_inspections WHERE id = ?', [req.params.id]);
      return res.json({ success: true, data: parseMarks(await syncHeader(same)) });
    }

    values.push(req.params.id, req.workshopId);
    await execute(`UPDATE vehicle_inspections SET ${fields.join(', ')} WHERE id = ? AND workshop_id = ?`, values);

    const [updated] = await query('SELECT * FROM vehicle_inspections WHERE id = ?', [req.params.id]);
    return res.json({ success: true, data: parseMarks(await syncHeader(updated)) });
  } catch (err) {
    console.error('[VehicleInspections] Update error:', err);
    return res.status(500).json({ success: false, message: 'Failed to save inspection' });
  }
});

const fileList = v => {
  let d = v;
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { d = []; } }
  return Array.isArray(d) ? d : [];
};
export const readDocs = row => fileList(row?.documents);
export const readPhotos = row => fileList(row?.photos);

/** Stream one uploaded file (a page of the paper form, a photo) — here with the staff login, from the customer's link and in the portal. */
export function sendDocument(res, doc) {
  if (!doc || !/^[\w.-]+$/.test(doc.file || '')) return res.status(404).json({ success: false, message: 'Document not found' });
  res.setHeader('Content-Type', doc.type || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${String(doc.name).replace(/[^\w. -]/g, '_')}"`);
  return res.sendFile(path.join(DOCS_DIR, doc.file), err => {
    if (err && !res.headersSent) res.status(404).json({ success: false, message: 'Document not found' });
  });
}

/**
 * POST /api/vehicle-inspections/:id/documents — upload the paper inspection
 * form (multipart, field "files", up to 10 files of 15 MB: PDF, JPG, PNG,
 * WEBP). Content is checked, not just the extension.
 */
router.post('/:id/documents', recordGuard, (req, res, next) => docUpload.array('files', MAX_DOCS)(req, res, err => {
  if (err) return res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE' ? 'Each file can be up to 15 MB.' : err.message });
  next();
}), validateUpload(DOC_KINDS, { field: 'files' }), async (req, res) => {
  const files = req.files || [];
  const discard = () => Promise.all(files.map(f => fs.promises.unlink(f.path).catch(() => {})));
  try {
    if (!files.length) return res.status(400).json({ success: false, message: 'Choose a file to upload.' });
    const [row] = await query('SELECT id, status, documents FROM vehicle_inspections WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    if (!row) { await discard(); return res.status(404).json({ success: false, message: 'Inspection not found' }); }
    if (row.status === 'completed') { await discard(); return res.status(409).json({ success: false, message: 'This inspection is completed; it can no longer be changed.' }); }
    const docs = readDocs(row);
    if (docs.length + files.length > MAX_DOCS) { await discard(); return res.status(400).json({ success: false, message: `Up to ${MAX_DOCS} files per inspection.` }); }
    for (const f of files) {
      docs.push({
        id: crypto.randomBytes(6).toString('hex'),
        name: String(f.originalname).slice(0, 200),
        type: DOC_MIME[f.detectedKind] || f.mimetype,
        size: f.size,
        file: path.basename(f.path),
        uploaded_at: new Date().toISOString(),
        uploaded_by: req.user?.id || null,
      });
    }
    await execute("UPDATE vehicle_inspections SET documents = ?, entry_mode = 'document' WHERE id = ? AND workshop_id = ?",
      [JSON.stringify(docs), row.id, req.workshopId]);
    const [updated] = await query('SELECT * FROM vehicle_inspections WHERE id = ?', [row.id]);
    return res.status(201).json({ success: true, data: parseMarks(updated) });
  } catch (err) {
    await discard();
    console.error('[VehicleInspections] Document upload error:', err);
    return res.status(500).json({ success: false, message: 'Failed to upload the document' });
  }
});

/** GET /api/vehicle-inspections/:id/documents/:docId — the file itself (staff login). */
router.get('/:id/documents/:docId', async (req, res) => {
  try {
    const [row] = await query('SELECT documents FROM vehicle_inspections WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    return sendDocument(res, readDocs(row).find(d => d.id === req.params.docId));
  } catch (err) {
    console.error('[VehicleInspections] Document read error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load the document' });
  }
});

/** DELETE /api/vehicle-inspections/:id/documents/:docId — remove an upload (not after completion). */
router.delete('/:id/documents/:docId', recordGuard, async (req, res) => {
  try {
    const [row] = await query('SELECT id, status, documents FROM vehicle_inspections WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    if (!row) return res.status(404).json({ success: false, message: 'Inspection not found' });
    if (row.status === 'completed') return res.status(409).json({ success: false, message: 'This inspection is completed; it can no longer be changed.' });
    const docs = readDocs(row);
    const doc = docs.find(d => d.id === req.params.docId);
    if (!doc) return res.status(404).json({ success: false, message: 'Document not found' });
    await execute('UPDATE vehicle_inspections SET documents = ? WHERE id = ?', [JSON.stringify(docs.filter(d => d !== doc)), row.id]);
    if (/^[\w.-]+$/.test(doc.file || '')) await fs.promises.unlink(path.join(DOCS_DIR, doc.file)).catch(() => {});
    const [updated] = await query('SELECT * FROM vehicle_inspections WHERE id = ?', [row.id]);
    return res.json({ success: true, data: parseMarks(updated) });
  } catch (err) {
    console.error('[VehicleInspections] Document delete error:', err);
    return res.status(500).json({ success: false, message: 'Failed to remove the document' });
  }
});

/**
 * POST /api/vehicle-inspections/:id/photos — vehicle photos on the on-screen
 * form (multipart, field "files": up to 10 photos per inspection, 15 MB each,
 * JPG / PNG / WEBP; content checked, not just the extension). Not after
 * completion, and not on a paper-form inspection (its upload carries them).
 */
router.post('/:id/photos', recordGuard, (req, res, next) => photoUpload.array('files', MAX_PHOTOS)(req, res, err => {
  if (err) return res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE' ? 'Each photo can be up to 15 MB.' : err.message });
  next();
}), validateUpload(PHOTO_KINDS, { field: 'files' }), async (req, res) => {
  const files = req.files || [];
  const discard = () => Promise.all(files.map(f => fs.promises.unlink(f.path).catch(() => {})));
  try {
    if (!files.length) return res.status(400).json({ success: false, message: 'Choose a photo to add.' });
    const [row] = await query('SELECT id, status, entry_mode, photos FROM vehicle_inspections WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    if (!row) { await discard(); return res.status(404).json({ success: false, message: 'Inspection not found' }); }
    if (row.status === 'completed') { await discard(); return res.status(409).json({ success: false, message: 'This inspection is completed; it can no longer be changed.' }); }
    if (row.entry_mode === 'document') {
      await discard();
      return res.status(409).json({ success: false, code: 'PAPER_FORM', message: 'This inspection is recorded on the paper form — upload the photos with it, or switch to filling it in on screen.' });
    }
    const photos = readPhotos(row);
    if (photos.length + files.length > MAX_PHOTOS) { await discard(); return res.status(400).json({ success: false, message: `Up to ${MAX_PHOTOS} photos per inspection.` }); }
    for (const f of files) {
      photos.push({
        id: crypto.randomBytes(6).toString('hex'),
        name: String(f.originalname).slice(0, 200),
        type: DOC_MIME[f.detectedKind] || f.mimetype,
        size: f.size,
        file: path.basename(f.path),
        uploaded_at: new Date().toISOString(),
        uploaded_by: req.user?.id || null,
      });
    }
    await execute('UPDATE vehicle_inspections SET photos = ? WHERE id = ? AND workshop_id = ?', [JSON.stringify(photos), row.id, req.workshopId]);
    const [updated] = await query('SELECT * FROM vehicle_inspections WHERE id = ?', [row.id]);
    return res.status(201).json({ success: true, data: parseMarks(updated) });
  } catch (err) {
    await discard();
    console.error('[VehicleInspections] Photo upload error:', err);
    return res.status(500).json({ success: false, message: 'Failed to add the photo' });
  }
});

/** GET /api/vehicle-inspections/:id/photos/:photoId — the photo itself (staff login). */
router.get('/:id/photos/:photoId', async (req, res) => {
  try {
    const [row] = await query('SELECT photos FROM vehicle_inspections WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    return sendDocument(res, readPhotos(row).find(p => p.id === req.params.photoId));
  } catch (err) {
    console.error('[VehicleInspections] Photo read error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load the photo' });
  }
});

/** DELETE /api/vehicle-inspections/:id/photos/:photoId — remove a photo (not after completion). */
router.delete('/:id/photos/:photoId', recordGuard, async (req, res) => {
  try {
    const [row] = await query('SELECT id, status, photos FROM vehicle_inspections WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    if (!row) return res.status(404).json({ success: false, message: 'Inspection not found' });
    if (row.status === 'completed') return res.status(409).json({ success: false, message: 'This inspection is completed; it can no longer be changed.' });
    const photos = readPhotos(row);
    const photo = photos.find(p => p.id === req.params.photoId);
    if (!photo) return res.status(404).json({ success: false, message: 'Photo not found' });
    await execute('UPDATE vehicle_inspections SET photos = ? WHERE id = ?', [JSON.stringify(photos.filter(p => p !== photo)), row.id]);
    if (/^[\w.-]+$/.test(photo.file || '')) await fs.promises.unlink(path.join(DOCS_DIR, photo.file)).catch(() => {});
    const [updated] = await query('SELECT * FROM vehicle_inspections WHERE id = ?', [row.id]);
    return res.json({ success: true, data: parseMarks(updated) });
  } catch (err) {
    console.error('[VehicleInspections] Photo delete error:', err);
    return res.status(500).json({ success: false, message: 'Failed to remove the photo' });
  }
});

/**
 * Where the work order's main job card stands after the physical inspection
 * was completed or signed — opened if the customer's acknowledgement now
 * allows it (lib/physical-inspection.js; the floor is told when it opens).
 * Never throws: the inspection is saved whatever happens here.
 */
async function jobCardAfter(row, userId) {
  if (row.inspection_type !== 'intake') return null;
  try {
    const r = await openJobCardIfReady({ workOrderId: row.work_order_id, workshopId: row.workshop_id, userId });
    return {
      open: r.opened,
      number: r.jobCard?.job_card_number || null,
      opened_now: r.opened && r.reason === null,
      waiting_for_signature: r.reason === 'PHYSICAL_INSPECTION_REQUIRED',
    };
  } catch (err) {
    console.error('[VehicleInspections] Job card after the inspection failed:', err.message);
    return null;
  }
}

/**
 * PATCH /api/vehicle-inspections/:id/complete — sign the inspection off.
 * Body (optional): { customer_present: false, send_link: true } — the customer
 * is not at the car and the screen sends them the link to sign straight after
 * (POST /:id/share). There is no "not present" without the link (client
 * feedback, 9 Dec 2026): the customer signs at the car or is sent the link.
 * Also stamps the matching Customer Journey checkpoint on the work order, and
 * a physical inspection signed at the car or done on paper opens an external
 * customer's job card (response job_card, see jobCardAfter()).
 * The physical inspection needs the odometer, never below the car's
 * previous reading (400 ODOMETER_REQUIRED / ODOMETER_BELOW_LAST).
 */
router.patch('/:id/complete', recordGuard, async (req, res) => {
  try {
    let [row] = await query(
      'SELECT * FROM vehicle_inspections WHERE id = ? AND workshop_id = ?',
      [req.params.id, req.workshopId]
    );
    if (!row) return res.status(404).json({ success: false, message: 'Inspection not found' });
    // What the work order says now is what the customer signs.
    row = await syncHeader(row);
    // A second call (a double click, a retry) changes nothing: completed_at and
    // inspected_by are on the customer's copy and decide who hears it was signed.
    if (row.status === 'completed') return res.json({ success: true, data: parseMarks(row), already_completed: true, job_card: await jobCardAfter(row, req.user.id) });
    if (row.entry_mode === 'document' && !readDocs(row).length) {
      return res.status(400).json({ success: false, code: 'DOCUMENT_REQUIRED', message: 'Upload the inspection form first (PDF or photos), or switch to filling it in on screen.' });
    }
    // Filled in on screen, the walk-around ends with the customer's signature
    // (the paper form carries its own). Unsigned only when the customer is not
    // at the car — they sign from the link instead (POST /:id/share).
    // The physical inspection's header must be complete: who the customer is and which car.
    if (row.inspection_type === 'intake') {
      const missing = REQUIRED_DETAILS.filter(([k]) => blankish(row[k]));
      if (missing.length) {
        return res.status(400).json({
          success: false, code: 'INSPECTION_DETAILS_REQUIRED', fields: missing.map(([k]) => k),
          message: `Missing on the work order: ${missing.map(([, l]) => l).join(', ')}. Add ${missing.length > 1 ? 'them' : 'it'} to the work order (its customer and car), then complete the inspection.`,
        });
      }
      if (!phoneOk(row.customer_phone)) return res.status(400).json({ success: false, ...PHONE_INVALID });
    }
    // Unsigned only with the link to sign going to the customer (send_link);
    // a stale "not present" saved on the row no longer lets it through.
    const sendsLink = req.body?.send_link === true || req.body?.send_link === 1 || req.body?.send_link === '1';
    const customerPresent = req.body?.customer_present !== undefined && !toFlag(req.body.customer_present) && sendsLink ? 0 : 1;
    if (row.entry_mode !== 'document' && CUSTOMER_FACING.includes(row.inspection_type) && customerPresent && !row.signature_url) {
      return res.status(400).json({ success: false, code: 'SIGNATURE_REQUIRED', message: SIGNATURE_REQUIRED_MSG });
    }
    // The physical inspection records the odometer (client review, 2 Nov
    // 2026): the form's reading, else the work order's; none at all is
    // refused, and so is one below the car's previous reading. The handover
    // inspection keeps it optional.
    let odometer = row.odometer == null ? null : Number(row.odometer);
    let wo = null;
    if (row.inspection_type === 'intake') {
      wo = await workOrderOf(row);
      if (odometer == null && wo?.odometer_in != null) odometer = Number(wo.odometer_in);
      if (odometer == null) return res.status(400).json({ success: false, ...ODOMETER_REQUIRED });
      const chk = await odometerCheck(odometer, row, wo);
      if (chk?.status) return res.status(chk.status).json(chk.body);
    }

    await execute(
      `UPDATE vehicle_inspections
          SET status = 'completed', completed_at = NOW(), inspected_by = ?, customer_present = ?, odometer = ?
        WHERE id = ? AND workshop_id = ?`,
      [req.user.id, customerPresent, odometer, req.params.id, req.workshopId]
    );

    // The reading goes on the work order when it has none yet (a booking or
    // an enquiry can become the visit without one), and the car's own
    // mileage rises to it — never winds back (as routes/work-orders.js).
    if (row.inspection_type === 'intake') {
      try {
        await execute('UPDATE work_orders SET odometer_in = ? WHERE id = ? AND workshop_id = ? AND odometer_in IS NULL',
          [odometer, row.work_order_id, req.workshopId]);
        const vehicleId = wo?.vehicle_id || row.vehicle_id;
        if (vehicleId) {
          await execute('UPDATE vehicles SET mileage = GREATEST(COALESCE(mileage, 0), ?) WHERE id = ? AND workshop_id = ?',
            [odometer, vehicleId, req.workshopId]);
        }
      } catch (e) {
        console.error('[VehicleInspections] Odometer to the work order failed:', e.message);
      }
    }

    // Keep the work order's journey checklist in step with the inspection
    const journeyColumn = row.inspection_type === 'joint' ? 'joint_inspection_at'
                        : row.inspection_type === 'intake' ? 'intake_inspection_at'
                        : null;
    if (journeyColumn) {
      try {
        await execute(
          `UPDATE work_orders SET ${journeyColumn} = NOW()
            WHERE id = ? AND workshop_id = ? AND ${journeyColumn} IS NULL`,
          [row.work_order_id, req.workshopId]
        );
      } catch (e) {
        console.error('[VehicleInspections] Journey stamp failed:', e.message);
      }
    }

    // Auto-advance the work order's status now that a walk-around has been
    // signed off. Only nudges by one step and only from the safe states —
    // staff can still change it through the normal status controls.
    //  intake  : pending     \u2192 confirmed  ("Inspected": the physical inspection, Step 3)
    //  joint   : in_progress \u2192 inspection ("Quality check", Step 7.1)
    // The log notes use the shared status words (lib/status-labels.js).
    try {
      if (row.inspection_type === 'intake') {
        const bump = await execute(
          `UPDATE work_orders
              SET status = 'confirmed'
            WHERE id = ? AND workshop_id = ? AND status = 'pending'`,
          [row.work_order_id, req.workshopId]
        );
        if (bump?.affectedRows > 0) {
          await execute(
            'INSERT INTO work_order_status_logs (work_order_id, status, changed_by, note, created_at) VALUES (?, ?, ?, ?, NOW())',
            [row.work_order_id, 'confirmed', req.user.id,
              `${woLabel('confirmed')} — physical inspection completed${customerPresent ? '' : ', customer signs from the link'}`]
          );
        }
      } else if (row.inspection_type === 'joint') {
        const bump = await execute(
          `UPDATE work_orders
              SET status = 'inspection'
            WHERE id = ? AND workshop_id = ? AND status = 'in_progress'`,
          [row.work_order_id, req.workshopId]
        );
        if (bump?.affectedRows > 0) {
          await execute(
            'INSERT INTO work_order_status_logs (work_order_id, status, changed_by, note, created_at) VALUES (?, ?, ?, ?, NOW())',
            [row.work_order_id, 'inspection', req.user.id, `${woLabel('inspection')} — handover walk-around signed off`]
          );
        }
      }
    } catch (e) {
      console.error('[VehicleInspections] Auto-status bump failed:', e.message);
    }

    const [updated] = await query('SELECT * FROM vehicle_inspections WHERE id = ?', [req.params.id]);
    const jobCard = await jobCardAfter(updated, req.user.id);
    return res.json({ success: true, data: parseMarks(updated), job_card: jobCard });
  } catch (err) {
    console.error('[VehicleInspections] Complete error:', err);
    return res.status(500).json({ success: false, message: 'Failed to complete inspection' });
  }
});

/**
 * PATCH /api/vehicle-inspections/:id/signature — customer sign-off at the car.
 * Body: { signature: "data:image/png;base64,...", name?: "who signed" }
 *
 * Stored against the inspection only. Deliberately does NOT touch
 * work_orders.signature_url, which is the completion/handover signature —
 * the walk-around sign-off is a different signature at a different moment.
 *
 * Before completion it can be redone. After completion it can still be
 * captured once, if the inspection was completed unsigned — never replaced;
 * that signature acknowledges a completed physical inspection and opens an
 * external customer's job card (response job_card).
 */
router.patch('/:id/signature', recordGuard, async (req, res) => {
  try {
    const { signature } = req.body;
    const bad = signatureError(signature);
    if (bad) return res.status(400).json({ success: false, message: bad });
    const name = cleanName(req.body.name);
    if (name.length > 150) return res.status(400).json({ success: false, message: 'The name can be up to 150 characters.' });
    const [row] = await query(
      'SELECT id, workshop_id, work_order_id, inspection_type, status, signature_url FROM vehicle_inspections WHERE id = ? AND workshop_id = ?',
      [req.params.id, req.workshopId]
    );
    if (!row) return res.status(404).json({ success: false, message: 'Inspection not found' });
    const locked = row.status === 'completed';
    if (locked && row.signature_url) {
      return res.status(409).json({ success: false, code: 'SIGNATURE_LOCKED', message: 'The customer has already signed this inspection.' });
    }

    const url = await saveBase64Signature(signature, `insp${row.id}`);
    // Completed: only if still unsigned — the customer may be signing from the link at the same moment.
    const result = await execute(
      `UPDATE vehicle_inspections
          SET signature_url = ?, signed_at = NOW(), signed_via = 'on_site', customer_present = 1,
              signed_by_name = COALESCE(?, signed_by_name)
        WHERE id = ? AND workshop_id = ?${locked ? ' AND signature_url IS NULL' : ''}`,
      [url, name || null, row.id, req.workshopId]);
    if (!result.affectedRows) {
      return res.status(409).json({ success: false, code: 'SIGNATURE_LOCKED', message: 'The customer has already signed this inspection.' });
    }

    const [updated] = await query('SELECT * FROM vehicle_inspections WHERE id = ?', [row.id]);
    const jobCard = locked ? await jobCardAfter(updated, req.user.id) : null;
    return res.json({ success: true, url, data: parseMarks(updated), job_card: jobCard });
  } catch (err) {
    console.error('[VehicleInspections] Signature error:', err);
    return res.status(500).json({ success: false, message: 'Failed to save signature' });
  }
});

/* ── The customer's copy: a link by WhatsApp or e-mail ─────────────────── */

// Who the link goes to: the work order's customer, as on the job card.
async function loadForShare(id, workshopId) {
  const [row] = await query(
    `SELECT vi.*, wo.work_order_number, wo.status AS wo_status,
            TIMESTAMPDIFF(SECOND, vi.shared_at, NOW()) AS shared_secs_ago,
            COALESCE(NULLIF(wo.customer_email, ''), NULLIF(c.email, ''), NULLIF(vi.customer_email, '')) AS to_email,
            COALESCE(NULLIF(wo.customer_phone, ''), NULLIF(c.phone, ''), NULLIF(vi.customer_phone, '')) AS to_phone
       FROM vehicle_inspections vi
       JOIN work_orders wo ON wo.id = vi.work_order_id
       LEFT JOIN customers c ON c.id = wo.customer_id
      WHERE vi.id = ? AND vi.workshop_id = ?`,
    [id, workshopId]
  );
  return row;
}

/* wa.me wants the number in international form, digits only. Numbers on file
 * are often local ("050 123 4567") — those are the UAE's, as customers.js
 * normalizePhone reads them. */
const waDigits = (phone) => {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  else if (/^0\d{8,9}$/.test(d)) d = '971' + d.slice(1);
  if (/^9710\d{8,9}$/.test(d)) d = '971' + d.slice(4);   // +971 050…, trunk zero kept
  return d.length >= 8 ? d : '';
};

/** Who sends the customer their copy: the advisor's desk (estimates, handover), managers, or whoever did the walk-around. */
const canSend = (user, row) => can(user, 'estimate.raise') || can(user, 'delivery.handover') || (!!user && row.inspected_by === user.id);
const NOT_ALLOWED = { success: false, code: 'ROLE_NOT_ALLOWED', message: "Your role can't send the inspection to the customer — ask the Service Advisor." };

/** GET /api/vehicle-inspections/:id/share — where the link stands, and which channels can reach the customer. */
router.get('/:id/share', async (req, res) => {
  try {
    const row = await loadForShare(req.params.id, req.workshopId);
    if (!row) return res.status(404).json({ success: false, message: 'Inspection not found' });
    const canShare = canSend(req.user, row);
    return res.json({
      success: true,
      data: {
        url: row.share_token && canShare ? inspectionLinkUrl(row.share_token) : null,
        shared_at: row.shared_at, shared_via: row.shared_via,
        can_send: canShare,
        can_email: !!row.to_email, can_whatsapp: !!waDigits(row.to_phone),
        work_order_cancelled: row.wo_status === 'cancelled',
        // Closed at pickup: the link stays as their copy but is no longer signed there.
        job_closed: row.wo_status === 'completed',
      },
    });
  } catch (err) {
    console.error('[VehicleInspections] Share status error:', err);
    return res.status(500).json({ success: false, message: 'Failed to load the link' });
  }
});

/**
 * POST /api/vehicle-inspections/:id/share — send the customer their copy.
 * Body: { channel: 'whatsapp' | 'email' | 'link' }
 *
 * Completed inspections only. The link is made the first time and reused, so
 * every message the customer gets opens the same page. 'whatsapp' returns a
 * wa.me link for the screen to open (the message is sent from the advisor's
 * WhatsApp); 'email' sends it from here; 'link' is the copy button.
 * Sent by the advisor's desk, a manager or whoever did the walk-around
 * (canSend); the same e-mail is not sent twice within a minute.
 */
router.post('/:id/share', async (req, res) => {
  try {
    const channel = req.body?.channel;
    if (!SHARE_CHANNELS.includes(channel)) {
      return res.status(400).json({ success: false, message: 'channel must be whatsapp, email or link' });
    }
    const row = await loadForShare(req.params.id, req.workshopId);
    if (!row) return res.status(404).json({ success: false, message: 'Inspection not found' });
    if (!canSend(req.user, row)) return res.status(403).json(NOT_ALLOWED);
    if (!CUSTOMER_FACING.includes(row.inspection_type)) {
      return res.status(400).json({ success: false, message: 'Only the intake and handover inspections are sent to the customer.' });
    }
    if (row.status !== 'completed') {
      return res.status(409).json({ success: false, code: 'NOT_COMPLETED', message: 'Complete the inspection first, then send it to the customer.' });
    }
    // The customer's page closes for a cancelled job (public-inspections.js), so there is nothing to send.
    if (row.wo_status === 'cancelled') {
      return res.status(409).json({ success: false, code: 'WORK_ORDER_CANCELLED', message: 'This work order is cancelled — the inspection is no longer sent to the customer.' });
    }
    if (channel === 'email' && !row.to_email) {
      return res.status(400).json({ success: false, code: 'NO_EMAIL', message: 'No e-mail on file for this customer — send it by WhatsApp, or copy the link.' });
    }
    if (channel === 'email' && row.shared_via === 'email' && row.shared_secs_ago != null && row.shared_secs_ago < 60) {
      return res.status(429).json({ success: false, code: 'JUST_SENT', message: 'The e-mail was just sent — wait a minute before sending it again.' });
    }

    // Made once; a second send (or two at once) keeps the first token.
    await execute('UPDATE vehicle_inspections SET share_token = COALESCE(share_token, ?) WHERE id = ?',
      [crypto.randomBytes(32).toString('base64url'), row.id]);
    const [{ share_token: token }] = await query('SELECT share_token FROM vehicle_inspections WHERE id = ?', [row.id]);
    const url = inspectionLinkUrl(token);

    const handover = row.inspection_type === 'joint';
    const jobClosed = row.wo_status === 'completed';
    // As the customer's page decides (public-inspections.js canSign).
    const toSign = row.entry_mode !== 'document' && !row.signature_url && !jobClosed;
    const plate = stripMarkup(row.plate_number || '', 30);
    const vehicle = plate ? `your vehicle (${plate})` : 'your vehicle';
    // The customer's words for the two walk-arounds: check-in (intake) and handover.
    // WO-… is the work order; "job card" is the JC-… the workshop opens later.
    const moment = handover ? 'at handover' : 'at check-in';

    if (channel === 'email') {
      const sent = await sendNotificationEmail({
        to: row.to_email,
        tenantId: req.workshopId,
        subject: `Vehicle inspection — ${row.work_order_number}`,
        title: `Your vehicle ${moment}`,
        body: `Here is the inspection of ${vehicle} ${moment}, work order ${row.work_order_number}: ` +
          'the condition we recorded, with any damage marked. ' +
          (toSign ? 'Please check it and sign to confirm.' : 'Keep this link as your copy.'),
        ctaText: toSign ? 'View and sign' : 'View the inspection',
        ctaUrl: url,
      });
      if (!sent?.success) {
        return res.status(502).json({ success: false, code: 'EMAIL_FAILED', message: 'The e-mail could not be sent — send it by WhatsApp, or copy the link.', url });
      }
    }

    await execute('UPDATE vehicle_inspections SET shared_at = NOW(), shared_via = ? WHERE id = ?', [channel, row.id]);
    await logAudit({
      workshopId: req.workshopId, userId: req.user?.id, action: 'SHARE', entityType: 'vehicle_inspections',
      entityId: row.id, newValue: { channel },
    });

    const out = { success: true, url, emailed: channel === 'email', job_closed: jobClosed };
    if (channel === 'whatsapp') {
      // No number on file: wa.me without one lets the advisor pick the chat.
      const phone = waDigits(row.to_phone);
      const text = `The inspection of ${vehicle} ${moment} (work order ${row.work_order_number}) is ready. ` +
        `${toSign ? 'Please check it and sign to confirm' : 'Your copy'}: ${url}`;
      out.whatsapp_url = `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
      if (!phone) out.message = 'No phone number on file — choose the chat in WhatsApp.';
    } else if (channel === 'email') {
      out.message = `Sent to ${row.to_email}`;
    }
    const [updated] = await query('SELECT * FROM vehicle_inspections WHERE id = ?', [row.id]);
    out.data = parseMarks(updated);
    return res.json(out);
  } catch (err) {
    console.error('[VehicleInspections] Share error:', err);
    return res.status(500).json({ success: false, message: 'Failed to send the inspection' });
  }
});

/**
 * POST /api/vehicle-inspections/:id/share/reset — a new link, for when the
 * old one went to the wrong chat. The old link stops working, and a signature
 * made from it comes off too (whoever held the link could sign under any
 * name), so the customer signs again: at the car, from the new link or in
 * the portal. A signature taken at the car ('on_site') or by the customer in
 * the customer portal under their own login ('portal') stays. The next send
 * makes the new link.
 */
router.post('/:id/share/reset', async (req, res) => {
  try {
    const row = await loadForShare(req.params.id, req.workshopId);
    if (!row) return res.status(404).json({ success: false, message: 'Inspection not found' });
    if (!canSend(req.user, row)) return res.status(403).json(NOT_ALLOWED);

    // One statement, so a signature landing from the old link meanwhile comes
    // off with it. signed_via goes last: MySQL applies the SET list in order.
    await execute(
      `UPDATE vehicle_inspections
          SET share_token = NULL, shared_at = NULL, shared_via = NULL,
              signature_url  = IF(signed_via = 'link', NULL, signature_url),
              signed_at      = IF(signed_via = 'link', NULL, signed_at),
              signed_by_name = IF(signed_via = 'link', NULL, signed_by_name),
              signed_via     = IF(signed_via = 'link', NULL, signed_via)
        WHERE id = ? AND workshop_id = ?`,
      [row.id, req.workshopId]
    );
    const signatureCleared = row.signed_via === 'link';
    await logAudit({
      workshopId: req.workshopId, userId: req.user?.id, action: 'RESET_LINK', entityType: 'vehicle_inspections', entityId: row.id,
      oldValue: {
        shared_via: row.shared_via, shared_at: row.shared_at,
        ...(signatureCleared ? { signature_url: row.signature_url, signed_at: row.signed_at, signed_by_name: row.signed_by_name } : {}),
      },
    });

    const [updated] = await query('SELECT * FROM vehicle_inspections WHERE id = ?', [row.id]);
    return res.json({ success: true, signature_cleared: signatureCleared, data: parseMarks(updated) });
  } catch (err) {
    console.error('[VehicleInspections] Share reset error:', err);
    return res.status(500).json({ success: false, message: 'Failed to reset the link' });
  }
});

// DELETE /api/vehicle-inspections/:id — discard a draft
router.delete('/:id', recordGuard, async (req, res) => {
  try {
    const [row] = await query(
      'SELECT id, status, documents, photos FROM vehicle_inspections WHERE id = ? AND workshop_id = ?',
      [req.params.id, req.workshopId]
    );
    if (!row) return res.status(404).json({ success: false, message: 'Inspection not found' });
    if (row.status === 'completed') {
      return res.status(400).json({ success: false, message: 'A completed inspection cannot be deleted' });
    }
    await execute('DELETE FROM vehicle_inspections WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    // Its uploads go with it.
    for (const f of [...readDocs(row), ...readPhotos(row)]) {
      if (/^[\w.-]+$/.test(f.file || '')) await fs.promises.unlink(path.join(DOCS_DIR, f.file)).catch(() => {});
    }
    return res.json({ success: true });
  } catch (err) {
    console.error('[VehicleInspections] Delete error:', err);
    return res.status(500).json({ success: false, message: 'Failed to delete inspection' });
  }
});

export default router;
