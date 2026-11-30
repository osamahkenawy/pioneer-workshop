/**
 * seed-integrations.mjs — demo data for the Integrations hub
 * (WS2 demo, 23 Nov 2026; tables of migrations 20261123_integration_messages.sql
 * and 20261123_integrations_hub.sql).
 *
 *   export default async function seed({ q, workshopId, now })
 *     q(sql, params)  runs SQL on the local database
 *     workshopId      the workshop to seed — nothing else is touched
 *     now             the demo's "now" (Date / ISO string; default: the clock)
 *
 * (Re)creates, for that workshop:
 *   - every connector's settings (integration_connectors): all in Sandbox, with
 *     demo-friendly non-secret settings (company code, partner code, sender ID …)
 *     and a successful "Test connection" a few hours ago. No secrets are stored —
 *     the screens say which credentials are still needed before Live. The website
 *     & app connection is built in (live) and has no row.
 *   - about two weeks of sandbox traffic (integration_messages) on ADNOC ERP,
 *     ADNOC Fleet, TAMM, parts vendors, payments and SMS / e-mail: invoices
 *     posted, purchase orders, master-data deltas, fleet service requests and job
 *     status, ownership checks, vendor stock checks and purchase requests,
 *     payment links and captures, SMS / e-mail — mostly delivered, a few failures
 *     (older ones retried, the last day's still waiting in the failure queue).
 *     References are the workshop's own invoice, work order and requisition
 *     numbers and plates where it has them; TAMM checks are on its own vehicles,
 *     so the Vehicles page shows their last check.
 * WhatsApp / Instagram / Messenger / website traffic is the inbox's (seed-inbox.mjs).
 *
 * Its own rows only: this workshop's integration_connectors rows, and its
 * integration_messages whose payload carries demo_seed "integrations", are
 * deleted first, so it can be re-run. Business records are only read. No network.
 *
 * Run alone (local database only): node scripts/demo/seed-integrations.mjs [workshopId]
 */
import {
  CONNECTORS, connectorByKey, makeRng, sampleMessage, sandboxOutcome, sandboxHandshake, TRAFFIC_WEIGHTS, tammRecord,
} from '../../src/lib/integration-connectors.js';

const MARK = 'integrations';
const PROTECTED_WO = [21829, 21991, 21992];
const PROTECTED_CUSTOMER = 'Osamah Kenawy';
const DAYS = 14;

// Sandbox settings the demo shows (no secrets, no real endpoints).
const DEMO_CONFIG = {
  adnoc_erp: { company_code: '1000', sales_org: 'PCS1', profit_center: 'PC-PIONEER-MUS' },
  adnoc_fleet: { fleet_account_id: 'WS-PIONEER-01' },
  tamm: { partner_code: 'PCS-SBX-01' },
  meta_whatsapp: {},
  meta_instagram: {},
  meta_facebook: {},
  parts_vendor: { vendors: 'gulf_genuine, al_noor_oem, desert_line' },
  payments: { provider: 'N-Genius (Network International)', merchant_id: 'SBX-OUTLET-01' },
  sms_email: { sms_provider: 'e& (Etisalat) bulk SMS', sms_sender_id: 'PIONEER' },
};

// q may answer like lib/database.js query() (rows / a result header) or like
// mysql2 conn.query() ([rows, fields] / [header, undefined]).
const isTuple = r => Array.isArray(r) && r.length === 2 && (r[1] === undefined || Array.isArray(r[1]))
  && (Array.isArray(r[0]) || (r[0] && typeof r[0] === 'object' && 'affectedRows' in r[0]));
const rowsOf = r => (isTuple(r) ? r[0] : r);
const pad = n => String(n).padStart(2, '0');
const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

export default async function seed({ q, workshopId, now } = {}) {
  if (!q || !workshopId) throw new Error('seed-integrations: q and workshopId are required');
  const ws = Number(workshopId);
  const NOW = now ? new Date(now) : new Date();
  const all = async (sql, p) => rowsOf(await q(sql, p)) || [];
  const rng = makeRng(`integrations-hub|${ws}`);
  const int = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

  // ── clean up our own rows ──
  await q(`DELETE FROM integration_messages WHERE workshop_id = ? AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.demo_seed')) = ?`, [ws, MARK]);
  await q('DELETE FROM integration_connectors WHERE workshop_id = ?', [ws]);

  // ── connector settings: everything in Sandbox ──
  const tested = new Date(NOW.getTime() - int(2, 5) * 3600000);
  let connectors = 0;
  for (const c of CONNECTORS.filter(x => !x.builtin)) {
    const cfg = DEMO_CONFIG[c.key] || {};
    const missing = c.config.filter(x => x.required && (x.type === 'secret' || !cfg[x.key])).map(x => x.label);
    await q(
      `INSERT INTO integration_connectors (workshop_id, connector, mode, enabled, config, secrets, last_test_at, last_test_status, last_test_message, last_test_latency_ms)
       VALUES (?, ?, 'sandbox', 1, ?, ?, ?, 'success', ?, ?)`,
      [ws, c.key, JSON.stringify(cfg), JSON.stringify({}), fmt(tested), sandboxHandshake(c, missing).slice(0, 500), int(180, 900)]);
    connectors++;
  }

  // ── the workshop's own references (never test records or the protected ones) ──
  const notTest = col => `COALESCE(${col}, '') NOT REGEXP '(^|[^a-z])(qa|test|testing|uitest|devtest|dummy|sample|wiz)([^a-z]|$)'`;
  const invoices = await all(
    `SELECT i.invoice_number, i.total_amount, i.tax_amount, i.currency, c.code AS customer_code
       FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
      WHERE i.workshop_id = ? AND i.invoice_number NOT LIKE 'CN-%' AND (i.work_order_id IS NULL OR i.work_order_id NOT IN (${PROTECTED_WO.join(',')}))
        AND COALESCE(c.full_name, '') <> ? AND ${notTest('c.full_name')}
      ORDER BY i.id DESC LIMIT 150`, [ws, PROTECTED_CUSTOMER]);
  const workOrders = await all(
    `SELECT wo.work_order_number, TRIM(CONCAT_WS(' ', v.plate_code, v.plate_number)) AS plate
       FROM work_orders wo LEFT JOIN vehicles v ON v.id = wo.vehicle_id LEFT JOIN customers c ON c.id = wo.customer_id
      WHERE wo.workshop_id = ? AND wo.id NOT IN (${PROTECTED_WO.join(',')}) AND wo.work_order_number IS NOT NULL
        AND COALESCE(c.full_name, '') <> ? AND ${notTest('c.full_name')} AND ${notTest('v.plate_number')}
      ORDER BY wo.id DESC LIMIT 150`, [ws, PROTECTED_CUSTOMER]);
  const vehicles = await all(
    `SELECT v.id, v.make, v.model, v.year, v.plate_number, v.plate_code, v.plate_emirate, v.vin, v.fleet_code,
            c.full_name, c.company_name, c.type AS customer_type, e.name AS entity_name
       FROM vehicles v JOIN customers c ON c.id = v.customer_id AND c.workshop_id = v.workshop_id
       LEFT JOIN customer_entities e ON e.id = c.entity_id
      WHERE v.workshop_id = ? AND v.plate_number IS NOT NULL AND v.plate_number <> '' AND c.full_name <> ?
        AND ${notTest('c.full_name')} AND ${notTest('v.plate_number')} AND ${notTest('v.make')}
      ORDER BY v.id DESC LIMIT 200`, [ws, PROTECTED_CUSTOMER]);
  const requisitions = await all(
    `SELECT r.req_number, jc.job_card_number FROM material_requisitions r JOIN job_cards jc ON jc.id = r.job_card_id
      WHERE r.workshop_id = ? AND jc.work_order_id NOT IN (${PROTECTED_WO.join(',')}) ORDER BY r.id DESC LIMIT 80`, [ws]);
  const ctx = {
    invoices, workOrders: workOrders.map(w => ({ ...w, plate: w.plate || null })), requisitions,
    plates: vehicles.map(v => [v.plate_code, v.plate_number].filter(Boolean).join(' ')),
    fleetCodes: vehicles.map(v => v.fleet_code).filter(Boolean),
  };

  // ── two weeks of traffic ──
  const rows = [];
  const byConnector = {};
  let failedOpen = 0;
  const keys = Object.keys(TRAFFIC_WEIGHTS);
  for (let d = DAYS - 1; d >= 0; d--) {
    const day = new Date(NOW); day.setDate(day.getDate() - d); day.setHours(0, 0, 0, 0);
    const dow = day.getDay();
    const dayFactor = dow === 5 ? 0.12 : dow === 6 ? 0.85 : 1;   // closed on Fridays
    for (const key of keys) {
      const conn = connectorByKey(key);
      const n = Math.round(TRAFFIC_WEIGHTS[key] * 1.15 * dayFactor * (0.7 + rng() * 0.6));
      for (let i = 0; i < n; i++) {
        // Working hours 07:30–19:00; the ERP master-data deltas run at night.
        let at = new Date(day.getTime() + (7.5 + rng() * 11.5) * 3600000);
        let m = sampleMessage(key, rng, ctx, at);
        if (['customer.master', 'vehicle.master', 'fleet.vehicle.sync'].includes(m.event)) at = new Date(day.getTime() + (2 + rng() * 1.5) * 3600000);
        if (at > NOW) continue;                                   // today: only up to now
        if (key === 'tamm' && vehicles.length) {
          const v = vehicles[Math.floor(rng() * vehicles.length)];
          const rec = tammRecord(v, { full_name: v.full_name, company_name: v.company_name, entity_name: v.entity_name, type: v.customer_type }, at);
          m = { direction: 'out', event: 'ownership.verify', reference: [v.plate_code, v.plate_number].filter(Boolean).join(' '),
            payload: { vehicle_id: v.id, plateNo: v.plate_number, plateCode: v.plate_code || null, plateSource: v.plate_emirate || null, chassisNo: v.vin || null },
            response: { result: 'record_found', status: rec.status, registry: rec.registry, checks: rec.checks } };
        }
        const o = sandboxOutcome(conn, rng);
        const ageH = (NOW - at) / 3600000;
        // Older failures were retried and went through; the last day's wait in the failure queue.
        const retried = !o.ok && ageH > 30 && rng() < 0.85;
        const status = o.ok || retried ? 'success' : 'failed';
        if (status === 'failed') failedOpen++;
        rows.push([ws, key, m.direction, m.event, m.reference ? String(m.reference).slice(0, 120) : null, status,
          retried ? int(2, 3) : (o.ok && rng() < 0.03 ? 2 : 1), o.latencyMs, status === 'failed' ? o.error : null,
          JSON.stringify({ ...(m.payload || {}), demo_seed: MARK }),
          JSON.stringify(status === 'failed' ? { error: { message: o.error }, sandbox: true } : (m.response ?? null)),
          1, fmt(at), fmt(retried ? new Date(at.getTime() + int(4, 90) * 60000) : at)]);
        byConnector[key] = (byConnector[key] || 0) + 1;
      }
    }
  }
  rows.sort((a, b) => (a[12] < b[12] ? -1 : 1));
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    await q(
      `INSERT INTO integration_messages
         (workshop_id, connector, direction, event, reference, status, attempts, latency_ms, error, payload, response, sandbox, created_at, updated_at)
       VALUES ${chunk.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',')}`, chunk.flat());
  }

  return {
    workshop_id: ws, connectors_in_sandbox: connectors, messages: rows.length, failed_waiting_for_retry: failedOpen,
    by_connector: byConnector, tamm_vehicles: vehicles.length ? new Set(rows.filter(r => r[1] === 'tamm').map(r => r[4])).size : 0,
  };
}

// ── node scripts/demo/seed-integrations.mjs [workshopId] — local database only ──
if (import.meta.url === `file://${process.argv[1]}`) {
  const { createRequire } = await import('node:module');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
  const require = createRequire(path.join(root, 'package.json'));
  const mysql = require('mysql2/promise');
  const env = Object.fromEntries(fs.readFileSync(path.join(root, '.env'), 'utf8').split('\n')
    .filter(l => /^DB_[A-Z_]+=/.test(l)).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
  if (!['localhost', '127.0.0.1'].includes(env.DB_HOST)) { console.error('seed-integrations: refusing — DB_HOST is not local'); process.exit(1); }
  const conn = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT) || 3306, user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME });
  try {
    const out = await seed({ q: (sql, params) => conn.query(sql, params).then(([r]) => r), workshopId: Number(process.argv[2] || 1) });
    console.log(JSON.stringify(out, null, 2));
  } finally { await conn.end(); }
}
