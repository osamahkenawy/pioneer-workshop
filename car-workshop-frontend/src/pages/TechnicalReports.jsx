/**
 * TechnicalReports — every technical inspection report, kept on its own
 * (client feedback, 27 Nov 2026, point 8: "Store the technical inspection
 * reports separately"). A tab of Work Orders. One row per report: the job,
 * the vehicle, the jobs selected, how the vehicle was inspected (point 7) and
 * where its job card went (Main job card, or stopped at the inspection).
 * GET /api/technical-inspections/reports.
 *
 * ?status=draft|completed picks the tab and stays in the address while it is
 * on: the menu's "Technical inspection" entry is ?status=draft (the
 * inspections still in progress) and lights from it.
 */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Search, Page } from 'iconoir-react';
import api from '../lib/api';
import { TableSkeleton } from '../components/Loader';
import { serverTime } from '../lib/serverTime';

const LIMIT = 25;
const STATUSES = ['completed', 'draft'];
const METHOD = { test_drive: 'Test drive', on_jack: 'On the jack', both: 'Test drive and on the jack' };

export default function TechnicalReports() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [rows, setRows] = useState([]);
  const [counts, setCounts] = useState({ completed: 0, draft: 0 });
  const [total, setTotal] = useState(0);
  const [params, setParams] = useSearchParams();
  const urlStatus = STATUSES.includes(params.get('status')) ? params.get('status') : '';
  const [status, setStatus] = useState(urlStatus);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  // The address changed (the menu): follow it
  useEffect(() => { setStatus(urlStatus); setPage(1); }, [urlStatus]);
  const pickStatus = (key) => {
    setStatus(key); setPage(1);
    const next = new URLSearchParams(params);
    if (key) next.set('status', key); else next.delete('status');
    setParams(next, { replace: true });
  };
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
      if (status) q.set('status', status);
      if (search.trim()) q.set('search', search.trim());
      const r = await api.get(`/technical-inspections/reports?${q}`);
      if (r?.success) {
        setRows(r.data || []); setTotal(r.pagination?.total || 0); setCounts(r.counts || { completed: 0, draft: 0 }); setError('');
      } else setError(r?.message || t('treports.err', 'Could not load the reports.'));
    } catch {
      setError(t('treports.err', 'Could not load the reports.'));
    } finally { setLoading(false); }
  }, [page, status, search, t]);

  useEffect(() => { const h = setTimeout(load, search ? 300 : 0); return () => clearTimeout(h); }, [load, search]);

  const pages = Math.max(1, Math.ceil(total / LIMIT));
  const fmt = d => (d ? serverTime(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
  const tabs = [
    ['', t('treports.all', 'All'), counts.completed + counts.draft],
    ['completed', t('treports.stored', 'Stored'), counts.completed],
    ['draft', t('treports.in_progress', 'In progress'), counts.draft],
  ];
  const cardState = r => (r.stopped_at_inspection_at ? [t('treports.jc_stopped', 'Stopped at inspection'), 'var(--rose-100)', 'var(--rose-700)']
    : r.converted_at ? [t('treports.jc_main', 'Main job card'), 'var(--green-100)', 'var(--green-700)']
    : [t('treports.jc_inspection', 'Inspection job card'), 'var(--blue-100)', 'var(--blue-700)']);

  return (
    <div className="pk-page">
      <div className="pk-head">
        <div>
          <h2 className="pk-title">{t('treports.title', 'Technical reports')}</h2>
          <p className="pk-sub">{t('treports.sub', 'Every technical inspection, kept on its own: the jobs found and how the vehicle was inspected.')}</p>
        </div>
      </div>

      <div className="pk-scope">
        <div className="pk-scope-tabs" role="tablist">
          {tabs.map(([key, label, n]) => (
            <button key={key || 'all'} type="button" role="tab" aria-selected={status === key}
              className={`pk-scope-tab${status === key ? ' is-on' : ''}`} onClick={() => pickStatus(key)}>
              {label} <span className="pk-count">{n}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="pk-filters">
        <div className="pk-search">
          <Search width={16} height={16} />
          <input className="pk-input" value={search} onChange={e => { setSearch(e.target.value); setPage(1); }}
            placeholder={t('treports.search', 'Search by work order, job card, plate or customer')} />
        </div>
      </div>

      <div className="pk-card">
        {loading && !rows.length ? <TableSkeleton rows={8} cols={6} /> : error ? (
          <div className="pk-empty"><h3>{error}</h3></div>
        ) : !rows.length ? (
          <div className="pk-empty">
            <span className="pk-empty-icon"><Page width={24} height={24} /></span>
            <h3>{t('treports.empty', 'No technical reports')}</h3>
            <p>{search ? t('treports.empty_search', 'Nothing matches the search.') : t('treports.empty_sub', 'Reports appear here once the Supervisor or Foreman starts a technical inspection.')}</p>
          </div>
        ) : (
          <div className="pk-scroll">
            <table className="pk-table">
              <thead>
                <tr>
                  <th>{t('treports.col_job', 'Job')}</th>
                  <th>{t('treports.col_vehicle', 'Vehicle')}</th>
                  <th>{t('treports.col_jobs', 'Jobs found')}</th>
                  <th>{t('treports.col_method', 'Method')}</th>
                  <th>{t('treports.col_by', 'Inspected by')}</th>
                  <th>{t('treports.col_card', 'Job card')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => {
                  const [label, bg, color] = cardState(r);
                  return (
                    <tr key={r.id} onClick={() => navigate(`/work-orders/${r.work_order_id}/technical-inspection`)}>
                      <td>
                        <div className="pk-cell-main">{r.work_order_number}</div>
                        <div className="pk-cell-sub">{r.customer_name || '—'}</div>
                      </td>
                      <td>
                        <div className="pk-cell-main" dir="ltr" style={{ textAlign: 'start' }}>{r.plate_number || '—'}</div>
                        <div className="pk-cell-sub">{[r.make, r.model].filter(Boolean).join(' ') || '—'}</div>
                      </td>
                      <td style={{ maxWidth: 320 }}>
                        <div className="pk-cell-main" style={{ whiteSpace: 'normal' }}>
                          {(r.jobs || []).slice(0, 3).map(j => j.job).join(' · ') || '—'}
                        </div>
                        {(r.jobs || []).length > 3 && <div className="pk-cell-sub">{t('treports.more_n', '+{{n}} more', { n: r.jobs.length - 3 })}</div>}
                      </td>
                      <td>{r.inspection_method ? t(`techinsp.method_${r.inspection_method}`, METHOD[r.inspection_method]) : <span className="pk-nil">—</span>}</td>
                      <td>
                        <div className="pk-cell-main">{r.completed_by_name || r.inspected_by_name || '—'}</div>
                        <div className="pk-cell-sub">{r.status === 'completed' ? fmt(r.completed_at) : t('treports.in_progress', 'In progress')}</div>
                      </td>
                      <td>
                        <span className="pk-chip" style={{ background: bg, color }}>{label}</span>
                        {r.job_card_number && <div className="pk-cell-sub" style={{ marginTop: 3 }}>{r.job_card_number}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {rows.length > 0 && (
          <div className="pk-foot">
            <span>{t('treports.showing', '{{a}}–{{b}} of {{n}}', { a: (page - 1) * LIMIT + 1, b: Math.min(page * LIMIT, total), n: total })}</span>
            {pages > 1 && (
              <div className="pk-pager">
                <button className="pk-pg" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>{t('common.prev', 'Prev')}</button>
                <span className="pk-pg-gap">{page} / {pages}</span>
                <button className="pk-pg" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>{t('common.next', 'Next')}</button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
