/**
 * /api/public/dvi — the customer's vehicle health check (WS2 2A.4.3).
 *
 * No login: the 256-bit token in the link (made when the inspection is
 * completed, routes/dvi.js) is the key, and it expires: share_expires_at
 * (DVI_LINK_DAYS, default 14; sending it again extends it), and in any case
 * PUBLIC_LINK_TTL_DAYS after the job is finished (lib/tokens.js).
 *
 *   GET  /:token                     the report: each item, its rating and reading, photos and video, decisions
 *   GET  /:token/media/:mediaId      a photo or video (?thumb=1 the thumbnail); video seeks (range requests)
 *   POST /:token/decide              { decisions: { resultId: approved | declined }, name }
 *
 * The customer decides each flagged line on its own. The decision is stored
 * with the time and the channel the link was sent by (whatsapp / sms / email,
 * else link), and acted on by applyDviDecisions (routes/dvi.js).
 */
import express from 'express';
import { query } from '../lib/database.js';
import { inspectionLinkLimiter } from '../lib/rate-limits.js';
import { publicLinkExpired, PUBLIC_LINK_TTL_DAYS } from '../lib/tokens.js';
import { stripMarkup } from '../lib/sanitize.js';
import { applyDviDecisions, sendMediaFile, resultOut, summarise } from './dvi.js';

const router = express.Router();
router.use(inspectionLinkLimiter);

const TOKEN_RE = /^[A-Za-z0-9_-]{40,64}$/;

async function loadByToken(token, res) {
  const [row] = TOKEN_RE.test(token || '') ? await query(
    `SELECT i.*, wo.work_order_number, wo.status AS wo_status, wo.completed_at AS wo_completed_at, wo.cancelled_at AS wo_cancelled_at,
            v.plate_number, v.make, v.model, v.year,
            COALESCE(NULLIF(TRIM(c.full_name), ''), NULLIF(TRIM(wo.customer_name), '')) AS customer_display_name,
            w.name AS workshop_name, w.phone AS workshop_phone, w.logo_url AS workshop_logo,
            t.name AS template_name, t.version AS template_version, t.interim
       FROM dvi_inspections i
       JOIN work_orders wo ON wo.id = i.work_order_id AND wo.workshop_id = i.workshop_id
       JOIN workshops w ON w.id = i.workshop_id
       JOIN dvi_templates t ON t.id = i.template_id
       LEFT JOIN vehicles v ON v.id = wo.vehicle_id
       LEFT JOIN customers c ON c.id = wo.customer_id AND c.workshop_id = wo.workshop_id
      WHERE i.share_token = ? AND i.status = 'completed'`, [token]) : [];
  if (!row) { res.status(404).json({ success: false, message: 'This link is not valid.' }); return null; }
  const expired = (row.share_expires_at && new Date(row.share_expires_at) < new Date())
    || publicLinkExpired({ status: row.wo_status, completed_at: row.wo_completed_at, cancelled_at: row.wo_cancelled_at });
  if (expired) {
    res.status(410).json({ success: false, code: 'LINK_EXPIRED', message: `This link has expired. Please contact ${row.workshop_name || 'the workshop'} for a new one.`,
      workshop_phone: row.workshop_phone || null, ttl_days: PUBLIC_LINK_TTL_DAYS });
    return null;
  }
  if (row.wo_status === 'cancelled') {
    res.status(410).json({ success: false, code: 'CANCELLED', message: 'This job was cancelled, so the health check is no longer available here.' });
    return null;
  }
  return row;
}

const firstName = n => String(n || '').trim().split(/\s+/)[0] || null;

router.get('/:token', async (req, res) => {
  try {
    const row = await loadByToken(req.params.token, res);
    if (!row) return;
    const results = (await query('SELECT * FROM dvi_results WHERE inspection_id = ? ORDER BY sort_order, id', [row.id])).map(resultOut);
    const media = await query('SELECT id, result_id, kind, thumb_file IS NOT NULL AS has_thumb FROM dvi_media WHERE inspection_id = ? ORDER BY id', [row.id]);
    const sections = [];
    for (const r of results) {
      if (r.check_type === 'note' && !r.value_text) continue;
      let s = sections[sections.length - 1];
      if (!s || s.title !== r.section_title) { s = { title: r.section_title, items: [] }; sections.push(s); }
      s.items.push({
        id: r.id, label: r.label, check_type: r.check_type, rating: r.rating,
        value: r.value_num ?? r.value_text, unit: r.unit,
        limits: r.rule && r.rule.green != null ? { direction: r.rule.direction, green: r.rule.green, amber: r.rule.amber } : null,
        note: r.note, recommendation: ['amber', 'red'].includes(r.rating) ? r.recommendation : null,
        decision: r.decision, decided_at: r.decided_at, decided_by_name: r.decision && r.decision !== 'pending' ? r.decided_by_name : null,
        media: media.filter(m => m.result_id === r.id).map(m => ({ id: m.id, kind: m.kind, has_thumb: !!m.has_thumb })),
      });
    }
    res.json({
      success: true,
      data: {
        workshop: { name: row.workshop_name, phone: row.workshop_phone, logo: row.workshop_logo },
        vehicle: { plate: row.plate_number, make: row.make, model: row.model, year: row.year },
        work_order_number: row.work_order_number,
        customer_first_name: firstName(row.customer_display_name),
        completed_at: row.completed_at, expires_at: row.share_expires_at,
        template: { name: row.template_name, version: row.template_version, interim: !!row.interim },
        summary: summarise(results), sections,
      },
    });
  } catch (err) {
    console.error('GET /public/dvi/:token error:', err);
    res.status(500).json({ success: false, message: 'Failed to load the health check' });
  }
});

router.get('/:token/media/:mediaId', async (req, res) => {
  try {
    const row = await loadByToken(req.params.token, res);
    if (!row) return;
    const [m] = await query('SELECT * FROM dvi_media WHERE id = ? AND inspection_id = ?', [req.params.mediaId, row.id]);
    if (!m) return res.status(404).json({ success: false, message: 'Not found' });
    if (req.query.thumb && m.thumb_file) return sendMediaFile(res, m.thumb_file, 'image/jpeg');
    return sendMediaFile(res, m.file, m.mime);
  } catch (err) {
    console.error('GET /public/dvi/:token/media error:', err);
    res.status(500).json({ success: false, message: 'Failed to load the file' });
  }
});

router.post('/:token/decide', async (req, res) => {
  try {
    const row = await loadByToken(req.params.token, res);
    if (!row) return;
    if (row.wo_status === 'completed') return res.status(409).json({ success: false, code: 'JOB_CLOSED', message: 'This job is finished. Please contact the workshop.' });
    const name = (stripMarkup(String(req.body?.name || ''), 150) || '').replace(/\s+/g, ' ').trim();
    if (name.length < 2) return res.status(400).json({ success: false, code: 'NAME_REQUIRED', message: 'Please type your name.' });
    const d = req.body?.decisions;
    if (!d || typeof d !== 'object' || Array.isArray(d) || Object.keys(d).length > 400) return res.status(400).json({ success: false, message: 'decisions is required' });
    const via = ['whatsapp', 'sms', 'email'].includes(row.shared_via) ? row.shared_via : 'link';
    const r = await applyDviDecisions({ ins: row, decisions: d, via, name });
    if (!r.ok) return res.status(r.status).json({ success: false, code: r.code, message: r.message });
    res.json({ success: true, decided: r.decided, approved: r.approved, declined: r.declined });
  } catch (err) {
    console.error('POST /public/dvi/:token/decide error:', err);
    res.status(500).json({ success: false, message: 'Failed to record your decision' });
  }
});

export default router;
