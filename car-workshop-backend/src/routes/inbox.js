/**
 * ═══════════════════════════════════════════════════════════════════
 *  Customer channels inbox — WS2 demo (23 Nov 2026)
 * ═══════════════════════════════════════════════════════════════════
 *
 * One inbox for WhatsApp, Instagram, Facebook Messenger, the website,
 * phone calls and e-mail (lib/channel-inbox.js). Staff read and answer
 * conversations, match them to customers and turn them into an enquiry
 * (POST /api/enquiries, the Customers module), a booking
 * (POST /api/appointments) or a complaint (POST /api/disputes) — those
 * calls are made by the page with the existing APIs, and linked here with
 * PATCH. Connectors run in sandbox (simulated delivery, clearly marked).
 *
 *   GET    /counts                          unread badge for the menu
 *   GET    /conversations                   list: ?channel=whatsapp,instagram &status=active|open|pending|closed|all
 *                                           &unread=1 &assigned=me|unassigned|<userId> &search= &limit=
 *   POST   /conversations                   log a phone call / start a conversation
 *   GET    /conversations/:id               thread + customer, vehicles, open jobs, links, templates
 *   PATCH  /conversations/:id               status, assigned_to, customer_id, enquiry_id, appointment_id,
 *                                           work_order_id, dispute_id, contact_name / _phone / _email
 *   POST   /conversations/:id/read          unread → 0
 *   POST   /conversations/:id/messages      reply { body, template_key? } or note { body, note: true }
 *   POST   /conversations/:id/job-message   { work_order_id, kind: status|estimate|ready }
 *   POST   /messages/:id/retry              resend a failed reply
 *   GET    /staff                           who a conversation can be assigned to
 *   POST   /simulate                        managers: a customer message arrives (demo)
 *
 * The public Meta webhook is routes/channel-webhooks.js.
 *
 * Mounted at: /api/inbox (staff; technicians and customers are refused by lib/access.js).
 * ═══════════════════════════════════════════════════════════════════
 */
import express from 'express';
import { query, execute } from '../lib/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { requireManager } from '../lib/access.js';
import { enquiryContactMethods } from '../lib/crm-cycle.js';
import {
  CHANNELS, CHANNEL_KEYS, STATUSES, isSandbox, loadConversation, ingestInbound, sendMessage, retryMessage,
  advanceSandboxDelivery, openJobsFor, buildTemplates, jobMessage, matchCustomer, emitInboxUpdate, digitsOf,
} from '../lib/channel-inbox.js';
import { processMetaPayload, sandboxPayload, sandboxSenderId } from '../lib/meta-webhook.js';

const router = express.Router();
router.use(authMiddleware);

const fail = (res, err, what) => {
  if (err?.status && err.status < 500) return res.status(err.status).json({ success: false, message: err.message });
  console.error(`[inbox] ${what}:`, err);
  return res.status(500).json({ success: false, message: `Could not ${what}` });
};
const idOf = v => (v === undefined || v === null || v === '' ? null : Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : NaN);

// Staff who can hold a conversation: active, not customers or technicians, not test accounts.
const STAFF_SQL = `SELECT u.id, u.full_name, u.username, u.role, r.slug AS role_slug, r.name AS role_name
  FROM users u LEFT JOIN roles r ON r.id = u.role_id
  WHERE u.workshop_id = ? AND u.is_active = 1 AND u.role NOT IN ('customer','mechanic')
    AND COALESCE(r.slug, '') NOT IN ('customer','technician')
    AND COALESCE(u.email, '') NOT LIKE '%@example.invalid'`;

const LIST_SELECT = `
  SELECT c.*, cu.full_name AS customer_name, cu.code AS customer_code, au.full_name AS assigned_name,
         e.enquiry_number, e.status AS enquiry_status,
         a.appointment_date, a.appointment_time, a.status AS appointment_status,
         wo.work_order_number, wo.status AS work_order_status,
         d.case_number AS dispute_case_number, d.status AS dispute_status
    FROM channel_conversations c
    LEFT JOIN customers cu ON cu.id = c.customer_id AND cu.workshop_id = c.workshop_id
    LEFT JOIN users au ON au.id = c.assigned_to
    LEFT JOIN enquiries e ON e.id = c.enquiry_id AND e.workshop_id = c.workshop_id
    LEFT JOIN appointments a ON a.id = c.appointment_id AND a.workshop_id = c.workshop_id
    LEFT JOIN work_orders wo ON wo.id = c.work_order_id AND wo.workshop_id = c.workshop_id
    LEFT JOIN disputes d ON d.id = c.dispute_id AND d.workshop_id = c.workshop_id`;

// ─── GET /counts — the menu badge ─────────────────────────────
router.get('/counts', async (req, res) => {
  try {
    await advanceSandboxDelivery(req.workshopId);
    const [t] = await query(
      `SELECT SUM(unread_count > 0 AND status <> 'closed') AS unread_conversations,
              SUM(CASE WHEN status <> 'closed' THEN unread_count ELSE 0 END) AS unread_messages,
              SUM(status = 'open') AS open, SUM(status = 'pending') AS pending,
              SUM(status = 'open' AND assigned_to IS NULL) AS unassigned,
              SUM(status <> 'closed' AND unread_count > 0 AND assigned_to = ?) AS mine_unread
         FROM channel_conversations WHERE workshop_id = ?`,
      [req.user.id, req.workshopId]);
    const by = await query(
      `SELECT channel, SUM(status <> 'closed') AS active, SUM(unread_count > 0 AND status <> 'closed') AS unread
         FROM channel_conversations WHERE workshop_id = ? GROUP BY channel`, [req.workshopId]);
    const n = v => Number(v || 0);
    return res.json({
      success: true,
      data: {
        unread_conversations: n(t?.unread_conversations), unread_messages: n(t?.unread_messages),
        open: n(t?.open), pending: n(t?.pending), unassigned: n(t?.unassigned), mine_unread: n(t?.mine_unread),
        by_channel: Object.fromEntries(CHANNEL_KEYS.map(k => {
          const r = by.find(b => b.channel === k);
          return [k, { active: n(r?.active), unread: n(r?.unread) }];
        })),
        sandbox: true,
      },
    });
  } catch (err) { return fail(res, err, 'count the inbox'); }
});

// ─── GET /conversations ──────────────────────────────────────
router.get('/conversations', async (req, res) => {
  try {
    await advanceSandboxDelivery(req.workshopId);
    const { channel, status = 'active', unread, assigned, search } = req.query;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 300);
    const where = ['c.workshop_id = ?']; const params = [req.workshopId];

    const channels = String(channel || '').split(',').map(s => s.trim()).filter(s => CHANNEL_KEYS.includes(s));
    if (channels.length) { where.push('c.channel IN (?)'); params.push(channels); }
    if (status === 'active') where.push("c.status IN ('open','pending')");
    else if (STATUSES.includes(status)) { where.push('c.status = ?'); params.push(status); }
    if (unread === '1' || unread === 'true') where.push('c.unread_count > 0');
    if (assigned === 'me') { where.push('c.assigned_to = ?'); params.push(req.user.id); }
    else if (assigned === 'unassigned') where.push('c.assigned_to IS NULL');
    else if (idOf(assigned)) { where.push('c.assigned_to = ?'); params.push(idOf(assigned)); }
    const term = String(search || '').trim().slice(0, 80);
    if (term) {
      const s = `%${term}%`; const tail = digitsOf(term).slice(-9);
      where.push(`(c.contact_name LIKE ? OR c.contact_handle LIKE ? OR c.contact_email LIKE ? OR cu.full_name LIKE ?
                   OR c.last_message_preview LIKE ? ${tail.length >= 4 ? 'OR REGEXP_REPLACE(COALESCE(c.contact_phone, \'\'), \'[^0-9]\', \'\') LIKE ?' : ''}
                   OR EXISTS (SELECT 1 FROM channel_messages m WHERE m.conversation_id = c.id AND m.body LIKE ?))`);
      params.push(s, s, s, s, s, ...(tail.length >= 4 ? [`%${tail}%`] : []), s);
    }

    const rows = await query(
      `${LIST_SELECT} WHERE ${where.join(' AND ')}
        ORDER BY (c.unread_count > 0 AND c.status <> 'closed') DESC, c.last_message_at DESC, c.id DESC LIMIT ${limit}`,
      params);
    return res.json({ success: true, data: rows.map(r => ({ ...r, channel_label: CHANNELS[r.channel]?.label })), sandbox: true });
  } catch (err) { return fail(res, err, 'load the inbox'); }
});

// ─── POST /conversations — log a phone call / start one ──────
router.post('/conversations', async (req, res) => {
  try {
    const b = req.body || {};
    const channel = CHANNEL_KEYS.includes(b.channel) ? b.channel : 'phone';
    const name = String(b.contact_name || '').trim().slice(0, 200);
    const phone = String(b.contact_phone || '').trim().slice(0, 50) || null;
    const email = String(b.contact_email || '').trim().slice(0, 200) || null;
    const note = String(b.note || b.body || '').trim();
    if (!name && !phone && !email) return res.status(400).json({ success: false, message: 'Give the caller a name or a phone number.' });
    if (!note) return res.status(400).json({ success: false, message: 'Write what the call was about.' });
    let customerId = idOf(b.customer_id);
    if (Number.isNaN(customerId)) return res.status(400).json({ success: false, message: 'customer_id must be a customer id' });
    if (customerId) {
      const [c] = await query('SELECT id FROM customers WHERE id = ? AND workshop_id = ?', [customerId, req.workshopId]);
      if (!c) return res.status(400).json({ success: false, message: 'Customer not found' });
    } else {
      customerId = await matchCustomer({ workshopId: req.workshopId, phone, email, name });
    }
    const r = await execute(
      `INSERT INTO channel_conversations
         (workshop_id, channel, contact_name, contact_phone, contact_email, customer_id, status, assigned_to, subject,
          last_message_at, last_message_preview, last_direction, sandbox)
       VALUES (?,?,?,?,?,?, 'open', ?, ?, NOW(), ?, 'note', ?)`,
      [req.workshopId, channel, name || null, phone, email, customerId || null, req.user.id,
       String(b.subject || '').trim().slice(0, 200) || (channel === 'phone' ? 'Phone call' : null),
       `Note: ${note}`.replace(/\s+/g, ' ').slice(0, 255), isSandbox(req.workshopId, channel) ? 1 : 0]);
    await execute(
      `INSERT INTO channel_messages (workshop_id, conversation_id, direction, body, delivery_status, sent_by, sandbox)
       VALUES (?,?, 'note', ?, 'sent', ?, 0)`, [req.workshopId, r.insertId, note.slice(0, 4000), req.user.id]);
    emitInboxUpdate(req.workshopId, { conversation_id: r.insertId, kind: 'created' });
    return res.status(201).json({ success: true, data: await loadConversation(req.workshopId, r.insertId) });
  } catch (err) { return fail(res, err, 'log the conversation'); }
});

// ─── GET /conversations/:id ──────────────────────────────────
router.get('/conversations/:id', async (req, res) => {
  try {
    await advanceSandboxDelivery(req.workshopId);
    const [conv] = await query(`${LIST_SELECT} WHERE c.id = ? AND c.workshop_id = ?`, [req.params.id, req.workshopId]);
    if (!conv) return res.status(404).json({ success: false, message: 'Conversation not found' });

    const messages = await query(
      `SELECT m.id, m.direction, m.body, m.template_key, m.delivery_status, m.error, m.sent_by, m.sandbox,
              m.delivered_at, m.read_at, m.created_at, u.full_name AS sent_by_name
         FROM channel_messages m LEFT JOIN users u ON u.id = m.sent_by
        WHERE m.conversation_id = ? AND m.workshop_id = ?
        ORDER BY m.created_at, m.id LIMIT 500`,
      [conv.id, req.workshopId]);

    const [customer] = conv.customer_id ? await query(
      `SELECT id, full_name, phone, email, code, emirate, customer_class, customer_subcategory, is_active, created_at
         FROM customers WHERE id = ? AND workshop_id = ?`, [conv.customer_id, req.workshopId]) : [];
    const vehicles = customer ? await query(
      `SELECT id, plate_number, make, model, year, mileage FROM vehicles
        WHERE customer_id = ? AND workshop_id = ? AND COALESCE(is_active, 1) = 1 ORDER BY updated_at DESC, id DESC LIMIT 8`,
      [customer.id, req.workshopId]) : [];
    const jobs = await openJobsFor(req.workshopId, customer?.id || null, conv.work_order_id);

    // The booking: the one linked, else the customer's next one.
    const APPT = `SELECT a.id, a.appointment_date, a.appointment_time, a.status, a.service_category, a.slot_duration_min,
                         v.plate_number FROM appointments a LEFT JOIN vehicles v ON v.id = a.vehicle_id`;
    let [appointment] = conv.appointment_id
      ? await query(`${APPT} WHERE a.id = ? AND a.workshop_id = ?`, [conv.appointment_id, req.workshopId]) : [];
    if (!appointment && customer) {
      [appointment] = await query(
        `${APPT} WHERE a.workshop_id = ? AND a.customer_id = ? AND a.status IN ('pending','confirmed')
            AND a.appointment_date >= CURDATE() ORDER BY a.appointment_date, a.appointment_time LIMIT 1`,
        [req.workshopId, customer.id]);
    }
    const [enquiry] = conv.enquiry_id ? await query(
      `SELECT id, enquiry_number, status, description, work_order_id, converted_work_order_id, created_at
         FROM enquiries WHERE id = ? AND workshop_id = ?`, [conv.enquiry_id, req.workshopId]) : [];
    const openEnquiries = customer && !conv.enquiry_id ? await query(
      `SELECT id, enquiry_number, status, created_at FROM enquiries
        WHERE customer_id = ? AND workshop_id = ? AND status IN ('new','quoted','nurture') ORDER BY created_at DESC LIMIT 3`,
      [customer.id, req.workshopId]) : [];
    const [dispute] = conv.dispute_id ? await query(
      'SELECT id, case_number, status, severity, reason, created_at FROM disputes WHERE id = ? AND workshop_id = ?',
      [conv.dispute_id, req.workshopId]) : [];

    // Not matched: customers with the same name, to link with one click.
    const suggestions = !customer && conv.contact_name ? await query(
      `SELECT id, full_name, phone, email, code FROM customers
        WHERE workshop_id = ? AND is_active = 1 AND full_name LIKE ? ORDER BY updated_at DESC LIMIT 4`,
      [req.workshopId, `%${String(conv.contact_name).trim().replace(/[%_]/g, '')}%`]) : [];

    const templates = await buildTemplates(req.workshopId, conv, { customer, jobs, appointment });
    // What the enquiry from this conversation starts as (POST /api/enquiries).
    const methods = await enquiryContactMethods().catch(() => []);
    const social = methods.includes('social') ? 'social' : 'phone';
    const enquiryDefaults = {
      contact_method: { whatsapp: 'whatsapp', website: 'website_form', email: 'email', phone: 'phone', instagram: social, facebook: social }[conv.channel],
      source_channel: customer ? 'owned_repeat' : 'search_discovery',
      source_detail: { whatsapp: 'WhatsApp', instagram: 'Instagram DM', facebook: 'Facebook Messenger', website: 'Website / price menu',
        phone: 'Phone call', email: 'E-mail' }[conv.channel],
      description: messages.filter(m => m.direction === 'in').slice(-4).map(m => m.body).join('\n').slice(0, 2000),
    };

    return res.json({
      success: true,
      data: {
        conversation: { ...conv, channel_label: CHANNELS[conv.channel]?.label, connector: CHANNELS[conv.channel]?.connector },
        messages, customer: customer || null, vehicles, jobs, appointment: appointment || null,
        appointment_linked: !!conv.appointment_id, enquiry: enquiry || null, open_enquiries: openEnquiries,
        dispute: dispute || null, suggestions, templates, enquiry_defaults: enquiryDefaults,
        sandbox: !!conv.sandbox || isSandbox(req.workshopId, conv.channel),
      },
    });
  } catch (err) { return fail(res, err, 'load the conversation'); }
});

// ─── PATCH /conversations/:id ────────────────────────────────
const LINKS = {
  customer_id: { sql: 'SELECT id FROM customers WHERE id = ? AND workshop_id = ?', label: 'Customer' },
  enquiry_id: { sql: 'SELECT id, customer_id, COALESCE(converted_work_order_id, work_order_id) AS work_order_id FROM enquiries WHERE id = ? AND workshop_id = ?', label: 'Enquiry' },
  appointment_id: { sql: 'SELECT id, customer_id, work_order_id FROM appointments WHERE id = ? AND workshop_id = ?', label: 'Booking' },
  work_order_id: { sql: 'SELECT id, customer_id FROM work_orders WHERE id = ? AND workshop_id = ?', label: 'Work order' },
  dispute_id: { sql: 'SELECT id, customer_id, work_order_id FROM disputes WHERE id = ? AND workshop_id = ?', label: 'Complaint' },
};

router.patch('/conversations/:id', async (req, res) => {
  try {
    const conv = await loadConversation(req.workshopId, req.params.id);
    if (!conv) return res.status(404).json({ success: false, message: 'Conversation not found' });
    const b = req.body || {};
    const set = {};

    if (b.status !== undefined) {
      if (!STATUSES.includes(b.status)) return res.status(400).json({ success: false, message: `status must be one of: ${STATUSES.join(', ')}` });
      set.status = b.status;
      set.closed_at = b.status === 'closed' ? new Date() : null;
      if (b.status === 'closed') set.unread_count = 0;
    }
    if (b.assigned_to !== undefined) {
      const id = idOf(b.assigned_to);
      if (Number.isNaN(id)) return res.status(400).json({ success: false, message: 'assigned_to must be a user id' });
      if (id) {
        const [u] = await query(`${STAFF_SQL.replace("AND COALESCE(u.email, '') NOT LIKE '%@example.invalid'", '')} AND u.id = ?`, [req.workshopId, id]);
        if (!u) return res.status(400).json({ success: false, message: 'That staff member is not in this workshop' });
      }
      set.assigned_to = id;
    }
    // Links: each must be this workshop's; linking a record also fills the
    // customer (and its work order) when the conversation has none yet.
    const derived = {};
    for (const [key, def] of Object.entries(LINKS)) {
      if (b[key] === undefined) continue;
      const id = idOf(b[key]);
      if (Number.isNaN(id)) return res.status(400).json({ success: false, message: `${key} must be an id` });
      if (id) {
        const [row] = await query(def.sql, [id, req.workshopId]);
        if (!row) return res.status(400).json({ success: false, message: `${def.label} not found` });
        if (row.customer_id && key !== 'customer_id') derived.customer_id ??= row.customer_id;
        if (row.work_order_id && key !== 'work_order_id') derived.work_order_id ??= row.work_order_id;
      }
      set[key] = id;
    }
    if (derived.customer_id && set.customer_id === undefined && !conv.customer_id) set.customer_id = derived.customer_id;
    if (derived.work_order_id && set.work_order_id === undefined && !conv.work_order_id) set.work_order_id = derived.work_order_id;

    for (const [key, max] of [['contact_name', 200], ['contact_phone', 50], ['contact_email', 200], ['subject', 200]]) {
      if (b[key] === undefined) continue;
      const v = String(b[key] ?? '').trim().slice(0, max);
      if (key === 'contact_email' && v && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) {
        return res.status(400).json({ success: false, message: 'That e-mail address does not look right' });
      }
      if (key === 'contact_phone' && v && digitsOf(v).length < 7) {
        return res.status(400).json({ success: false, message: 'That phone number does not look right' });
      }
      set[key] = v || null;
    }
    // A number or e-mail added to an unmatched conversation: try the customer list again.
    if (!conv.customer_id && set.customer_id === undefined && (set.contact_phone || set.contact_email)) {
      const hit = await matchCustomer({ workshopId: req.workshopId, phone: set.contact_phone, email: set.contact_email, name: conv.contact_name });
      if (hit) set.customer_id = hit;
    }

    const keys = Object.keys(set);
    if (!keys.length) return res.status(400).json({ success: false, message: 'Nothing to change' });
    await execute(
      `UPDATE channel_conversations SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ? AND workshop_id = ?`,
      [...keys.map(k => set[k]), conv.id, req.workshopId]);
    emitInboxUpdate(req.workshopId, { conversation_id: conv.id, kind: 'updated' });
    const [row] = await query(`${LIST_SELECT} WHERE c.id = ? AND c.workshop_id = ?`, [conv.id, req.workshopId]);
    return res.json({ success: true, data: row });
  } catch (err) { return fail(res, err, 'update the conversation'); }
});

// ─── POST /conversations/:id/read ────────────────────────────
router.post('/conversations/:id/read', async (req, res) => {
  try {
    const r = await execute('UPDATE channel_conversations SET unread_count = 0 WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
    if (!r.affectedRows) return res.status(404).json({ success: false, message: 'Conversation not found' });
    emitInboxUpdate(req.workshopId, { conversation_id: Number(req.params.id), kind: 'read' });
    return res.json({ success: true });
  } catch (err) { return fail(res, err, 'mark it read'); }
});

// ─── POST /conversations/:id/messages ────────────────────────
router.post('/conversations/:id/messages', async (req, res) => {
  try {
    const b = req.body || {};
    const message = await sendMessage({
      workshopId: req.workshopId, conversationId: req.params.id, body: b.body, templateKey: b.template_key || null,
      userId: req.user.id, note: b.note === true || b.note === 'true',
    });
    return res.status(201).json({ success: message.delivery_status !== 'failed', data: message,
      ...(message.delivery_status === 'failed' ? { message: message.error } : {}) });
  } catch (err) { return fail(res, err, 'send the message'); }
});

// ─── POST /conversations/:id/job-message ─────────────────────
router.post('/conversations/:id/job-message', async (req, res) => {
  try {
    const conv = await loadConversation(req.workshopId, req.params.id);
    if (!conv) return res.status(404).json({ success: false, message: 'Conversation not found' });
    const kind = ['status', 'estimate', 'ready'].includes(req.body?.kind) ? req.body.kind : null;
    const woId = idOf(req.body?.work_order_id);
    if (!kind || !woId) return res.status(400).json({ success: false, message: 'work_order_id and kind (status, estimate or ready) are required' });
    const { text, templateKey, job } = await jobMessage(req.workshopId, conv, woId, kind);
    if (!conv.work_order_id) await execute('UPDATE channel_conversations SET work_order_id = ? WHERE id = ?', [job.id, conv.id]);
    const message = await sendMessage({ workshopId: req.workshopId, conversationId: conv.id, body: text, templateKey, userId: req.user.id });
    return res.status(201).json({ success: message.delivery_status !== 'failed', data: message,
      ...(message.delivery_status === 'failed' ? { message: message.error } : {}) });
  } catch (err) { return fail(res, err, 'send the job update'); }
});

// ─── POST /messages/:id/retry ────────────────────────────────
router.post('/messages/:id/retry', async (req, res) => {
  try {
    const message = await retryMessage({ workshopId: req.workshopId, messageId: req.params.id });
    return res.json({ success: true, data: message });
  } catch (err) { return fail(res, err, 'resend the message'); }
});

// ─── GET /staff ──────────────────────────────────────────────
router.get('/staff', async (req, res) => {
  try {
    const rows = await query(`${STAFF_SQL} ORDER BY u.full_name`, [req.workshopId]);
    return res.json({ success: true, data: rows });
  } catch (err) { return fail(res, err, 'load the staff list'); }
});

// ─── POST /simulate — managers: a customer writes in (demo) ──
// WhatsApp / Instagram / Facebook go through the same webhook code as Meta's
// real calls (lib/meta-webhook.js), with the payload Meta would send.
router.post('/simulate', requireManager, async (req, res) => {
  try {
    const b = req.body || {};
    const channel = CHANNEL_KEYS.includes(b.channel) ? b.channel : null;
    const text = String(b.text || '').trim().slice(0, 2000);
    const name = String(b.contact_name || '').trim().slice(0, 200);
    const phone = String(b.contact_phone || '').trim().slice(0, 50);
    const email = String(b.contact_email || '').trim().slice(0, 200);
    const handle = String(b.contact_handle || '').trim().replace(/^@?/, '@').slice(0, 120);
    if (!channel) return res.status(400).json({ success: false, message: `channel must be one of: ${CHANNEL_KEYS.join(', ')}` });
    if (!text) return res.status(400).json({ success: false, message: 'Type the customer\'s message.' });
    if (['whatsapp', 'phone'].includes(channel) && digitsOf(phone).length < 7) {
      return res.status(400).json({ success: false, message: 'A WhatsApp or SMS message needs the customer\'s phone number.' });
    }
    if (channel === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return res.status(400).json({ success: false, message: 'An e-mail needs the customer\'s e-mail address.' });
    }
    if (['instagram', 'facebook'].includes(channel) && !name && handle === '@') {
      return res.status(400).json({ success: false, message: 'Give the sender a name or a handle.' });
    }

    let conversationId = null;
    if (['whatsapp', 'instagram', 'facebook'].includes(channel)) {
      const senderId = channel === 'whatsapp' ? null : sandboxSenderId(channel, handle !== '@' ? handle : name);
      const payload = sandboxPayload(channel, { name, phone, handle, text, senderId });
      const profiles = senderId ? { [senderId]: { name: name || null, handle: handle !== '@' ? handle : null, phone: phone || null } } : {};
      const r = await processMetaPayload(payload, { workshopId: req.workshopId, sandbox: true, profiles });
      conversationId = r.conversations[0] || null;
    } else {
      const event = { website: 'chat.message', email: 'email.received', phone: 'sms.received' }[channel];
      const threadId = channel === 'website' ? `web-${digitsOf(phone) || email || name}`.slice(0, 190) : null;
      const r = await ingestInbound({
        workshopId: req.workshopId, channel, threadId, contactName: name || null, phone: phone || null, email: email || null,
        text, event, sandbox: true, subject: channel === 'email' ? String(b.subject || 'Enquiry').slice(0, 200) : null,
      });
      conversationId = r.conversation?.id || null;
    }
    return res.status(201).json({ success: true, data: conversationId ? await loadConversation(req.workshopId, conversationId) : null });
  } catch (err) { return fail(res, err, 'simulate the message'); }
});

export default router;
