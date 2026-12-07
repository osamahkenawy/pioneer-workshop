/**
 * /api/dvi — the digital vehicle inspection (WS2 2A.4.1-2A.4.3).
 *
 * A checklist done on the tablet: items rated green / amber / red (the
 * engine rates measurements, lib/dvi.js), with photos and video per line.
 * Completed, it goes to the customer on an expiring link; they approve or
 * decline each flagged line. Approved lines join the technical report as jobs
 * (so the advisor prices them on the estimate, and the estimate's approval
 * puts them on the job card, as for any other job). Declined lines become
 * service reminders. Nothing flagged reaches the job card without a decision.
 *
 * Templates (managers write; staff read)
 *   GET    /templates                 every template, newest version first per code
 *   GET    /templates/:tid            one version
 *   POST   /templates                 { code, name, sections, vehicle_types, powertrains, job_types } a new draft
 *   PUT    /templates/:tid            edit a draft
 *   POST   /templates/:tid/new-version   copy a published version into a new draft
 *   POST   /templates/:tid/publish    the draft goes live; the code's previous version retires
 *   POST   /templates/:tid/retire     stop using it
 *   GET    /templates/resolve?work_order_id=   which template a job would get
 *
 * Inspections
 *   GET    /?work_order_id=           the inspection (or null), its template version, results, media, link
 *   POST   /                          { work_order_id } start: the template is chosen for the car
 *   PUT    /:id/results               { results: [{ id, value | na, note, recommendation }] }
 *   PATCH  /:id/complete              mandatory items done; flagged lines wait for the customer; link made
 *   PATCH  /:id/reopen                back to draft, while no decision is recorded
 *   POST   /:id/uploads               { client_id, result_id, kind, mime, size, thumb } start or resume an upload
 *   PUT    /:id/uploads/:clientId?offset=   the next chunk (raw bytes)
 *   GET    /:id/media/:mediaId[?thumb=1]    the file (video plays with range requests)
 *   DELETE /:id/media/:mediaId
 *   POST   /:id/share                 { channel: whatsapp | sms | email | link }
 *   POST   /:id/decide                { decisions: { resultId: approved | declined }, channel: in_person | phone, name }
 *   GET    /history?vehicle_id=&item_key=   a measurement across visits
 *
 * Who: the Supervisor / Foreman (tech.inspect), Team Leaders and managers on
 * any job; a technician on a job that is theirs (fill in, media, complete;
 * never the customer's details, the link or decisions).
 */
import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { query, execute } from '../lib/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { logAudit } from '../lib/audit.js';
import { can, effectiveRole } from '../lib/roles.js';
import { isTechnician, isManager } from '../lib/access.js';
import { stripMarkup } from '../lib/sanitize.js';
import { sniffKind } from '../lib/file-validate.js';
import { jobCardGate, PHYSICAL_INSPECTION_REQUIRED } from '../lib/physical-inspection.js';
import { getMainJobCard, notifyGroups } from '../lib/workflow.js';
import { jobTypesFor } from '../lib/intake-rules.js';
import { sendNotificationEmail } from '../lib/email.js';
import { sendSMS } from '../lib/sms.js';
import { customerAppBase } from '../lib/customer-link.js';
import { waDigits } from '../lib/portal-access.js';
import { ASSIGNED_TO_MECHANIC } from './work-orders.js';
import {
  parseSections, parseScope, vehicleContext, resolveTemplate, resultRows, evaluate, seedDefaultTemplates,
  reminderTypeFor, remindAfterDays,
} from '../lib/dvi.js';

const router = express.Router();
router.use(authMiddleware);

/* ── Files ─────────────────────────────────────────────────────────────── */

export const DVI_DIR = path.resolve('private-uploads', 'dvi');
fs.mkdirSync(DVI_DIR, { recursive: true });
const LIMITS = { photo: 15 * 1024 * 1024, video: 200 * 1024 * 1024 };
const CHUNK_MAX = 2 * 1024 * 1024;
const MAX_MEDIA_PER_LINE = 10;
const PHOTO_MIME = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

/** Photos by their magic bytes (lib/file-validate.js); videos: MP4 / MOV (ftyp) and WebM. */
function sniffMedia(buf) {
  const k = sniffKind(buf);
  if (k && PHOTO_MIME[k]) return { kind: 'photo', mime: PHOTO_MIME[k] };
  if (buf.length >= 12 && buf.toString('latin1', 4, 8) === 'ftyp') {
    return { kind: 'video', mime: buf.toString('latin1', 8, 10) === 'qt' ? 'video/quicktime' : 'video/mp4' };
  }
  if (buf.length >= 4 && buf.readUInt32BE(0) === 0x1a45dfa3) return { kind: 'video', mime: 'video/webm' };
  return null;
}
const safeName = f => /^[\w.-]+$/.test(f || '');

/** Send a stored file; res.sendFile answers range requests, so video seeks. */
export function sendMediaFile(res, file, mime) {
  if (!safeName(file)) return res.status(404).json({ success: false, message: 'Not found' });
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  return res.sendFile(path.join(DVI_DIR, file), { acceptRanges: true }, err => {
    if (err && !res.headersSent) res.status(404).json({ success: false, message: 'Not found' });
  });
}

/* ── Who may do what ───────────────────────────────────────────────────── */

const canWriteTemplates = user => isManager(user);
const canInspectAny = user => can(user, 'tech.inspect') || can(user, 'qc.perform') || effectiveRole(user) === 'team_leader' || isManager(user);
/** Who sends the link and records the customer's decision in person: the advisor's desk, the inspectors and managers. */
const canSend = user => can(user, 'estimate.raise') || can(user, 'customer.approval') || can(user, 'tech.inspect') || isManager(user);

async function ownMechanicId(req) {
  if (req._mechId !== undefined) return req._mechId;
  const [m] = await query('SELECT id FROM mechanics WHERE user_id = ? AND workshop_id = ?', [req.user.id, req.workshopId]);
  req._mechId = m?.id || 0;
  return req._mechId;
}

/** The work order, if this user may inspect it (a technician: only their own). */
async function workOrderFor(req, woId) {
  const tech = isTechnician(req.user);
  if (!tech && !canInspectAny(req.user) && !canSend(req.user) && req.method !== 'GET') return null;
  const mine = tech ? await ownMechanicId(req) : 0;
  const [wo] = await query(
    `SELECT wo.id, wo.work_order_number, wo.status, wo.vehicle_id, wo.customer_id, wo.odometer_in,
            v.plate_number, v.make, v.model, v.year
       FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id
      WHERE wo.id = ? AND wo.workshop_id = ? ${tech ? `AND ${ASSIGNED_TO_MECHANIC}` : ''}`,
    tech ? [woId, req.workshopId, mine, mine] : [woId, req.workshopId]);
  return wo || null;
}

/** The inspection and its work order, if this user may reach it. */
async function inspectionFor(req, id) {
  const [ins] = await query('SELECT * FROM dvi_inspections WHERE id = ? AND workshop_id = ?', [id, req.workshopId]);
  if (!ins) return null;
  const wo = await workOrderFor(req, ins.work_order_id);
  return wo ? { ins, wo } : null;
}
const mayWrite = req => isTechnician(req.user) || canInspectAny(req.user);
const NOT_FOUND = { success: false, message: 'Inspection not found' };
const NOT_ALLOWED = { success: false, code: 'ROLE_NOT_ALLOWED', message: "Your role can't change the inspection." };
const isClosed = s => ['completed', 'cancelled'].includes(s);

/* ── Reading ───────────────────────────────────────────────────────────── */

const parseJson = (v, d) => { if (v == null) return d; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return d; } };
const tplOut = t => t && ({
  ...t, vehicle_types: parseJson(t.vehicle_types, []), powertrains: parseJson(t.powertrains, []),
  job_types: parseJson(t.job_types, []), sections: parseJson(t.sections, []), interim: !!t.interim,
});
export function resultOut(r) {
  return { ...r, rule: parseJson(r.rule, null), value_num: r.value_num == null ? null : Number(r.value_num), mandatory: !!r.mandatory, added_to_report: !!r.added_to_report };
}
export const linkUrl = token => `${customerAppBase()}/vehicle-health/${token}`;
const LINK_DAYS = (() => { const n = Number(process.env.DVI_LINK_DAYS); return Number.isInteger(n) && n >= 1 && n <= 90 ? n : 14; })();

/** Totals the screens show: how many green / amber / red, how many decisions are open. */
export function summarise(results) {
  const s = { green: 0, amber: 0, red: 0, na: 0, unrated: 0, pending: 0, approved: 0, declined: 0, missing_mandatory: 0 };
  for (const r of results) {
    if (r.check_type !== 'note') { if (r.rating) s[r.rating]++; else s.unrated++; }
    if (r.decision) s[r.decision]++;
    if (r.mandatory && !r.rating && r.check_type !== 'note') s.missing_mandatory++;
  }
  return s;
}

async function loadFull(req, ins, wo) {
  const [tpl] = await query('SELECT * FROM dvi_templates WHERE id = ?', [ins.template_id]);
  const results = (await query('SELECT * FROM dvi_results WHERE inspection_id = ? ORDER BY sort_order, id', [ins.id])).map(resultOut);
  const media = await query('SELECT id, result_id, kind, mime, size, thumb_file IS NOT NULL AS has_thumb, created_at FROM dvi_media WHERE inspection_id = ? ORDER BY id', [ins.id]);
  const users = await query('SELECT id, full_name FROM users WHERE id IN (?)', [[ins.inspected_by || 0, ins.completed_by || 0]]);
  const nameOf = id => users.find(u => u.id === id)?.full_name || null;
  const tech = isTechnician(req.user);
  const out = {
    ...ins, vehicle_context: parseJson(ins.vehicle_context, {}),
    inspected_by_name: nameOf(ins.inspected_by), completed_by_name: nameOf(ins.completed_by),
    template: tplOut(tpl), results, media: media.map(m => ({ ...m, has_thumb: !!m.has_thumb })),
    summary: summarise(results),
    work_order: { id: wo.id, work_order_number: wo.work_order_number, status: wo.status, plate_number: wo.plate_number, make: wo.make, model: wo.model, year: wo.year },
    you: { can_write: mayWrite(req), can_send: !tech && canSend(req.user) },
  };
  delete out.share_token;
  if (!tech && canSend(req.user)) {
    out.share = {
      url: ins.share_token ? linkUrl(ins.share_token) : null,
      expires_at: ins.share_expires_at, shared_at: ins.shared_at, shared_via: ins.shared_via,
      expired: ins.share_expires_at ? new Date(ins.share_expires_at) < new Date() : false,
    };
  }
  return out;
}

/* ── Templates ─────────────────────────────────────────────────────────── */

router.get('/templates', async (req, res) => {
  try {
    let rows = await query('SELECT * FROM dvi_templates WHERE workshop_id = ? ORDER BY code, version DESC', [req.workshopId]);
    if (!rows.length) {
      await seedDefaultTemplates(req.workshopId);
      rows = await query('SELECT * FROM dvi_templates WHERE workshop_id = ? ORDER BY code, version DESC', [req.workshopId]);
    }
    const used = await query(
      'SELECT template_id, COUNT(*) AS n FROM dvi_inspections WHERE workshop_id = ? GROUP BY template_id', [req.workshopId]);
    const n = Object.fromEntries(used.map(u => [u.template_id, Number(u.n)]));
    res.json({ success: true, data: rows.map(t => ({ ...tplOut(t), inspections: n[t.id] || 0 })), can_edit: canWriteTemplates(req.user) });
  } catch (err) {
    console.error('GET /dvi/templates error:', err);
    res.status(500).json({ success: false, message: 'Failed to load the templates' });
  }
});

router.get('/templates/resolve', async (req, res) => {
  try {
    const ctx = await vehicleContext(Number(req.query.work_order_id), req.workshopId);
    if (!ctx) return res.status(404).json({ success: false, message: 'Work order not found' });
    const t = await resolveTemplate(req.workshopId, ctx);
    res.json({ success: true, data: { context: ctx, template: t ? { id: t.id, code: t.code, version: t.version, name: t.name } : null } });
  } catch (err) {
    console.error('GET /dvi/templates/resolve error:', err);
    res.status(500).json({ success: false, message: 'Failed to choose a template' });
  }
});

router.get('/templates/:tid', async (req, res) => {
  const [t] = await query('SELECT * FROM dvi_templates WHERE id = ? AND workshop_id = ?', [req.params.tid, req.workshopId]).catch(() => []);
  if (!t) return res.status(404).json({ success: false, message: 'Template not found' });
  res.json({ success: true, data: tplOut(t) });
});

async function readTemplateBody(req, body) {
  const sec = parseSections(body.sections);
  if (sec.error) return sec;
  const keys = (await jobTypesFor(req.workshopId)).map(j => j.key);
  const scope = parseScope(body, keys);
  if (scope.error) return scope;
  const name = stripMarkup(String(body.name || ''), 150)?.trim();
  if (!name) return { error: 'Give the template a name.' };
  return { name, ...scope, sections: sec.sections, change_note: stripMarkup(String(body.change_note || ''), 500)?.trim() || null };
}

router.post('/templates', async (req, res) => {
  try {
    if (!canWriteTemplates(req.user)) return res.status(403).json({ success: false, message: 'Only a manager can change inspection templates.' });
    const code = String(req.body?.code || '').trim().toLowerCase();
    if (!/^[a-z0-9_]{2,40}$/.test(code)) return res.status(400).json({ success: false, message: 'The code is 2 to 40 characters: a-z, 0-9 and _.' });
    const [exists] = await query('SELECT id FROM dvi_templates WHERE workshop_id = ? AND code = ? LIMIT 1', [req.workshopId, code]);
    if (exists) return res.status(409).json({ success: false, code: 'CODE_TAKEN', message: 'A template with this code exists: make a new version of it instead.' });
    const t = await readTemplateBody(req, req.body || {});
    if (t.error) return res.status(400).json({ success: false, message: t.error });
    const r = await execute(
      `INSERT INTO dvi_templates (workshop_id, code, version, name, vehicle_types, powertrains, job_types, sections, status, change_note, created_by)
       VALUES (?, ?, 1, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
      [req.workshopId, code, t.name, JSON.stringify(t.vehicle_types), JSON.stringify(t.powertrains), JSON.stringify(t.job_types), JSON.stringify(t.sections), t.change_note, req.user.id]);
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'dvi_template.create', entityType: 'dvi_template', entityId: r.insertId, newValue: { code, name: t.name } });
    const [row] = await query('SELECT * FROM dvi_templates WHERE id = ?', [r.insertId]);
    res.status(201).json({ success: true, data: tplOut(row) });
  } catch (err) {
    console.error('POST /dvi/templates error:', err);
    res.status(500).json({ success: false, message: 'Failed to create the template' });
  }
});

router.put('/templates/:tid', async (req, res) => {
  try {
    if (!canWriteTemplates(req.user)) return res.status(403).json({ success: false, message: 'Only a manager can change inspection templates.' });
    const [cur] = await query('SELECT * FROM dvi_templates WHERE id = ? AND workshop_id = ?', [req.params.tid, req.workshopId]);
    if (!cur) return res.status(404).json({ success: false, message: 'Template not found' });
    if (cur.status !== 'draft') return res.status(409).json({ success: false, code: 'NOT_DRAFT', message: 'A published version cannot change: make a new version, edit it, then publish it.' });
    const t = await readTemplateBody(req, { ...tplOut(cur), ...req.body });
    if (t.error) return res.status(400).json({ success: false, message: t.error });
    await execute(
      'UPDATE dvi_templates SET name = ?, vehicle_types = ?, powertrains = ?, job_types = ?, sections = ?, change_note = ? WHERE id = ?',
      [t.name, JSON.stringify(t.vehicle_types), JSON.stringify(t.powertrains), JSON.stringify(t.job_types), JSON.stringify(t.sections), t.change_note, cur.id]);
    const [row] = await query('SELECT * FROM dvi_templates WHERE id = ?', [cur.id]);
    res.json({ success: true, data: tplOut(row) });
  } catch (err) {
    console.error('PUT /dvi/templates/:tid error:', err);
    res.status(500).json({ success: false, message: 'Failed to save the template' });
  }
});

router.post('/templates/:tid/new-version', async (req, res) => {
  try {
    if (!canWriteTemplates(req.user)) return res.status(403).json({ success: false, message: 'Only a manager can change inspection templates.' });
    const [cur] = await query('SELECT * FROM dvi_templates WHERE id = ? AND workshop_id = ?', [req.params.tid, req.workshopId]);
    if (!cur) return res.status(404).json({ success: false, message: 'Template not found' });
    const [draft] = await query("SELECT id FROM dvi_templates WHERE workshop_id = ? AND code = ? AND status = 'draft'", [req.workshopId, cur.code]);
    if (draft) return res.status(409).json({ success: false, code: 'DRAFT_EXISTS', draft_id: draft.id, message: 'This template already has a draft version: edit that one.' });
    const [{ v }] = await query('SELECT MAX(version) AS v FROM dvi_templates WHERE workshop_id = ? AND code = ?', [req.workshopId, cur.code]);
    const r = await execute(
      `INSERT INTO dvi_templates (workshop_id, code, version, name, vehicle_types, powertrains, job_types, sections, status, interim, created_by)
       SELECT workshop_id, code, ?, name, vehicle_types, powertrains, job_types, sections, 'draft', 0, ? FROM dvi_templates WHERE id = ?`,
      [Number(v) + 1, req.user.id, cur.id]);
    const [row] = await query('SELECT * FROM dvi_templates WHERE id = ?', [r.insertId]);
    res.status(201).json({ success: true, data: tplOut(row) });
  } catch (err) {
    console.error('POST /dvi/templates/:tid/new-version error:', err);
    res.status(500).json({ success: false, message: 'Failed to make a new version' });
  }
});

router.post('/templates/:tid/publish', async (req, res) => {
  try {
    if (!canWriteTemplates(req.user)) return res.status(403).json({ success: false, message: 'Only a manager can publish inspection templates.' });
    const [cur] = await query('SELECT * FROM dvi_templates WHERE id = ? AND workshop_id = ?', [req.params.tid, req.workshopId]);
    if (!cur) return res.status(404).json({ success: false, message: 'Template not found' });
    if (cur.status !== 'draft') return res.status(409).json({ success: false, message: 'Only a draft can be published.' });
    const check = parseSections(parseJson(cur.sections, []));
    if (check.error) return res.status(400).json({ success: false, message: check.error });
    const retired = await query("SELECT id, version FROM dvi_templates WHERE workshop_id = ? AND code = ? AND status = 'active'", [req.workshopId, cur.code]);
    await execute("UPDATE dvi_templates SET status = 'retired' WHERE workshop_id = ? AND code = ? AND status = 'active'", [req.workshopId, cur.code]);
    await execute("UPDATE dvi_templates SET status = 'active', published_by = ?, published_at = NOW() WHERE id = ?", [req.user.id, cur.id]);
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'dvi_template.publish', entityType: 'dvi_template', entityId: cur.id,
      oldValue: { active_versions: retired.map(r => r.version) }, newValue: { code: cur.code, version: cur.version } });
    const [row] = await query('SELECT * FROM dvi_templates WHERE id = ?', [cur.id]);
    res.json({ success: true, data: tplOut(row) });
  } catch (err) {
    console.error('POST /dvi/templates/:tid/publish error:', err);
    res.status(500).json({ success: false, message: 'Failed to publish the template' });
  }
});

router.post('/templates/:tid/retire', async (req, res) => {
  try {
    if (!canWriteTemplates(req.user)) return res.status(403).json({ success: false, message: 'Only a manager can change inspection templates.' });
    const [cur] = await query('SELECT * FROM dvi_templates WHERE id = ? AND workshop_id = ?', [req.params.tid, req.workshopId]);
    if (!cur) return res.status(404).json({ success: false, message: 'Template not found' });
    if (cur.status === 'draft') {
      await execute('DELETE FROM dvi_templates WHERE id = ?', [cur.id]);
      return res.json({ success: true, deleted: true });
    }
    const [{ n }] = await query("SELECT COUNT(*) AS n FROM dvi_templates WHERE workshop_id = ? AND status = 'active' AND id <> ?", [req.workshopId, cur.id]);
    if (cur.status === 'active' && !Number(n)) return res.status(409).json({ success: false, message: 'This is the only template in use: publish another one first.' });
    await execute("UPDATE dvi_templates SET status = 'retired' WHERE id = ?", [cur.id]);
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'dvi_template.retire', entityType: 'dvi_template', entityId: cur.id, newValue: { code: cur.code, version: cur.version } });
    res.json({ success: true });
  } catch (err) {
    console.error('POST /dvi/templates/:tid/retire error:', err);
    res.status(500).json({ success: false, message: 'Failed to retire the template' });
  }
});

/* ── Trends ────────────────────────────────────────────────────────────── */

router.get('/history', async (req, res) => {
  try {
    const vehicleId = Number(req.query.vehicle_id);
    if (!vehicleId) return res.status(400).json({ success: false, message: 'vehicle_id is required' });
    if (isTechnician(req.user)) return res.status(403).json(NOT_ALLOWED);
    const params = [req.workshopId, vehicleId];
    let extra = '';
    if (req.query.item_key) { extra = 'AND r.item_key = ?'; params.push(String(req.query.item_key)); }
    const rows = await query(
      `SELECT r.item_key, r.position, r.label, r.unit, r.value_num, r.value_text, r.rating, i.completed_at, i.odometer, wo.work_order_number
         FROM dvi_results r JOIN dvi_inspections i ON i.id = r.inspection_id
         JOIN work_orders wo ON wo.id = i.work_order_id
        WHERE i.workshop_id = ? AND i.vehicle_id = ? AND i.status = 'completed' AND r.rating IS NOT NULL ${extra}
        ORDER BY r.item_key, r.position, i.completed_at`, params);
    res.json({ success: true, data: rows.map(r => ({ ...r, value_num: r.value_num == null ? null : Number(r.value_num) })) });
  } catch (err) {
    console.error('GET /dvi/history error:', err);
    res.status(500).json({ success: false, message: 'Failed to load the history' });
  }
});

/* ── Inspections ───────────────────────────────────────────────────────── */

router.get('/', async (req, res) => {
  try {
    const woId = Number(req.query.work_order_id);
    if (!woId) return res.status(400).json({ success: false, message: 'work_order_id is required' });
    const wo = await workOrderFor(req, woId);
    if (!wo) return res.status(404).json({ success: false, message: 'Work order not found' });
    const [ins] = await query('SELECT * FROM dvi_inspections WHERE work_order_id = ? AND workshop_id = ?', [wo.id, req.workshopId]);
    if (!ins) {
      return res.json({ success: true, data: null, work_order: { id: wo.id, work_order_number: wo.work_order_number, status: wo.status, plate_number: wo.plate_number },
        you: { can_write: mayWrite(req), can_send: !isTechnician(req.user) && canSend(req.user) } });
    }
    res.json({ success: true, data: await loadFull(req, ins, wo) });
  } catch (err) {
    console.error('GET /dvi error:', err);
    res.status(500).json({ success: false, message: 'Failed to load the inspection' });
  }
});

router.post('/', async (req, res) => {
  try {
    const woId = Number(req.body?.work_order_id);
    if (!woId) return res.status(400).json({ success: false, message: 'work_order_id is required' });
    if (!mayWrite(req)) return res.status(403).json(NOT_ALLOWED);
    const wo = await workOrderFor(req, woId);
    if (!wo) return res.status(404).json({ success: false, message: 'Work order not found' });
    if (isClosed(wo.status)) return res.status(409).json({ success: false, code: 'JOB_CLOSED', message: `This work order is ${wo.status}.` });
    const [existing] = await query('SELECT * FROM dvi_inspections WHERE work_order_id = ? AND workshop_id = ?', [wo.id, req.workshopId]);
    if (existing) return res.json({ success: true, data: await loadFull(req, existing, wo) });

    const gate = await jobCardGate({ workOrderId: wo.id, workshopId: req.workshopId });
    if (!gate.jobCardOpen) {
      return res.status(409).json(gate.internal
        ? { success: false, code: 'VEHICLE_NOT_RECEIVED', message: 'The inspection starts once the vehicle is received and the job card is open.' }
        : { success: false, ...PHYSICAL_INSPECTION_REQUIRED, message: 'The inspection starts once the job card is open: the customer has not acknowledged the physical inspection yet.' });
    }
    const ctx = await vehicleContext(wo.id, req.workshopId);
    const tpl = await resolveTemplate(req.workshopId, ctx);
    if (!tpl) return res.status(409).json({ success: false, code: 'NO_TEMPLATE', message: 'No inspection template fits this vehicle. A manager can add one under Inspection templates.' });

    let id;
    try {
      const r = await execute(
        `INSERT INTO dvi_inspections (workshop_id, work_order_id, vehicle_id, template_id, status, vehicle_context, odometer, inspected_by)
         VALUES (?, ?, ?, ?, 'draft', ?, ?, ?)`,
        [req.workshopId, wo.id, wo.vehicle_id || null, tpl.id, JSON.stringify(ctx), wo.odometer_in || null, req.user.id]);
      id = r.insertId;
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
      const [again] = await query('SELECT * FROM dvi_inspections WHERE work_order_id = ? AND workshop_id = ?', [wo.id, req.workshopId]);
      return res.json({ success: true, data: await loadFull(req, again, wo) });
    }
    for (const row of resultRows(tpl, ctx)) {
      await execute(
        `INSERT INTO dvi_results (workshop_id, inspection_id, item_key, position, section_title, label, check_type, mandatory, sort_order, unit, rule, recommendation, service_type)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [req.workshopId, id, row.item_key, row.position, row.section_title, row.label, row.check_type, row.mandatory, row.sort_order,
          row.unit, row.rule ? JSON.stringify(row.rule) : null, row.recommendation, row.service_type]);
    }
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'dvi.start', entityType: 'dvi_inspection', entityId: id,
      newValue: { work_order_id: wo.id, template: `${tpl.code} v${tpl.version}`, context: ctx } });
    const [ins] = await query('SELECT * FROM dvi_inspections WHERE id = ?', [id]);
    res.status(201).json({ success: true, data: await loadFull(req, ins, wo) });
  } catch (err) {
    console.error('POST /dvi error:', err);
    res.status(500).json({ success: false, message: 'Failed to start the inspection' });
  }
});

router.put('/:id/results', async (req, res) => {
  try {
    if (!mayWrite(req)) return res.status(403).json(NOT_ALLOWED);
    const found = await inspectionFor(req, req.params.id);
    if (!found) return res.status(404).json(NOT_FOUND);
    const { ins, wo } = found;
    if (ins.status === 'completed') return res.status(409).json({ success: false, code: 'COMPLETED', message: 'This inspection is completed. Reopen it to change it.' });
    if (isClosed(wo.status)) return res.status(409).json({ success: false, code: 'JOB_CLOSED', message: `This work order is ${wo.status}.` });
    const list = Array.isArray(req.body?.results) ? req.body.results : null;
    if (!list || !list.length || list.length > 400) return res.status(400).json({ success: false, message: 'results must be a list of changes' });
    const rows = await query('SELECT * FROM dvi_results WHERE inspection_id = ?', [ins.id]);
    const byId = new Map(rows.map(r => [r.id, r]));
    const updates = [];
    for (const input of list) {
      const row = byId.get(Number(input?.id));
      if (!row) return res.status(400).json({ success: false, message: `Unknown result ${input?.id}` });
      const ev = ('value' in input || 'na' in input) ? evaluate(row, input) : null;
      if (ev?.error) return res.status(400).json({ success: false, message: ev.error, result_id: row.id });
      const note = 'note' in input ? (stripMarkup(String(input.note ?? ''), 1000)?.trim() || null) : row.note;
      const recommendation = 'recommendation' in input ? (stripMarkup(String(input.recommendation ?? ''), 300)?.trim() || null) : row.recommendation;
      updates.push({ row, ev, note, recommendation });
    }
    for (const { row, ev, note, recommendation } of updates) {
      if (ev) {
        await execute('UPDATE dvi_results SET value_num = ?, value_text = ?, rating = ?, note = ?, recommendation = ?, updated_by = ? WHERE id = ?',
          [ev.value_num, ev.value_text, ev.rating, note, recommendation, req.user.id, row.id]);
      } else {
        await execute('UPDATE dvi_results SET note = ?, recommendation = ?, updated_by = ? WHERE id = ?', [note, recommendation, req.user.id, row.id]);
      }
    }
    const fresh = (await query('SELECT * FROM dvi_results WHERE inspection_id = ? AND id IN (?)', [ins.id, updates.map(u => u.row.id)])).map(resultOut);
    const all = (await query('SELECT check_type, rating, decision, mandatory FROM dvi_results WHERE inspection_id = ?', [ins.id]));
    res.json({ success: true, data: fresh, summary: summarise(all) });
  } catch (err) {
    console.error('PUT /dvi/:id/results error:', err);
    res.status(500).json({ success: false, message: 'Failed to save' });
  }
});

router.patch('/:id/complete', async (req, res) => {
  try {
    if (!mayWrite(req)) return res.status(403).json(NOT_ALLOWED);
    const found = await inspectionFor(req, req.params.id);
    if (!found) return res.status(404).json(NOT_FOUND);
    const { ins, wo } = found;
    if (ins.status === 'completed') return res.json({ success: true, data: await loadFull(req, ins, wo) });
    if (isClosed(wo.status)) return res.status(409).json({ success: false, code: 'JOB_CLOSED', message: `This work order is ${wo.status}.` });
    const rows = await query('SELECT * FROM dvi_results WHERE inspection_id = ? ORDER BY sort_order', [ins.id]);
    const missing = rows.filter(r => r.mandatory && r.check_type !== 'note' && !r.rating);
    if (missing.length) {
      return res.status(400).json({ success: false, code: 'MANDATORY_MISSING', result_ids: missing.map(r => r.id),
        message: `Check every mandatory item first (${missing.length} left): ${missing.slice(0, 5).map(r => r.label).join(', ')}${missing.length > 5 ? '…' : ''}.` });
    }
    const naNoNote = rows.filter(r => r.rating === 'na' && !r.note);
    if (naNoNote.length) {
      return res.status(400).json({ success: false, code: 'NA_NEEDS_NOTE', result_ids: naNoNote.map(r => r.id),
        message: `Say why these were not checked: ${naNoNote.slice(0, 5).map(r => r.label).join(', ')}.` });
    }
    const flagged = rows.filter(r => ['amber', 'red'].includes(r.rating));
    const noRec = flagged.filter(r => !r.recommendation);
    if (noRec.length) {
      return res.status(400).json({ success: false, code: 'RECOMMENDATION_MISSING', result_ids: noRec.map(r => r.id),
        message: `Write what you recommend for: ${noRec.slice(0, 5).map(r => r.label).join(', ')}.` });
    }
    // Flagged lines wait for the customer; the rest have nothing to decide.
    await execute("UPDATE dvi_results SET decision = 'pending' WHERE inspection_id = ? AND rating IN ('amber','red') AND decision IS NULL", [ins.id]);
    await execute("UPDATE dvi_results SET decision = NULL WHERE inspection_id = ? AND (rating NOT IN ('amber','red') OR rating IS NULL) AND decision = 'pending'", [ins.id]);
    const token = ins.share_token || crypto.randomBytes(32).toString('base64url');
    await execute(
      `UPDATE dvi_inspections SET status = 'completed', completed_by = ?, completed_at = NOW(), share_token = ?,
              share_expires_at = DATE_ADD(NOW(), INTERVAL ? DAY) WHERE id = ?`, [req.user.id, token, LINK_DAYS, ins.id]);
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'dvi.complete', entityType: 'dvi_inspection', entityId: ins.id,
      newValue: { flagged: flagged.length, red: flagged.filter(r => r.rating === 'red').length } });
    if (flagged.length) {
      await notifyGroups(req.workshopId, ['service_advisor'], {
        title: `Inspection done: ${wo.plate_number || wo.work_order_number}: ${flagged.length} item(s) to show the customer`,
        body: `${flagged.filter(r => r.rating === 'red').length} urgent, ${flagged.filter(r => r.rating === 'amber').length} need attention. Send the customer the inspection link for their decision.`,
        link: `/work-orders/${wo.id}/digital-inspection`, orderId: wo.id, icon: '🔍', type: `dvi_completed_${ins.id}`, exceptUserId: req.user.id,
      });
    }
    const [fresh] = await query('SELECT * FROM dvi_inspections WHERE id = ?', [ins.id]);
    res.json({ success: true, data: await loadFull(req, fresh, wo) });
  } catch (err) {
    console.error('PATCH /dvi/:id/complete error:', err);
    res.status(500).json({ success: false, message: 'Failed to complete the inspection' });
  }
});

router.patch('/:id/reopen', async (req, res) => {
  try {
    if (!mayWrite(req)) return res.status(403).json(NOT_ALLOWED);
    const found = await inspectionFor(req, req.params.id);
    if (!found) return res.status(404).json(NOT_FOUND);
    const { ins, wo } = found;
    if (ins.status !== 'completed') return res.json({ success: true, data: await loadFull(req, ins, wo) });
    const [{ n }] = await query("SELECT COUNT(*) AS n FROM dvi_results WHERE inspection_id = ? AND decision IN ('approved','declined')", [ins.id]);
    if (Number(n)) return res.status(409).json({ success: false, code: 'DECIDED', message: 'The customer has already decided on some items, so the inspection can no longer change.' });
    await execute("UPDATE dvi_results SET decision = NULL WHERE inspection_id = ? AND decision = 'pending'", [ins.id]);
    await execute("UPDATE dvi_inspections SET status = 'draft', completed_by = NULL, completed_at = NULL WHERE id = ?", [ins.id]);
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'dvi.reopen', entityType: 'dvi_inspection', entityId: ins.id });
    const [fresh] = await query('SELECT * FROM dvi_inspections WHERE id = ?', [ins.id]);
    res.json({ success: true, data: await loadFull(req, fresh, wo) });
  } catch (err) {
    console.error('PATCH /dvi/:id/reopen error:', err);
    res.status(500).json({ success: false, message: 'Failed to reopen the inspection' });
  }
});

/* ── Media: resumable upload ───────────────────────────────────────────── */
// The tablet queues each file (IndexedDB) and sends it in chunks of up to
// 2 MB; after a drop it asks where the server got to (POST again) and goes on
// from there. client_id makes a retried file land once.

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

router.post('/:id/uploads', async (req, res) => {
  try {
    if (!mayWrite(req)) return res.status(403).json(NOT_ALLOWED);
    const found = await inspectionFor(req, req.params.id);
    if (!found) return res.status(404).json(NOT_FOUND);
    const { ins } = found;
    const { client_id, result_id, kind, mime, size, thumb } = req.body || {};
    if (!CLIENT_ID_RE.test(String(client_id || ''))) return res.status(400).json({ success: false, message: 'client_id is required' });
    const [done] = await query('SELECT id, result_id, kind, mime, size FROM dvi_media WHERE inspection_id = ? AND client_id = ?', [ins.id, client_id]);
    if (done) return res.json({ success: true, done: true, media: done });
    const [open] = await query('SELECT * FROM dvi_uploads WHERE inspection_id = ? AND client_id = ?', [ins.id, client_id]);
    if (open) return res.json({ success: true, done: false, received: open.received, size: open.size });

    if (ins.status === 'completed') return res.status(409).json({ success: false, code: 'COMPLETED', message: 'This inspection is completed. Reopen it to add photos or video.' });
    if (!['photo', 'video'].includes(kind)) return res.status(400).json({ success: false, message: 'kind must be photo or video' });
    const n = Number(size);
    if (!Number.isInteger(n) || n <= 0) return res.status(400).json({ success: false, message: 'size is required' });
    if (n > LIMITS[kind]) return res.status(413).json({ success: false, code: 'TOO_LARGE', message: kind === 'video' ? 'A video can be up to 200 MB. Record a shorter clip.' : 'A photo can be up to 15 MB.' });
    const [result] = await query('SELECT id FROM dvi_results WHERE id = ? AND inspection_id = ?', [result_id, ins.id]);
    if (!result) return res.status(400).json({ success: false, message: 'Unknown inspection line' });
    const [{ c }] = await query('SELECT COUNT(*) AS c FROM dvi_media WHERE result_id = ?', [result.id]);
    if (Number(c) >= MAX_MEDIA_PER_LINE) return res.status(400).json({ success: false, message: `Up to ${MAX_MEDIA_PER_LINE} photos and videos per line.` });

    let thumbFile = null;
    if (thumb) {
      const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(thumb));
      const buf = m ? Buffer.from(m[1], 'base64') : null;
      if (buf && buf.length <= 300 * 1024 && sniffKind(buf) === 'jpeg') {
        thumbFile = `${ins.id}-${crypto.randomBytes(10).toString('hex')}-t.jpg`;
        await fs.promises.writeFile(path.join(DVI_DIR, thumbFile), buf);
      }
    }
    const part = `${ins.id}-${crypto.randomBytes(12).toString('hex')}.part`;
    await fs.promises.writeFile(path.join(DVI_DIR, part), Buffer.alloc(0));
    await execute(
      `INSERT INTO dvi_uploads (workshop_id, inspection_id, result_id, client_id, kind, mime, size, part_file, thumb_file, uploaded_by)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [req.workshopId, ins.id, result.id, client_id, kind, String(mime || '').slice(0, 60) || 'application/octet-stream', n, part, thumbFile, req.user.id]);
    res.status(201).json({ success: true, done: false, received: 0, size: n });
  } catch (err) {
    console.error('POST /dvi/:id/uploads error:', err);
    res.status(500).json({ success: false, message: 'Failed to start the upload' });
  }
});

router.put('/:id/uploads/:clientId', express.raw({ type: 'application/octet-stream', limit: CHUNK_MAX + 1024 }), async (req, res) => {
  try {
    if (!mayWrite(req)) return res.status(403).json(NOT_ALLOWED);
    const found = await inspectionFor(req, req.params.id);
    if (!found) return res.status(404).json(NOT_FOUND);
    const { ins } = found;
    const [up] = await query('SELECT * FROM dvi_uploads WHERE inspection_id = ? AND client_id = ?', [ins.id, req.params.clientId]);
    if (!up) {
      const [done] = await query('SELECT id, result_id, kind, mime, size FROM dvi_media WHERE inspection_id = ? AND client_id = ?', [ins.id, req.params.clientId]);
      if (done) return res.json({ success: true, done: true, media: done });
      return res.status(404).json({ success: false, message: 'Upload not found: start it again' });
    }
    const chunk = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const offset = Number(req.query.offset);
    if (offset !== up.received) return res.status(409).json({ success: false, code: 'OFFSET', received: up.received });
    if (!chunk.length || chunk.length > CHUNK_MAX) return res.status(400).json({ success: false, message: 'Send a chunk of up to 2 MB' });
    if (up.received + chunk.length > up.size) return res.status(400).json({ success: false, message: 'More bytes than the file size' });
    const partPath = path.join(DVI_DIR, up.part_file);
    // Written at its offset, not appended: a chunk sent twice lands on the same bytes.
    const out = await fs.promises.open(partPath, 'r+');
    try { await out.write(chunk, 0, chunk.length, offset); } finally { await out.close(); }
    const moved = await execute('UPDATE dvi_uploads SET received = ? WHERE id = ? AND received = ?', [offset + chunk.length, up.id, offset]);
    if (!moved.affectedRows) {
      const [now] = await query('SELECT received FROM dvi_uploads WHERE id = ?', [up.id]);
      return res.status(409).json({ success: false, code: 'OFFSET', received: now?.received ?? 0 });
    }
    const received = offset + chunk.length;
    if (received < up.size) return res.json({ success: true, done: false, received });

    // Whole file: check what it really is before keeping it.
    const fd = await fs.promises.open(partPath, 'r');
    const head = Buffer.alloc(16);
    await fd.read(head, 0, 16, 0);
    await fd.close();
    const sniff = sniffMedia(head);
    const discard = async () => {
      await fs.promises.unlink(partPath).catch(() => {});
      if (up.thumb_file) await fs.promises.unlink(path.join(DVI_DIR, up.thumb_file)).catch(() => {});
      await execute('DELETE FROM dvi_uploads WHERE id = ?', [up.id]);
    };
    if (!sniff || sniff.kind !== up.kind) {
      await discard();
      return res.status(415).json({ success: false, code: 'BAD_FILE', message: up.kind === 'video' ? 'That is not an MP4, MOV or WebM video.' : 'That is not a JPG, PNG or WEBP photo.' });
    }
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' }[sniff.mime];
    const file = up.part_file.replace(/\.part$/, `.${ext}`);
    await fs.promises.rename(partPath, path.join(DVI_DIR, file));
    let mediaId;
    try {
      const r = await execute(
        `INSERT INTO dvi_media (workshop_id, inspection_id, result_id, kind, file, thumb_file, mime, size, client_id, uploaded_by)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [up.workshop_id, ins.id, up.result_id, sniff.kind, file, up.thumb_file, sniff.mime, up.size, up.client_id, up.uploaded_by]);
      mediaId = r.insertId;
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
      await fs.promises.unlink(path.join(DVI_DIR, file)).catch(() => {});
    }
    await execute('DELETE FROM dvi_uploads WHERE id = ?', [up.id]);
    const [media] = await query('SELECT id, result_id, kind, mime, size, thumb_file IS NOT NULL AS has_thumb FROM dvi_media WHERE inspection_id = ? AND client_id = ?', [ins.id, up.client_id]);
    if (mediaId) {
      await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'dvi.media_add', entityType: 'dvi_inspection', entityId: ins.id,
        newValue: { media_id: mediaId, result_id: up.result_id, kind: sniff.kind, size: up.size } });
    }
    res.status(201).json({ success: true, done: true, media: { ...media, has_thumb: !!media?.has_thumb } });
  } catch (err) {
    console.error('PUT /dvi/:id/uploads/:clientId error:', err);
    res.status(500).json({ success: false, message: 'Upload failed' });
  }
});

router.get('/:id/media/:mediaId', async (req, res) => {
  try {
    const found = await inspectionFor(req, req.params.id);
    if (!found) return res.status(404).json(NOT_FOUND);
    const [m] = await query('SELECT * FROM dvi_media WHERE id = ? AND inspection_id = ?', [req.params.mediaId, found.ins.id]);
    if (!m) return res.status(404).json({ success: false, message: 'Not found' });
    if (req.query.thumb && m.thumb_file) return sendMediaFile(res, m.thumb_file, 'image/jpeg');
    return sendMediaFile(res, m.file, m.mime);
  } catch (err) {
    console.error('GET /dvi/:id/media error:', err);
    res.status(500).json({ success: false, message: 'Failed to load the file' });
  }
});

router.delete('/:id/media/:mediaId', async (req, res) => {
  try {
    if (!mayWrite(req)) return res.status(403).json(NOT_ALLOWED);
    const found = await inspectionFor(req, req.params.id);
    if (!found) return res.status(404).json(NOT_FOUND);
    if (found.ins.status === 'completed') return res.status(409).json({ success: false, code: 'COMPLETED', message: 'This inspection is completed. Reopen it to remove photos or video.' });
    const [m] = await query('SELECT * FROM dvi_media WHERE id = ? AND inspection_id = ?', [req.params.mediaId, found.ins.id]);
    if (!m) return res.status(404).json({ success: false, message: 'Not found' });
    await execute('DELETE FROM dvi_media WHERE id = ?', [m.id]);
    for (const f of [m.file, m.thumb_file]) if (safeName(f)) await fs.promises.unlink(path.join(DVI_DIR, f)).catch(() => {});
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'dvi.media_remove', entityType: 'dvi_inspection', entityId: found.ins.id,
      oldValue: { media_id: m.id, result_id: m.result_id, kind: m.kind } });
    res.json({ success: true });
  } catch (err) {
    console.error('DELETE /dvi/:id/media error:', err);
    res.status(500).json({ success: false, message: 'Failed to remove the file' });
  }
});

/* ── The customer: link and decisions ──────────────────────────────────── */

const SHARE_CHANNELS = ['whatsapp', 'sms', 'email', 'link'];

async function contactOf(workshopId, woId) {
  const [row] = await query(
    `SELECT COALESCE(NULLIF(wo.customer_email, ''), NULLIF(c.email, '')) AS email,
            COALESCE(NULLIF(wo.customer_phone, ''), NULLIF(c.phone, '')) AS phone
       FROM work_orders wo LEFT JOIN customers c ON c.id = wo.customer_id WHERE wo.id = ? AND wo.workshop_id = ?`, [woId, workshopId]);
  return row || {};
}

router.post('/:id/share', async (req, res) => {
  try {
    if (isTechnician(req.user) || !canSend(req.user)) return res.status(403).json({ success: false, code: 'ROLE_NOT_ALLOWED', message: "Your role can't send the inspection to the customer: ask the Service Advisor." });
    const found = await inspectionFor(req, req.params.id);
    if (!found) return res.status(404).json(NOT_FOUND);
    const { ins, wo } = found;
    const channel = req.body?.channel;
    if (!SHARE_CHANNELS.includes(channel)) return res.status(400).json({ success: false, message: 'channel must be whatsapp, sms, email or link' });
    if (ins.status !== 'completed') return res.status(409).json({ success: false, code: 'NOT_COMPLETED', message: 'Complete the inspection first.' });
    if (wo.status === 'cancelled') return res.status(409).json({ success: false, code: 'WORK_ORDER_CANCELLED', message: 'This work order is cancelled.' });
    // A link past its date gets a fresh expiry when it is sent again.
    await execute(
      `UPDATE dvi_inspections SET share_token = COALESCE(share_token, ?),
              share_expires_at = GREATEST(COALESCE(share_expires_at, NOW()), DATE_ADD(NOW(), INTERVAL ? DAY)) WHERE id = ?`,
      [crypto.randomBytes(32).toString('base64url'), LINK_DAYS, ins.id]);
    const [{ share_token: token }] = await query('SELECT share_token FROM dvi_inspections WHERE id = ?', [ins.id]);
    const url = linkUrl(token);
    const to = await contactOf(req.workshopId, wo.id);
    const plate = stripMarkup(wo.plate_number || '', 30);
    const vehicle = plate ? `your vehicle (${plate})` : 'your vehicle';
    const [{ red, amber }] = await query(
      "SELECT SUM(rating = 'red') AS red, SUM(rating = 'amber') AS amber FROM dvi_results WHERE inspection_id = ?", [ins.id]);
    const found_ = Number(red) || Number(amber)
      ? `We found ${Number(red) ? `${red} urgent item(s)` : ''}${Number(red) && Number(amber) ? ' and ' : ''}${Number(amber) ? `${amber} item(s) needing attention` : ''}, with photos.`
      : 'Everything we checked is in good order.';
    const text = `The health check of ${vehicle} is ready. ${found_} Approve or decline each item here: ${url}`;
    const out = { success: true, url };
    if (channel === 'email') {
      if (!to.email) return res.status(400).json({ success: false, code: 'NO_EMAIL', message: 'No e-mail on file: send it by WhatsApp or SMS, or copy the link.' });
      const sent = await sendNotificationEmail({ to: to.email, tenantId: req.workshopId, subject: `Vehicle health check: ${wo.work_order_number}`,
        title: 'Your vehicle health check', body: `${text.replace(` here: ${url}`, ' on the report.')}`, ctaText: 'View the report', ctaUrl: url });
      if (!sent?.success) return res.status(502).json({ success: false, code: 'EMAIL_FAILED', message: 'The e-mail could not be sent: use WhatsApp or SMS, or copy the link.', url });
      out.message = `Sent to ${to.email}`;
    } else if (channel === 'sms') {
      if (!to.phone) return res.status(400).json({ success: false, code: 'NO_PHONE', message: 'No phone number on file.' });
      const sent = await sendSMS({ to: to.phone, message: text, workshopId: req.workshopId });
      if (!sent?.success) return res.status(502).json({ success: false, code: 'SMS_FAILED', message: 'The SMS could not be sent: use WhatsApp, or copy the link.', url });
      out.message = sent.stub ? 'SMS is not connected yet: the message was logged, not sent. Use WhatsApp or copy the link.' : `Sent to ${to.phone}`;
      out.sms_stub = !!sent.stub;
    } else if (channel === 'whatsapp') {
      const phone = waDigits(to.phone);
      out.whatsapp_url = `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
      if (!phone) out.message = 'No phone number on file: choose the chat in WhatsApp.';
    }
    await execute('UPDATE dvi_inspections SET shared_at = NOW(), shared_via = ? WHERE id = ?', [channel, ins.id]);
    await logAudit({ workshopId: req.workshopId, userId: req.user.id, action: 'dvi.share', entityType: 'dvi_inspection', entityId: ins.id, newValue: { channel } });
    const [fresh] = await query('SELECT * FROM dvi_inspections WHERE id = ?', [ins.id]);
    out.data = await loadFull(req, fresh, wo);
    res.json(out);
  } catch (err) {
    console.error('POST /dvi/:id/share error:', err);
    res.status(500).json({ success: false, message: 'Failed to send the inspection' });
  }
});

/**
 * Record the customer's decision on flagged lines, then act on it:
 * approved → a job on the technical report (created as a draft if there is
 * none yet), so the advisor prices it on the estimate; declined → a service
 * reminder. A line is decided once.
 * Returns { ok, decided, approved, declined } or { ok: false, status, message }.
 */
export async function applyDviDecisions({ ins, decisions, via, name, userId = null }) {
  const entries = Object.entries(decisions || {}).filter(([, d]) => ['approved', 'declined'].includes(d));
  if (!entries.length) return { ok: false, status: 400, message: 'Choose approve or decline for at least one item.' };
  const rows = await query("SELECT * FROM dvi_results WHERE inspection_id = ? AND decision = 'pending'", [ins.id]);
  const byId = new Map(rows.map(r => [String(r.id), r]));
  const unknown = entries.filter(([id]) => !byId.has(String(id)));
  if (unknown.length) return { ok: false, status: 409, code: 'ALREADY_DECIDED', message: 'Some of these items were already decided. Refresh to see the latest.' };

  const approved = [], declined = [];
  for (const [id, d] of entries) {
    const r = byId.get(String(id));
    const upd = await execute(
      "UPDATE dvi_results SET decision = ?, decided_at = NOW(), decided_via = ?, decided_by_name = ?, decided_by_user = ? WHERE id = ? AND decision = 'pending'",
      [d, via, name, userId, r.id]);
    if (upd.affectedRows) (d === 'approved' ? approved : declined).push(r);
  }

  const [wo] = await query('SELECT id, work_order_number, customer_id, vehicle_id FROM work_orders WHERE id = ?', [ins.work_order_id]);
  if (approved.length) await addToTechnicalReport({ ins, wo, rows: approved, userId });
  if (declined.length) await remindDeclined({ ins, wo, rows: declined, userId });

  await logAudit({ workshopId: ins.workshop_id, userId, action: 'dvi.decision', entityType: 'dvi_inspection', entityId: ins.id,
    newValue: { via, name, approved: approved.map(r => r.id), declined: declined.map(r => r.id) } });
  const [plate] = await query('SELECT v.plate_number FROM vehicles v WHERE v.id = ?', [wo?.vehicle_id || 0]);
  const who = name || 'The customer';
  await notifyGroups(ins.workshop_id, ['service_advisor'], {
    title: `${who} decided on the inspection: ${plate?.plate_number || wo?.work_order_number}`,
    body: `${approved.length} approved${approved.length ? ' (added to the technical report: price them on the estimate)' : ''}, ${declined.length} declined${declined.length ? ' (reminders set)' : ''}.`,
    link: `/work-orders/${ins.work_order_id}/digital-inspection`, orderId: ins.work_order_id, icon: '✅', type: `dvi_decision_${ins.id}_${Date.now()}`, exceptUserId: userId,
  });
  return { ok: true, decided: approved.length + declined.length, approved: approved.length, declined: declined.length };
}

async function addToTechnicalReport({ ins, wo, rows, userId }) {
  const types = (await jobTypesFor(ins.workshop_id)).filter(t => t.active !== false).map(t => t.key);
  const typeOf = r => (types.includes(r.service_type) ? r.service_type : types.includes('repair') ? 'repair' : types[0]);
  let [ti] = await query('SELECT id, service_lines FROM technical_inspections WHERE work_order_id = ? AND workshop_id = ?', [wo.id, ins.workshop_id]);
  if (!ti) {
    const main = await getMainJobCard(wo.id, ins.workshop_id);
    try {
      await execute(
        "INSERT INTO technical_inspections (workshop_id, work_order_id, job_card_id, status, service_lines, inspected_by) VALUES (?, ?, ?, 'draft', '[]', ?)",
        [ins.workshop_id, wo.id, main?.id || null, ins.inspected_by]);
    } catch (err) { if (err.code !== 'ER_DUP_ENTRY') throw err; }
    [ti] = await query('SELECT id, service_lines FROM technical_inspections WHERE work_order_id = ? AND workshop_id = ?', [wo.id, ins.workshop_id]);
  }
  const lines = parseJson(ti.service_lines, []);
  for (const r of rows) {
    const reading = r.value_num != null ? `${Number(r.value_num)} ${r.unit || ''}`.trim() : r.value_text;
    lines.push({
      job: String(r.recommendation || r.label).slice(0, 200), service_type: typeOf(r), labour: '', hours: null, parts: [],
      notes: `Approved by the customer from the digital inspection: ${r.label}${reading ? ` (${reading})` : ''}, ${r.rating === 'red' ? 'urgent' : 'needs attention'}.${r.note ? ` ${r.note}` : ''}`.slice(0, 1000),
      source: 'dvi', dvi_result_id: r.id,
    });
  }
  await execute('UPDATE technical_inspections SET service_lines = ? WHERE id = ?', [JSON.stringify(lines), ti.id]);
  await execute('UPDATE dvi_results SET added_to_report = 1 WHERE id IN (?)', [rows.map(r => r.id)]);
  await logAudit({ workshopId: ins.workshop_id, userId, action: 'dvi.added_to_report', entityType: 'technical_inspections', entityId: ti.id,
    newValue: { dvi_inspection_id: ins.id, jobs: rows.map(r => r.recommendation || r.label) } });
}

async function remindDeclined({ ins, wo, rows, userId }) {
  if (!wo?.customer_id || !wo?.vehicle_id) return;
  const [tpl] = await query('SELECT sections FROM dvi_templates WHERE id = ?', [ins.template_id]);
  const items = new Map(parseJson(tpl?.sections, []).flatMap(s => s.items).map(i => [i.key, i]));
  for (const r of rows) {
    const days = remindAfterDays(r, items.get(r.item_key));
    const reading = r.value_num != null ? ` (${Number(r.value_num)} ${r.unit || ''})`.replace(' )', ')') : '';
    const ins_ = await execute(
      `INSERT INTO service_reminders (workshop_id, customer_id, vehicle_id, service_type, due_at, last_service_at, last_service_wo_id, status, send_channel, notes, created_by)
       VALUES (?, ?, ?, ?, DATE_ADD(CURDATE(), INTERVAL ? DAY), CURDATE(), ?, 'scheduled', 'whatsapp', ?, ?)`,
      [ins.workshop_id, wo.customer_id, wo.vehicle_id, reminderTypeFor(r), days, wo.id,
        `Declined at the inspection of ${wo.work_order_number}: ${r.label}${reading}, ${r.rating === 'red' ? 'urgent' : 'needs attention'}. Recommended: ${r.recommendation || '-'}.`.slice(0, 1000),
        userId]);
    await execute('UPDATE dvi_results SET reminder_id = ? WHERE id = ?', [ins_.insertId, r.id]);
  }
}

router.post('/:id/decide', async (req, res) => {
  try {
    if (isTechnician(req.user) || !canSend(req.user)) return res.status(403).json({ success: false, code: 'ROLE_NOT_ALLOWED', message: "Your role can't record the customer's decision." });
    const found = await inspectionFor(req, req.params.id);
    if (!found) return res.status(404).json(NOT_FOUND);
    const { ins, wo } = found;
    if (ins.status !== 'completed') return res.status(409).json({ success: false, message: 'Complete the inspection first.' });
    const via = ['in_person', 'phone'].includes(req.body?.channel) ? req.body.channel : null;
    if (!via) return res.status(400).json({ success: false, message: 'channel must be in_person or phone' });
    const name = stripMarkup(String(req.body?.name || ''), 150)?.trim();
    if (!name || name.length < 2) return res.status(400).json({ success: false, code: 'NAME_REQUIRED', message: "Type the name of the person who decided." });
    const r = await applyDviDecisions({ ins, decisions: req.body?.decisions, via, name, userId: req.user.id });
    if (!r.ok) return res.status(r.status).json({ success: false, code: r.code, message: r.message });
    const [fresh] = await query('SELECT * FROM dvi_inspections WHERE id = ?', [ins.id]);
    res.json({ success: true, ...r, data: await loadFull(req, fresh, wo) });
  } catch (err) {
    console.error('POST /dvi/:id/decide error:', err);
    res.status(500).json({ success: false, message: 'Failed to record the decision' });
  }
});

export default router;
