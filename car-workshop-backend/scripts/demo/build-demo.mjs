#!/usr/bin/env node
// Builds (or rebuilds) the demo workshop "Pioneer Car Service Center — Demo"
// (slug pioneer-demo) with invented data — no real customer appears in it.
//
//   node scripts/demo/build-demo.mjs               rebuild the demo workshop
//   node scripts/demo/build-demo.mjs --reset-only  remove it (every row of that workshop) and stop
//
// LOCAL ONLY: refuses unless DB_HOST in car-workshop-backend/.env is
// localhost / 127.0.0.1. Touches only the demo workshop's rows — found by its
// slug — never workshop 1 or any other. The live part drives the running API
// (DEMO_API, default http://localhost:4100/api), which must use the same database.
// Accounts and the one demo password: ../../DEMO_ACCOUNTS.md (outside the repo,
// chmod 600; the same password is kept across rebuilds). See README.md here.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { pathToFileURL } from 'url';
import { connect, HERE, API, ACCOUNTS_FILE, DEMO_SLUG, DEMO_NAME, makeRng, sqlDT, sqlD, addDays, waitForApi, insertOne } from './demo-common.mjs';
import { resetWorkshop } from './demo-reset.mjs';
import { ensureWorkshop, buildMaster, addFleetLinks } from './demo-master.mjs';
import { buildHistory, numberFactory } from './demo-history.mjs';
import { buildLive, loginAll } from './demo-live.mjs';
import { STAFF, PORTAL_CUSTOMER } from './demo-data.mjs';

const args = new Set(process.argv.slice(2));
const log = (...a) => console.log(...a);
const t0 = Date.now();

/* ── The demo password: the one in DEMO_ACCOUNTS.md, or a new one ── */
function demoPassword() {
  try {
    const m = /Password[^`\n]*`([^`\n]{8,64})`/.exec(fs.readFileSync(ACCOUNTS_FILE, 'utf8'));
    if (m) return { password: m[1], reused: true };
  } catch { /* no file yet */ }
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const part = () => Array.from({ length: 4 }, () => A[crypto.randomInt(A.length)]).join('');
  return { password: `Demo-${part()}-${part()}-${crypto.randomInt(10, 99)}`, reused: false };
}

const MODULE_LOGINS = [
  ['Customer & Vehicle Management', 'demo.advisor', 'Customers (enquiries + customers, entity under Customer Type), Vehicles (Verify with TAMM — sandbox), Customer 360'],
  ['Appointments & Workshop Planning', 'demo.advisor / demo.manager', 'Bookings (capacity strip, overbooking refused), Workshop capacity (labour × bays, leave, warnings), Service Bays, Team Board'],
  ['Vehicle Reception & Inspection', 'demo.advisor (physical) · demo.supervisor (technical)', 'Work Orders, Vehicle Status Board, Fleet Intake'],
  ['Estimation & Customer Approvals', 'demo.advisor · demo.store (parts pricing)', 'Estimates (waiting for the Store / sent / partly approved / SEST)'],
  ['Job Cards & Repair Execution', 'demo.leader1 / demo.leader2 · demo.foreman', 'Team Board, Job Cards, Scan Station; technician app: demo.tech1 / demo.tech2'],
  ['Parts & Inventory', 'demo.store', 'Store (MRNs, Check vendors — sandbox), Inventory, Parts'],
  ['Quality Control & Handover', 'demo.supervisor · demo.advisor', 'Job Cards (QC), Vehicle Status Board (ready / gate pass)'],
  ['Billing, Warranty & Claims', 'demo.manager', 'Invoices, Warranty Claims, Complaints'],
  ['Customer Communication & CX', 'demo.manager / demo.advisor', 'Inbox (WhatsApp / Instagram / Facebook / website / phone — sandbox), Customer Experience, Feedback, Reminders, Tasks; portal: demo customer'],
  ['Reporting & Management Controls', 'demo.gm / demo.manager', 'Dashboard, Reports, Performance, Technician KPI'],
  ['Integrations & Administration', 'demo.gm / demo.manager', 'Integrations hub (connectors, message log, monitoring, administration — sandbox), Settings (roles, users), API keys'],
];

function writeAccounts({ password, W, state, portalEmail }) {
  const lines = [
    `# Demo workshop accounts`,
    ``,
    `Workshop: **${DEMO_NAME}** (slug \`${DEMO_SLUG}\`${W ? `, id ${W}` : ''}) — invented data only.`,
    `App: http://localhost:5174 · built by \`car-workshop-backend/scripts/demo/build-demo.mjs\` (${state}, ${sqlDT(new Date()).slice(0, 16)}).`,
    ``,
    `**Password (all demo accounts):** \`${password}\``,
    ``,
    `Keep this file private (chmod 600, outside the repo). Rebuilding keeps this password; delete this file to get a new one.`,
    ``,
    `| Username | Role | Name |`,
    `|---|---|---|`,
    ...STAFF.map(s => `| ${s.username} | ${s.title} | ${s.full_name} |`),
    `| ${portalEmail || 'sarah.collins@example.com'} | Customer portal (/customer/login) | ${PORTAL_CUSTOMER} |`,
    ``,
    `Technicians sign in on the same login page (or the technician app at /mechanic) with demo.tech1 / demo.tech2.`,
    ``,
    `## Who shows which module`,
    ``,
    `| Module | Log in as | Pages |`,
    `|---|---|---|`,
    ...MODULE_LOGINS.map(([m, who, pages]) => `| ${m} | ${who} | ${pages} |`),
    ``,
  ];
  fs.writeFileSync(ACCOUNTS_FILE, lines.join('\n'), { mode: 0o600 });
  fs.chmodSync(ACCOUNTS_FILE, 0o600);
}

async function runSeeders(q, W, now) {
  const files = fs.readdirSync(HERE).filter(f => /^seed-.*\.mjs$/.test(f)).sort();
  const results = [];
  for (const f of files) {
    const started = Date.now();
    try {
      const mod = await import(pathToFileURL(path.join(HERE, f)).href);
      if (typeof mod.default !== 'function') { results.push([f, 'skipped — no default export']); continue; }
      const r = await mod.default({ q, workshopId: W, now });
      results.push([f, `ok (${((Date.now() - started) / 1000).toFixed(1)} s)${r !== undefined ? ` — ${typeof r === 'string' ? r : JSON.stringify(r).slice(0, 400)}` : ''}`]);
    } catch (err) {
      results.push([f, `FAILED — ${err.message}`]);
    }
  }
  return results;
}

async function summary(q, W) {
  const n = async (sql, p = [W]) => Number((await q(sql, p))[0].n);
  return {
    users: await n('SELECT COUNT(*) n FROM users WHERE workshop_id = ?'),
    roles: await n('SELECT COUNT(*) n FROM roles WHERE workshop_id = ?'),
    customers: await n('SELECT COUNT(*) n FROM customers WHERE workshop_id = ?'),
    internal_accounts: await n("SELECT COUNT(*) n FROM customers WHERE workshop_id = ? AND customer_class = 'internal'"),
    vehicles: await n('SELECT COUNT(*) n FROM vehicles WHERE workshop_id = ?'),
    technicians: await n('SELECT COUNT(*) n FROM mechanics WHERE workshop_id = ?'),
    service_bays: await n('SELECT COUNT(*) n FROM service_bays WHERE workshop_id = ?'),
    stock_skus: await n('SELECT COUNT(*) n FROM inventory_stock WHERE workshop_id = ?'),
    work_orders_completed: await n("SELECT COUNT(*) n FROM work_orders WHERE workshop_id = ? AND status = 'completed'"),
    work_orders_open: await n("SELECT COUNT(*) n FROM work_orders WHERE workshop_id = ? AND status NOT IN ('completed','cancelled')"),
    work_orders_cancelled: await n("SELECT COUNT(*) n FROM work_orders WHERE workshop_id = ? AND status = 'cancelled'"),
    invoices: await n('SELECT COUNT(*) n FROM invoices WHERE workshop_id = ?'),
    revenue_this_month_aed: Number((await q("SELECT COALESCE(SUM(total_amount),0) n FROM work_orders WHERE workshop_id = ? AND status = 'completed' AND completed_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01')", [W]))[0].n),
    estimates: await n('SELECT COUNT(*) n FROM service_estimates WHERE workshop_id = ?'),
    enquiries: await n('SELECT COUNT(*) n FROM enquiries WHERE workshop_id = ?'),
    bookings_ahead: await n("SELECT COUNT(*) n FROM appointments WHERE workshop_id = ? AND appointment_date >= CURDATE() AND status IN ('pending','confirmed')"),
    survey_responses: await n('SELECT COUNT(*) n FROM survey_responses WHERE workshop_id = ?'),
    followup_calls: await n('SELECT COUNT(*) n FROM customer_feedback WHERE workshop_id = ?'),
    complaints: await n('SELECT COUNT(*) n FROM disputes WHERE workshop_id = ?'),
    warranty_claims: await n('SELECT COUNT(*) n FROM warranty_claims WHERE workshop_id = ?'),
    reminders: await n('SELECT COUNT(*) n FROM service_reminders WHERE workshop_id = ?'),
    crm_tasks: await n('SELECT COUNT(*) n FROM crm_tasks WHERE workshop_id = ?'),
    running_clocks: await n('SELECT COUNT(*) n FROM technician_time_logs WHERE workshop_id = ? AND clock_out IS NULL'),
  };
}

const { conn, q } = await connect();
let exitCode = 0;
try {
  const [existing] = await q('SELECT id FROM workshops WHERE slug = ?', [DEMO_SLUG]);
  if (existing) {
    if (existing.id <= 1) throw new Error(`refusing: slug ${DEMO_SLUG} belongs to workshop ${existing.id}`);
    log(`Removing the demo workshop's rows (workshop ${existing.id})…`);
    const r = await resetWorkshop(q, existing.id, { dropWorkshop: args.has('--reset-only') });
    log(`  removed ${Object.values(r.removed).reduce((s, x) => s + x, 0)} rows in ${Object.keys(r.removed).length} tables${r.files ? `, ${r.files} signature files` : ''}`);
  } else log('No demo workshop yet.');

  if (args.has('--reset-only')) {
    log('Demo workshop removed (--reset-only).');
  } else {
    const now = new Date();
    const { password, reused } = demoPassword();
    const W = await ensureWorkshop(q);
    writeAccounts({ password, W, state: 'building' });
    log(`Demo workshop id ${W} (${DEMO_SLUG}); password ${reused ? 'kept from' : 'new, written to'} ${ACCOUNTS_FILE}`);

    log('Master data…');
    const ctx = await buildMaster(q, W, { password, now });
    const rng = makeRng(31337);
    const links = await addFleetLinks(q, ctx, rng);
    // Two fleet requests waiting to be booked in (Fleet Intake queue).
    for (const [i, [name, car, complaint]] of [['ADNOC Fleet Services (Demo)', 5, 'Air-con weak and a warning light on the dash — driver reports it since Sunday.'],
      ['Al Noor Taxi', 3, 'Scheduled 15,000 km service; front tyres worn.']].entries()) {
      const l = links.find(x => x.customer.full_name === name); const v = l?.customer.vehicles[car];
      if (!v) continue;
      await insertOne(q, 'fleet_intake_requests', { workshop_id: W, link_id: l.id, customer_id: l.customer.id, vehicle_id: v.id, plate_number: v.plate_number, plate_code: v.plate_code,
        plate_emirate: v.plate_emirate, make: v.make, model: v.model, year: v.year, color: v.color, vin: v.vin, engine_no: v.engine_no, fleet_code: v.fleet_code,
        odometer: (v.odoNow || 0) + 300, complaint, work_type: i ? 'service' : 'repair', external_ref: `FR-${20260 + i}${rng.digits(3)}`, driver_name: i ? 'Shahid Iqbal' : 'Abdul Rahman',
        driver_phone: `+97150000${2950 + i}`, submitted_by: 'Fleet coordinator', preferred_date: sqlD(addDays(now, 1)), status: 'submitted',
        created_at: sqlDT(new Date(now.getTime() - (i ? 50 : 140) * 60000)) });
      await q('UPDATE fleet_intake_links SET submission_count = submission_count + 1, last_used_at = ? WHERE id = ?', [sqlDT(now), l.id]);
    }
    log(`  ${ctx.counts.customers} customers, ${ctx.counts.vehicles} vehicles, ${ctx.mechanics.length} technicians, ${ctx.counts.stock_rows} stock rows`);

    log('History (about three months)…');
    const numbers = await numberFactory(q, makeRng(555));
    const hist = await buildHistory(q, ctx, { now, numbers });
    log(`  ${hist.work_orders} closed jobs with invoices, ${hist.cancelled} lost enquiries, ${hist.survey_responses} survey answers`);

    log(`Today's workshop through the API (${API})…`);
    if (!await waitForApi()) throw new Error(`the API at ${API} is not answering`);
    const tokens = await loginAll(ctx, password);
    const live = await buildLive(q, ctx, { now, log, tokens });
    log(`  ${live.live_jobs} live jobs, ${live.enquiries_open} open enquiries, ${live.bookings_today} bookings later today, ${live.bookings_upcoming} in the next 14 days`);

    // What each account owes now (the Customers page's credit column).
    await q(`UPDATE customers c SET c.credit_used = (SELECT COALESCE(SUM(i.total_amount - i.amount_paid), 0) FROM invoices i
               WHERE i.customer_id = c.id AND i.workshop_id = c.workshop_id AND i.status IN ('sent','overdue','partially_paid'))
             WHERE c.workshop_id = ? AND c.credit_limit > 0`, [W]);

    log('Feature seeders…');
    const seeded = await runSeeders(q, W, now);
    if (!seeded.length) log('  none present');
    for (const [f, r] of seeded) log(`  ${f}: ${r}`);

    writeAccounts({ password, W, state: 'built', portalEmail: ctx.portal?.email });
    const s = await summary(q, W);
    log('\nDemo workshop ready:');
    for (const [k, v] of Object.entries(s)) log(`  ${k.padEnd(24)} ${v}`);
    if (live.problems.length) {
      exitCode = 2;
      log(`\n${live.problems.length} step(s) did not go through:`);
      for (const p of live.problems) log(`  - ${p}`);
      // The customer approval link allows 120 requests per 15 minutes per address (lib/rate-limits.js),
      // and one build uses most of them: a second build within 15 minutes leaves some jobs unapproved.
      if (live.problems.some(p => p.includes('HTTP 429'))) {
        log('\nThe API\'s rate limit on customer links stopped these steps (builds less than 15 minutes apart).');
        log('Wait 15 minutes, or restart the API, then run this build again.');
      }
    }
    log(`\nLog in at http://localhost:5174 — accounts in ${ACCOUNTS_FILE}`);
  }
} catch (err) {
  exitCode = 1;
  console.error('\nBuild failed:', err.message);
  if (process.env.DEMO_DEBUG) console.error(err.stack);
} finally {
  await conn.end();
  log(`(${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  process.exit(exitCode);
}
