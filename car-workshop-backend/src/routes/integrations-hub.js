/**
 * Integrations hub — external connections, message log, monitoring and administration
 * (WS2 "Technology & Digital Platform" demo, 23 Nov 2026). Mounted at /api/integrations-hub.
 *
 *   GET  /connectors                 catalogue + each connector's state and 24 h / 7 d figures
 *   GET  /connectors/:key            one connector + its recent messages
 *   PUT  /connectors/:key            managers: mode (not_connected / sandbox), enabled, config, secrets (write-only)
 *   POST /connectors/:key/test       managers: test connection (sandbox handshake)
 *   GET  /messages                   the message log (connector, status, direction, event, from, to, q, page, limit)
 *   GET  /messages/:id               one message with its payload and response
 *   POST /messages/:id/retry         managers: retry a failed message
 *   GET  /monitoring                 7-day volume per connector, latency, failure queue, alerts
 *   GET  /admin                      master data sets, workflow switches, API keys / webhooks
 *   POST /simulate                   managers: a burst of sandbox traffic (demo)
 *   POST /tamm/verify                { vehicle_id } → TAMM registration / ownership check (logged)
 *   GET  /tamm/vehicle/:id           the vehicle's last TAMM check
 *   POST /vendors/check              { part_number, description, quantity, requisition_item_id? } → vendor quotes (logged)
 *   POST /vendors/purchase-request   Store: { vendor_key, part_number, description, quantity, requisition_item_id? } (logged)
 *
 * Who: managers configure; staff whose role has the 'integrations' module view. The TAMM and
 * vendor checks are operational (Vehicles page, Store page): any staff member may run them,
 * the purchase request needs the Store (store.issue / estimate.price_parts) or a manager.
 * Technicians and customers never reach this router (lib/access.js).
 *
 * Simulated: every connector except the built-in website connection runs in Sandbox — no
 * external service is called (lib/integrations-hub.js).
 */
import express from 'express';
import { query } from '../lib/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { isManager, requireManager } from '../lib/access.js';
import { can } from '../lib/roles.js';
import { CATEGORIES, CONNECTORS, connectorByKey } from '../lib/integration-connectors.js';
import {
  HubError, connectorStates, connectorState, publicState, saveConnector, testConnection, retryMessage,
  generateTraffic, tammVerify, tammLast, vendorCheck, vendorPurchaseRequest,
} from '../lib/integrations-hub.js';
import { ESTIMATE_APPROVAL_REQUIRED } from '../lib/job-card-approval.js';
import { JOB_TYPES } from '../lib/intake-rules.js';

const router = express.Router();
router.use(authMiddleware);

/** Staff who may open the hub: managers, or a role carrying the 'integrations' menu module. */
const mayView = u => isManager(u) || (Array.isArray(u?.role_modules) && u.role_modules.includes('integrations'));
const viewers = (req, res, next) => (mayView(req.user) ? next()
  : res.status(403).json({ success: false, message: 'The Integrations hub is not available for your role.' }));
const store = (req, res, next) => (can(req.user, 'store.issue') || can(req.user, 'estimate.price_parts') ? next()
  : res.status(403).json({ success: false, code: 'ROLE_NOT_ALLOWED', message: 'Purchase requests are sent by the Store (Storekeeper / Part Advisor) or a manager.' }));

const h = fn => async (req, res) => {
  try { await fn(req, res); } catch (err) {
    if (err instanceof HubError) return res.status(err.status).json({ success: false, message: err.message, code: err.code });
    if (err.code === 'ER_NO_SUCH_TABLE') return res.status(503).json({ success: false, message: 'Integrations hub tables are missing — apply migrations 20261123_integration_messages.sql and 20261123_integrations_hub.sql.' });
    console.error(`[integrations-hub] ${req.method} ${req.path}:`, err);
    return res.status(500).json({ success: false, message: 'Integrations hub error' });
  }
};

const parseJson = v => { if (v == null || typeof v !== 'string') return v ?? null; try { return JSON.parse(v); } catch { return v; } };
const num = v => Number(v || 0);
const rate = (ok, failed) => (ok + failed > 0 ? Math.round((ok / (ok + failed)) * 1000) / 10 : null);
const LIST_COLS = 'id, connector, direction, event, reference, status, attempts, latency_ms, error, sandbox, created_at, updated_at';

/** 24 h / 7 d figures per connector, and the website connection's own counters. */
async function connectorStats(workshopId) {
  const [win, all, keys, hooks] = await Promise.all([
    query(`SELECT connector, COUNT(*) AS vol_7d, SUM(status = 'success') AS ok_7d, SUM(status = 'failed') AS failed_7d,
                  SUM(created_at >= NOW() - INTERVAL 1 DAY) AS vol_24h,
                  SUM(created_at >= NOW() - INTERVAL 1 DAY AND status = 'success') AS ok_24h,
                  SUM(created_at >= NOW() - INTERVAL 1 DAY AND status = 'failed') AS failed_24h,
                  ROUND(AVG(latency_ms)) AS latency_7d,
                  ROUND(AVG(CASE WHEN created_at >= NOW() - INTERVAL 1 DAY THEN latency_ms END)) AS latency_24h
             FROM integration_messages WHERE workshop_id = ? AND created_at >= NOW() - INTERVAL 7 DAY GROUP BY connector`, [workshopId]),
    query(`SELECT connector, MAX(created_at) AS last_at, SUM(status = 'failed') AS open_failures, SUM(sandbox = 1) AS sandbox_msgs, COUNT(*) AS total
             FROM integration_messages WHERE workshop_id = ? GROUP BY connector`, [workshopId]),
    query(`SELECT COUNT(*) AS n, COALESCE(SUM(request_count), 0) AS requests, MAX(last_used_at) AS last_used_at
             FROM api_keys WHERE workshop_id = ? AND is_active = 1`, [workshopId]).catch(() => [{}]),
    query('SELECT COUNT(*) AS n, MAX(last_fired_at) AS last_fired_at FROM webhook_endpoints WHERE workshop_id = ? AND is_active = 1', [workshopId]).catch(() => [{}]),
  ]);
  const w = new Map(win.map(r => [r.connector, r]));
  const a = new Map(all.map(r => [r.connector, r]));
  const out = {};
  for (const c of CONNECTORS) {
    const s = w.get(c.key) || {};
    const t = a.get(c.key) || {};
    out[c.key] = {
      vol_24h: num(s.vol_24h), ok_24h: num(s.ok_24h), failed_24h: num(s.failed_24h), success_rate_24h: rate(num(s.ok_24h), num(s.failed_24h)),
      vol_7d: num(s.vol_7d), failed_7d: num(s.failed_7d), success_rate_7d: rate(num(s.ok_7d), num(s.failed_7d)),
      latency_24h: s.latency_24h == null ? null : num(s.latency_24h), latency_7d: s.latency_7d == null ? null : num(s.latency_7d),
      last_at: t.last_at || null, open_failures: num(t.open_failures), total: num(t.total), sandbox_msgs: num(t.sandbox_msgs),
    };
  }
  const k = keys[0] || {};
  const wh = hooks[0] || {};
  out.website.api = { active_keys: num(k.n), requests: num(k.requests), last_used_at: k.last_used_at || null, webhooks_active: num(wh.n), last_fired_at: wh.last_fired_at || null };
  if (out.website.api.last_used_at && (!out.website.last_at || String(out.website.api.last_used_at) > String(out.website.last_at))) out.website.last_at = out.website.api.last_used_at;
  return out;
}

const view = (c, state, stats) => ({
  key: c.key, name: c.name, short: c.short, category: c.category, system: c.system, protocol: c.protocol,
  description: c.description, builtin: !!c.builtin, exchanges: c.exchanges, config: c.config, links: c.links || [],
  state: publicState(state), stats,
});

// ── Connectors ──────────────────────────────────────────────────────────────
router.get('/connectors', viewers, h(async (req, res) => {
  const [states, stats] = await Promise.all([connectorStates(req.workshopId), connectorStats(req.workshopId)]);
  const connectors = CONNECTORS.map(c => view(c, states.get(c.key), stats[c.key]));
  const summary = { sandbox: 0, live: 0, not_connected: 0, paused: 0, vol_24h: 0, failed_24h: 0, open_failures: 0 };
  for (const c of connectors) {
    summary[c.state.mode]++;
    if (!c.state.enabled) summary.paused++;
    summary.vol_24h += c.stats.vol_24h; summary.failed_24h += c.stats.failed_24h; summary.open_failures += c.stats.open_failures;
  }
  const ok24 = connectors.reduce((s, c) => s + c.stats.ok_24h, 0);
  summary.success_rate_24h = rate(ok24, summary.failed_24h);
  res.json({ success: true, data: { categories: CATEGORIES, connectors, summary, can_manage: isManager(req.user) } });
}));

router.get('/connectors/:key', viewers, h(async (req, res) => {
  const c = connectorByKey(req.params.key);
  if (!c) return res.status(404).json({ success: false, message: 'Unknown connector' });
  const [state, stats, recent] = await Promise.all([
    connectorState(req.workshopId, c.key),
    connectorStats(req.workshopId),
    query(`SELECT ${LIST_COLS} FROM integration_messages WHERE workshop_id = ? AND connector = ? ORDER BY created_at DESC, id DESC LIMIT 15`, [req.workshopId, c.key]),
  ]);
  res.json({ success: true, data: { ...view(c, state, stats[c.key]), recent, can_manage: isManager(req.user) } });
}));

router.put('/connectors/:key', requireManager, h(async (req, res) => {
  const state = await saveConnector(req.workshopId, req.params.key, req.body || {}, req.user.id);
  res.json({ success: true, data: state, message: 'Connector saved' });
}));

router.post('/connectors/:key/test', requireManager, h(async (req, res) => {
  const result = await testConnection(req.workshopId, req.params.key, req.user.id);
  res.json({ success: true, data: result });
}));

// ── Message log ────────────────────────────────────────────────────────────
router.get('/messages', viewers, h(async (req, res) => {
  const { connector, status, direction, event, from, to, q } = req.query;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
  let where = 'WHERE workshop_id = ?';
  const params = [req.workshopId];
  if (connector) { where += ' AND connector = ?'; params.push(String(connector)); }
  if (['success', 'failed', 'pending', 'retrying'].includes(status)) { where += ' AND status = ?'; params.push(status); }
  if (['in', 'out'].includes(direction)) { where += ' AND direction = ?'; params.push(direction); }
  if (event) { where += ' AND event = ?'; params.push(String(event)); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(from || '')) { where += ' AND created_at >= ?'; params.push(`${from} 00:00:00`); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to || '')) { where += ' AND created_at < DATE_ADD(?, INTERVAL 1 DAY)'; params.push(to); }
  if (q && String(q).trim()) {
    const like = `%${String(q).trim().slice(0, 100).replace(/[\\%_]/g, m => `\\${m}`)}%`;
    where += ' AND (reference LIKE ? OR event LIKE ? OR error LIKE ?)'; params.push(like, like, like);
  }
  const [[{ total }], rows, events] = await Promise.all([
    query(`SELECT COUNT(*) AS total FROM integration_messages ${where}`, params),
    query(`SELECT ${LIST_COLS} FROM integration_messages ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, [...params, limit, (page - 1) * limit]),
    query('SELECT DISTINCT connector, event FROM integration_messages WHERE workshop_id = ? ORDER BY connector, event', [req.workshopId]),
  ]);
  res.json({ success: true, data: rows, total: num(total), page, limit, events });
}));

router.get('/messages/:id', viewers, h(async (req, res) => {
  const [row] = await query('SELECT * FROM integration_messages WHERE id = ? AND workshop_id = ?', [req.params.id, req.workshopId]);
  if (!row) return res.status(404).json({ success: false, message: 'Message not found' });
  row.payload = parseJson(row.payload);
  row.response = parseJson(row.response);
  // Demo seeders mark their rows (payload.demo_seed); shown as a flag, not as message content.
  if (row.payload && typeof row.payload === 'object' && 'demo_seed' in row.payload) {
    row.demo_seed = row.payload.demo_seed;
    delete row.payload.demo_seed;
  }
  res.json({ success: true, data: row });
}));

router.post('/messages/:id/retry', requireManager, h(async (req, res) => {
  const row = await retryMessage(req.workshopId, Number(req.params.id));
  row.payload = parseJson(row.payload);
  row.response = parseJson(row.response);
  res.json({ success: true, data: row, message: row.status === 'success' ? 'Retried — delivered' : `Retried — failed again: ${row.error || ''}`.trim() });
}));

// ── Monitoring ─────────────────────────────────────────────────────────────
router.get('/monitoring', viewers, h(async (req, res) => {
  const ws = req.workshopId;
  const [[{ today }]] = await Promise.all([query('SELECT CURDATE() AS today')]);
  const days = [];
  const [y, m, d] = String(today).slice(0, 10).split('-').map(Number);
  for (let i = 6; i >= 0; i--) {
    const dt = new Date(Date.UTC(y, m - 1, d - i));
    days.push(dt.toISOString().slice(0, 10));
  }
  const [daily, lat, queue, states, stats] = await Promise.all([
    query(`SELECT connector, DATE(created_at) AS day, SUM(status = 'success') AS ok, SUM(status = 'failed') AS failed,
                  SUM(status IN ('pending', 'retrying')) AS pending
             FROM integration_messages WHERE workshop_id = ? AND created_at >= CURDATE() - INTERVAL 6 DAY
            GROUP BY connector, DATE(created_at)`, [ws]),
    query(`SELECT connector, latency_ms FROM integration_messages
            WHERE workshop_id = ? AND created_at >= CURDATE() - INTERVAL 6 DAY AND latency_ms IS NOT NULL`, [ws]),
    query(`SELECT ${LIST_COLS} FROM integration_messages WHERE workshop_id = ? AND status = 'failed' ORDER BY created_at DESC, id DESC LIMIT 30`, [ws]),
    connectorStates(ws),
    connectorStats(ws),
  ]);

  const latencies = {};
  for (const r of lat) (latencies[r.connector] ||= []).push(Number(r.latency_ms));
  const pct = (arr, p) => { if (!arr?.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

  const totals = days.map(day => ({ day, ok: 0, failed: 0, pending: 0 }));
  const connectors = CONNECTORS.map(c => {
    const series = days.map(day => ({ day, ok: 0, failed: 0, pending: 0 }));
    for (const r of daily.filter(x => x.connector === c.key)) {
      const i = days.indexOf(String(r.day).slice(0, 10));
      if (i < 0) continue;
      series[i] = { day: days[i], ok: num(r.ok), failed: num(r.failed), pending: num(r.pending) };
      totals[i].ok += num(r.ok); totals[i].failed += num(r.failed); totals[i].pending += num(r.pending);
    }
    const l = latencies[c.key] || [];
    const ok = series.reduce((s, x) => s + x.ok, 0);
    const failed = series.reduce((s, x) => s + x.failed, 0);
    return {
      key: c.key, name: c.short, category: c.category, mode: states.get(c.key).mode, enabled: states.get(c.key).enabled,
      series, ok, failed, total: ok + failed + series.reduce((s, x) => s + x.pending, 0), success_rate: rate(ok, failed),
      avg_latency: l.length ? Math.round(l.reduce((s, x) => s + x, 0) / l.length) : null, p95_latency: pct(l, 0.95),
    };
  });

  // Alerts: what a duty manager should look at.
  const alerts = [];
  for (const c of CONNECTORS) {
    const st = states.get(c.key);
    const s = stats[c.key];
    if (st.mode === 'not_connected') {
      if (['adnoc_erp', 'adnoc_fleet', 'tamm'].includes(c.key)) alerts.push({ level: 'info', connector: c.key, text: `${c.short} is not connected — needed for the ADNOC roll-out.` });
      continue;
    }
    if (!st.enabled) { alerts.push({ level: 'warning', connector: c.key, text: `${c.short} is paused — nothing is sent or received.` }); continue; }
    if (s.vol_24h >= 10 && s.failed_24h >= 2 && s.success_rate_24h != null && s.success_rate_24h < 92) {
      alerts.push({ level: 'critical', connector: c.key, text: `${c.short}: ${s.failed_24h} of ${s.vol_24h} messages failed in the last 24 h (${(100 - s.success_rate_24h).toFixed(1)}%).` });
    }
    if (s.open_failures > 0) alerts.push({ level: 'warning', connector: c.key, text: `${c.short}: ${s.open_failures} failed message${s.open_failures === 1 ? '' : 's'} waiting for a retry.` });
    if (st.last_test?.status === 'failed') alerts.push({ level: 'warning', connector: c.key, text: `${c.short}: the last connection test failed — ${st.last_test.message || ''}`.trim() });
    if (s.latency_24h != null && s.latency_24h > 1200) alerts.push({ level: 'info', connector: c.key, text: `${c.short}: slow responses (average ${s.latency_24h} ms in 24 h).` });
    if (!c.builtin && st.mode === 'sandbox' && s.vol_24h === 0 && ['adnoc_erp', 'adnoc_fleet', 'sms_email'].includes(c.key)) {
      alerts.push({ level: 'info', connector: c.key, text: `${c.short}: no traffic in the last 24 h.` });
    }
  }
  const rank = { critical: 0, warning: 1, info: 2 };
  alerts.sort((a, b) => rank[a.level] - rank[b.level]);

  res.json({ success: true, data: { days, totals, connectors, failure_queue: queue, alerts, can_manage: isManager(req.user) } });
}));

// ── Administration ─────────────────────────────────────────────────────────
const count = async (sql, params) => { try { const [r] = await query(sql, params); return num(r?.n); } catch { return null; } };

router.get('/admin', viewers, h(async (req, res) => {
  const ws = req.workshopId;
  const [customers, entities, fleetAccounts, vehicles, fleetVehicles, techs, techsSkilled, bays, stockLines, jobParts, pricing, categories, operations,
    users, roles, rolesCustom, apiKeys, hooks, hookFails] = await Promise.all([
    count('SELECT COUNT(*) AS n FROM customers WHERE workshop_id = ? AND is_active = 1', [ws]),
    count('SELECT COUNT(*) AS n FROM customer_entities WHERE workshop_id = ? AND is_active = 1', [ws]),
    count("SELECT COUNT(*) AS n FROM customers WHERE workshop_id = ? AND is_active = 1 AND (customer_class = 'internal' OR type = 'fleet')", [ws]),
    count('SELECT COUNT(*) AS n FROM vehicles WHERE workshop_id = ?', [ws]),
    count("SELECT COUNT(*) AS n FROM vehicles WHERE workshop_id = ? AND fleet_code IS NOT NULL AND fleet_code <> ''", [ws]),
    count('SELECT COUNT(*) AS n FROM mechanics WHERE workshop_id = ? AND is_active = 1', [ws]),
    count('SELECT COUNT(*) AS n FROM mechanics WHERE workshop_id = ? AND is_active = 1 AND skills IS NOT NULL AND JSON_LENGTH(skills) > 0', [ws]),
    count('SELECT COUNT(*) AS n FROM service_bays WHERE workshop_id = ? AND is_active = 1', [ws]),
    count('SELECT COUNT(*) AS n FROM inventory_stock WHERE workshop_id = ?', [ws]),
    count('SELECT COUNT(*) AS n FROM parts WHERE workshop_id = ?', [ws]),
    count('SELECT COUNT(*) AS n FROM service_pricing_rules WHERE workshop_id = ? AND is_active = 1', [ws]),
    count('SELECT COUNT(*) AS n FROM work_order_categories WHERE workshop_id = ? AND is_active = 1', [ws]),
    count('SELECT COUNT(*) AS n FROM operations_master WHERE workshop_id = ? AND is_active = 1', [ws]),
    count('SELECT COUNT(*) AS n FROM users WHERE workshop_id = ? AND is_active = 1', [ws]),
    count('SELECT COUNT(*) AS n FROM roles WHERE workshop_id = ?', [ws]),
    count('SELECT COUNT(*) AS n FROM roles WHERE workshop_id = ? AND capabilities IS NOT NULL', [ws]),
    count('SELECT COUNT(*) AS n FROM api_keys WHERE workshop_id = ? AND is_active = 1', [ws]),
    count('SELECT COUNT(*) AS n FROM webhook_endpoints WHERE workshop_id = ? AND is_active = 1', [ws]),
    count("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE workshop_id = ? AND status = 'failed' AND created_at >= NOW() - INTERVAL 1 DAY", [ws]),
  ]);
  const settingRows = await query(
    "SELECT `key`, `value` FROM settings WHERE workshop_id = ? AND `key` IN ('supplementary_fixed_cost', 'scan_station_badge_required', 'survey_auto_issue', 'vat_enabled', 'vat_rate')",
    [ws]).catch(() => []);
  const s = Object.fromEntries(settingRows.map(r => [r.key, r.value]));
  const survey = parseJson(s.survey_auto_issue) || {};
  const onOff = v => (v ? 'On' : 'Off');
  const env = k => String(process.env[k] || '').toLowerCase() === 'true';

  const master = [
    { key: 'customers', label: 'Customers & entities', count: customers, sub: `${entities ?? 0} group entities · ${fleetAccounts ?? 0} internal / fleet accounts`, link: '/customers', source: 'Pioneer — ADNOC ERP business partners sync in (Sandbox)', syncs: 'adnoc_erp' },
    { key: 'vehicles', label: 'Vehicles', count: vehicles, sub: `${fleetVehicles ?? 0} with a fleet unit code`, link: '/vehicles', source: 'Pioneer — ADNOC fleet register and ERP equipment sync in (Sandbox); TAMM verifies ownership', syncs: 'adnoc_fleet' },
    { key: 'technicians', label: 'Technicians & skills', count: techs, sub: `${techsSkilled ?? 0} with skills recorded`, link: '/mechanics', source: 'Pioneer' },
    { key: 'bays', label: 'Service bays', count: bays, sub: 'Active bays', link: '/service-bays', source: 'Pioneer' },
    { key: 'parts', label: 'Parts & inventory', count: stockLines, sub: `${jobParts ?? 0} parts used on jobs · vendor catalogue via Parts vendors (Sandbox)`, link: '/inventory', link2: { label: 'Parts', to: '/parts' }, source: 'Pioneer — supplier stock / price / ETA from Parts vendors', syncs: 'parts_vendor' },
    { key: 'pricing', label: 'Service pricing', count: pricing, sub: 'Active pricing rules', link: '/service-pricing', source: 'Pioneer' },
    { key: 'job_types', label: 'Job & service types', count: categories, sub: `${Object.keys(JOB_TYPES).length} job types (${Object.values(JOB_TYPES).join(', ')}) · ${operations ?? 0} standard operations`, link: '/settings?tab=categories', source: 'Pioneer' },
    { key: 'users', label: 'Users & roles', count: users, sub: `${roles ?? 0} roles · ${rolesCustom ?? 0} with custom responsibilities`, link: '/settings?tab=users', link2: { label: 'Roles', to: '/settings?tab=roles' }, source: 'Pioneer' },
  ];

  const workflow = [
    { key: 'estimate_approval', label: 'Supervisor / Workshop Manager sign-off of external estimates', value: onOff(ESTIMATE_APPROVAL_REQUIRED), kind: 'env', where: 'API server .env — ESTIMATE_APPROVAL_REQUIRED (off since the 2 Nov review)' },
    { key: 'customer_approval', label: 'Customer approval before work starts', value: 'Always on', kind: 'rule', where: 'Built-in rule (job card approval) — recorded on the job card' },
    { key: 'odometer', label: 'Odometer required at intake, never below the last reading', value: 'Always on', kind: 'rule', where: 'Built-in intake rule (2 Nov review) — no override' },
    { key: 'vin', label: 'VIN required before the job card is raised', value: 'Always on', kind: 'rule', where: 'Built-in intake rule' },
    { key: 'roles', label: 'Who does what (responsibilities per role, Steps 1–7)', value: `${rolesCustom ?? 0} customised`, kind: 'setting', where: 'Settings → Roles', link: '/settings?tab=roles' },
    { key: 'fixed_cost', label: 'Supplementary estimate fixed cost', value: Number(s.supplementary_fixed_cost) > 0 ? `AED ${Number(s.supplementary_fixed_cost).toFixed(2)}` : 'Not set', kind: 'setting', where: 'Settings → Estimates', link: '/settings?tab=estimates' },
    { key: 'vat', label: 'VAT on invoices', value: s.vat_enabled === 'true' ? `On — ${s.vat_rate || 5}%` : s.vat_enabled === 'false' ? 'Off' : `Platform default (${env('VAT_ENABLED') ? 'on' : 'off'})`, kind: 'setting', where: 'Settings → Operations (Tax & VAT)', link: '/settings?tab=delivery' },
    { key: 'badge', label: 'Scan station: technician badge required', value: onOff(s.scan_station_badge_required === 'true'), kind: 'setting', where: 'Scan station page', link: '/scan-station' },
    { key: 'survey', label: 'Customer survey sent when a job closes', value: survey.enabled ? `On — ${survey.channel || 'email'}` : 'Off', kind: 'setting', where: 'Settings → Surveys', link: '/settings?tab=surveys' },
    { key: 'cron', label: 'Background jobs (service reminders, parts ETA alerts, delays)', value: env('DISABLE_CRON_JOBS') ? 'Off' : 'On', kind: 'env', where: 'API server .env — DISABLE_CRON_JOBS' },
    { key: 'signup', label: 'Public workshop sign-up', value: onOff(env('ALLOW_PUBLIC_SIGNUP')), kind: 'env', where: 'API server .env — ALLOW_PUBLIC_SIGNUP' },
  ];

  res.json({
    success: true,
    data: {
      master, workflow,
      api: { api_keys_active: apiKeys, webhooks_active: hooks, webhook_failed_24h: hookFails, link: '/api-keys' },
      can_manage: isManager(req.user),
    },
  });
}));

// ── Demo: generate sandbox traffic ─────────────────────────────────────────
router.post('/simulate', requireManager, h(async (req, res) => {
  const summary = await generateTraffic(req.workshopId, req.body?.count);
  res.json({ success: true, data: summary, message: `${summary.created} sandbox messages generated (${summary.failed} failed)` });
}));

// ── TAMM ───────────────────────────────────────────────────────────────────
router.post('/tamm/verify', h(async (req, res) => {
  const vehicleId = Number(req.body?.vehicle_id);
  if (!vehicleId) return res.status(400).json({ success: false, message: 'vehicle_id is required' });
  const result = await tammVerify(req.workshopId, vehicleId, req.user.id);
  res.json({ success: true, data: result });
}));

router.get('/tamm/vehicle/:id', h(async (req, res) => {
  const last = await tammLast(req.workshopId, Number(req.params.id));
  const st = await connectorState(req.workshopId, 'tamm');
  res.json({ success: true, data: last, connector: { mode: st?.mode || 'not_connected', enabled: !!st?.enabled } });
}));

// ── Parts vendors ──────────────────────────────────────────────────────────
router.post('/vendors/check', h(async (req, res) => {
  const result = await vendorCheck(req.workshopId, req.body || {});
  res.json({ success: true, data: result });
}));

router.post('/vendors/purchase-request', store, h(async (req, res) => {
  const result = await vendorPurchaseRequest(req.workshopId, req.body || {}, req.user.id);
  res.json({ success: true, data: result, message: `Purchase request sent to ${result.vendor}` });
}));

export default router;
