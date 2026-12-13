/**
 * Orbits (old system), read live (13 Dec 2026). The owner asked to see the
 * old workshop data without copying it into this database: every screen
 * here asks /api/orbits, which reads Orbits in a read-only transaction.
 *
 *   Job cards — branch, status, dates, not invoiced; search by job or
 *               invoice no, plate number, chassis or customer
 *   Vehicles  — by plate number or chassis, with the car's job history
 *   Labour    — Orbits labour codes by make and model
 *   Parts     — Orbits item master (cost prices for managers)
 * URL: /orbits?tab=jobs&q=… · /orbits?job=JCL16445
 */
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Search, NavArrowLeft, NavArrowRight, Car, Page, Tools, Cube, Database } from 'iconoir-react';
import api from '../lib/api';
import OrbitsJob, { statusTone } from '../components/OrbitsJob';
import './Orbits.css';

const TABS = ['jobs', 'vehicles', 'labour', 'parts'];
const daysAgo = n => { const d = new Date(Date.now() - n * 864e5); return d.toISOString().slice(0, 10); };
function useDebounced(v, ms = 350) {
  const [d, setD] = useState(v);
  useEffect(() => { const h = setTimeout(() => setD(v), ms); return () => clearTimeout(h); }, [v, ms]);
  return d;
}

export default function Orbits() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const tab = TABS.includes(params.get('tab')) ? params.get('tab') : 'jobs';
  const openJob = params.get('job');
  const setP = patch => { const n = new URLSearchParams(params); Object.entries(patch).forEach(([k, v]) => (v ? n.set(k, v) : n.delete(k))); setParams(n, { replace: true }); };
  const [status, setStatus] = useState(null);
  const [lk, setLk] = useState(null);
  useEffect(() => {
    api.get('/orbits/status').then(r => r?.success && setStatus(r.data));
    api.get('/orbits/lookups').then(r => r?.success && setLk(r.data));
  }, []);
  const icons = { jobs: Page, vehicles: Car, labour: Tools, parts: Cube };
  const names = { jobs: t('orbits.tab_jobs', 'Job cards'), vehicles: t('orbits.tab_vehicles', 'Vehicles'), labour: t('orbits.tab_labour', 'Labour codes'), parts: t('orbits.tab_parts', 'Parts') };

  return (
    <div className="orb-wrap">
      <header className="orb-hero">
        <div className="orb-heroTop">
          <div>
            <h1><Database width={22} height={22} /> {t('orbits.title', 'Orbits (old system)')}</h1>
            <p>{t('orbits.sub', 'Read live from Orbits and shown here. Nothing is copied into this system and nothing can be changed in Orbits from here.')}</p>
          </div>
          {status && (
            <span className={`orb-conn ${status.reachable ? 'ok' : 'bad'}`}>
              {!status.configured ? t('orbits.not_set_up', 'Not set up')
                : status.reachable ? t('orbits.connected', 'Connected · last job {{d}}', { d: status.last_job || '—' })
                  : t('orbits.unreachable', 'Orbits not reachable')}
            </span>
          )}
        </div>
        <div className="orb-tabs" role="tablist">
          {TABS.map(k => { const I = icons[k]; return (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setParams(new URLSearchParams({ tab: k }), { replace: true })}>
              <I width={15} height={15} /> {names[k]}
            </button>); })}
        </div>
      </header>
      {status && status.configured === false && <p className="orb-err">{t('orbits.off_help', 'Orbits is not set up on this server yet.')}</p>}
      {tab === 'jobs' && <Jobs t={t} lk={lk} params={params} setP={setP} />}
      {tab === 'vehicles' && <Vehicles t={t} setP={setP} />}
      {tab === 'labour' && <Labour t={t} />}
      {tab === 'parts' && <Parts t={t} />}
      {openJob && <OrbitsJob no={openJob} onClose={() => setP({ job: null })} />}
    </div>
  );
}

export function JobRows({ t, rows, onOpen, compact = false }) {
  return (
    <div className="orb-tableWrap">
      <table className="orb-table orb-list">
        <thead><tr>
          <th>{t('orbits.job_no', 'Job card')}</th><th>{t('orbits.date', 'Date')}</th>{!compact && <th>{t('orbits.branch', 'Branch')}</th>}
          <th>{t('orbits.status', 'Status')}</th><th>{t('orbits.vehicle', 'Vehicle')}</th>{!compact && <th>{t('orbits.customer', 'Customer')}</th>}
          <th>{t('orbits.type', 'Type')}</th><th className="num">Km</th><th>{t('orbits.invoice', 'Invoice')}</th>
        </tr></thead>
        <tbody>{rows.map(r => (
          <tr key={r.docnumbr} onClick={() => onOpen(r.docnumbr)} tabIndex={0} onKeyDown={e => e.key === 'Enter' && onOpen(r.docnumbr)}>
            <td className="mono strong">{r.docnumbr}</td><td className="nowrap">{r.doctdate}</td>{!compact && <td>{r.branch_name}</td>}
            <td><span className={`orb-pill ${statusTone(r.jobstats)}`}>{r.status_name}</span></td>
            <td>{[r.make_name, r.model_name].filter(Boolean).join(' ')}<small>{r.plate}</small></td>
            {!compact && <td className="clip">{r.partynam}</td>}
            <td>{r.kind_name || r.type_name}</td>
            <td className="num">{r.okilomtr != null ? Number(r.okilomtr).toLocaleString() : ''}</td>
            <td className="mono">{r.invnumbr || <span className="orb-muted">—</span>}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Pager({ page, total, size, setPage }) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages <= 1) return null;
  return (
    <div className="orb-pager">
      <button disabled={page <= 1} onClick={() => setPage(page - 1)}><NavArrowLeft width={16} height={16} /></button>
      <span>{page} / {pages.toLocaleString()}</span>
      <button disabled={page >= pages} onClick={() => setPage(page + 1)}><NavArrowRight width={16} height={16} /></button>
    </div>
  );
}

function Jobs({ t, lk, params, setP }) {
  const [f, setF] = useState({ branch: '', status: '', open: false, from: daysAgo(30), to: '', q: params.get('q') || '' });
  const dq = useDebounced(f.q);
  const [page, setPage] = useState(1);
  const [res, setRes] = useState({ rows: [], total: 0, loading: true, err: '' });
  useEffect(() => { setPage(1); }, [f.branch, f.status, f.open, f.from, f.to, dq]);
  const load = useCallback(async () => {
    setRes(r => ({ ...r, loading: true, err: '' }));
    const p = new URLSearchParams({ page: String(page), limit: '50' });
    if (f.branch) p.set('branch', f.branch); if (f.status) p.set('status', f.status); if (f.open) p.set('open', '1');
    // A search looks at every date; the date range applies to browsing.
    if (!dq.trim()) { if (f.from) p.set('from', f.from); if (f.to) p.set('to', f.to); }
    if (dq.trim()) p.set('q', dq.trim());
    const r = await api.get(`/orbits/jobs?${p}`);
    setRes(r?.success ? { rows: r.data, total: r.total, loading: false, err: '' } : { rows: [], total: 0, loading: false, err: r?.message || t('orbits.err_load', 'Could not read from Orbits.') });
  }, [f.branch, f.status, f.open, f.from, f.to, dq, page, t]);
  useEffect(() => { load(); }, [load]);

  return (
    <section className="orb-card">
      <div className="orb-tools">
        <label className="orb-search"><Search width={15} height={15} />
          <input value={f.q} onChange={e => setF({ ...f, q: e.target.value })} placeholder={t('orbits.jobs_search', 'Job no, invoice no, plate number, chassis or customer')} />
        </label>
        <select value={f.branch} onChange={e => setF({ ...f, branch: e.target.value })}>
          <option value="">{t('orbits.all_branches', 'All branches')}</option>
          {Object.entries(lk?.branches || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select value={f.status} onChange={e => setF({ ...f, status: e.target.value })}>
          <option value="">{t('orbits.all_statuses', 'All statuses')}</option>
          {Object.entries(lk?.statuses || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <label className={`orb-chk${f.open ? ' on' : ''}`}><input type="checkbox" checked={f.open} onChange={e => setF({ ...f, open: e.target.checked })} /> {t('orbits.not_invoiced', 'Not invoiced')}</label>
        <label className="orb-date" title={f.q.trim() ? t('orbits.search_all_dates', 'A search looks at every date') : ''}>
          <input type="date" value={f.from} disabled={!!f.q.trim()} onChange={e => setF({ ...f, from: e.target.value })} />
          <span>–</span>
          <input type="date" value={f.to} disabled={!!f.q.trim()} onChange={e => setF({ ...f, to: e.target.value })} />
        </label>
        <span className="orb-count">{res.loading ? t('orbits.loading', 'Reading from Orbits…') : t('orbits.n_jobs', '{{n}} job cards', { n: Number(res.total).toLocaleString() })}</span>
      </div>
      {res.err && <p className="orb-err">{res.err}</p>}
      <JobRows t={t} rows={res.rows} onOpen={no => setP({ job: no })} />
      {!res.loading && !res.rows.length && !res.err && <p className="orb-empty">{t('orbits.none_found', 'Nothing found in Orbits.')}</p>}
      <Pager page={page} total={res.total} size={50} setPage={setPage} />
    </section>
  );
}

function Vehicles({ t, setP }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState(null);
  const [hist, setHist] = useState(null);
  useEffect(() => {
    setSel(null); setHist(null);
    if (dq.trim().replace(/\s/g, '').length < 3) { setRows([]); return; }
    let live = true; setBusy(true);
    api.get(`/orbits/vehicles?q=${encodeURIComponent(dq.trim())}`).then(r => { if (live) { setRows(r?.success ? r.data : []); setBusy(false); } });
    return () => { live = false; };
  }, [dq]);
  const pick = async v => {
    setSel(v); setHist(null);
    const r = await api.get(`/orbits/history?chassis=${encodeURIComponent(v.chasisno || '')}&plate=${encodeURIComponent(v.regnumbr || '')}`);
    setHist(r?.success ? r : { data: [] });
  };
  return (
    <section className="orb-card">
      <div className="orb-tools">
        <label className="orb-search wide"><Search width={15} height={15} />
          <input value={q} onChange={e => setQ(e.target.value)} autoFocus placeholder={t('orbits.veh_search', 'Plate number (digits) or chassis number')} />
        </label>
        <span className="orb-count">{busy ? t('orbits.loading', 'Reading from Orbits…') : rows.length ? t('orbits.n_vehicles', '{{n}} vehicles', { n: rows.length }) : ''}</span>
      </div>
      {rows.length > 0 && (
        <div className="orb-vehs">
          {rows.map(v => (
            <button key={v.vehnumbr} className={`orb-veh${sel?.vehnumbr === v.vehnumbr ? ' on' : ''}`} onClick={() => pick(v)}>
              <b>{v.plate || '—'}</b>
              <span>{[v.make_name, v.model_name].filter(Boolean).join(' ')}</span>
              <small className="mono">{v.chasisno}</small>
              <small>{v.partynam}</small>
              {v.lstsrvdt && <small>{t('orbits.last_service', 'Last service')}: {v.lstsrvdt}{v.lstsrvkm ? ` · ${Number(v.lstsrvkm).toLocaleString()} km` : ''}</small>}
            </button>
          ))}
        </div>
      )}
      {sel && (
        <>
          <h3 className="orb-h3">{t('orbits.history_of', 'Job history of {{p}}', { p: sel.plate || sel.chasisno })}{hist?.matched_by === 'plate' && <small> · {t('orbits.matched_plate', 'matched by plate number only')}</small>}</h3>
          {!hist ? <p className="orb-muted">{t('orbits.loading', 'Reading from Orbits…')}</p>
            : hist.data.length ? <JobRows t={t} rows={hist.data} onOpen={no => setP({ job: no })} />
              : <p className="orb-empty">{t('orbits.no_history', 'No job cards for this car in Orbits.')}</p>}
        </>
      )}
      {!busy && dq.trim().length >= 3 && !rows.length && <p className="orb-empty">{t('orbits.none_found', 'Nothing found in Orbits.')}</p>}
    </section>
  );
}

function Labour({ t }) {
  const [models, setModels] = useState([]);
  const [mm, setMm] = useState('');
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [page, setPage] = useState(1);
  const [res, setRes] = useState({ rows: [], total: 0, loading: true });
  useEffect(() => { api.get('/orbits/labour/models').then(r => r?.success && setModels(r.data.filter(m => m.make !== '000'))); }, []);
  useEffect(() => { setPage(1); }, [mm, dq]);
  useEffect(() => {
    let live = true; setRes(r => ({ ...r, loading: true }));
    const p = new URLSearchParams({ page: String(page), limit: '50' });
    if (mm) { const [mk, md] = mm.split('/'); p.set('make', mk); p.set('model', md); }
    if (dq.trim()) p.set('q', dq.trim());
    api.get(`/orbits/labour?${p}`).then(r => live && setRes({ rows: r?.success ? r.data : [], total: r?.total || 0, loading: false }));
    return () => { live = false; };
  }, [mm, dq, page]);
  const byMake = models.reduce((acc, m) => { (acc[m.make_name] = acc[m.make_name] || []).push(m); return acc; }, {});
  return (
    <section className="orb-card">
      <div className="orb-tools">
        <select value={mm} onChange={e => setMm(e.target.value)} className="orb-wideSel">
          <option value="">{t('orbits.all_models', 'All makes and models')}</option>
          {Object.entries(byMake).sort(([a], [b]) => a.localeCompare(b)).map(([mk, list]) => (
            <optgroup key={mk} label={mk}>{list.map(m => <option key={`${m.make}/${m.model}`} value={`${m.make}/${m.model}`}>{m.model_name} ({m.codes})</option>)}</optgroup>
          ))}
        </select>
        <label className="orb-search"><Search width={15} height={15} />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder={t('orbits.labour_search', 'Job or code, e.g. brake pad')} />
        </label>
        <span className="orb-count">{res.loading ? t('orbits.loading', 'Reading from Orbits…') : t('orbits.n_codes', '{{n}} codes', { n: Number(res.total).toLocaleString() })}</span>
      </div>
      <div className="orb-tableWrap">
        <table className="orb-table">
          <thead><tr><th>{t('orbits.code', 'Code')}</th><th>{t('orbits.job', 'Job')}</th><th>{t('orbits.vehicle', 'Vehicle')}</th><th>{t('orbits.group', 'Group')}</th><th className="num">{t('orbits.minutes', 'Minutes')}</th><th className="num">{t('orbits.rate', 'Rate /h')}</th></tr></thead>
          <tbody>{res.rows.map((r, i) => (
            <tr key={`${r.makecode}-${r.brndcode}-${r.actvcode}-${i}`}>
              <td className="mono">{r.actvcode}</td><td>{r.actvdesc}{r.arabdesc && <small dir="rtl">{r.arabdesc}</small>}</td>
              <td>{r.make_name} {r.model_name}</td><td>{r.group_name || r.department_name}</td>
              <td className="num">{r.stndmins ?? '—'}</td><td className="num">{r.stdrates ?? '—'}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <Pager page={page} total={res.total} size={50} setPage={setPage} />
    </section>
  );
}

function Parts({ t }) {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const [res, setRes] = useState({ rows: [], costs: false, loading: false });
  useEffect(() => {
    if (dq.trim().length < 2) { setRes({ rows: [], costs: false, loading: false }); return; }
    let live = true; setRes(r => ({ ...r, loading: true }));
    api.get(`/orbits/parts?q=${encodeURIComponent(dq.trim())}`).then(r => live && setRes({ rows: r?.success ? r.data : [], costs: !!r?.costs_shown, loading: false }));
    return () => { live = false; };
  }, [dq]);
  const m = n => (n == null || n === 0 ? '—' : Number(n).toFixed(2));
  return (
    <section className="orb-card">
      <div className="orb-tools">
        <label className="orb-search wide"><Search width={15} height={15} />
          <input value={q} onChange={e => setQ(e.target.value)} autoFocus placeholder={t('orbits.parts_search', 'Item code, part number or name')} />
        </label>
        <span className="orb-count">{res.loading ? t('orbits.loading', 'Reading from Orbits…') : dq.trim().length >= 2 ? t('orbits.n_shown', '{{n}} shown', { n: res.rows.length }) : ''}</span>
      </div>
      <div className="orb-tableWrap">
        <table className="orb-table">
          <thead><tr><th>{t('orbits.item_code', 'Item code')}</th><th>{t('orbits.description', 'Description')}</th><th>{t('orbits.part_no', 'Part number')}</th><th>{t('orbits.vehicle', 'Vehicle')}</th><th>{t('orbits.unit', 'Unit')}</th>
            {res.costs && <><th className="num">{t('orbits.avg_cost', 'Avg cost')}</th><th className="num">{t('orbits.last_purchase', 'Last purchase')}</th></>}</tr></thead>
          <tbody>{res.rows.map(r => (
            <tr key={r.itemcode}>
              <td className="mono">{r.itemcode}</td><td>{r.itemdes1}{r.itemdes2 && r.itemdes2 !== r.itemdes1 && <small>{r.itemdes2}</small>}</td>
              <td className="mono">{r.inmfgref || '—'}</td><td>{[r.make_name, r.model_name].filter(x => x && x !== 'Not Applicable').join(' ') || '—'}</td><td>{r.huomcode}</td>
              {res.costs && <><td className="num">{m(r.avrgrate)}</td><td className="num">{m(r.lpurrate)}</td></>}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {!res.loading && dq.trim().length >= 2 && !res.rows.length && <p className="orb-empty">{t('orbits.none_found', 'Nothing found in Orbits.')}</p>}
      {res.costs && <p className="orb-foot">{t('orbits.cost_note', 'Cost prices are shown to managers only.')}</p>}
    </section>
  );
}
