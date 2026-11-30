/**
 * seed-inbox.mjs — demo conversations for the customer channels inbox
 * (WS2 demo, 23 Nov 2026; tables of migration 20261123_channel_inbox.sql).
 *
 *   export default async function seed({ q, workshopId, now })
 *     q(sql, params)  runs SQL on the local database
 *     workshopId      the workshop to seed — nothing else is touched
 *     now             the demo's "now" (Date / ISO string; default: the clock)
 *
 * (Re)creates about a dozen realistic conversations for that workshop:
 * WhatsApp booking requests and "is my car ready?", an Instagram price
 * question, a Facebook complaint, website enquiries (one with a reply that
 * failed, to show Retry), a phone call logged as a note, a fleet e-mail and
 * a closed thread. Where the workshop has them, conversations are tied to
 * its own records, found by phone: a customer with a car ready for
 * collection, a job with a sent estimate, an open enquiry, an upcoming
 * booking. Otherwise they stay unlinked (prospects).
 *
 * Its own rows only: conversations with demo_seed = 1 (and their messages)
 * and integration_messages whose payload carries demo_seed "inbox" are
 * deleted first, so it can be re-run. Customers, jobs, enquiries and
 * bookings are only read, never changed. No network.
 *
 * Run alone (local database only): node scripts/demo/seed-inbox.mjs [workshopId]
 */
import { customerStatusUrl, customerAppBase } from '../../src/lib/customer-link.js';

const MARK = 'inbox';
const PROTECTED_WO = [21829, 21991, 21992];
const PROTECTED_CUSTOMER = 'Osamah Kenawy';
const CONNECTOR = {
  whatsapp: 'meta_whatsapp', instagram: 'meta_instagram', facebook: 'meta_facebook',
  website: 'website', phone: 'sms_email', email: 'sms_email',
};

// q may answer like lib/database.js query() (rows / a result header) or like
// mysql2 conn.query() ([rows, fields] / [header, undefined]).
const isTuple = r => Array.isArray(r) && r.length === 2 && (r[1] === undefined || Array.isArray(r[1]))
  && (Array.isArray(r[0]) || (r[0] && typeof r[0] === 'object' && 'affectedRows' in r[0]));
const rowsOf = r => (isTuple(r) ? r[0] : r);
const insertIdOf = r => rowsOf(r)?.insertId;
const pad = n => String(n).padStart(2, '0');
const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const digits = s => String(s || '').replace(/\D/g, '');
const first = s => String(s || '').trim().split(/\s+/)[0] || 'there';
const rnd = (prefix) => `${prefix}${Math.random().toString(36).slice(2, 12).toUpperCase()}${Date.now().toString(36).toUpperCase()}`;

export default async function seed({ q, workshopId, now } = {}) {
  if (!q || !workshopId) throw new Error('seed-inbox: q and workshopId are required');
  const ws = Number(workshopId);
  const NOW = now ? new Date(now) : new Date();
  const ago = min => new Date(NOW.getTime() - min * 60000);
  const one = async (sql, p) => rowsOf(await q(sql, p))[0] || null;
  const all = async (sql, p) => rowsOf(await q(sql, p)) || [];

  // ── clean up our own rows ──
  const old = await all('SELECT id FROM channel_conversations WHERE workshop_id = ? AND demo_seed = 1', [ws]);
  if (old.length) {
    await q('DELETE FROM channel_messages WHERE workshop_id = ? AND conversation_id IN (?)', [ws, old.map(r => r.id)]);
    await q('DELETE FROM channel_conversations WHERE workshop_id = ? AND demo_seed = 1', [ws]);
  }
  await q(
    `DELETE FROM integration_messages WHERE workshop_id = ?
        AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.demo_seed')) = ?`, [ws, MARK]);

  // ── what the workshop has ──
  const [wsRow] = await all('SELECT name, settings FROM workshops WHERE id = ?', [ws]);
  let settings = wsRow?.settings || {};
  if (typeof settings === 'string') { try { settings = JSON.parse(settings); } catch { settings = {}; } }
  const wsName = settings.company_name || wsRow?.name || 'Pioneer Car Service';

  const staff = await all(
    `SELECT u.id, u.full_name FROM users u LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.workshop_id = ? AND u.is_active = 1 AND COALESCE(u.email, '') NOT LIKE '%@example.invalid'
        AND u.role NOT IN ('customer','mechanic')
      ORDER BY (r.slug = 'service_advisor' OR u.role IN ('service_advisor','dispatcher')) DESC, u.id LIMIT 3`, [ws]);
  const advisor = staff[0] || null; const advisor2 = staff[1] || advisor;

  // Never the protected customer, nor test records (QA / test / demo accounts).
  const notTest = col => `${col} NOT REGEXP '(^|[^a-z])(qa|test|testing|uitest|devtest|dummy|sample|wiz)([^a-z]|$)'`;
  const notProtected = `c.full_name <> '${PROTECTED_CUSTOMER}' AND ${notTest('c.full_name')}`;
  const realPhone = "LENGTH(REGEXP_REPLACE(COALESCE(c.phone, ''), '[^0-9]', '')) >= 9";
  const used = new Set();
  const pick = async (sql, params) => {
    for (const r of await all(sql, params)) {
      if (!used.has(r.customer_id)) { used.add(r.customer_id); return r; }
    }
    return null;
  };
  const JOB_SQL = (extra) => `
    SELECT wo.id AS work_order_id, wo.work_order_number, wo.service_status_token, wo.status, c.id AS customer_id,
           c.full_name, c.phone, v.plate_number, v.make, v.model
      FROM work_orders wo JOIN customers c ON c.id = wo.customer_id AND c.workshop_id = wo.workshop_id
      LEFT JOIN vehicles v ON v.id = wo.vehicle_id
     WHERE wo.workshop_id = ? AND wo.id NOT IN (${PROTECTED_WO.join(',')}) AND c.is_active = 1 AND ${notProtected} AND ${realPhone}
       ${extra}
     ORDER BY wo.updated_at DESC LIMIT 20`;

  const ready = await pick(JOB_SQL("AND wo.status = 'ready_for_pickup'"), [ws]);
  const quoted = await pick(`
    SELECT wo.id AS work_order_id, wo.work_order_number, wo.service_status_token, wo.status, c.id AS customer_id,
           c.full_name, c.phone, v.plate_number, v.make, v.model, se.estimate_number
      FROM service_estimates se
      JOIN work_orders wo ON wo.id = COALESCE(se.intake_work_order_id, se.work_order_id) AND wo.workshop_id = se.workshop_id
      JOIN customers c ON c.id = wo.customer_id AND c.workshop_id = wo.workshop_id
      LEFT JOIN vehicles v ON v.id = wo.vehicle_id
     WHERE se.workshop_id = ? AND se.status = 'sent_to_customer' AND wo.status NOT IN ('completed','cancelled')
       AND wo.id NOT IN (${PROTECTED_WO.join(',')}) AND c.is_active = 1 AND ${notProtected} AND ${realPhone}
     ORDER BY se.sent_to_customer_at DESC LIMIT 10`, [ws])
    || await pick(JOB_SQL("AND wo.status IN ('in_progress','assigned','confirmed')"), [ws]);
  const doneJob = await pick(JOB_SQL("AND wo.status = 'completed'"), [ws]);
  const thanked = await pick(JOB_SQL("AND wo.status = 'completed'"), [ws]);
  const enquiry = await one(`
    SELECT e.id, e.enquiry_number, e.contact_name, e.contact_phone, e.contact_email, e.description, e.service_requested,
           e.vehicle_description, e.customer_id, COALESCE(e.converted_work_order_id, e.work_order_id) AS work_order_id
      FROM enquiries e
     WHERE e.workshop_id = ? AND e.status IN ('new','quoted') AND e.contact_name <> ? AND ${notTest('e.contact_name')} AND LENGTH(REGEXP_REPLACE(COALESCE(e.contact_phone, ''), '[^0-9]', '')) >= 9
       AND COALESCE(e.work_order_id, 0) NOT IN (${PROTECTED_WO.join(',')})
     ORDER BY e.created_at DESC LIMIT 1`, [ws, PROTECTED_CUSTOMER]);
  if (enquiry?.customer_id) used.add(enquiry.customer_id);
  const booking = await one(`
    SELECT a.id, a.appointment_date, a.appointment_time, a.customer_id, c.full_name, c.phone, v.plate_number
      FROM appointments a JOIN customers c ON c.id = a.customer_id AND c.workshop_id = a.workshop_id
      LEFT JOIN vehicles v ON v.id = a.vehicle_id
     WHERE a.workshop_id = ? AND a.status IN ('pending','confirmed') AND a.appointment_date >= CURDATE()
       AND ${notProtected} AND ${realPhone} AND COALESCE(a.work_order_id, 0) NOT IN (${PROTECTED_WO.join(',')})
     ORDER BY a.appointment_date, a.appointment_time LIMIT 1`, [ws]);
  if (booking?.customer_id) used.add(booking.customer_id);
  const caller = await pick(`
    SELECT c.id AS customer_id, c.full_name, c.phone, v.plate_number, v.make, v.model
      FROM customers c JOIN vehicles v ON v.customer_id = c.id AND v.workshop_id = c.workshop_id
     WHERE c.workshop_id = ? AND c.is_active = 1 AND ${notProtected} AND ${realPhone}
     ORDER BY c.updated_at DESC LIMIT 20`, [ws]);

  /** The active customer with this phone (last 9 digits) in this workshop, or null. */
  const byPhone = async phone => {
    const tail = digits(phone).slice(-9);
    if (tail.length < 9) return null;
    const r = await one(
      `SELECT id FROM customers WHERE workshop_id = ? AND is_active = 1 AND full_name <> ? AND ${notTest('full_name')}
          AND RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 9) = ? ORDER BY updated_at DESC LIMIT 1`, [ws, PROTECTED_CUSTOMER, tail]);
    return r?.id || null;
  };
  const car = j => (j ? `${[j.make, j.model].filter(Boolean).join(' ') || 'car'}${j.plate_number ? ` (${j.plate_number})` : ''}` : 'car');
  const statusLink = j => (j?.service_status_token ? customerStatusUrl(j.service_status_token) : null);

  // ── the conversations ──
  const convs = [];
  const add = c => convs.push(c);

  // 1. WhatsApp — a new customer asks for a booking (unread)
  add({
    channel: 'whatsapp', name: 'Khalid Al Mansoori', phone: '+971 50 555 0142', status: 'open', unread: 2,
    msgs: [
      { d: 'in', at: 9, body: 'Hello Pioneer 👋' },
      { d: 'in', at: 8, body: "I'd like to book my Land Cruiser 2021 for the 60,000 km service. Is Thursday morning possible?" },
    ],
  });

  // 2. WhatsApp — "is my car ready?" on a job ready for collection
  if (ready) {
    const link = statusLink(ready);
    add({
      channel: 'whatsapp', name: ready.full_name, phone: ready.phone, customer_id: ready.customer_id, work_order_id: ready.work_order_id,
      status: 'open', unread: 1, assigned: advisor?.id,
      msgs: [
        { d: 'in', at: 26, body: 'Hi, is my car ready? I can come after 5pm today.' },
        { d: 'out', at: 19, by: advisor, tpl: 'vehicle_ready', status: 'read',
          body: `Hi ${first(ready.full_name)}, your ${car(ready)} is ready for collection at ${wsName}.${link ? ` Details: ${link}` : ''}` },
        { d: 'in', at: 16, body: 'Great, see you at 5:30 👍' },
      ],
    });
  }

  // 3. WhatsApp — a question on the estimate of a job in progress
  if (quoted) {
    add({
      channel: 'whatsapp', name: quoted.full_name, phone: quoted.phone, customer_id: quoted.customer_id, work_order_id: quoted.work_order_id,
      status: 'open', unread: 1,
      msgs: quoted.estimate_number ? [
        { d: 'in', at: 64, body: `Hi, I got the estimate ${quoted.estimate_number}. Can you do the brakes now and the rest next month?` },
      ] : [
        { d: 'in', at: 64, body: `Any update on my ${[quoted.make, quoted.model].filter(Boolean).join(' ') || 'car'}? I was told it would be ready today.` },
      ],
    });
  }

  // 4. Instagram — a price question from a prospect
  add({
    channel: 'instagram', name: 'Sara M.', handle: '@sara.drives', thread: '178410000042', status: 'open', unread: 1,
    msgs: [
      { d: 'in', at: 41, body: 'Hi! How much is a full detailing + ceramic coating for a Tesla Model 3? Saw your reel 😍' },
      { d: 'out', at: 36, by: advisor2, status: 'read',
        body: 'Hi Sara! Full detailing for a Model 3 starts at AED 450 and ceramic coating from AED 1,800 (2-year protection). Would you like us to book you in?' },
      { d: 'in', at: 33, body: 'Yes please, maybe next Saturday morning?' },
    ],
  });

  // 5. Facebook — a complaint (not matched: Messenger gives no phone; the
  //    name is on file, so the inbox offers the customer to link)
  const fbName = doneJob?.full_name || 'Omar Haddad';
  add({
    channel: 'facebook', name: fbName, thread: '24000000000717', status: 'open', unread: 2,
    msgs: [
      { d: 'in', at: 128, body: 'I collected my car yesterday and the AC is blowing warm again. This is the second time this month. Very disappointed.' },
      { d: 'in', at: 126, body: 'Who can I speak to about this?' },
    ],
  });

  // 6. Website — an open enquiry from the website form
  if (enquiry) {
    const what = String(enquiry.description || enquiry.service_requested || enquiry.vehicle_description || 'a service').replace(/\s+/g, ' ').slice(0, 220);
    add({
      channel: 'website', name: enquiry.contact_name, phone: enquiry.contact_phone, email: enquiry.contact_email,
      thread: `web-${digits(enquiry.contact_phone) || enquiry.id}`, customer_id: enquiry.customer_id || await byPhone(enquiry.contact_phone),
      enquiry_id: enquiry.id, work_order_id: enquiry.work_order_id && !PROTECTED_WO.includes(Number(enquiry.work_order_id)) ? enquiry.work_order_id : null,
      status: 'pending', unread: 0, assigned: advisor?.id, subject: 'Website enquiry',
      msgs: [
        { d: 'in', at: 185, body: `Website enquiry: ${what}` },
        { d: 'out', at: 172, by: advisor, status: 'read',
          body: `Thanks ${first(enquiry.contact_name)}, we received your enquiry ${enquiry.enquiry_number}. A service advisor will call you shortly.` },
      ],
    });
  }

  // 7. Website — a prospect asks for a price
  add({
    channel: 'website', name: 'Priya Nair', phone: '+971 55 555 0187', email: 'priya.nair@example.com', thread: 'web-971555550187',
    status: 'open', unread: 0, assigned: advisor2?.id, subject: 'Price question',
    msgs: [{ d: 'in', at: 290, body: 'Do you do brake pad replacement for a 2019 Nissan Patrol? What would it cost with genuine parts?' }],
  });

  // 8. Website chat — the visitor left; our reply could not go (Retry demo)
  add({
    channel: 'website', name: 'Website visitor', status: 'open', unread: 0,
    msgs: [
      { d: 'in', at: 52, body: 'Do you offer a replacement car while mine is in the workshop?' },
      { d: 'out', at: 47, by: advisor, status: 'failed', error: 'The website visitor left no session, e-mail or phone to reply to.',
        body: 'Yes — a courtesy car is available for jobs over one day, subject to availability. Can I have your number to arrange it?' },
    ],
  });

  // 9. Phone — a call logged as a note (matched by phone)
  const callerName = caller?.full_name || 'Ahmed Saeed';
  const callerPhone = caller?.phone || '+971 52 555 0133';
  add({
    channel: 'phone', name: callerName, phone: callerPhone, customer_id: caller?.customer_id || await byPhone(callerPhone),
    status: 'open', unread: 0, assigned: advisor?.id, subject: 'Phone call',
    msgs: [{ d: 'note', at: 70, by: advisor,
      body: `Called about a grinding noise from the front left wheel when braking${caller?.plate_number ? ` (${caller.plate_number})` : ''}. Wants a call back after 4 pm. Prefers genuine parts.` }],
  });

  // 10. E-mail — a fleet asks for a quotation
  add({
    channel: 'email', name: 'Fleet desk — Al Noor Transport', email: 'fleet.desk@example.com', subject: 'Brake service quotation — 4 Camry',
    status: 'pending', unread: 0, assigned: advisor2?.id,
    msgs: [
      { d: 'in', at: 1460, body: 'Dear Pioneer team,\nPlease quote a brake service (pads and discs, front) for 4 Toyota Camry 2022 taxis next week. Pick-up and drop-off needed.\nRegards, Fleet desk' },
      { d: 'out', at: 1395, by: advisor2, status: 'delivered',
        body: 'Thank you for your request. We will send the quotation today, including pick-up and drop-off.' },
    ],
  });

  // 11. WhatsApp — the booking confirmation of an upcoming booking
  if (booking) {
    const day = new Date(`${String(booking.appointment_date).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    add({
      channel: 'whatsapp', name: booking.full_name, phone: booking.phone, customer_id: booking.customer_id, appointment_id: booking.id,
      status: 'pending', unread: 0, assigned: advisor?.id,
      msgs: [
        { d: 'in', at: 300, body: 'Can you confirm my booking please?' },
        { d: 'out', at: 296, by: advisor, tpl: 'booking_confirmation', status: 'read',
          body: `Hi ${first(booking.full_name)}, your booking at ${wsName} is confirmed for ${day} at ${String(booking.appointment_time).slice(0, 5)}${booking.plate_number ? ` for ${booking.plate_number}` : ''}. Please bring the car 10 minutes early. Reply here if you need to change it.` },
      ],
    });
  }

  // 12. WhatsApp — closed: a thank-you after a finished job
  if (thanked) {
    add({
      channel: 'whatsapp', name: thanked.full_name, phone: thanked.phone, customer_id: thanked.customer_id, status: 'closed', unread: 0,
      assigned: advisor2?.id,
      msgs: [
        { d: 'in', at: 1310, body: 'Thank you for the quick service today, the car drives perfectly 🙏' },
        { d: 'out', at: 1302, by: advisor2, status: 'read', tpl: null,
          body: `You're welcome ${first(thanked.full_name)}! Thank you for choosing ${wsName}. See you at the next service.` },
      ],
    });
  }

  // ── write them ──
  let messages = 0; let logs = 0;
  for (const c of convs) {
    const customerId = c.customer_id || await byPhone(c.phone);
    const last = c.msgs[c.msgs.length - 1];
    let threadId = c.thread || (c.channel === 'whatsapp' ? digits(c.phone) : null);
    // A live (non-demo) conversation already holds this thread: the demo one goes without it.
    if (threadId && await one('SELECT id FROM channel_conversations WHERE workshop_id = ? AND channel = ? AND external_thread_id = ?', [ws, c.channel, threadId])) threadId = null;
    const created = ago(c.msgs[0].at + 1);
    const ins = await q(
      `INSERT INTO channel_conversations
         (workshop_id, channel, contact_name, contact_phone, contact_email, contact_handle, external_thread_id, customer_id,
          status, assigned_to, subject, last_message_at, last_message_preview, last_direction, unread_count,
          enquiry_id, appointment_id, work_order_id, sandbox, demo_seed, closed_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,1,?,?)`,
      [ws, c.channel, c.name || null, c.phone || null, c.email || null, c.handle || null, threadId, customerId || null,
       c.status, c.assigned || null, c.subject || null, fmt(ago(last.at)),
       (last.d === 'note' ? `Note: ${last.body}` : last.body).replace(/\s+/g, ' ').slice(0, 255), last.d, c.unread || 0,
       c.enquiry_id || null, c.appointment_id || null, c.work_order_id || null,
       c.status === 'closed' ? fmt(ago(last.at - 5)) : null, fmt(created)]);
    const convId = insertIdOf(ins);

    for (const m of c.msgs) {
      const at = ago(m.at);
      let logId = null;
      if (m.d !== 'note') {
        const out = m.d === 'out';
        const ext = c.channel === 'whatsapp' ? rnd('wamid.SBX') : ['instagram', 'facebook'].includes(c.channel) ? rnd('m_SBX') : rnd('SBX');
        m.ext = ext;
        const reference = c.phone || c.email || c.handle || threadId || null;
        const lg = await q(
          `INSERT INTO integration_messages
             (workshop_id, connector, direction, event, reference, status, attempts, latency_ms, error, payload, response, sandbox, created_at, updated_at)
           VALUES (?,?,?,?,?,?,1,?,?,?,?,1,?,?)`,
          [ws, CONNECTOR[c.channel], out ? 'out' : 'in', out ? 'message.send' : 'message.received', reference ? String(reference).slice(0, 120) : null,
           m.status === 'failed' ? 'failed' : 'success', out ? 110 + Math.floor(Math.random() * 280) : null, m.error || null,
           JSON.stringify({ demo_seed: MARK, channel: c.channel, conversation: c.name, text: m.body }),
           out && m.status !== 'failed' ? JSON.stringify({ message_id: ext }) : null, fmt(at), fmt(at)]);
        logId = insertIdOf(lg); logs++;
      }
      const status = m.d === 'in' ? 'received' : m.d === 'note' ? 'sent' : (m.status || 'read');
      await q(
        `INSERT INTO channel_messages
           (workshop_id, conversation_id, direction, body, template_key, delivery_status, external_message_id, error, sent_by,
            integration_message_id, sandbox, delivered_at, read_at, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [ws, convId, m.d, m.body, m.tpl || null, status, m.d === 'out' && status !== 'failed' ? m.ext : (m.d === 'in' ? m.ext : null),
         m.error || null, m.by?.id || null, logId, m.d === 'note' ? 0 : 1,
         ['delivered', 'read'].includes(status) ? fmt(new Date(at.getTime() + 2000)) : null,
         status === 'read' ? fmt(new Date(at.getTime() + 60000)) : null, fmt(at)]);
      messages++;
    }
  }

  return {
    workshop_id: ws, conversations: convs.length, messages, integration_messages: logs,
    linked: {
      ready_job: ready?.work_order_number || null, estimate_job: quoted?.work_order_number || null,
      enquiry: enquiry?.enquiry_number || null, booking: booking?.id || null, caller_customer: caller?.customer_id || null,
    },
    app: customerAppBase(),
  };
}

// ── node scripts/demo/seed-inbox.mjs [workshopId] — local database only ──
if (import.meta.url === `file://${process.argv[1]}`) {
  const { createRequire } = await import('node:module');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
  const require = createRequire(path.join(root, 'package.json'));
  const mysql = require('mysql2/promise');
  const env = Object.fromEntries(fs.readFileSync(path.join(root, '.env'), 'utf8').split('\n')
    .filter(l => /^DB_[A-Z_]+=/.test(l)).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
  if (!['localhost', '127.0.0.1'].includes(env.DB_HOST)) { console.error('seed-inbox: refusing — DB_HOST is not local'); process.exit(1); }
  const conn = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT) || 3306, user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME });
  try {
    const out = await seed({ q: (sql, params) => conn.query(sql, params).then(([r]) => r), workshopId: Number(process.argv[2] || 1) });
    console.log(JSON.stringify(out, null, 2));
  } finally { await conn.end(); }
}
