/**
 * Orbits (old system), read live: /api/orbits (13 Dec 2026).
 * Staff with a login (technicians and customers are kept out by
 * lib/access.js roleMayUseRoute). Part cost prices: managers only.
 *
 *   GET /status                      set up? reachable?
 *   GET /lookups                     branches, statuses, job types, makes/models, technicians
 *   GET /jobs?branch=&status=&q=&from=&to=&page=
 *                                     job cards, newest first; q = job no, invoice no,
 *                                     plate number, chassis (end) or customer name
 *   GET /jobs/:no                    one job card: work items, technician time, parts,
 *                                     other lines, estimate and invoice
 *   GET /vehicles?q=                 vehicle master by plate number or chassis
 *   GET /history?chassis=&plate=     a car's job cards (by chassis first, else plate)
 *   GET /labour/models               makes/models that have labour codes
 *   GET /labour?make=&model=&q=&page=
 *   GET /parts?q=                    item master by code, part number or name
 *
 * Nothing is written to Orbits or copied into this database.
 */
import express from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { isManager } from '../lib/access.js';
import { orbitsRead, orbitsConfigured, orbitsLastError, ORBITS_COMPANY as C, lower, cached } from '../lib/orbits.js';

const router = express.Router();
router.use(authMiddleware);
// Read only, whatever the method.
router.use((req, res, next) => (req.method === 'GET' ? next() : res.status(405).json({ success: false, message: 'Orbits is read only' })));

const pad = n => String(n).padStart(2, '0');
/** Oracle DATE (no zone, read as server-local) → "YYYY-MM-DD" or "YYYY-MM-DD HH:mm". */
function dt(d) {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return d ?? null;
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return d.getHours() || d.getMinutes() ? `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}` : day;
}
const tidy = row => {
  const o = lower(row);
  for (const k of Object.keys(o)) {
    if (o[k] instanceof Date) o[k] = dt(o[k]);
    else if (typeof o[k] === 'string') o[k] = o[k].trim() || null;
  }
  return o;
};
const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const ymd = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);

function fail(res, where, err) {
  if (err?.code === 'ORBITS_OFF') return res.status(503).json({ success: false, code: 'ORBITS_OFF', message: 'Orbits is not set up on this server.' });
  console.error(`[orbits] ${where}:`, err?.message || err);
  const timeout = /NJS-040|NJS-123|DPI-1067|ORA-03156|timeout/i.test(err?.message || '');
  return res.status(502).json({ success: false, code: timeout ? 'ORBITS_SLOW' : 'ORBITS_ERROR',
    message: timeout ? 'Orbits took too long to answer. Try again or narrow the search.' : 'Could not read from Orbits.' });
}

/** Lookups (1 hour in memory). */
function lookups() {
  return cached(`lookups:${C}`, 60 * 60 * 1000, () => orbitsRead(async q => {
    const codes = await q(`SELECT hardcode, softcode, codedesc FROM wscodmas WHERE compcode = :c AND hardcode IN ('LOC','ST','ITY','CH','DEP','DIV','EMR','PRG','WGP')`, { c: C });
    const makes = await q(`SELECT hardcode, softcode, codedesc, levlcode FROM wsmakmas WHERE compcode = :c`, { c: C }, { maxRows: 5000 });
    // Names and roles only: WSEMPMAS also holds passwords (WORDPASS), never read.
    const techs = await q(`SELECT techcode, techname, workdesg FROM wsempmas WHERE compcode = :c`, { c: C }, { maxRows: 5000 });
    const by = h => Object.fromEntries(codes.filter(r => r.HARDCODE === h).map(r => [r.SOFTCODE, r.CODEDESC]));
    const makeNames = {}; const modelNames = {};
    for (const m of makes) {
      if (m.LEVLCODE === 1) makeNames[m.SOFTCODE] = m.CODEDESC;
      else modelNames[`${m.HARDCODE}/${m.SOFTCODE}`] = m.CODEDESC;
    }
    return {
      branches: by('LOC'), statuses: by('ST'), sub_statuses: by('PRG'), job_types: by('ITY'), job_kinds: by('CH'),
      departments: by('DEP'), divisions: by('DIV'), emirates: by('EMR'), work_groups: by('WGP'),
      makes: makeNames, models: modelNames,
      people: Object.fromEntries(techs.map(t => [t.TECHCODE, { name: t.TECHNAME, role: t.WORKDESG }])),
    };
  }));
}

/** Names on a job/vehicle row. */
function named(r, L) {
  const plate = [r.regnlocn ? (L.emirates[r.regnlocn] || r.regnlocn) : null, r.regnsnum && r.regnsnum !== '-' ? r.regnsnum : null, r.regnnumb || r.regnumbr]
    .filter(Boolean).join(' ');
  const make = r.vehlmake; const model = r.vehmodel || r.vehbrand;
  return {
    ...r,
    plate: plate || null,
    chasisno: r.chasisno ? r.chasisno.replace(/^[\s-]+/, '') : null,
    make_name: L.makes[make] || make || null,
    model_name: L.models[`${make}/${model}`] || model || null,
    branch_name: r.locncode ? L.branches[r.locncode] || r.locncode : undefined,
    status_name: r.jobstats ? L.statuses[r.jobstats] || r.jobstats : undefined,
    type_name: r.jobntype ? L.job_types[r.jobntype] || r.jobntype : undefined,
    kind_name: r.jobstype ? L.job_kinds[r.jobstype] || r.jobstype : undefined,
    supervisor_name: r.supervsr ? L.people[r.supervsr]?.name || r.supervsr : undefined,
  };
}

const JOB_COLS = `docnumbr, doctdate, locncode, jobstats, substats, regnnumb, regnsnum, regnlocn, chasisno, vehlmake, vehmodel,
  okilomtr, partycde, partynam, jobntype, jobstype, invnumbr, idocdate, supervsr, jobcdate, jobfinis, delvdate`;

router.get('/status', async (req, res) => {
  if (!orbitsConfigured()) return res.json({ success: true, data: { configured: false } });
  const t0 = Date.now();
  try {
    const r = await orbitsRead(q => q(`SELECT MAX(doctdate) last_job FROM wsjobmas WHERE compcode = :c AND doctdate > SYSDATE - 30`, { c: C }));
    res.json({ success: true, data: { configured: true, reachable: true, company: C, last_job: dt(r[0]?.LAST_JOB), ms: Date.now() - t0 } });
  } catch (e) {
    res.json({ success: true, data: { configured: true, reachable: false, company: C, error: orbitsLastError()?.message?.split('\n')[0] || e.message } });
  }
});

router.get('/lookups', async (req, res) => {
  try {
    const L = await lookups();
    res.json({ success: true, data: { branches: L.branches, statuses: L.statuses, job_types: L.job_types, job_kinds: L.job_kinds, makes: L.makes } });
  } catch (e) { fail(res, 'GET /lookups', e); }
});

router.get('/jobs', async (req, res) => {
  try {
    const L = await lookups();
    const where = ["compcode = :c", "docttype = 'JW'"]; const b = { c: C };
    if (req.query.branch) { where.push('locncode = :branch'); b.branch = clean(req.query.branch).toUpperCase(); }
    if (req.query.status) { where.push('jobstats = :status'); b.status = clean(req.query.status).toUpperCase(); }
    if (req.query.open === '1') where.push('invnumbr IS NULL');
    const from = ymd(req.query.from); const to = ymd(req.query.to);
    if (from) { where.push("doctdate >= TO_DATE(:dfrom, 'YYYY-MM-DD')"); b.dfrom = from; }
    if (to) { where.push("doctdate < TO_DATE(:dto, 'YYYY-MM-DD') + 1"); b.dto = to; }
    const s = clean(req.query.q).toUpperCase().slice(0, 60);
    if (s) {
      if (/^\d{1,6}$/.test(s)) { where.push('regnnumb = :s'); b.s = s; }
      else if (/^(J|I)[A-Z]{1,3}\d+$/.test(s)) { where.push('(docnumbr = :s OR invnumbr = :s)'); b.s = s; }
      else if (/^[A-Z0-9]{6,17}$/.test(s) && /\d/.test(s)) { where.push('chasisno LIKE :sl'); b.sl = `%${s}`; }
      else { where.push('UPPER(partynam) LIKE :sl'); b.sl = `%${s}%`; }
    }
    const size = Math.min(parseInt(req.query.limit, 10) || 50, 100);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const out = await orbitsRead(async q => {
      const [{ N }] = await q(`SELECT COUNT(*) n FROM wsjobmas WHERE ${where.join(' AND ')}`, b);
      const rows = await q(`SELECT ${JOB_COLS} FROM wsjobmas WHERE ${where.join(' AND ')}
                             ORDER BY doctdate DESC, docnumbr DESC OFFSET :off ROWS FETCH NEXT :lim ROWS ONLY`,
        { ...b, off: (page - 1) * size, lim: size });
      return { total: N, rows };
    });
    res.json({ success: true, data: out.rows.map(r => named(tidy(r), L)), total: Number(out.total), page, limit: size });
  } catch (e) { fail(res, 'GET /jobs', e); }
});

const LINE_TYPES = { L: 'labour', M: 'part', C: 'consumable', S: 'sublet', R: 'returned', W: 'warranty', O: 'other' };

router.get('/jobs/:no', async (req, res) => {
  try {
    const L = await lookups();
    const no = clean(req.params.no).toUpperCase();
    if (!/^[A-Z0-9]{3,20}$/.test(no)) return res.status(400).json({ success: false, message: 'Not a job card number' });
    const out = await orbitsRead(async q => {
      const [head] = await q(`SELECT ${JOB_COLS}, docttype, subttype, jobodate, delvdate, oremarks, cremarks, gremarks, remarkss, ckilomtr,
                                     contprsn, brougtby, estnumbr, estmdate, vehltype, vehldesc, engineno, discount, discvalu,
                                     lastpmkm, lastpmdt, nextpmkm, nextpmdt, qccheker, qcchektm, opnusrid
                                FROM wsjobmas WHERE compcode = :c AND docnumbr = :no ORDER BY doctdate DESC FETCH FIRST 1 ROWS ONLY`, { c: C, no });
      if (!head) return null;
      const acts = await q(`SELECT serlnumb, itemcode, itemdesc, estmhurs, unitrate, statuscd, deptcode, remarkss, discpcnt
                              FROM wsjobact WHERE compcode = :c AND docnumbr = :no ORDER BY serlnumb`, { c: C, no });
      const lines = await q(`SELECT serlnumb, sbserial, actvtype, itemcode, itemdesc, unitcode, unitrate, itemrate, actquant, estquant,
                                    billhurs, discount, deptcode, actstats, prgstrdt, prgenddt, vtaxamnt
                               FROM wsjobdtl WHERE compcode = :c AND docnumbr = :no ORDER BY serlnumb, sbserial`, { c: C, no }, { maxRows: 2000 });
      const est = await q(`SELECT serlnumb, costcode, actvdesc, laboramt, matrlamt, otheramt, estamunt, actamunt, discount, actstats
                             FROM wsjobest WHERE compcode = :c AND docnumbr = :no ORDER BY serlnumb`, { c: C, no });
      const inv = head.INVNUMBR ? await q(`SELECT docnumbr, doctdate, statuscd, invctype, partynam, lponumbr, postflag, remarkss
                                             FROM wsinvmas WHERE compcode = :c AND docnumbr = :inv FETCH FIRST 1 ROWS ONLY`, { c: C, inv: head.INVNUMBR }) : [];
      return { head, acts, lines, est, inv };
    });
    if (!out) return res.status(404).json({ success: false, message: 'No such job card in Orbits' });
    const lines = out.lines.map(tidy).map(l => {
      const type = LINE_TYPES[l.actvtype] || 'other';
      // Technician time: billhurs is minutes, unitrate the hourly rate.
      const amount = type === 'labour'
        ? (l.billhurs != null && l.unitrate != null ? Math.round((l.billhurs / 60) * l.unitrate * 100) / 100 : null)
        : (l.unitrate != null ? Math.round((Number(l.actquant ?? l.estquant ?? 1)) * l.unitrate * 100) / 100 : null);
      return {
        ...l, type, amount,
        technician: type === 'labour' ? (L.people[l.itemcode]?.name || l.itemdesc) : undefined,
        department_name: l.deptcode ? L.departments[l.deptcode] || l.deptcode : null,
      };
    });
    const sum = t => Math.round(lines.filter(l => t.includes(l.type)).reduce((s, l) => s + (l.amount || 0), 0) * 100) / 100;
    res.json({ success: true, data: {
      job: named(tidy(out.head), L),
      work: out.acts.map(tidy).map(a => ({ ...a, department_name: a.deptcode ? L.departments[a.deptcode] || a.deptcode : null })),
      lines,
      totals: { labour: sum(['labour']), parts: sum(['part', 'warranty']), consumables: sum(['consumable']), sublet: sum(['sublet']), returned: sum(['returned']) },
      estimate: out.est.map(tidy),
      invoice: out.inv[0] ? tidy(out.inv[0]) : null,
    } });
  } catch (e) { fail(res, 'GET /jobs/:no', e); }
});

router.get('/vehicles', async (req, res) => {
  try {
    const L = await lookups();
    const s = clean(req.query.q).toUpperCase().replace(/\s/g, '').slice(0, 30);
    if (s.length < 3) return res.json({ success: true, data: [] });
    const digits = /^\d{1,6}$/.test(s);
    const rows = await orbitsRead(q => q(
      `SELECT v.vehnumbr, v.regnumbr, v.regnsnum, v.regnlocn, v.chasisno, v.vehlmake, v.vehbrand, v.descript, v.colorcde, v.vhstatus,
              v.lstsrvdt, v.lstsrvkm, v.nextpmkm, v.nextpmdt, v.partycde, p.prtyname partynam, v.regnexpy
         FROM wsvehmas v LEFT JOIN sycompty p ON p.compcode = v.compcode AND p.partycde = v.partycde
        WHERE v.compcode = :c AND ${digits ? 'v.regnumbr = :s' : 'TRIM(LEADING \'-\' FROM TRIM(v.chasisno)) LIKE :s'}
        FETCH FIRST 30 ROWS ONLY`, { c: C, s: digits ? s : `%${s}%` }));
    res.json({ success: true, data: rows.map(tidy).map(r => named(r, L)) });
  } catch (e) { fail(res, 'GET /vehicles', e); }
});

router.get('/history', async (req, res) => {
  try {
    const L = await lookups();
    const chassis = clean(req.query.chassis).toUpperCase().replace(/[\s-]/g, '').slice(0, 30);
    const plate = clean(req.query.plate).replace(/\D/g, '').slice(-6);
    if (chassis.length < 6 && !plate) return res.json({ success: true, data: [], matched_by: null });
    const out = await orbitsRead(async q => {
      if (chassis.length >= 6) {
        const rows = await q(`SELECT ${JOB_COLS} FROM wsjobmas WHERE compcode = :c AND docttype = 'JW' AND chasisno LIKE :ch
                               ORDER BY doctdate DESC FETCH FIRST 100 ROWS ONLY`, { c: C, ch: `%${chassis}` });
        if (rows.length) return { rows, by: 'chassis' };
      }
      if (!plate) return { rows: [], by: null };
      const rows = await q(`SELECT ${JOB_COLS} FROM wsjobmas WHERE compcode = :c AND docttype = 'JW' AND regnnumb = :p
                             ORDER BY doctdate DESC FETCH FIRST 100 ROWS ONLY`, { c: C, p: plate });
      return { rows, by: rows.length ? 'plate' : null };
    });
    res.json({ success: true, data: out.rows.map(tidy).map(r => named(r, L)), matched_by: out.by });
  } catch (e) { fail(res, 'GET /history', e); }
});

router.get('/labour/models', async (req, res) => {
  try {
    const L = await lookups();
    const rows = await cached(`labour-models:${C}`, 60 * 60 * 1000, () => orbitsRead(q => q(
      `SELECT makecode, brndcode, COUNT(*) n FROM wsactmas WHERE compcode = :c GROUP BY makecode, brndcode ORDER BY makecode, brndcode`, { c: C }, { maxRows: 5000 })));
    res.json({ success: true, data: rows.map(r => ({ make: r.MAKECODE, model: r.BRNDCODE, codes: r.N,
      make_name: L.makes[r.MAKECODE] || r.MAKECODE, model_name: L.models[`${r.MAKECODE}/${r.BRNDCODE}`] || r.BRNDCODE })) });
  } catch (e) { fail(res, 'GET /labour/models', e); }
});

router.get('/labour', async (req, res) => {
  try {
    const L = await lookups();
    const where = ['compcode = :c']; const b = { c: C };
    if (req.query.make) { where.push('makecode = :mk'); b.mk = clean(req.query.make).toUpperCase(); }
    if (req.query.model) { where.push('brndcode = :md'); b.md = clean(req.query.model).toUpperCase(); }
    const s = clean(req.query.q).toUpperCase().slice(0, 60);
    if (s) { where.push('(UPPER(actvdesc) LIKE :s OR actvcode LIKE :s)'); b.s = `%${s}%`; }
    const size = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const out = await orbitsRead(async q => {
      const [{ N }] = await q(`SELECT COUNT(*) n FROM wsactmas WHERE ${where.join(' AND ')}`, b);
      const rows = await q(`SELECT makecode, brndcode, divncode, systcode, repgroup, actvtype, actvcode, actvdesc, arabdesc, stndmins, stdrates, statuscd, deptcode
                              FROM wsactmas WHERE ${where.join(' AND ')} ORDER BY makecode, brndcode, actvcode
                              OFFSET :off ROWS FETCH NEXT :lim ROWS ONLY`, { ...b, off: (page - 1) * size, lim: size });
      return { total: N, rows };
    });
    res.json({ success: true, total: Number(out.total), page, data: out.rows.map(tidy).map(r => ({
      ...r, make_name: L.makes[r.makecode] || r.makecode, model_name: L.models[`${r.makecode}/${r.brndcode}`] || r.brndcode,
      department_name: r.deptcode ? L.departments[r.deptcode] || r.deptcode : null,
      division_name: r.divncode ? L.divisions[r.divncode] || r.divncode : null,
      group_name: r.repgroup ? L.work_groups[r.repgroup] || r.repgroup : null,
    })) });
  } catch (e) { fail(res, 'GET /labour', e); }
});

router.get('/parts', async (req, res) => {
  try {
    const L = await lookups();
    const s = clean(req.query.q).toUpperCase().slice(0, 60);
    if (s.length < 2) return res.json({ success: true, data: [] });
    const words = s.split(' ').filter(Boolean).slice(0, 5);
    const b = { c: C, s: `%${s}%`, sc: `%${s.replace(/[\s-]/g, '')}%` };
    const descWhere = words.map((w, i) => { b[`w${i}`] = `%${w}%`; return `UPPER(itemdes1 || ' ' || itemdes2) LIKE :w${i}`; }).join(' AND ');
    const manager = isManager(req.user);
    const rows = await orbitsRead(q => q(
      `SELECT itemcode, itemdes1, itemdes2, inmfgref, itemtype, itemclas, statuscd, huomcode, makecode, brndcode, warranty, modlfrom, modlupto
              ${manager ? ', costrate, avrgrate, lpurrate, salerate, stndrate' : ''}
         FROM nmitemas
        WHERE compcode = :c AND (itemcode LIKE :s OR REPLACE(REPLACE(UPPER(inmfgref), '-', ''), ' ', '') LIKE :sc OR (${descWhere}))
        ORDER BY CASE WHEN itemcode = :exact OR UPPER(inmfgref) = :exact THEN 0 ELSE 1 END, itemdes1
        FETCH FIRST 60 ROWS ONLY`, { ...b, exact: s }));
    res.json({ success: true, costs_shown: manager, data: rows.map(tidy).map(r => ({
      ...r, make_name: r.makecode ? L.makes[r.makecode] || r.makecode : null,
      model_name: r.makecode && r.brndcode ? L.models[`${r.makecode}/${r.brndcode}`] || r.brndcode : null,
    })) });
  } catch (e) { fail(res, 'GET /parts', e); }
});

export default router;
