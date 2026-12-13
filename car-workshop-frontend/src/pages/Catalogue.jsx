/**
 * Labour & parts (13 Dec 2026): the client's labour codes (LABOR CODE.xlsx)
 * and item master, loaded by scripts/import-real-data/.
 *
 *   Labour codes  — by model, searchable; "To review" shows the rows marked
 *                   TO BE EDITED or with no time or price. Managers edit the
 *                   name, minutes, price and switch a code off.
 *   Parts catalogue — search by part number or name (read only).
 *
 * Estimates use both: a labour line suggests the car's model's codes, a part
 * line suggests catalogue parts (components/CatalogueInput.jsx).
 * URLs: /catalogue?tab=labour&model=Camry&q=oil · /catalogue?tab=parts&q=04465
 */
import { useCallback, useContext, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Tools, Cube, Search, EditPencil, Check, Xmark, WarningTriangle, NavArrowLeft, NavArrowRight } from 'iconoir-react';
import api from '../lib/api';
import { AuthContext } from '../context/AuthContext';
import { isManager } from '../lib/modules';
import Toast, { useToast } from '../components/Toast';
import './Catalogue.css';

const PAGE = 50;
const aed = n => (n == null ? '—' : `AED ${Number(n).toFixed(2)}`);
const mins = m => (m == null ? '—' : m >= 60 ? `${m} min (${Math.round((m / 60) * 100) / 100} h)` : `${m} min`);

export default function Catalogue() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'parts' ? 'parts' : 'labour';
  const setTab = v => { const n = new URLSearchParams(); n.set('tab', v); setParams(n, { replace: true }); };
  return (
    <div className="cat-wrap">
      <header className="cat-hero">
        <h1>{t('catalogue.title', 'Labour & parts')}</h1>
        <p>{t('catalogue.sub', 'The labour codes and the item master. Estimates suggest them as you type a labour or part line.')}</p>
        <div className="cat-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'labour'} className={tab === 'labour' ? 'on' : ''} onClick={() => setTab('labour')}><Tools width={15} height={15} /> {t('catalogue.labour', 'Labour codes')}</button>
          <button role="tab" aria-selected={tab === 'parts'} className={tab === 'parts' ? 'on' : ''} onClick={() => setTab('parts')}><Cube width={15} height={15} /> {t('catalogue.parts', 'Parts catalogue')}</button>
        </div>
      </header>
      {tab === 'labour' ? <Labour t={t} params={params} setParams={setParams} /> : <Parts t={t} params={params} setParams={setParams} />}
    </div>
  );
}

function useDebounced(v, ms = 250) {
  const [d, setD] = useState(v);
  useEffect(() => { const h = setTimeout(() => setD(v), ms); return () => clearTimeout(h); }, [v, ms]);
  return d;
}

function Labour({ t, params, setParams }) {
  const { user } = useContext(AuthContext) || {};
  const canEdit = isManager(user);
  const { toasts, showToast } = useToast();
  const [models, setModels] = useState([]);
  const [model, setModel] = useState(params.get('model') || '');
  const [review, setReview] = useState(params.get('review') === '1');
  const [q, setQ] = useState(params.get('q') || '');
  const dq = useDebounced(q);
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ rows: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [edit, setEdit] = useState(null); // { id, name, std_minutes, price_aed, needs_review }

  useEffect(() => { api.get('/catalogue/labour/models').then(r => r?.success && setModels(r.data || [])); }, []);
  useEffect(() => { setPage(1); }, [model, review, dq]);
  useEffect(() => {
    const n = new URLSearchParams({ tab: 'labour' });
    if (model) n.set('model', model); if (review) n.set('review', '1'); if (dq) n.set('q', dq);
    setParams(n, { replace: true });
  }, [model, review, dq]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async () => {
    setLoading(true);
    const p = new URLSearchParams({ all: '1', limit: String(PAGE), page: String(page) });
    if (model) p.set('model_exact', model);
    if (review) p.set('review', '1');
    if (dq) p.set('q', dq);
    const r = await api.get(`/catalogue/labour?${p}`);
    if (r?.success) setData({ rows: r.data || [], total: r.total || 0 });
    setLoading(false);
  }, [model, review, dq, page]);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    const r = await api.put(`/catalogue/labour/${edit.id}`, {
      name: edit.name, std_minutes: edit.std_minutes, price_aed: edit.price_aed, needs_review: edit.needs_review,
    });
    if (!r?.success) return showToast(r?.message || t('catalogue.err_save', 'Could not save'), 'error');
    setData(d => ({ ...d, rows: d.rows.map(x => (x.id === r.data.id ? r.data : x)) }));
    setEdit(null);
    showToast(t('catalogue.saved', 'Labour code saved'), 'success');
    api.get('/catalogue/labour/models').then(m => m?.success && setModels(m.data || []));
  };
  const toReview = models.reduce((s, m) => s + m.to_review, 0);
  const pages = Math.max(1, Math.ceil(data.total / PAGE));

  return (
    <section className="cat-card">
      <Toast toasts={toasts} />
      <div className="cat-models">
        <button className={!model ? 'on' : ''} onClick={() => setModel('')}>{t('catalogue.all_models', 'All models')} <b>{models.reduce((s, m) => s + m.codes, 0)}</b></button>
        {models.map(m => (
          <button key={`${m.make}-${m.model}`} className={model === m.model ? 'on' : ''} onClick={() => setModel(m.model)}>
            {m.make} {m.model} <b>{m.codes}</b>
          </button>
        ))}
      </div>
      <div className="cat-tools">
        <label className="cat-search"><Search width={15} height={15} />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder={t('catalogue.labour_search', 'Search a job or code, e.g. brake or M01002')} />
        </label>
        <label className={`cat-flag${review ? ' on' : ''}`}>
          <input type="checkbox" checked={review} onChange={e => setReview(e.target.checked)} />
          <WarningTriangle width={14} height={14} /> {t('catalogue.to_review_n', 'To review ({{n}})', { n: toReview })}
        </label>
        <span className="cat-count">{loading ? t('catalogue.loading', 'Loading…') : t('catalogue.n_codes', '{{n}} codes', { n: data.total })}</span>
      </div>
      <div className="cat-tableWrap">
        <table className="cat-table">
          <thead><tr>
            <th>{t('catalogue.code', 'Code')}</th><th>{t('catalogue.job', 'Job')}</th><th>{t('catalogue.model', 'Model')}</th>
            <th>{t('catalogue.system', 'System')}</th><th className="num">{t('catalogue.time', 'Time')}</th><th className="num">{t('catalogue.price', 'Price')}</th>
            {canEdit && <th />}
          </tr></thead>
          <tbody>
            {data.rows.map(r => (edit?.id === r.id ? (
              <tr key={r.id} className="is-edit">
                <td className="mono">{r.act_id}</td>
                <td><input value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} />
                  <label className="cat-mini"><input type="checkbox" checked={edit.needs_review} onChange={e => setEdit({ ...edit, needs_review: e.target.checked })} /> {t('catalogue.mark_review', 'Still to review')}</label></td>
                <td>{r.model}</td><td>{r.vehicle_system !== 'Not Applicable' ? r.vehicle_system : ''}</td>
                <td className="num"><input type="number" min="0" step="5" value={edit.std_minutes ?? ''} onChange={e => setEdit({ ...edit, std_minutes: e.target.value })} /> min</td>
                <td className="num"><input type="number" min="0" step="0.01" value={edit.price_aed ?? ''} onChange={e => setEdit({ ...edit, price_aed: e.target.value })} /></td>
                <td className="cat-act">
                  <button className="ok" onClick={save} title={t('catalogue.save', 'Save')}><Check width={15} height={15} /></button>
                  <button onClick={() => setEdit(null)} title={t('common.cancel', 'Cancel')}><Xmark width={15} height={15} /></button>
                </td>
              </tr>
            ) : (
              <tr key={r.id} className={r.needs_review ? 'is-review' : ''}>
                <td className="mono">{r.act_id}</td>
                <td>{r.name}{r.needs_review && <span className="cat-badge">{t('catalogue.to_review', 'to review')}</span>}
                  <small>{[r.department, r.repair_group].filter(x => x && x !== 'Not Applicable').join(' · ')}{r.bill_type === 'Fixed' ? ` · ${t('catalogue.fixed', 'fixed price')}` : ''}</small></td>
                <td>{r.make} {r.model}</td>
                <td>{r.vehicle_system !== 'Not Applicable' ? r.vehicle_system : ''}</td>
                <td className="num">{mins(r.std_minutes)}</td>
                <td className="num">{aed(r.price_aed)}</td>
                {canEdit && <td className="cat-act"><button onClick={() => setEdit({ id: r.id, name: r.name, std_minutes: r.std_minutes, price_aed: r.price_aed, needs_review: r.needs_review })} title={t('catalogue.edit', 'Edit')}><EditPencil width={15} height={15} /></button></td>}
              </tr>
            )))}
            {!loading && !data.rows.length && <tr><td colSpan={7} className="cat-empty">{t('catalogue.none', 'Nothing found.')}</td></tr>}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="cat-pager">
          <button disabled={page <= 1} onClick={() => setPage(p => p - 1)}><NavArrowLeft width={16} height={16} /></button>
          <span>{page} / {pages}</span>
          <button disabled={page >= pages} onClick={() => setPage(p => p + 1)}><NavArrowRight width={16} height={16} /></button>
        </div>
      )}
      <p className="cat-foot">{t('catalogue.labour_foot', 'Prices exclude VAT, at AED 95 per hour as on the labour list. On an estimate, a code fills the hours and the hourly rate.')}</p>
    </section>
  );
}

function Parts({ t, params, setParams }) {
  const [q, setQ] = useState(params.get('q') || '');
  const dq = useDebounced(q, 300);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setParams(new URLSearchParams({ tab: 'parts', ...(dq ? { q: dq } : {}) }), { replace: true });
    if (dq.trim().length < 2) { setRows([]); return; }
    let live = true;
    setLoading(true);
    api.get(`/catalogue/parts?q=${encodeURIComponent(dq)}&limit=100`).then(r => { if (live) { setRows(r?.success ? r.data || [] : []); setLoading(false); } });
    return () => { live = false; };
  }, [dq]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="cat-card">
      <div className="cat-tools">
        <label className="cat-search wide"><Search width={15} height={15} />
          <input value={q} onChange={e => setQ(e.target.value)} autoFocus placeholder={t('catalogue.parts_search', 'Part number or name, e.g. 04465-33450 or brake pad camry')} />
        </label>
        <span className="cat-count">{loading ? t('catalogue.loading', 'Loading…') : dq.trim().length >= 2 ? t('catalogue.n_parts', '{{n}} shown', { n: rows.length }) : t('catalogue.parts_total', '30,461 parts: type at least 2 letters')}</span>
      </div>
      <div className="cat-tableWrap">
        <table className="cat-table">
          <thead><tr>
            <th>{t('catalogue.part_no', 'Part number')}</th><th>{t('catalogue.description', 'Description')}</th><th>{t('catalogue.vehicle', 'Vehicle')}</th>
            <th>{t('catalogue.years', 'Years')}</th><th>{t('catalogue.type', 'Type')}</th><th>{t('catalogue.origin', 'Origin')}</th><th>{t('catalogue.unit', 'Unit')}</th><th>Orbits ID</th>
          </tr></thead>
          <tbody>
            {rows.map(p => (
              <tr key={p.id}>
                <td className="mono">{p.part_number}</td>
                <td>{p.short_desc}{p.long_desc && p.long_desc !== p.short_desc && <small>{p.long_desc}</small>}</td>
                <td>{[p.vehicle_make, p.vehicle_model].filter(Boolean).join(' ') || '—'}{p.vehicle_system && <small>{p.vehicle_system}</small>}</td>
                <td>{p.model_from && p.model_to ? `${p.model_from}–${p.model_to}` : '—'}</td>
                <td>{p.item_type || '—'}{p.stock_type === 'Non Stock Item' && <small>{t('catalogue.non_stock', 'non-stock')}</small>}</td>
                <td>{p.origin || '—'}</td>
                <td>{p.stock_unit || ''}</td>
                <td className="mono muted">{p.orbits_id}</td>
              </tr>
            ))}
            {!loading && dq.trim().length >= 2 && !rows.length && <tr><td colSpan={8} className="cat-empty">{t('catalogue.none', 'Nothing found.')}</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="cat-foot">{t('catalogue.parts_foot', 'The item master has no prices or stock: the Store prices each part on the estimate.')}</p>
    </section>
  );
}
