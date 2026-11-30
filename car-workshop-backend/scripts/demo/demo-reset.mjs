// Removes every row of ONE workshop (the demo's) — never another workshop's.
//
// The table graph is read from the live schema, so tables added later are
// covered too:
//   1. every base table with a workshop_id column: DELETE … WHERE workshop_id = demo;
//   2. tables without one are cleaned through their parent: the foreign keys
//      in information_schema that point at a workshop table, plus the child
//      tables the schema links by convention only (no constraint), listed below.
// Ids are collected first, children deleted before parents.
import fs from 'fs';
import path from 'path';
import { BE } from './demo-common.mjs';

/** Child tables (no workshop_id) linked to a parent by column, without a foreign key in the schema. */
const KNOWN_CHILDREN = [
  ['invoice_items', 'invoice_id', 'invoices'],
  ['material_issue_items', 'issue_id', 'material_issues'],
  ['material_requisition_items', 'requisition_id', 'material_requisitions'],
  ['material_return_items', 'return_id', 'material_returns'],
  ['mechanic_locations', 'mechanic_id', 'mechanics'],
  ['ticket_replies', 'ticket_id', 'support_tickets'],
  ['work_order_assignments', 'work_order_id', 'work_orders'],
  ['work_order_items', 'work_order_id', 'work_orders'],
  ['work_order_status_logs', 'work_order_id', 'work_orders'],
];
/** Tables a workshop's rows never live in. */
const GLOBAL = new Set(['workshops', 'countries', 'plans', 'legal_pages', 'announcements', 'super_admins', 'sa_audit_logs', 'sa_email_templates']);
/** Uploaded files a demo row may point at — only these patterns are ever deleted. */
const FILE_PATTERNS = [/^\/uploads\/signatures\/[\w.-]+\.png$/];

export async function tableGraph(q) {
  const tables = (await q(`SELECT TABLE_NAME t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'`)).map(r => r.t);
  const withWs = new Set((await q(`SELECT c.TABLE_NAME t FROM information_schema.COLUMNS c JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME AND t.TABLE_TYPE = 'BASE TABLE'
    WHERE c.TABLE_SCHEMA = DATABASE() AND c.COLUMN_NAME = 'workshop_id'`)).map(r => r.t));
  const cols = {};
  for (const r of await q(`SELECT TABLE_NAME t, COLUMN_NAME c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()`)) (cols[r.t] ||= new Set()).add(r.c);
  const fks = await q(`SELECT TABLE_NAME t, COLUMN_NAME c, REFERENCED_TABLE_NAME p FROM information_schema.KEY_COLUMN_USAGE
    WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL`);
  const children = [];
  const seen = new Set();
  const add = (t, c, p) => { const k = `${t}.${c}`; if (!seen.has(k) && cols[t]?.has(c) && withWs.has(p) && !withWs.has(t) && !GLOBAL.has(t)) { seen.add(k); children.push({ t, c, p }); } };
  for (const [t, c, p] of KNOWN_CHILDREN) add(t, c, p);
  for (const f of fks) add(f.t, f.c, f.p);
  // mfa_tokens: user_id is a staff user or a customer, by user_type.
  const orphans = tables.filter(t => !withWs.has(t) && !GLOBAL.has(t) && !children.some(ch => ch.t === t) && t !== 'mfa_tokens');
  return { tables, withWs: [...withWs].filter(t => !GLOBAL.has(t)), children, cols, orphans };
}

/**
 * Delete the workshop's rows. dropWorkshop: also the workshops row itself.
 * Returns { removed: {table: n}, files: n }.
 */
export async function resetWorkshop(q, workshopId, { dropWorkshop = false } = {}) {
  if (!Number.isInteger(workshopId) || workshopId <= 1) throw new Error(`refusing to reset workshop ${workshopId}`);
  const [ws] = await q('SELECT id, slug FROM workshops WHERE id = ?', [workshopId]);
  if (!ws) return { removed: {}, files: 0 };
  const g = await tableGraph(q);
  const removed = {};

  // Parent ids first (children are deleted through them).
  const parentIds = {};
  for (const p of new Set(g.children.map(ch => ch.p))) {
    parentIds[p] = (await q(`SELECT id FROM \`${p}\` WHERE workshop_id = ?`, [workshopId])).map(r => r.id);
  }
  const userIds = (await q('SELECT id FROM users WHERE workshop_id = ?', [workshopId])).map(r => r.id);
  const customerIds = (await q('SELECT id FROM customers WHERE workshop_id = ?', [workshopId])).map(r => r.id);

  // Uploaded signature files of the demo's rows (strict patterns only).
  const files = new Set();
  const fileCols = [['vehicle_inspections', 'signature_url'], ['work_orders', 'signature_url'], ['gate_passes', 'customer_signature']];
  for (const [t, c] of fileCols) {
    if (!g.cols[t]?.has(c)) continue;
    for (const r of await q(`SELECT \`${c}\` u FROM \`${t}\` WHERE workshop_id = ? AND \`${c}\` LIKE '/uploads/%'`, [workshopId])) {
      if (FILE_PATTERNS.some(re => re.test(r.u))) files.add(r.u);
    }
  }

  await q('SET FOREIGN_KEY_CHECKS = 0');
  try {
    for (const { t, c, p } of g.children) {
      const ids = parentIds[p] || [];
      for (let i = 0; i < ids.length; i += 1000) {
        const r = await q(`DELETE FROM \`${t}\` WHERE \`${c}\` IN (?)`, [ids.slice(i, i + 1000)]);
        if (r.affectedRows) removed[t] = (removed[t] || 0) + r.affectedRows;
      }
    }
    if (g.cols.mfa_tokens) {
      if (userIds.length) { const r = await q("DELETE FROM mfa_tokens WHERE user_type = 'staff' AND user_id IN (?)", [userIds]); if (r.affectedRows) removed.mfa_tokens = r.affectedRows; }
      if (customerIds.length) { const r = await q("DELETE FROM mfa_tokens WHERE user_type = 'customer' AND user_id IN (?)", [customerIds]); if (r.affectedRows) removed.mfa_tokens = (removed.mfa_tokens || 0) + r.affectedRows; }
    }
    // Device / push rows may carry a NULL workshop_id: also by the demo users.
    for (const t of ['device_tokens', 'push_subscriptions']) {
      if (g.cols[t]?.has('user_id') && userIds.length) {
        const r = await q(`DELETE FROM \`${t}\` WHERE user_id IN (?)`, [userIds]);
        if (r.affectedRows) removed[t] = (removed[t] || 0) + r.affectedRows;
      }
    }
    for (const t of g.withWs) {
      const r = await q(`DELETE FROM \`${t}\` WHERE workshop_id = ?`, [workshopId]);
      if (r.affectedRows) removed[t] = (removed[t] || 0) + r.affectedRows;
    }
    if (dropWorkshop) { await q('DELETE FROM workshops WHERE id = ? AND slug = ?', [workshopId, ws.slug]); removed.workshops = 1; }
  } finally {
    await q('SET FOREIGN_KEY_CHECKS = 1');
  }

  let fileCount = 0;
  for (const u of files) {
    const abs = path.join(BE, u);
    if (abs.startsWith(path.join(BE, 'uploads') + path.sep) && fs.existsSync(abs)) { fs.rmSync(abs, { force: true }); fileCount++; }
  }
  return { removed, files: fileCount, orphans: g.orphans };
}
