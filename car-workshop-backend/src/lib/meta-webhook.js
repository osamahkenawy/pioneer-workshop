/**
 * meta-webhook.js — reads Meta's webhook payloads (WhatsApp Cloud API,
 * Instagram messaging, Messenger) into the customer channels inbox
 * (lib/channel-inbox.js). Used by the public webhook
 * (routes/channel-webhooks.js) and by the Inbox's "Simulate incoming
 * message", which builds the same payload (sandboxPayload) and sends it
 * through the same code — so the demo exercises the real path.
 *
 * Payloads handled (one POST may carry several entries / messages):
 *
 *   WhatsApp   { object: 'whatsapp_business_account', entry: [{ id, changes: [{ field: 'messages',
 *                value: { metadata: { phone_number_id }, contacts: [{ wa_id, profile: { name } }],
 *                         messages: [{ id, from, timestamp, type: 'text', text: { body } }],
 *                         statuses: [{ id, status: 'sent'|'delivered'|'read'|'failed', errors }] } }] }] }
 *   Instagram  { object: 'instagram', entry: [{ id, time, messaging: [{ sender: { id }, recipient: { id },
 *                timestamp, message: { mid, text } | delivery: { mids } | read: { watermark } }] }] }
 *   Messenger  { object: 'page', entry: [ … same messaging shape … ] }
 *
 * Which workshop a message is for: the Meta account it was sent to
 * (WhatsApp phone_number_id, Instagram account id, Facebook page id) listed
 * in workshops.settings.channels.meta_account_ids, else CHANNELS_WORKSHOP_ID,
 * else the first workshop (as website leads are routed today).
 */
import { query, execute } from './database.js';
import { ingestInbound, applyDeliveryStatus, emitInboxUpdate } from './channel-inbox.js';

let _routes = null; let _routesAt = 0;

/** The workshop a Meta account id belongs to. */
export async function workshopForMetaAccount(accountId) {
  if (!_routes || Date.now() - _routesAt > 60_000) {
    const rows = await query('SELECT id, settings FROM workshops ORDER BY id');
    _routes = rows.map(r => {
      let s = r.settings || {};
      if (typeof s === 'string') { try { s = JSON.parse(s); } catch { s = {}; } }
      const ids = [].concat(s?.channels?.meta_account_ids || [], s?.meta_account_ids || []).map(String);
      return { id: r.id, ids };
    });
    _routesAt = Date.now();
  }
  const hit = accountId && _routes.find(r => r.ids.includes(String(accountId)));
  if (hit) return hit.id;
  const env = Number(process.env.CHANNELS_WORKSHOP_ID);
  if (env && _routes.some(r => r.id === env)) return env;
  return _routes[0]?.id || null;
}

/** The text of a WhatsApp message of any type (a photo becomes "[image]", with its caption). */
function whatsappText(m) {
  switch (m.type) {
    case 'text': return m.text?.body;
    case 'button': return m.button?.text;
    case 'interactive': return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title;
    case 'location': return `[location] ${[m.location?.name, m.location?.address].filter(Boolean).join(', ') || `${m.location?.latitude}, ${m.location?.longitude}`}`;
    case 'image': case 'video': case 'document': return `[${m.type}]${m[m.type]?.caption ? ` ${m[m.type].caption}` : ''}`;
    default: return `[${m.type || 'message'}]`;
  }
}

/**
 * Reads one webhook payload into the inbox.
 *
 * @param {object} body   the parsed JSON Meta posted
 * @param {object} opts
 *   workshopId — set by the Simulate action (the caller's workshop); the
 *                webhook resolves it from the account id instead
 *   sandbox    — mark the traffic as simulated
 *   profiles   — { [senderId]: { name, handle } } the sender's profile. The
 *                live connector looks it up (Graph API GET /{IGSID}?fields=name,username);
 *                the sandbox passes it in.
 * @returns {Promise<{messages: number, statuses: number, duplicates: number, conversations: number[]}>}
 */
export async function processMetaPayload(body, { workshopId = null, sandbox = true, profiles = {} } = {}) {
  const out = { messages: 0, statuses: 0, duplicates: 0, conversations: [] };
  const object = body?.object;
  const note = r => {
    if (r.duplicate) out.duplicates++; else out.messages++;
    if (r.conversation?.id && !out.conversations.includes(r.conversation.id)) out.conversations.push(r.conversation.id);
  };

  for (const entry of Array.isArray(body?.entry) ? body.entry : []) {
    if (object === 'whatsapp_business_account') {
      for (const change of entry.changes || []) {
        const v = change?.value || {};
        const ws = workshopId || await workshopForMetaAccount(v.metadata?.phone_number_id || entry.id);
        if (!ws) continue;
        const names = Object.fromEntries((v.contacts || []).map(c => [c.wa_id, c.profile?.name]));
        for (const m of v.messages || []) {
          const text = whatsappText(m);
          if (!text || !m.from) continue;
          note(await ingestInbound({
            workshopId: ws, channel: 'whatsapp', threadId: String(m.from), phone: `+${String(m.from).replace(/\D/g, '')}`,
            contactName: names[m.from] || profiles[m.from]?.name || null, text, externalMessageId: m.id || null, sandbox,
            logPayload: { object, entry_id: entry.id, phone_number_id: v.metadata?.phone_number_id || null,
              contacts: (v.contacts || []).filter(c => c.wa_id === m.from), message: m },
          }));
        }
        for (const s of v.statuses || []) {
          if (await applyDeliveryStatus(ws, s.id, s.status, s.errors?.[0]?.title || s.errors?.[0]?.message)) out.statuses++;
        }
      }
    } else if (object === 'instagram' || object === 'page') {
      const channel = object === 'instagram' ? 'instagram' : 'facebook';
      const ws = workshopId || await workshopForMetaAccount(entry.id);
      if (!ws) continue;
      for (const ev of entry.messaging || []) {
        const sender = ev?.sender?.id ? String(ev.sender.id) : null;
        if (ev.message && !ev.message.is_echo && sender) {
          const text = ev.message.text
            || (ev.message.attachments?.length ? ev.message.attachments.map(a => `[${a.type || 'attachment'}]`).join(' ') : null);
          if (!text) continue;
          const p = profiles[sender] || {};
          note(await ingestInbound({
            workshopId: ws, channel, threadId: sender, contactName: p.name || null, handle: p.handle || null,
            phone: p.phone || null, text, externalMessageId: ev.message.mid || null, sandbox,
            logPayload: { object, entry_id: entry.id, messaging: ev },
          }));
        }
        for (const mid of ev.delivery?.mids || []) if (await applyDeliveryStatus(ws, mid, 'delivered')) out.statuses++;
        if (ev.read?.watermark && sender) {
          // Messenger / Instagram "read" covers every message sent to that person before the watermark.
          const r = await execute(
            `UPDATE channel_messages m JOIN channel_conversations c ON c.id = m.conversation_id
                SET m.delivery_status = 'read', m.read_at = NOW(), m.delivered_at = COALESCE(m.delivered_at, NOW())
              WHERE c.workshop_id = ? AND c.channel = ? AND c.external_thread_id = ? AND m.direction = 'out'
                AND m.delivery_status IN ('sent','delivered') AND m.created_at <= FROM_UNIXTIME(? / 1000)`,
            [ws, channel, sender, Number(ev.read.watermark)]);
          if (r.affectedRows) { out.statuses += r.affectedRows; emitInboxUpdate(ws, { kind: 'message.read' }); }
        }
      }
    }
  }
  return out;
}

/** A stable sandbox sender id for an Instagram / Facebook handle (the same person lands in the same conversation). */
export function sandboxSenderId(channel, handleOrName) {
  const key = `${channel}:${String(handleOrName || '').trim().toLowerCase()}`;
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `${channel === 'instagram' ? '17841' : '24'}${String(h).padStart(10, '0')}`;
}

/**
 * The payload Meta would post for one incoming text — what "Simulate
 * incoming message" sends through processMetaPayload.
 */
export function sandboxPayload(channel, { name, phone, handle, text, senderId = null }) {
  const now = Date.now();
  const mid = `SBX${now}${Math.floor(Math.random() * 1e6)}`;
  if (channel === 'whatsapp') {
    const waId = String(phone || '').replace(/\D/g, '');
    return {
      object: 'whatsapp_business_account',
      entry: [{ id: 'SANDBOX_WABA', changes: [{ field: 'messages', value: {
        messaging_product: 'whatsapp',
        metadata: { display_phone_number: 'SANDBOX', phone_number_id: 'SANDBOX_PHONE_NUMBER_ID' },
        contacts: [{ profile: { name: name || waId }, wa_id: waId }],
        messages: [{ from: waId, id: `wamid.${mid}`, timestamp: String(Math.floor(now / 1000)), type: 'text', text: { body: text } }],
      } }] }],
    };
  }
  const sender = senderId || sandboxSenderId(channel, handle || name);
  return {
    object: channel === 'instagram' ? 'instagram' : 'page',
    entry: [{ id: channel === 'instagram' ? 'SANDBOX_IG_ACCOUNT' : 'SANDBOX_PAGE', time: now, messaging: [{
      sender: { id: sender }, recipient: { id: channel === 'instagram' ? 'SANDBOX_IG_ACCOUNT' : 'SANDBOX_PAGE' },
      timestamp: now, message: { mid: `m_${mid}`, text },
    }] }],
  };
}
