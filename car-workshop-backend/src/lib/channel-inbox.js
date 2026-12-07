/**
 * channel-inbox.js — the customer channels inbox (WS2 demo, 23 Nov 2026).
 *
 * One inbox for WhatsApp, Instagram and Facebook Messenger (Meta), the
 * website, phone calls and e-mail (tables channel_conversations and
 * channel_messages, migration 20261123_channel_inbox.sql).
 *
 *   ingestInbound()  — a customer's message arrives (the Meta webhook, the
 *                      "Simulate incoming message" demo action): the
 *                      conversation is found or opened, matched to a customer
 *                      by phone / e-mail, and the message logged in.
 *   sendMessage()    — staff reply (or an internal note). Goes out through
 *                      the channel's transport and is logged out.
 *   advanceSandboxDelivery() — simulated delivery receipts.
 *
 * Every message in and out is written to integration_messages
 * (lib/integration-log.js) under the connector of its channel, which the
 * Integrations hub shows: meta_whatsapp, meta_instagram, meta_facebook,
 * website, sms_email (phone / SMS and e-mail).
 *
 * SANDBOX. No connector has credentials yet, so every channel runs in
 * sandbox: transport() builds the exact request the live API takes (the
 * WhatsApp Cloud API /messages body, the Messenger / Instagram Send API body)
 * and returns a simulated answer without any network call; a sent message
 * then moves to delivered (≈2 s) and read (≈6 s) on its own, as the status
 * webhooks would move it. Real credentials plug in at transport() and
 * isSandbox() — the screens, tables and log do not change.
 */
import crypto from 'crypto';
import { query, execute } from './database.js';
import { logIntegrationMessage, updateIntegrationMessage } from './integration-log.js';
import { findCustomerByContact } from './crm-cycle.js';
import { customerMessageView, customerVars } from './notify.js';
import { customerStatusUrl, customerAppBase } from './customer-link.js';
import { woLabel } from './status-labels.js';
import { getIO } from './socket.js';

/** The channels, their connector key in the integration log, and what a reply needs. */
export const CHANNELS = Object.freeze({
  whatsapp:  { label: 'WhatsApp',           connector: 'meta_whatsapp',  needs: 'phone',  readReceipts: true },
  instagram: { label: 'Instagram',          connector: 'meta_instagram', needs: 'thread', readReceipts: true },
  facebook:  { label: 'Facebook Messenger', connector: 'meta_facebook',  needs: 'thread', readReceipts: true },
  website:   { label: 'Website',            connector: 'website',        needs: 'any',    readReceipts: true },
  phone:     { label: 'Phone / SMS',        connector: 'sms_email',      needs: 'phone',  readReceipts: false },
  email:     { label: 'E-mail',             connector: 'sms_email',      needs: 'email',  readReceipts: false },
});
export const CHANNEL_KEYS = Object.keys(CHANNELS);
export const STATUSES = ['open', 'pending', 'closed'];

/** Quick reply templates, in the order the reply box shows them. */
export const TEMPLATE_KEYS = ['booking_confirmation', 'estimate_link', 'vehicle_ready', 'reminder'];

/**
 * Is this channel running in sandbox for the workshop? Always, until the
 * Integrations hub stores live credentials for its connector — then this
 * reads that setting and transport() makes the real call.
 */
export function isSandbox(/* workshopId, channel */) {
  return true;
}

// ─── small helpers ────────────────────────────────────────────

export const digitsOf = s => String(s || '')
  .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
  .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0))
  .replace(/\D/g, '');
const clip = (s, n) => (s == null ? null : String(s).trim().slice(0, n) || null);
const preview = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 255);
const firstName = s => String(s || '').trim().split(/\s+/)[0] || 'there';
const sandboxId = prefix => `${prefix}${crypto.randomBytes(12).toString('hex').toUpperCase()}`;

/** Tell the workshop's open screens (Inbox, the menu badge) something changed. */
export function emitInboxUpdate(workshopId, data = {}) {
  try { getIO().to(`workshop:${workshopId}`).emit('inbox:update', { workshop_id: workshopId, ...data }); } catch { /* socket not up (scripts) */ }
}

// ─── conversations ────────────────────────────────────────────

/** A conversation row of this workshop, or null. */
export async function loadConversation(workshopId, id) {
  const [row] = await query('SELECT * FROM channel_conversations WHERE id = ? AND workshop_id = ?', [id, workshopId]);
  return row || null;
}

/**
 * The conversation an inbound message belongs to: the thread id on the
 * channel (WhatsApp wa_id, Messenger / Instagram sender id), else — for
 * channels without one — the same phone (last 9 digits) or e-mail. Closed
 * conversations are reopened by the next message rather than duplicated.
 */
async function findConversation({ workshopId, channel, threadId, phone, email }) {
  if (threadId) {
    const [hit] = await query(
      'SELECT * FROM channel_conversations WHERE workshop_id = ? AND channel = ? AND external_thread_id = ? LIMIT 1',
      [workshopId, channel, threadId]);
    if (hit) return hit;
  }
  const tail = digitsOf(phone).slice(-9);
  if (tail.length === 9 && ['whatsapp', 'phone', 'website'].includes(channel)) {
    const [hit] = await query(
      `SELECT * FROM channel_conversations WHERE workshop_id = ? AND channel = ?
          AND RIGHT(REGEXP_REPLACE(COALESCE(contact_phone, ''), '[^0-9]', ''), 9) = ?
        ORDER BY (status <> 'closed') DESC, last_message_at DESC LIMIT 1`,
      [workshopId, channel, tail]);
    if (hit) return hit;
  }
  if (email && ['email', 'website'].includes(channel)) {
    const [hit] = await query(
      `SELECT * FROM channel_conversations WHERE workshop_id = ? AND channel = ? AND LOWER(contact_email) = LOWER(?)
        ORDER BY (status <> 'closed') DESC, last_message_at DESC LIMIT 1`,
      [workshopId, channel, email]);
    if (hit) return hit;
  }
  return null;
}

/** The active customer on file with this phone / e-mail (crm-cycle's rule), or null. */
export async function matchCustomer({ workshopId, phone, email, name }) {
  try {
    return await findCustomerByContact({ workshopId, phone, email, name }) || null;
  } catch {
    return null;
  }
}

/**
 * A customer's message arrives. Finds or opens its conversation (matched to
 * a customer by phone / e-mail), stores the message, bumps the unread count,
 * reopens a closed conversation and logs it in.
 *
 * Messages carrying an externalMessageId already stored are ignored (Meta
 * retries a webhook it did not get a 200 for).
 *
 * @returns {Promise<{conversation: object, message: object|null, created: boolean, duplicate: boolean}>}
 */
export async function ingestInbound({
  workshopId, channel, threadId = null, contactName = null, phone = null, email = null, handle = null,
  text, externalMessageId = null, subject = null, sandbox = isSandbox(workshopId, channel),
  logPayload = null, event = 'message.received', at = null,
}) {
  if (!CHANNELS[channel]) throw new Error(`Unknown channel ${channel}`);
  const body = String(text || '').trim().slice(0, 4000);
  if (!body) throw new Error('Empty message');

  if (externalMessageId) {
    const [dup] = await query(
      'SELECT id, conversation_id FROM channel_messages WHERE workshop_id = ? AND external_message_id = ? LIMIT 1',
      [workshopId, externalMessageId]);
    if (dup) return { conversation: await loadConversation(workshopId, dup.conversation_id), message: null, created: false, duplicate: true };
  }

  let conv = await findConversation({ workshopId, channel, threadId, phone, email });
  let created = false;
  if (!conv) {
    const customerId = await matchCustomer({ workshopId, phone, email, name: contactName });
    const r = await execute(
      `INSERT INTO channel_conversations
         (workshop_id, channel, contact_name, contact_phone, contact_email, contact_handle, external_thread_id,
          customer_id, status, subject, sandbox)
       VALUES (?,?,?,?,?,?,?,?, 'open', ?, ?)`,
      [workshopId, channel, clip(contactName, 200), clip(phone, 50), clip(email, 200), clip(handle, 120), clip(threadId, 190),
       customerId, clip(subject, 200), sandbox ? 1 : 0]);
    conv = await loadConversation(workshopId, r.insertId);
    created = true;
  } else {
    // Fill in what the conversation did not know yet (a name, a number).
    await execute(
      `UPDATE channel_conversations
          SET contact_name = COALESCE(contact_name, ?), contact_phone = COALESCE(contact_phone, ?),
              contact_email = COALESCE(contact_email, ?), contact_handle = COALESCE(contact_handle, ?),
              external_thread_id = COALESCE(external_thread_id, ?)
        WHERE id = ?`,
      [clip(contactName, 200), clip(phone, 50), clip(email, 200), clip(handle, 120), clip(threadId, 190), conv.id]);
    if (!conv.customer_id && (phone || email)) {
      const customerId = await matchCustomer({ workshopId, phone, email, name: contactName || conv.contact_name });
      if (customerId) await execute('UPDATE channel_conversations SET customer_id = ? WHERE id = ? AND customer_id IS NULL', [customerId, conv.id]);
    }
  }

  const reference = phone || email || handle || threadId || null;
  const logId = await logIntegrationMessage({
    workshopId, connector: CHANNELS[channel].connector, direction: 'in', event,
    reference, status: 'success', latencyMs: null, sandbox,
    payload: logPayload || { channel, from: reference, name: contactName, text: body },
    response: { conversation_id: conv.id, accepted: true },
  });

  let m;
  try {
    m = await execute(
      `INSERT INTO channel_messages
         (workshop_id, conversation_id, direction, body, delivery_status, external_message_id, integration_message_id, sandbox, created_at)
       VALUES (?,?, 'in', ?, 'received', ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
      [workshopId, conv.id, body, clip(externalMessageId, 190), logId, sandbox ? 1 : 0, at]);
  } catch (err) {
    // A concurrent retry of the same webhook got there first (unique idx_cm_ext).
    if (err?.code === 'ER_DUP_ENTRY' && externalMessageId) {
      const [dup] = await query(
        'SELECT conversation_id FROM channel_messages WHERE workshop_id = ? AND external_message_id = ? LIMIT 1',
        [workshopId, clip(externalMessageId, 190)]);
      return { conversation: await loadConversation(workshopId, dup?.conversation_id ?? conv.id), message: null, created: false, duplicate: true };
    }
    throw err;
  }
  await execute(
    `UPDATE channel_conversations
        SET last_message_at = NOW(), last_message_preview = ?, last_direction = 'in', unread_count = unread_count + 1,
            status = 'open', closed_at = NULL
      WHERE id = ?`,
    [preview(body), conv.id]);

  const [message] = await query('SELECT * FROM channel_messages WHERE id = ?', [m.insertId]);
  conv = await loadConversation(workshopId, conv.id);
  emitInboxUpdate(workshopId, { conversation_id: conv.id, kind: 'message.in' });
  return { conversation: conv, message, created, duplicate: false };
}

// ─── sending ─────────────────────────────────────────────────

/** Where a reply on this conversation goes, or why it cannot go. */
function addressFor(conv) {
  const need = CHANNELS[conv.channel]?.needs;
  const phone = digitsOf(conv.contact_phone);
  if (need === 'phone') {
    return phone.length >= 7 ? { to: phone }
      : { error: `No phone number on this conversation — add it to reply by ${CHANNELS[conv.channel].label}.` };
  }
  if (need === 'thread') {
    return conv.external_thread_id ? { to: conv.external_thread_id }
      : { error: `This ${CHANNELS[conv.channel].label} conversation has no sender id — reply from the Meta inbox.` };
  }
  if (need === 'email') {
    return conv.contact_email ? { to: conv.contact_email } : { error: 'No e-mail address on this conversation.' };
  }
  // website: the chat session while it is open, else the visitor's e-mail / phone
  const to = conv.external_thread_id || conv.contact_email || (phone.length >= 7 ? phone : '');
  return to ? { to } : { error: 'The website visitor left no session, e-mail or phone to reply to.' };
}

/**
 * Sends one message on a channel. In sandbox: builds the request the live
 * API takes and answers as it would, with no network call. The live
 * connectors plug in here (WhatsApp Cloud API POST /{phone_number_id}/messages,
 * Messenger / Instagram Send API POST /me/messages, the SMS and e-mail
 * providers) once the Integrations hub holds their credentials.
 */
async function transport({ channel, to, body, subject }) {
  let request; let response; let externalId;
  switch (channel) {
    case 'whatsapp':
      externalId = sandboxId('wamid.SBX');
      request = { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: true, body } };
      response = { messaging_product: 'whatsapp', contacts: [{ input: to, wa_id: to }], messages: [{ id: externalId }] };
      break;
    case 'instagram':
    case 'facebook':
      externalId = sandboxId('m_SBX');
      request = { recipient: { id: to }, messaging_type: 'RESPONSE', message: { text: body } };
      response = { recipient_id: to, message_id: externalId };
      break;
    case 'phone':
      externalId = sandboxId('SMSBX');
      request = { to: `+${to}`, body };
      response = { sid: externalId, status: 'queued' };
      break;
    case 'email':
      externalId = `<${sandboxId('SBX')}@sandbox.invalid>`;
      request = { to, subject: subject || 'Your enquiry', text: body };
      response = { id: externalId, accepted: [to] };
      break;
    default:
      externalId = sandboxId('web_SBX');
      request = { session: to, text: body };
      response = { id: externalId, queued: true };
  }
  // A realistic round trip, recorded in the log (not waited for).
  return { ok: true, externalId, request, response, latencyMs: 90 + Math.floor(Math.random() * 330) };
}

/**
 * Staff reply on a conversation (or an internal note: note = true, never
 * sent). Logged out under the channel's connector. A conversation that was
 * waiting for us (open) now waits for the customer (pending).
 *
 * @returns {Promise<object>} the stored message row (delivery_status sent, or failed with error)
 */
export async function sendMessage({ workshopId, conversationId, body, templateKey = null, userId = null, note = false }) {
  const conv = await loadConversation(workshopId, conversationId);
  if (!conv) throw Object.assign(new Error('Conversation not found'), { status: 404 });
  const text = String(body || '').trim().slice(0, 4000);
  if (!text) throw Object.assign(new Error('Type a message first'), { status: 400 });
  const tpl = TEMPLATE_KEYS.includes(templateKey) || templateKey === 'job_status' ? templateKey : null;

  if (note) {
    const r = await execute(
      `INSERT INTO channel_messages (workshop_id, conversation_id, direction, body, delivery_status, sent_by, sandbox)
       VALUES (?,?, 'note', ?, 'sent', ?, 0)`,
      [workshopId, conv.id, text, userId]);
    await execute(
      "UPDATE channel_conversations SET last_message_at = NOW(), last_message_preview = ?, last_direction = 'note' WHERE id = ?",
      [preview(`Note: ${text}`), conv.id]);
    emitInboxUpdate(workshopId, { conversation_id: conv.id, kind: 'note' });
    return (await query('SELECT * FROM channel_messages WHERE id = ?', [r.insertId]))[0];
  }

  const sandbox = isSandbox(workshopId, conv.channel);
  const addr = addressFor(conv);
  const connector = CHANNELS[conv.channel].connector;
  let status = 'sent'; let error = null; let externalId = null; let logId;
  if (addr.error) {
    status = 'failed'; error = addr.error;
    logId = await logIntegrationMessage({
      workshopId, connector, direction: 'out', event: 'message.send', reference: conv.contact_phone || conv.contact_email || conv.contact_handle,
      status: 'failed', error, sandbox, payload: { channel: conv.channel, conversation_id: conv.id, text },
    });
  } else {
    const t = await transport({ channel: conv.channel, to: addr.to, body: text, subject: conv.subject });
    externalId = t.externalId;
    logId = await logIntegrationMessage({
      workshopId, connector, direction: 'out', event: 'message.send', reference: addr.to,
      status: 'success', latencyMs: t.latencyMs, sandbox, payload: { ...t.request, template: tpl }, response: t.response,
    });
  }

  const r = await execute(
    `INSERT INTO channel_messages
       (workshop_id, conversation_id, direction, body, template_key, delivery_status, external_message_id, error, sent_by,
        integration_message_id, sandbox)
     VALUES (?,?, 'out', ?,?,?,?,?,?,?,?)`,
    [workshopId, conv.id, text, tpl, status, externalId, error, userId, logId, sandbox ? 1 : 0]);
  await execute(
    `UPDATE channel_conversations
        SET last_message_at = NOW(), last_message_preview = ?, last_direction = 'out', unread_count = 0,
            status = IF(status = 'open' AND ? = 'sent', 'pending', status)
      WHERE id = ?`,
    [preview(text), status, conv.id]);
  const [message] = await query('SELECT * FROM channel_messages WHERE id = ?', [r.insertId]);
  if (status === 'sent' && sandbox) scheduleReceipts(workshopId, message.id);
  emitInboxUpdate(workshopId, { conversation_id: conv.id, kind: 'message.out' });
  return message;
}

/** Sends a failed message again (after the missing number / e-mail was added). */
export async function retryMessage({ workshopId, messageId }) {
  const [msg] = await query(
    "SELECT * FROM channel_messages WHERE id = ? AND workshop_id = ? AND direction = 'out'", [messageId, workshopId]);
  if (!msg) throw Object.assign(new Error('Message not found'), { status: 404 });
  if (msg.delivery_status !== 'failed') return msg;
  const conv = await loadConversation(workshopId, msg.conversation_id);
  const addr = addressFor(conv);
  if (addr.error) {
    if (msg.integration_message_id) await updateIntegrationMessage(msg.integration_message_id, workshopId, { status: 'failed', error: addr.error });
    await execute('UPDATE channel_messages SET error = ? WHERE id = ?', [addr.error, msg.id]);
    throw Object.assign(new Error(addr.error), { status: 409 });
  }
  const t = await transport({ channel: conv.channel, to: addr.to, body: msg.body, subject: conv.subject });
  if (msg.integration_message_id) {
    await updateIntegrationMessage(msg.integration_message_id, workshopId, { status: 'success', latencyMs: t.latencyMs, response: t.response });
  }
  await execute(
    "UPDATE channel_messages SET delivery_status = 'sent', error = NULL, external_message_id = ?, created_at = NOW() WHERE id = ?",
    [t.externalId, msg.id]);
  scheduleReceipts(workshopId, msg.id);
  emitInboxUpdate(workshopId, { conversation_id: conv.id, kind: 'message.retry' });
  return (await query('SELECT * FROM channel_messages WHERE id = ?', [msg.id]))[0];
}

// ─── simulated delivery receipts ──────────────────────────────

const ORDER = { sent: 1, delivered: 2, read: 3 };

/**
 * Moves a sandbox message forward (sent → delivered → read), once: the
 * UPDATE only matches a lower status, so two pollers never log it twice.
 * Logged in as the status webhook Meta would send.
 */
async function advanceMessage(workshopId, messageId, target) {
  const lower = Object.keys(ORDER).filter(s => ORDER[s] < ORDER[target]);
  const r = await execute(
    `UPDATE channel_messages
        SET delivery_status = ?, delivered_at = COALESCE(delivered_at, NOW()), read_at = IF(? = 'read', NOW(), read_at)
      WHERE id = ? AND workshop_id = ? AND direction = 'out' AND delivery_status IN (?)`,
    [target, target, messageId, workshopId, lower]);
  if (!r.affectedRows) return false;
  const [m] = await query(
    `SELECT m.id, m.conversation_id, m.external_message_id, c.channel, c.contact_phone, c.contact_email, c.external_thread_id
       FROM channel_messages m JOIN channel_conversations c ON c.id = m.conversation_id WHERE m.id = ?`, [messageId]);
  if (!m) return true;
  const recipient = m.channel === 'whatsapp' || m.channel === 'phone' ? digitsOf(m.contact_phone)
    : m.channel === 'email' ? m.contact_email : (m.external_thread_id || digitsOf(m.contact_phone) || m.contact_email || null);
  const ts = Math.floor(Date.now() / 1000);
  const payload = m.channel === 'whatsapp'
    ? { statuses: [{ id: m.external_message_id, status: target, timestamp: String(ts), recipient_id: recipient }] }
    : ['instagram', 'facebook'].includes(m.channel)
      ? { [target === 'read' ? 'read' : 'delivery']: { mids: [m.external_message_id], watermark: ts * 1000 } }
      : { id: m.external_message_id, status: target };
  await logIntegrationMessage({
    workshopId, connector: CHANNELS[m.channel]?.connector || 'website', direction: 'in', event: `message.${target}`,
    reference: recipient, status: 'success', sandbox: true, payload,
  });
  emitInboxUpdate(workshopId, { conversation_id: m.conversation_id, kind: `message.${target}` });
  return true;
}

/**
 * A delivery status from the channel's webhook (WhatsApp statuses[], Messenger
 * delivery / read): moves our outgoing message forward, never back. 'failed'
 * marks it failed with the channel's error. Returns true when it changed.
 */
export async function applyDeliveryStatus(workshopId, externalMessageId, status, error = null) {
  if (!externalMessageId) return false;
  const [m] = await query(
    "SELECT id, conversation_id, delivery_status FROM channel_messages WHERE workshop_id = ? AND external_message_id = ? AND direction = 'out' LIMIT 1",
    [workshopId, externalMessageId]);
  if (!m) return false;
  if (status === 'failed') {
    const r = await execute(
      "UPDATE channel_messages SET delivery_status = 'failed', error = ? WHERE id = ? AND delivery_status IN ('queued','sent')",
      [String(error || 'Not delivered').slice(0, 255), m.id]);
    if (r.affectedRows) emitInboxUpdate(workshopId, { conversation_id: m.conversation_id, kind: 'message.failed' });
    return !!r.affectedRows;
  }
  if (!ORDER[status]) return false;
  const lower = Object.keys(ORDER).filter(s => ORDER[s] < ORDER[status]);
  const r = await execute(
    `UPDATE channel_messages
        SET delivery_status = ?, delivered_at = COALESCE(delivered_at, NOW()), read_at = IF(? = 'read', NOW(), read_at)
      WHERE id = ? AND delivery_status IN (?)`,
    [status, status, m.id, lower]);
  if (r.affectedRows) emitInboxUpdate(workshopId, { conversation_id: m.conversation_id, kind: `message.${status}` });
  return !!r.affectedRows;
}

function scheduleReceipts(workshopId, messageId) {
  const later = (ms, fn) => { const t = setTimeout(() => fn().catch(e => console.error('[inbox] receipt:', e.message)), ms); t.unref?.(); };
  later(1800, () => advanceMessage(workshopId, messageId, 'delivered'));
  later(5600, async () => {
    const [m] = await query(
      'SELECT c.channel FROM channel_messages m JOIN channel_conversations c ON c.id = m.conversation_id WHERE m.id = ?', [messageId]);
    if (m && CHANNELS[m.channel]?.readReceipts) await advanceMessage(workshopId, messageId, 'read');
  });
}

/**
 * Catches up on receipts the timers did not get to (the API restarted):
 * a sandbox message still "sent" after 2 s is delivered, after 6 s read
 * (channels with read receipts). Called by the inbox reads; cheap.
 */
export async function advanceSandboxDelivery(workshopId) {
  try {
    const rows = await query(
      `SELECT m.id, m.delivery_status, c.channel, TIMESTAMPDIFF(SECOND, m.created_at, NOW()) AS age
         FROM channel_messages m JOIN channel_conversations c ON c.id = m.conversation_id
        WHERE m.workshop_id = ? AND m.direction = 'out' AND m.sandbox = 1 AND m.delivery_status IN ('sent','delivered')
          AND m.created_at > NOW() - INTERVAL 2 DAY
        ORDER BY m.id LIMIT 100`,
      [workshopId]);
    for (const m of rows) {
      const canRead = CHANNELS[m.channel]?.readReceipts;
      if (m.delivery_status === 'sent' && m.age >= 2) await advanceMessage(workshopId, m.id, 'delivered');
      if (canRead && m.age >= 6) await advanceMessage(workshopId, m.id, 'read');
    }
  } catch (e) {
    console.error('[inbox] receipts:', e.message);
  }
}

// ─── what the side panel and the templates need ───────────────

async function workshopName(workshopId) {
  const [ws] = await query('SELECT name, settings FROM workshops WHERE id = ?', [workshopId]);
  let settings = ws?.settings || {};
  if (typeof settings === 'string') { try { settings = JSON.parse(settings); } catch { settings = {}; } }
  return settings.company_name || ws?.name || 'Pioneer Car Service';
}

/** Open work orders (jobs) of a customer, newest first, with the estimate and the customer link. */
export async function openJobsFor(workshopId, customerId, extraWorkOrderId = null) {
  if (!customerId && !extraWorkOrderId) return [];
  const rows = await query(
    `SELECT wo.id, wo.work_order_number, wo.status, wo.service_status_token, wo.created_at,
            wo.description, wo.total_amount, wo.vehicle_id,
            v.plate_number, v.make, v.model, v.year,
            (SELECT jc.job_card_number FROM job_cards jc WHERE jc.work_order_id = wo.id AND jc.workshop_id = wo.workshop_id
                AND jc.parent_job_card_id IS NULL ORDER BY jc.status = 'cancelled', jc.id LIMIT 1) AS job_card_number
       FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id
      WHERE wo.workshop_id = ? AND wo.status NOT IN ('completed','cancelled')
        AND (wo.customer_id = ? OR wo.id = ?)
      ORDER BY wo.id = ? DESC, wo.created_at DESC LIMIT 6`,
    [workshopId, customerId || 0, extraWorkOrderId || 0, extraWorkOrderId || 0]);
  if (!rows.length) return [];
  const ests = await query(
    `SELECT se.id, se.estimate_number, se.status, se.total_amount, se.approval_token, se.approval_token_expires_at,
            se.sent_to_customer_at, COALESCE(se.intake_work_order_id, se.work_order_id) AS wo_id
       FROM service_estimates se
      WHERE se.workshop_id = ? AND (se.intake_work_order_id IN (?) OR se.work_order_id IN (?))
        AND se.status NOT IN ('rejected','expired')
      ORDER BY se.id DESC`,
    [workshopId, rows.map(r => r.id), rows.map(r => r.id)]).catch(() => []);
  const now = Date.now();
  return rows.map(r => {
    const est = ests.find(e => Number(e.wo_id) === Number(r.id));
    const live = est && est.approval_token && est.sent_to_customer_at
      && (!est.approval_token_expires_at || new Date(String(est.approval_token_expires_at).replace(' ', 'T')).getTime() > now);
    return {
      id: r.id, work_order_number: r.work_order_number, status: r.status, job_card_number: r.job_card_number || null,
      stage: woLabel(r, 'customer'), staff_stage: woLabel(r),
      plate_number: r.plate_number || null, vehicle: [r.make, r.model, r.year].filter(Boolean).join(' ') || null,
      description: r.description ? String(r.description).slice(0, 160) : null,
      status_link: customerStatusUrl(r),
      ready: r.status === 'ready_for_pickup',
      estimate: est ? {
        id: est.id, estimate_number: est.estimate_number, status: est.status, total_amount: est.total_amount,
        approval_url: live ? `${customerAppBase()}/estimate-approval/${est.approval_token}` : null,
      } : null,
    };
  });
}

const fmtDay = d => {
  const s = String(d || '').slice(0, 10);
  const [y, m, dd] = s.split('-').map(Number);
  if (!y) return s;
  return new Date(y, m - 1, dd).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
};

/**
 * The quick templates for this conversation, filled in from what it is
 * linked to: its booking (else the customer's next one), its job (else the
 * customer's latest open one) and that job's sent estimate. A template whose
 * facts are missing comes back with ready: false and a hint, its gaps in
 * [brackets] for the advisor to fill.
 */
export async function buildTemplates(workshopId, conv, { customer = null, jobs = null, appointment = null } = {}) {
  const ws = await workshopName(workshopId);
  const name = firstName(customer?.full_name || conv.contact_name);
  const list = jobs || await openJobsFor(workshopId, conv.customer_id, conv.work_order_id);
  const job = list.find(j => Number(j.id) === Number(conv.work_order_id)) || list[0] || null;
  const car = job?.plate_number ? `${job.vehicle || 'car'} (${job.plate_number})` : (job?.vehicle || 'car');
  const out = [];

  const appt = appointment;
  out.push(appt ? {
    key: 'booking_confirmation', label: 'Confirm booking', ready: true,
    text: `Hi ${name}, your booking at ${ws} is confirmed for ${fmtDay(appt.appointment_date)} at ${String(appt.appointment_time || '').slice(0, 5)}`
      + `${appt.plate_number ? ` for ${appt.plate_number}` : ''}. Please bring the car 10 minutes early. Reply here if you need to change it.`,
  } : {
    key: 'booking_confirmation', label: 'Confirm booking', ready: false, hint: 'Book an appointment first — the date and time fill in.',
    text: `Hi ${name}, your booking at ${ws} is confirmed for [day] at [time]. Reply here if you need to change it.`,
  });

  out.push(job?.estimate?.approval_url ? {
    key: 'estimate_link', label: 'Estimate link', ready: true, work_order_id: job.id,
    text: `Hi ${name}, the estimate ${job.estimate.estimate_number} for your ${car} is ready. `
      + `Please review and approve each item here: ${job.estimate.approval_url}`,
  } : {
    key: 'estimate_link', label: 'Estimate link', ready: false,
    hint: job ? 'Send the estimate from the job first — its approval link fills in.' : 'No open job for this customer yet.',
    text: `Hi ${name}, your estimate is ready. Please review and approve each item here: [estimate link]`,
  });

  let readyText = `Hi ${name}, your ${car} is ready for collection at ${ws}.`;
  if (job) {
    try {
      const [wo] = await query('SELECT * FROM work_orders WHERE id = ? AND workshop_id = ?', [job.id, workshopId]);
      const v = customerVars(await customerMessageView(wo, workshopId, 'ready_for_pickup'));
      readyText = [`Hi ${name}, your ${v.vehicle_plate} is ready for collection at ${ws}.`, v.payment, v.link && `Details: ${v.link}`]
        .filter(Boolean).join(' ');
    } catch { /* keep the short text */ }
  }
  out.push({
    key: 'vehicle_ready', label: 'Car ready', ready: !!job, work_order_id: job?.id || null,
    ...(job ? {} : { hint: 'No open job for this customer yet.' }), text: readyText,
  });

  out.push({
    key: 'reminder', label: 'Reminder', ready: true,
    text: `Hi ${name}, a friendly reminder from ${ws}: your ${job?.vehicle || 'car'} is due for its next service. `
      + 'Reply with a day that suits you and we will book you in.',
  });
  return out;
}

/** The message a job action sends: its status, its estimate link, or "ready for collection". */
export async function jobMessage(workshopId, conv, workOrderId, kind) {
  // Only the customer's open jobs, or the one the conversation is linked to.
  const jobs = await openJobsFor(workshopId, conv.customer_id, conv.work_order_id);
  const job = jobs.find(j => Number(j.id) === Number(workOrderId));
  if (!job) throw Object.assign(new Error('That job is not open for this customer.'), { status: 404 });
  const name = firstName(conv.contact_name);
  const car = job.plate_number ? `${job.vehicle || 'car'} (${job.plate_number})` : (job.vehicle || 'car');
  if (kind === 'ready' && !job.ready) {
    throw Object.assign(new Error(`${job.work_order_number} is not ready for collection yet — it is at: ${job.staff_stage}.`), { status: 409 });
  }
  if (kind === 'status') {
    return {
      templateKey: 'job_status', job,
      text: `Hi ${name}, an update on your ${car}: ${job.stage}.${job.status_link ? ` Follow it live here: ${job.status_link}` : ''}`,
    };
  }
  const templates = await buildTemplates(workshopId, { ...conv, work_order_id: job.id }, { jobs: [job, ...jobs.filter(j => j.id !== job.id)] });
  const key = kind === 'estimate' ? 'estimate_link' : 'vehicle_ready';
  const tpl = templates.find(t => t.key === key);
  if (!tpl?.ready) throw Object.assign(new Error(tpl?.hint || 'Not available for this job.'), { status: 409 });
  return { templateKey: key, job, text: tpl.text };
}
