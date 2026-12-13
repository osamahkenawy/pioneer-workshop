/**
 * Orbits, the group's old Oracle system (13 Dec 2026): read live, never copied.
 *
 * The owner asked to see the old workshop data in the app without loading it
 * into this database. Every call here is a SELECT inside a read-only
 * transaction that is rolled back; nothing in this file writes to Orbits.
 *
 * The connection needs Oracle's Native Network Encryption, which only the
 * thick driver (Oracle Instant Client) supports: ORBITS_CLIENT_DIR.
 * Settings (.env, never in git): ORBITS_ENABLED, ORBITS_HOST, ORBITS_PORT,
 * ORBITS_SERVICE, ORBITS_USER, ORBITS_PASSWORD, ORBITS_COMPANY (501 = the
 * workshop since 2022; PIO/500 hold 2020–2021), ORBITS_CLIENT_DIR.
 *
 * Never select WSEMPMAS.WORDPASS (technician passwords in Orbits).
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const env = process.env;

export const ORBITS_COMPANY = env.ORBITS_COMPANY || '501';
export const orbitsConfigured = () =>
  env.ORBITS_ENABLED === 'true' && !!(env.ORBITS_HOST && env.ORBITS_SERVICE && env.ORBITS_USER && env.ORBITS_PASSWORD);

let oracledb = null;
let pool = null;
let poolPromise = null;
let lastError = null;

function driver() {
  if (oracledb) return oracledb;
  const d = require('oracledb');
  try {
    d.initOracleClient(env.ORBITS_CLIENT_DIR ? { libDir: env.ORBITS_CLIENT_DIR } : undefined);
  } catch (e) {
    // Already initialised in this process is fine; anything else is a setup problem.
    if (!/NJS-077|already been initialized/i.test(e.message)) throw e;
  }
  d.outFormat = d.OUT_FORMAT_OBJECT;
  d.fetchAsString = [d.CLOB];
  oracledb = d;
  return d;
}

async function getPool() {
  if (pool) return pool;
  if (!poolPromise) {
    poolPromise = (async () => {
      const d = driver();
      const p = await d.createPool({
        user: env.ORBITS_USER,
        password: env.ORBITS_PASSWORD,
        connectString: `${env.ORBITS_HOST}:${env.ORBITS_PORT || 1521}/${env.ORBITS_SERVICE}`,
        poolMin: 0, poolMax: 4, poolIncrement: 1, poolTimeout: 120, queueTimeout: 15000,
      });
      pool = p;
      return p;
    })().catch(e => { poolPromise = null; throw e; });
  }
  return poolPromise;
}

/**
 * Run read-only SELECTs on one connection: fn(q) where q(sql, binds) → rows.
 * The transaction is READ ONLY and always rolled back.
 */
export async function orbitsRead(fn) {
  if (!orbitsConfigured()) {
    const e = new Error('Orbits is not set up on this server'); e.code = 'ORBITS_OFF'; throw e;
  }
  const p = await getPool();
  const conn = await p.getConnection();
  try {
    conn.callTimeout = 25000;
    await conn.execute('SET TRANSACTION READ ONLY');
    const q = async (sql, binds = {}, opts = {}) => {
      if (!/^\s*(select|with)\b/i.test(sql)) throw new Error('Orbits: only SELECT is allowed');
      const r = await conn.execute(sql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT, maxRows: opts.maxRows || 1000 });
      return r.rows || [];
    };
    const out = await fn(q);
    lastError = null;
    return out;
  } catch (e) {
    lastError = { message: e.message, at: new Date().toISOString() };
    throw e;
  } finally {
    try { await conn.rollback(); } catch { /* ignore */ }
    try { await conn.close(); } catch { /* ignore */ }
  }
}

export const orbitsLastError = () => lastError;

/** Oracle row (UPPERCASE keys) → camel-less lowercase keys, dates as YYYY-MM-DD / ISO. */
export function lower(row) {
  const o = {};
  for (const [k, v] of Object.entries(row)) o[k.toLowerCase()] = v;
  return o;
}

/** A few lookups change rarely: cache them in memory. */
const cache = new Map();
export async function cached(key, ms, loader) {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = await loader();
  cache.set(key, { value, until: Date.now() + ms });
  return value;
}
