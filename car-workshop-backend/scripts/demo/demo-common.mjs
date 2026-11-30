// Shared helpers for the demo workshop build (scripts/demo/build-demo.mjs).
// LOCAL ONLY: the database comes from car-workshop-backend/.env (DB_* keys only,
// never printed) and is refused unless DB_HOST is localhost / 127.0.0.1.
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BE = path.resolve(HERE, '../..');
const require = createRequire(BE + '/package.json');
export const mysql = require('mysql2/promise');
export const bcrypt = require('bcryptjs');

export const DEMO_SLUG = 'pioneer-demo';
export const DEMO_NAME = 'Pioneer Car Service Center — Demo';
export const ACCOUNTS_FILE = path.resolve(BE, '../../DEMO_ACCOUNTS.md');
export const API = (process.env.DEMO_API || 'http://localhost:4100/api').replace(/\/$/, '');

/** DB_* from .env — nothing else is read, nothing is printed. */
export function dbEnv() {
  const raw = fs.readFileSync(path.join(BE, '.env'), 'utf8');
  const env = {};
  for (const line of raw.split('\n')) {
    const m = /^(DB_[A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  if (!['localhost', '127.0.0.1'].includes(env.DB_HOST)) {
    throw new Error('Refusing to run: DB_HOST in car-workshop-backend/.env is not local (localhost / 127.0.0.1).');
  }
  return env;
}

export async function connect() {
  const env = dbEnv();
  const conn = await mysql.createConnection({
    host: '127.0.0.1', port: Number(env.DB_PORT) || 3306, user: env.DB_USER, password: env.DB_PASSWORD,
    database: env.DB_NAME, multipleStatements: false, dateStrings: true, charset: 'utf8mb4',
  });
  const q = async (sql, params = []) => (await conn.query(sql, params))[0];
  return { conn, q };
}

// ── Deterministic randomness (same names, plates and VINs on every build) ──
export function makeRng(seed = 20261123) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const r = {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: arr => arr[Math.floor(next() * arr.length)],
    chance: p => next() < p,
    shuffle: arr => { const a2 = [...arr]; for (let i = a2.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [a2[i], a2[j]] = [a2[j], a2[i]]; } return a2; },
    weighted: pairs => { const tot = pairs.reduce((s, [, w]) => s + w, 0); let x = next() * tot; for (const [v, w] of pairs) { if ((x -= w) < 0) return v; } return pairs[pairs.length - 1][0]; },
    digits: n => Array.from({ length: n }, () => String(Math.floor(next() * 10))).join(''),
    hex: n => Array.from({ length: n }, () => Math.floor(next() * 16).toString(16)).join(''),
  };
  return r;
}

// ── Dates (the database runs on the Mac's clock, Asia/Dubai) ──
const p2 = n => String(n).padStart(2, '0');
export const sqlDT = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
export const sqlD = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
export const addMin = (d, m) => new Date(d.getTime() + m * 60000);
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const at = (day, h, m = 0) => { const x = new Date(day); x.setHours(h, m, 0, 0); return x; };
export const startOfDay = d => at(d, 0, 0);
/** The workshop's working day: 07:30–19:00, closed on Fridays. */
export const OPEN = { h: 7, m: 30 }, CLOSE = { h: 19, m: 0 };
export const isWorkingDay = d => d.getDay() !== 5;

/**
 * `minutes` of working time before `from` (07:30–19:00, Fridays skipped):
 * a job that arrived "three working hours ago" at 08:30 arrived yesterday afternoon.
 */
export function workAgo(minutes, from = new Date()) {
  let t = new Date(from);
  const clamp = x => {
    let y = new Date(x);
    for (let guard = 0; guard < 20; guard++) {
      const open = at(y, OPEN.h, OPEN.m), close = at(y, CLOSE.h, CLOSE.m);
      if (!isWorkingDay(y) || y <= open) { y = at(addDays(y, -1), CLOSE.h, CLOSE.m); continue; }
      if (y > close) { y = close; }
      return y;
    }
    return y;
  };
  t = clamp(t);
  let left = minutes;
  for (let guard = 0; guard < 60 && left > 0; guard++) {
    const open = at(t, OPEN.h, OPEN.m);
    const avail = (t - open) / 60000;
    if (left <= avail) return addMin(t, -left);
    left -= avail;
    t = clamp(at(addDays(t, -1), CLOSE.h, CLOSE.m));
  }
  return t;
}

/** `minutes` of working time after `from` (the forward twin of workAgo). */
export function workAdd(from, minutes) {
  let t = new Date(from);
  const clamp = x => {
    let y = new Date(x);
    for (let guard = 0; guard < 20; guard++) {
      const open = at(y, OPEN.h, OPEN.m), close = at(y, CLOSE.h, CLOSE.m);
      if (!isWorkingDay(y) || y >= close) { y = at(addDays(y, 1), OPEN.h, OPEN.m); continue; }
      if (y < open) y = open;
      return y;
    }
    return y;
  };
  t = clamp(t);
  let left = minutes;
  for (let guard = 0; guard < 60 && left > 0; guard++) {
    const close = at(t, CLOSE.h, CLOSE.m);
    const avail = (close - t) / 60000;
    if (left <= avail) return addMin(t, left);
    left -= avail;
    t = clamp(at(addDays(t, 1), OPEN.h, OPEN.m));
  }
  return t;
}

// ── The API, with one login per user (the login limiter is 10 tries / 15 min) ──
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Retries connection errors and 502/503 while the backend restarts (node --watch). */
export async function call(method, urlPath, token, body, { retries = 12 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(API + urlPath, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      if ((r.status === 502 || r.status === 503) && attempt < retries && !r.headers.get('content-type')?.includes('json')) {
        await sleep(1500); continue;
      }
      let json = null; try { json = await r.json(); } catch { /* not JSON */ }
      return { status: r.status, json };
    } catch (err) {
      if (attempt >= retries) throw new Error(`${method} ${urlPath}: ${err.cause?.code || err.message}`);
      await sleep(1500);
    }
  }
}

/** call() that throws on an unexpected status, naming the step. */
export async function must(label, method, urlPath, token, body, okStatuses = [200, 201]) {
  const r = await call(method, urlPath, token, body);
  if (!okStatuses.includes(r.status)) {
    const msg = r.json?.message || r.json?.code || JSON.stringify(r.json || {}).slice(0, 200);
    throw new Error(`${label}: HTTP ${r.status} ${r.json?.code ? `[${r.json.code}] ` : ''}${msg}`);
  }
  return r.json;
}

export async function waitForApi(maxMs = 60000) {
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    try { const r = await fetch(API.replace(/\/api$/, '') + '/health'); if (r.ok) return true; } catch { /* restarting */ }
    await sleep(1000);
  }
  return false;
}

// ── Small things ──
export const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
export const VAT = 5;
/** A 1×1 PNG, as the signature pad sends it. */
export const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** Multi-row INSERT in chunks (rows whose ids are not needed). Every row has the first row's columns. */
export async function insertMany(q, table, rows, chunk = 200) {
  if (!rows.length) return 0;
  const cols = Object.keys(rows[0]);
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    await q(`INSERT INTO \`${table}\` (${cols.map(c => `\`${c}\``).join(', ')}) VALUES ?`, [part.map(row => cols.map(c => row[c] === undefined ? null : row[c]))]);
  }
  return rows.length;
}

/** One row; returns its id. */
export async function insertOne(q, table, row) {
  const cols = Object.keys(row);
  const r = await q(`INSERT INTO \`${table}\` (${cols.map(c => `\`${c}\``).join(', ')}) VALUES (?)`, [cols.map(c => row[c] === undefined ? null : row[c])]);
  return r.insertId;
}
