/**
 * ═══════════════════════════════════════════════════════════════════
 *  Channel webhooks — Meta (WhatsApp, Instagram, Facebook Messenger)
 * ═══════════════════════════════════════════════════════════════════
 *
 * The public address Meta calls with customers' messages and delivery
 * receipts, read into the customer channels inbox (lib/meta-webhook.js →
 * lib/channel-inbox.js). No login: Meta authenticates itself.
 *
 *   GET  /api/public/channels/meta/webhook
 *        Meta's subscription check: ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…
 *        → 200 with the challenge as plain text when hub.verify_token equals
 *        META_VERIFY_TOKEN (sandbox, when it is not set: "pioneer-sandbox-verify");
 *        403 otherwise.
 *
 *   POST /api/public/channels/meta/webhook
 *        One payload of the WhatsApp Cloud API (object 'whatsapp_business_account'),
 *        Instagram messaging (object 'instagram') or Messenger (object 'page').
 *        Each message opens or extends a conversation (by wa_id / sender id),
 *        matched to a customer by phone; statuses move our replies to
 *        delivered / read / failed. Every message is logged in the
 *        integration log (connectors meta_whatsapp / meta_instagram / meta_facebook).
 *        → 200 { success, messages, statuses, duplicates } ("EVENT_RECEIVED");
 *          500 when it could not be stored (Meta retries).
 *
 * Signature: with META_APP_SECRET set, every POST must carry
 * X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(app secret, raw body);
 * without it (sandbox) the POST is accepted outside production only, or
 * when CHANNELS_SANDBOX_WEBHOOK=open. The raw body is needed for the
 * signature, so this router is mounted BEFORE express.json() in server.js
 * (as Stripe's webhook is); mounted after it, a signed POST is refused.
 *
 * Mounted at: /api/public/channels (before /api/public).
 * ═══════════════════════════════════════════════════════════════════
 */
import express from 'express';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { processMetaPayload } from '../lib/meta-webhook.js';

const router = express.Router();

const SANDBOX_VERIFY_TOKEN = 'pioneer-sandbox-verify';
const verifyToken = () => process.env.META_VERIFY_TOKEN || SANDBOX_VERIFY_TOKEN;
const appSecret = () => process.env.META_APP_SECRET || '';

// Meta delivers in bursts; this only stops a flood from one address.
const webhookLimiter = rateLimit({
  windowMs: 60 * 1000, max: 600, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Too many webhook calls' },
});

// GET — the subscription handshake
router.get('/meta/webhook', (req, res) => {
  const q = req.query || {};
  const mode = q['hub.mode'] ?? q.hub?.mode;
  const token = q['hub.verify_token'] ?? q.hub?.verify_token;
  const challenge = q['hub.challenge'] ?? q.hub?.challenge;
  const expected = verifyToken();
  const ok = mode === 'subscribe' && typeof token === 'string' && token.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  if (!ok) return res.status(403).type('text/plain').send('Forbidden');
  return res.status(200).type('text/plain').send(String(challenge ?? ''));
});

// POST — messages and statuses. express.raw keeps the exact bytes for the signature.
router.post('/meta/webhook', webhookLimiter, express.raw({ type: '*/*', limit: '2mb' }), async (req, res) => {
  const secret = appSecret();
  const raw = Buffer.isBuffer(req.body) ? req.body : null;
  let body;

  if (secret) {
    if (!raw) {
      console.error('[channel-webhooks] META_APP_SECRET is set but the raw body is gone — mount /api/public/channels before express.json() in server.js');
      return res.status(400).json({ success: false, message: 'Signature cannot be checked' });
    }
    const sig = String(req.get('x-hub-signature-256') || '');
    const want = `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
    if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) {
      return res.status(401).json({ success: false, message: 'Bad signature' });
    }
  } else if (process.env.NODE_ENV === 'production' && process.env.CHANNELS_SANDBOX_WEBHOOK !== 'open') {
    // No app secret in production: nothing proves the call came from Meta.
    return res.status(503).json({ success: false, message: 'Channel webhook not configured (META_APP_SECRET)' });
  }

  try {
    body = raw ? JSON.parse(raw.toString('utf8') || '{}') : (req.body || {});
  } catch {
    return res.status(400).json({ success: false, message: 'Body is not JSON' });
  }
  if (!['whatsapp_business_account', 'instagram', 'page'].includes(body?.object)) {
    // Not a messaging object we subscribe to: acknowledged so Meta does not retry.
    return res.status(200).json({ success: true, ignored: true });
  }

  try {
    const r = await processMetaPayload(body, { sandbox: !secret });
    return res.status(200).json({ success: true, status: 'EVENT_RECEIVED', ...r });
  } catch (err) {
    console.error('[channel-webhooks] meta:', err.message);
    return res.status(500).json({ success: false, message: 'Could not store the event' });
  }
});

export default router;
