/**
 * integrations-hub.js — connector settings, the one dispatch path every message
 * takes, and the business events (WS2 demo, 23 Nov 2026).
 *
 *   connector settings   integration_connectors (migration 20261123_integrations_hub.sql):
 *                        mode not_connected / sandbox / live, enabled, config, write-only
 *                        secrets (AES-256-GCM), last test result
 *   dispatch()           sandbox → the simulator in lib/integration-connectors.js;
 *                        live → LIVE_ADAPTERS[connector] (none installed yet: real
 *                        credentials and an adapter plug in here, the screens stay as
 *                        they are); every message is written to integration_messages
 *                        through lib/integration-log.js
 *   emitIntegrationEvent()  business hooks (invoice raised → ADNOC ERP, MRN raised →
 *                        parts vendor). Fire-and-forget: never blocks, never throws.
 *
 * Nothing in this file calls an external service: there are no live adapters.
 */
import crypto from 'node:crypto';
import { query, execute } from './database.js';
import { config } from '../config.js';
import { logIntegrationMessage, updateIntegrationMessage } from './integration-log.js';
import {
  CONNECTORS, connectorByKey, secretFields, sandboxOutcome, sandboxResponse, sandboxHandshake,
  sampleMessage, TRAFFIC_WEIGHTS, vendorQuotes, tammRecord, SANDBOX_VENDORS, loadTrafficContext,
} from './integration-connectors.js';

/**
 * Live adapters, by connector key: async ({ workshopId, event, direction, payload, config, secrets })
 * → { ok, response, error, latencyMs }. Empty in the demo — Live mode is refused until one exists.
 */
export const LIVE_ADAPTERS = {};

export class HubError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const parseJson = v => {
  if (v == null) return null;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return null; }
};

// ── Secrets: write-only, encrypted at rest ─────────────────────────────────
const secretKey = () => crypto.createHash('sha256')
  .update(`integrations-hub|${process.env.INTEGRATIONS_SECRET_KEY || config.jwt.secret}`).digest();

export function sealSecret(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const data = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `v1.${iv.toString('base64')}.${c.getAuthTag().toString('base64')}.${data.toString('base64')}`;
}

/** For a live adapter only — never sent to the browser. */
export function openSecret(sealed) {
  try {
    const [v, iv, tag, data] = String(sealed).split('.');
    if (v !== 'v1') return null;
    const d = crypto.createDecipheriv('aes-256-gcm', secretKey(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
  } catch { return null; }
}

// ── Connector settings ─────────────────────────────────────────────────────
async function settingsRows(workshopId, key = null) {
  try {
    return await query(
      `SELECT * FROM integration_connectors WHERE workshop_id = ?${key ? ' AND connector = ?' : ''}`,
      key ? [workshopId, key] : [workshopId]);
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return []; // migration 20261123_integrations_hub.sql not applied yet
    throw err;
  }
}

/** A connector's state as the screens see it: secrets only as "set" flags. */
export function stateOf(conn, row) {
  const secrets = parseJson(row?.secrets) || {};
  return {
    mode: conn.builtin ? 'live' : (row?.mode || 'not_connected'),
    enabled: row ? !!row.enabled : true,
    config: parseJson(row?.config) || {},
    secrets_set: Object.fromEntries(secretFields(conn).map(k => [k, !!secrets[k]])),
    last_test: row?.last_test_at ? {
      at: row.last_test_at, status: row.last_test_status, message: row.last_test_message, latency_ms: row.last_test_latency_ms,
    } : null,
    updated_at: row?.updated_at || null,
    _secrets: secrets, // sealed values, stripped before anything leaves the server (publicState)
  };
}

export const publicState = ({ _secrets, ...s }) => s;
export const isActive = s => !!s && s.enabled && s.mode !== 'not_connected';

export async function connectorStates(workshopId) {
  const rows = await settingsRows(workshopId);
  const byKey = new Map(rows.map(r => [r.connector, r]));
  return new Map(CONNECTORS.map(c => [c.key, stateOf(c, byKey.get(c.key))]));
}

export async function connectorState(workshopId, key) {
  const conn = connectorByKey(key);
  if (!conn) return null;
  const [row] = await settingsRows(workshopId, key);
  return stateOf(conn, row);
}

/** Managers: mode (not_connected / sandbox), enabled, config, secrets (write-only). */
export async function saveConnector(workshopId, key, body = {}, userId = null) {
  const conn = connectorByKey(key);
  if (!conn) throw new HubError(404, 'Unknown connector');
  if (conn.builtin) throw new HubError(400, 'This connection is built in — manage it with API keys and webhooks.');
  const current = await connectorState(workshopId, key);

  let mode = current.mode;
  if (body.mode !== undefined) {
    if (body.mode === 'live') {
      throw new HubError(409, 'Live mode needs the production credentials and the live adapter for this system. In this demo the connector runs in Sandbox.', 'LIVE_NOT_AVAILABLE');
    }
    if (!['not_connected', 'sandbox'].includes(body.mode)) throw new HubError(400, 'Mode must be not_connected or sandbox');
    mode = body.mode;
  }
  const enabled = body.enabled === undefined ? current.enabled : !!body.enabled;

  const cfg = { ...current.config };
  if (body.config && typeof body.config === 'object') {
    for (const field of conn.config.filter(x => x.type !== 'secret')) {
      if (!(field.key in body.config)) continue;
      const v = body.config[field.key] == null ? '' : String(body.config[field.key]).trim().slice(0, 300);
      if (!v) { delete cfg[field.key]; continue; }
      if (field.type === 'url' && !/^https:\/\/[^\s]+$/i.test(v)) throw new HubError(400, `${field.label}: enter an https:// address`);
      if (field.type === 'select' && !field.options.includes(v)) throw new HubError(400, `${field.label}: choose one of the options`);
      cfg[field.key] = v;
    }
  }

  const secrets = { ...current._secrets };
  const allowed = secretFields(conn);
  if (body.secrets && typeof body.secrets === 'object') {
    for (const k of allowed) {
      const v = body.secrets[k];
      if (typeof v === 'string' && v.trim()) secrets[k] = sealSecret(v.trim().slice(0, 2000)); // blank = keep what is saved
    }
  }
  for (const k of Array.isArray(body.clear_secrets) ? body.clear_secrets : []) if (allowed.includes(k)) delete secrets[k];

  await execute(
    `INSERT INTO integration_connectors (workshop_id, connector, mode, enabled, config, secrets, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE mode = VALUES(mode), enabled = VALUES(enabled), config = VALUES(config),
       secrets = VALUES(secrets), updated_by = VALUES(updated_by)`,
    [workshopId, key, mode, enabled ? 1 : 0, JSON.stringify(cfg), JSON.stringify(secrets), userId]);
  return publicState(await connectorState(workshopId, key));
}

// ── Dispatch: the one path every message takes ─────────────────────────────
/**
 * Sends (or receives) one message through a connector and records it.
 * `respond` (optional) builds the sandbox's answer when the caller computes it
 * (TAMM record, vendor quotes). `interactive`: a person is waiting — no random
 * failure, latency capped. Returns { skipped } when the connector is off.
 */
export async function dispatch({ workshopId, connector, event, direction = 'out', reference = null, payload = null, interactive = false, respond = null, state = null }) {
  const conn = connectorByKey(connector);
  if (!conn) return { skipped: true, reason: 'unknown_connector' };
  const st = state || await connectorState(workshopId, connector);
  if (!isActive(st)) return { skipped: true, reason: st?.enabled === false ? 'paused' : 'not_connected' };

  if (st.mode === 'live' && !conn.builtin) {
    const adapter = LIVE_ADAPTERS[connector];
    const t0 = Date.now();
    let out;
    try {
      if (!adapter) throw new Error('Live adapter not installed for this connector');
      const secrets = Object.fromEntries(Object.entries(st._secrets).map(([k, v]) => [k, openSecret(v)]));
      out = await adapter({ workshopId, event, direction, payload, config: st.config, secrets });
    } catch (err) { out = { ok: false, error: err.message }; }
    const latencyMs = out.latencyMs ?? Date.now() - t0;
    const id = await logIntegrationMessage({ workshopId, connector, direction, event, reference, status: out.ok ? 'success' : 'failed',
      latencyMs, error: out.ok ? null : out.error, payload, response: out.response ?? null, sandbox: false });
    return { id, ok: !!out.ok, status: out.ok ? 'success' : 'failed', latencyMs, response: out.response ?? null, error: out.error || null, sandbox: false };
  }

  // Sandbox (and the built-in website connection, whose traffic here is simulated too).
  const outcome = sandboxOutcome(conn, Math.random, interactive ? { failureRate: 0 } : {});
  await sleep(Math.min(outcome.latencyMs, interactive ? 1500 : 2500));
  const response = outcome.ok
    ? (respond ? respond() : sandboxResponse(connector, event, payload || {}))
    : { error: { message: outcome.error }, sandbox: true };
  const id = await logIntegrationMessage({ workshopId, connector, direction, event, reference, status: outcome.ok ? 'success' : 'failed',
    latencyMs: outcome.latencyMs, error: outcome.ok ? null : outcome.error, payload, response, sandbox: true });
  return { id, ok: outcome.ok, status: outcome.ok ? 'success' : 'failed', latencyMs: outcome.latencyMs, response, error: outcome.ok ? null : outcome.error, sandbox: true };
}

/** Test connection: in Sandbox a simulated handshake; the result is kept on the connector. */
export async function testConnection(workshopId, key, userId = null) {
  const conn = connectorByKey(key);
  if (!conn) throw new HubError(404, 'Unknown connector');
  const st = await connectorState(workshopId, key);
  let result;
  if (conn.builtin) {
    const t0 = Date.now();
    const [[k], [w]] = await Promise.all([
      query('SELECT COUNT(*) AS n FROM api_keys WHERE workshop_id = ? AND is_active = 1', [workshopId]).catch(() => [{ n: 0 }]),
      query('SELECT COUNT(*) AS n FROM webhook_endpoints WHERE workshop_id = ? AND is_active = 1', [workshopId]).catch(() => [{ n: 0 }]),
    ]);
    result = { ok: true, latencyMs: Date.now() - t0, message: `Built in and live: ${k?.n || 0} active API key(s), ${w?.n || 0} active webhook endpoint(s).` };
  } else if (!isActive(st)) {
    result = { ok: false, latencyMs: 0, message: st.enabled ? 'Not connected — switch the connector to Sandbox (or enter the live credentials) first.' : 'Paused — enable the connector first.' };
  } else {
    const missing = conn.config.filter(x => x.required && (x.type === 'secret' ? !st.secrets_set[x.key] : !st.config[x.key])).map(x => x.label);
    const outcome = sandboxOutcome(conn, Math.random, { failureRate: 0 });
    await sleep(Math.min(outcome.latencyMs, 1500));
    result = { ok: true, latencyMs: outcome.latencyMs, message: sandboxHandshake(conn, missing) };
  }
  const messageId = await logIntegrationMessage({ workshopId, connector: key, direction: 'out', event: 'connection.test', reference: 'Test connection',
    status: result.ok ? 'success' : 'failed', latencyMs: result.latencyMs, error: result.ok ? null : result.message,
    payload: { requested_by: userId, mode: st.mode }, response: { message: result.message }, sandbox: !conn.builtin });
  if (!conn.builtin) {
    await execute(
      `INSERT INTO integration_connectors (workshop_id, connector, mode, enabled, last_test_at, last_test_status, last_test_message, last_test_latency_ms, updated_by)
       VALUES (?, ?, ?, ?, NOW(), ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE last_test_at = NOW(), last_test_status = VALUES(last_test_status),
         last_test_message = VALUES(last_test_message), last_test_latency_ms = VALUES(last_test_latency_ms)`,
      [workshopId, key, st.mode, st.enabled ? 1 : 0, result.ok ? 'success' : 'failed', result.message.slice(0, 500), result.latencyMs, userId]);
  }
  return { ok: result.ok, message: result.message, latency_ms: result.latencyMs, mode: st.mode, sandbox: !conn.builtin, message_id: messageId };
}

/** Retry one failed message (sandbox: most retries go through). */
export async function retryMessage(workshopId, id) {
  const [row] = await query('SELECT * FROM integration_messages WHERE id = ? AND workshop_id = ?', [id, workshopId]);
  if (!row) throw new HubError(404, 'Message not found');
  if (row.status !== 'failed') throw new HubError(409, 'Only a failed message can be retried.');

  // A reply sent from the customer channels inbox is retried by the inbox, which keeps the
  // conversation's delivery state in step (lib/channel-inbox.js, loaded only when present).
  const [linked] = await query('SELECT id FROM channel_messages WHERE integration_message_id = ? AND workshop_id = ?', [id, workshopId]).catch(() => []);
  if (linked) {
    let inbox = null;
    try { inbox = await import('./channel-inbox.js'); } catch { /* inbox not installed */ }
    if (!inbox?.retryMessage) throw new HubError(409, 'This is a customer inbox message — retry it from its conversation in the inbox.');
    try { await inbox.retryMessage({ workshopId, messageId: linked.id }); } catch (err) { throw new HubError(err.status || 502, err.message); }
    const [after] = await query('SELECT * FROM integration_messages WHERE id = ? AND workshop_id = ?', [id, workshopId]);
    return after;
  }

  const conn = connectorByKey(row.connector);
  const st = conn ? await connectorState(workshopId, row.connector) : null;
  if (!conn || !isActive(st)) throw new HubError(409, 'The connector is not connected — switch it to Sandbox first.', 'NOT_CONNECTED');
  if (st.mode === 'live' && !conn.builtin) throw new HubError(409, 'Live adapter not installed for this connector.', 'LIVE_NOT_AVAILABLE');

  await execute("UPDATE integration_messages SET status = 'retrying' WHERE id = ? AND workshop_id = ?", [id, workshopId]);
  const outcome = sandboxOutcome(conn, Math.random, { failureRate: 0.15 });
  await sleep(Math.min(outcome.latencyMs, 1500));
  const payload = parseJson(row.payload) || {};
  const response = outcome.ok ? sandboxResponse(row.connector, row.event, payload) : { error: { message: outcome.error }, sandbox: true };
  const updated = await updateIntegrationMessage(id, workshopId, {
    status: outcome.ok ? 'success' : 'failed', error: outcome.ok ? null : outcome.error, latencyMs: outcome.latencyMs, response,
  });
  if (!updated) throw new HubError(500, 'Could not record the retry');
  return updated;
}

// ── Business events (hooks) ────────────────────────────────────────────────
/**
 * Called from the business code after the record is saved:
 *   emitIntegrationEvent(workshopId, 'invoice.raised', { invoiceId })       → ADNOC ERP invoice.posted
 *   emitIntegrationEvent(workshopId, 'requisition.raised', { requisitionId }) → parts vendor purchase_request
 * Returns at once; the message is sent and logged in the background, and only
 * when the connector is connected (Sandbox in the demo). Never throws.
 */
export function emitIntegrationEvent(workshopId, type, data = {}) {
  if (!workshopId) return;
  setImmediate(() => {
    handleEvent(workshopId, type, data).catch(err => console.error(`[integrations-hub] ${type} not sent:`, err.message));
  });
}

async function handleEvent(workshopId, type, data) {
  if (type === 'invoice.raised') {
    const st = await connectorState(workshopId, 'adnoc_erp');
    if (!isActive(st)) return;
    const [inv] = await query(
      `SELECT i.id, i.invoice_number, i.subtotal, i.discount_amount, i.tax_rate, i.tax_amount, i.total_amount, i.currency, i.created_at,
              c.code AS customer_code, c.customer_class, wo.work_order_number,
              TRIM(CONCAT_WS(' ', v.plate_code, v.plate_number)) AS plate, v.plate_emirate, v.vin
         FROM invoices i
         LEFT JOIN customers c ON c.id = i.customer_id AND c.workshop_id = i.workshop_id
         LEFT JOIN work_orders wo ON wo.id = i.work_order_id AND wo.workshop_id = i.workshop_id
         LEFT JOIN vehicles v ON v.id = wo.vehicle_id AND v.workshop_id = i.workshop_id
        WHERE i.id = ? AND i.workshop_id = ?`, [data.invoiceId, workshopId]);
    if (!inv) return;
    const items = await query('SELECT item_type, description, quantity, unit_price, total FROM invoice_items WHERE invoice_id = ? ORDER BY id LIMIT 30', [inv.id]).catch(() => []);
    const net = Math.round((Number(inv.subtotal || 0) - Number(inv.discount_amount || 0)) * 100) / 100;
    const payload = {
      BillingDocumentType: 'F2',
      CompanyCode: st.config.company_code || '1000',
      SalesOrganization: st.config.sales_org || 'PCS1',
      ProfitCenter: st.config.profit_center || null,
      ExternalReference: inv.invoice_number,
      SoldToParty: inv.customer_code || 'CASH-CUST',
      CustomerClass: inv.customer_class || null,
      PurchaseOrderByCustomer: inv.work_order_number || null,
      BillingDocumentDate: String(inv.created_at || '').slice(0, 10) || null,
      TransactionCurrency: inv.currency || 'AED',
      NetAmount: net,
      TaxAmount: Number(inv.tax_amount || 0),
      TaxCode: Number(inv.tax_amount || 0) > 0 ? 'S5' : 'E0',
      TotalGrossAmount: Number(inv.total_amount || 0),
      YY1_VehiclePlate: inv.plate || null,
      YY1_VIN: inv.vin || null,
      Items: items.map((it, n) => ({
        Item: (n + 1) * 10, Material: it.item_type === 'part' ? 'PART' : it.item_type === 'discount' ? 'DISCOUNT' : 'LABOUR',
        Description: String(it.description || '').slice(0, 120), Quantity: Number(it.quantity || 1), NetAmount: Number(it.total || 0),
      })),
    };
    await dispatch({ workshopId, connector: 'adnoc_erp', event: 'invoice.posted', direction: 'out', reference: inv.invoice_number, payload, state: st });
    return;
  }

  if (type === 'requisition.raised') {
    const st = await connectorState(workshopId, 'parts_vendor');
    if (!isActive(st)) return;
    const [r] = await query(
      `SELECT r.id, r.req_number, r.notes, jc.job_card_number, wo.work_order_number,
              TRIM(CONCAT_WS(' ', v.plate_code, v.plate_number)) AS plate, v.make, v.model, v.year, v.vin, w.name AS workshop_name
         FROM material_requisitions r
         LEFT JOIN job_cards jc ON jc.id = r.job_card_id
         LEFT JOIN work_orders wo ON wo.id = jc.work_order_id AND wo.workshop_id = r.workshop_id
         LEFT JOIN vehicles v ON v.id = wo.vehicle_id AND v.workshop_id = r.workshop_id
         LEFT JOIN workshops w ON w.id = r.workshop_id
        WHERE r.id = ? AND r.workshop_id = ?`, [data.requisitionId, workshopId]);
    if (!r) return;
    const lines = await query('SELECT part_number, description, quantity_requested FROM material_requisition_items WHERE requisition_id = ? ORDER BY id', [r.id]);
    const preferred = SANDBOX_VENDORS.find(v => String(st.config.vendors || '').split(',').map(s => s.trim()).includes(v.key)) || SANDBOX_VENDORS[0];
    const payload = {
      pr_reference: r.req_number, job_reference: r.job_card_number || null, work_order: r.work_order_number || null,
      vendor: preferred.key, vendor_name: preferred.name,
      vehicle: { plate: r.plate || null, make: r.make || null, model: r.model || null, year: r.year || null, vin: r.vin || null },
      lines: lines.map(l => ({ part_number: l.part_number || null, description: l.description, quantity: Number(l.quantity_requested) || 1 })),
      deliver_to: r.workshop_name || null, notes: r.notes ? String(r.notes).slice(0, 300) : null,
    };
    await dispatch({ workshopId, connector: 'parts_vendor', event: 'purchase_request', direction: 'out', reference: r.req_number, payload, state: st });
  }
}

// ── Generate sandbox traffic (demo) ────────────────────────────────────────
/** A burst of realistic sandbox traffic over the last ~90 minutes, on the connectors in Sandbox. */
export async function generateTraffic(workshopId, count = 24) {
  const states = await connectorStates(workshopId);
  const keys = Object.keys(TRAFFIC_WEIGHTS).filter(k => states.get(k)?.mode === 'sandbox' && states.get(k)?.enabled);
  if (!keys.length) throw new HubError(409, 'No connector is in Sandbox mode — switch at least one to Sandbox first.', 'NO_SANDBOX');
  const ctx = await loadTrafficContext(query, workshopId);
  const total = keys.reduce((s, k) => s + TRAFFIC_WEIGHTS[k], 0);
  const n = Math.max(1, Math.min(100, Number(count) || 24));
  const now = Date.now();
  const summary = { created: 0, failed: 0, by_connector: {}, ids: [] };
  for (let i = 0; i < n; i++) {
    let x = Math.random() * total;
    const key = keys.find(k => (x -= TRAFFIC_WEIGHTS[k]) < 0) || keys[0];
    const conn = connectorByKey(key);
    const at = new Date(now - Math.floor(Math.random() * 90 * 60000));
    const m = sampleMessage(key, Math.random, ctx, at);
    const o = sandboxOutcome(conn);
    const retried = o.ok && Math.random() < 0.05;
    const id = await logIntegrationMessage({ workshopId, connector: key, direction: m.direction, event: m.event, reference: m.reference,
      status: o.ok ? 'success' : 'failed', attempts: retried ? 2 : 1, latencyMs: o.latencyMs, error: o.ok ? null : o.error,
      payload: m.payload, response: o.ok ? m.response : { error: { message: o.error }, sandbox: true }, sandbox: true });
    if (!id) continue;
    await execute('UPDATE integration_messages SET created_at = ?, updated_at = ? WHERE id = ? AND workshop_id = ?', [at, at, id, workshopId]);
    summary.created++;
    summary.ids.push(id);
    if (!o.ok) summary.failed++;
    summary.by_connector[key] = (summary.by_connector[key] || 0) + 1;
  }
  return summary;
}

// ── TAMM ownership check ───────────────────────────────────────────────────
async function vehicleWithAccount(workshopId, vehicleId) {
  const [v] = await query(
    `SELECT v.id, v.make, v.model, v.year, v.plate_number, v.plate_code, v.plate_emirate, v.vin, v.customer_id,
            c.full_name, c.company_name, c.type AS customer_type, c.customer_class, e.name AS entity_name
       FROM vehicles v
       LEFT JOIN customers c ON c.id = v.customer_id AND c.workshop_id = v.workshop_id
       LEFT JOIN customer_entities e ON e.id = c.entity_id AND e.workshop_id = v.workshop_id
      WHERE v.id = ? AND v.workshop_id = ?`, [vehicleId, workshopId]);
  return v || null;
}

export async function tammVerify(workshopId, vehicleId, userId = null) {
  const v = await vehicleWithAccount(workshopId, vehicleId);
  if (!v) throw new HubError(404, 'Vehicle not found');
  if (!String(v.plate_number || '').trim() && !String(v.vin || '').trim()) throw new HubError(400, 'Add the plate number or VIN to this vehicle first.', 'NO_IDENTIFIER');
  const st = await connectorState(workshopId, 'tamm');
  if (!isActive(st)) throw new HubError(409, 'TAMM is not connected. A manager can switch it to Sandbox in the Integrations hub.', 'TAMM_NOT_CONNECTED');

  const record = tammRecord(v, { full_name: v.full_name, company_name: v.company_name, entity_name: v.entity_name, type: v.customer_type });
  const plate = [v.plate_code, v.plate_number].filter(Boolean).join(' ') || null;
  const payload = { vehicle_id: v.id, plateNo: v.plate_number || null, plateCode: v.plate_code || null, plateSource: v.plate_emirate || null, chassisNo: v.vin || null, requested_by: userId };
  const res = await dispatch({ workshopId, connector: 'tamm', event: 'ownership.verify', direction: 'out', reference: plate || v.vin, payload,
    interactive: true, state: st, respond: () => ({ result: 'record_found', status: record.status, registry: record.registry, checks: record.checks }) });
  if (res.skipped) throw new HubError(409, 'TAMM is not connected.', 'TAMM_NOT_CONNECTED');
  if (!res.ok) throw new HubError(502, `TAMM did not answer: ${res.error}. Try again.`, 'TAMM_FAILED');
  return { ...record, vehicle_id: v.id, message_id: res.id, latency_ms: res.latencyMs, checked_at: new Date().toISOString(), sandbox: res.sandbox };
}

/** The last TAMM check of a vehicle, or null. */
export async function tammLast(workshopId, vehicleId) {
  const [row] = await query(
    `SELECT id, status, response, latency_ms, created_at, sandbox FROM integration_messages
      WHERE workshop_id = ? AND connector = 'tamm' AND event = 'ownership.verify' AND status = 'success'
        AND JSON_EXTRACT(payload, '$.vehicle_id') = ?
      ORDER BY id DESC LIMIT 1`, [workshopId, Number(vehicleId)]).catch(() => []);
  if (!row) return null;
  const r = parseJson(row.response) || {};
  if (!r.registry) return null;
  return { status: r.status, registry: r.registry, checks: r.checks || [], vehicle_id: Number(vehicleId), message_id: row.id, latency_ms: row.latency_ms, checked_at: row.created_at, sandbox: !!row.sandbox };
}

// ── Parts vendors ──────────────────────────────────────────────────────────
async function requisitionItem(workshopId, itemId) {
  if (!itemId) return null;
  const [it] = await query(
    `SELECT i.id, i.part_number, i.description, i.quantity_requested, r.req_number, jc.job_card_number, wo.work_order_number
       FROM material_requisition_items i
       JOIN material_requisitions r ON r.id = i.requisition_id
       LEFT JOIN job_cards jc ON jc.id = r.job_card_id
       LEFT JOIN work_orders wo ON wo.id = jc.work_order_id AND wo.workshop_id = r.workshop_id
      WHERE i.id = ? AND r.workshop_id = ?`, [itemId, workshopId]);
  if (!it) throw new HubError(404, 'Requisition line not found');
  return it;
}

export async function vendorCheck(workshopId, body = {}) {
  const item = await requisitionItem(workshopId, body.requisition_item_id);
  const part_number = String(body.part_number ?? item?.part_number ?? '').trim().slice(0, 100) || null;
  const description = String(body.description ?? item?.description ?? '').trim().slice(0, 300) || null;
  const quantity = Math.max(1, Math.min(999, Math.round(Number(body.quantity ?? item?.quantity_requested) || 1)));
  if (!part_number && !description) throw new HubError(400, 'Give a part number or a description.');
  const st = await connectorState(workshopId, 'parts_vendor');
  if (!isActive(st)) throw new HubError(409, 'Parts vendors are not connected. A manager can switch them to Sandbox in the Integrations hub.', 'VENDORS_NOT_CONNECTED');

  const quotes = vendorQuotes({ part_number, description, quantity });
  const inStock = quotes.filter(q => q.in_stock).sort((a, b) => a.total - b.total || a.lead_time_days - b.lead_time_days);
  const recommended = (inStock[0] || [...quotes].sort((a, b) => a.lead_time_days - b.lead_time_days || a.total - b.total)[0]).vendor_key;
  const res = await dispatch({ workshopId, connector: 'parts_vendor', event: 'stock.check', direction: 'out', reference: part_number || description,
    payload: { part_number, description, quantity, vendors: quotes.map(q => q.vendor_key), requisition: item?.req_number || null }, interactive: true, state: st,
    respond: () => ({ quotes: quotes.map(q => ({ vendor: q.vendor_key, in_stock: q.in_stock, stock: q.stock, unit_price: q.unit_price, eta: q.eta_date })) }) });
  if (res.skipped) throw new HubError(409, 'Parts vendors are not connected.', 'VENDORS_NOT_CONNECTED');
  return { part_number, description, quantity, quotes, recommended, requisition_item_id: item?.id || null, message_id: res.id, latency_ms: res.latencyMs, sandbox: res.sandbox };
}

export async function vendorPurchaseRequest(workshopId, body = {}, userId = null) {
  const vendor = SANDBOX_VENDORS.find(v => v.key === body.vendor_key);
  if (!vendor) throw new HubError(400, 'Choose a vendor.');
  const item = await requisitionItem(workshopId, body.requisition_item_id);
  const part_number = String(body.part_number ?? item?.part_number ?? '').trim().slice(0, 100) || null;
  const description = String(body.description ?? item?.description ?? '').trim().slice(0, 300) || null;
  const quantity = Math.max(1, Math.min(999, Math.round(Number(body.quantity ?? item?.quantity_requested) || 1)));
  if (!part_number && !description) throw new HubError(400, 'Give a part number or a description.');
  const st = await connectorState(workshopId, 'parts_vendor');
  if (!isActive(st)) throw new HubError(409, 'Parts vendors are not connected.', 'VENDORS_NOT_CONNECTED');

  const quote = vendorQuotes({ part_number, description, quantity }).find(q => q.vendor_key === vendor.key);
  const [ws] = await query('SELECT name FROM workshops WHERE id = ?', [workshopId]);
  const reference = item?.req_number || part_number || description;
  const payload = {
    pr_reference: item?.req_number || null, job_reference: item?.job_card_number || null, work_order: item?.work_order_number || null,
    vendor: vendor.key, vendor_name: vendor.name,
    lines: [{ part_number, description, quantity, unit_price: quote?.unit_price ?? null, currency: 'AED' }],
    deliver_to: ws?.name || null, requested_by: userId,
  };
  const orderNo = `${vendor.key.split('_').map(s => s[0]).join('').toUpperCase()}-PR-${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
  const res = await dispatch({ workshopId, connector: 'parts_vendor', event: 'purchase_request', direction: 'out', reference, payload, interactive: true, state: st,
    respond: () => ({ accepted: true, vendor: vendor.key, vendor_order_no: orderNo, confirmed_eta: quote?.eta_date || null,
      lines: [{ part_number, quantity, unit_price: quote?.unit_price ?? null, eta: quote?.eta_date || null }] }) });
  if (res.skipped) throw new HubError(409, 'Parts vendors are not connected.', 'VENDORS_NOT_CONNECTED');
  return { vendor: vendor.name, vendor_key: vendor.key, vendor_order_no: orderNo, confirmed_eta: quote?.eta_date || null, eta_label: quote?.eta_label || null,
    total: quote?.total ?? null, message_id: res.id, latency_ms: res.latencyMs, sandbox: res.sandbox };
}
