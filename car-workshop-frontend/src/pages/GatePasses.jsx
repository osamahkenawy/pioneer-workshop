/**
 * GatePasses — the Security Guard's page (client feedback, 27 Nov 2026,
 * point 20): the gate passes the Service Advisors have issued, waiting at the
 * gate, and today's releases. The guard checks the vehicle against the pass
 * and releases it; the Service Advisor is told it has left.
 * GET /api/workflow/gate-passes, POST /api/workflow/gate-passes/:id/release.
 * Big, plain cards: it is used standing at the gate, often on a phone.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Key, Check, Refresh } from 'iconoir-react';
import api from '../lib/api';
import { serverTime } from '../lib/serverTime';

export default function GatePasses() {
  const { t } = useTranslation();
  const [tab, setTab] = useState('pending');
  const [rows, setRows] = useState([]);
  const [counts, setCounts] = useState({ pending: 0, released_today: 0 });
  const [loading, setLoading] = useState(true);
  const [confirmId, setConfirmId] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const r = await api.get(`/workflow/gate-passes?status=${tab}`);
      if (r?.success) { setRows(r.data || []); setCounts(r.counts || { pending: 0, released_today: 0 }); setError(''); }
      else setError(r?.message || t('gate.err', 'Could not load the gate passes.'));
    } catch {
      setError(t('gate.err', 'Could not load the gate passes.'));
    } finally { setLoading(false); }
  }, [tab, t]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { const i = setInterval(() => load(true), 30000); return () => clearInterval(i); }, [load]);

  const release = async gp => {
    setBusyId(gp.id); setNote(''); setError('');
    try {
      const r = await api.post(`/workflow/gate-passes/${gp.id}/release`);
      if (r?.success) { setNote(t('gate.released_note', '{{plate}} released — the Service Advisor has been told.', { plate: gp.vehicle_plate || gp.gate_pass_number })); setConfirmId(null); await load(true); }
      else setError(r?.message || t('gate.err_release', 'Could not release the vehicle.'));
    } catch {
      setError(t('gate.err_release', 'Could not release the vehicle.'));
    } finally { setBusyId(null); }
  };
  const when = d => (d ? serverTime(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '—');

  return (
    <div className="pk-page" style={{ maxWidth: 980 }}>
      <div className="pk-head">
        <div>
          <h2 className="pk-title">{t('gate.title', 'Gate passes')}</h2>
          <p className="pk-sub">{t('gate.sub', 'Check the vehicle against its gate pass, then release it. The Service Advisor is told when it leaves.')}</p>
        </div>
        <div className="pk-actions">
          <button className="pk-btn" onClick={() => load()}><Refresh width={16} height={16} /> {t('common.refresh', 'Refresh')}</button>
        </div>
      </div>

      <div className="pk-scope">
        <div className="pk-scope-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'pending'} className={`pk-scope-tab${tab === 'pending' ? ' is-on' : ''}`} onClick={() => setTab('pending')}>
            {t('gate.at_gate', 'At the gate')} <span className="pk-count">{counts.pending}</span>
          </button>
          <button type="button" role="tab" aria-selected={tab === 'released'} className={`pk-scope-tab${tab === 'released' ? ' is-on' : ''}`} onClick={() => setTab('released')}>
            {t('gate.released_today', 'Released today')} <span className="pk-count">{counts.released_today}</span>
          </button>
        </div>
      </div>

      {note && <div className="pk-banner" style={{ background: 'var(--green-100)', color: 'var(--green-700)' }} role="status"><span>{note}</span></div>}
      {error && <div className="pk-banner" style={{ background: 'var(--rose-100)', color: 'var(--rose-700)' }} role="alert"><span>{error}</span></div>}

      {loading && !rows.length ? (
        <div className="pk-card"><div className="pk-empty"><p>{t('common.loading', 'Loading…')}</p></div></div>
      ) : !rows.length ? (
        <div className="pk-card">
          <div className="pk-empty">
            <span className="pk-empty-icon"><Key width={24} height={24} /></span>
            <h3>{tab === 'pending' ? t('gate.none_waiting', 'No vehicle waiting at the gate') : t('gate.none_today', 'No vehicle released today')}</h3>
            <p>{tab === 'pending' ? t('gate.none_waiting_sub', 'A gate pass appears here when a Service Advisor issues it.') : ''}</p>
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 10 }}>
          {rows.map(gp => (
            <div key={gp.id} className="pk-card" style={{ padding: 16, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 16 }}>
              <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <span dir="ltr" style={{ fontSize: 22, fontWeight: 700, letterSpacing: '0.02em', padding: '2px 10px', border: '2px solid var(--amber-600)', borderRadius: 8 }}>
                    {gp.vehicle_plate || '—'}
                  </span>
                  <span style={{ fontSize: 15, fontWeight: 600 }}>{[gp.make, gp.model, gp.color].filter(Boolean).join(' · ')}</span>
                </div>
                <div className="pk-cell-sub" style={{ marginTop: 6, whiteSpace: 'normal' }}>
                  {gp.customer_name || '—'} · {gp.work_order_number} · {gp.gate_pass_number}
                </div>
                <div className="pk-cell-sub" style={{ whiteSpace: 'normal' }}>
                  {tab === 'pending'
                    ? t('gate.issued_line', 'Issued by {{name}} · {{when}}', { name: gp.issued_by_name || '—', when: when(gp.issued_at) })
                    : t('gate.released_line', 'Released by {{name}} · {{when}}', { name: gp.released_by_name || '—', when: when(gp.released_at) })}
                  {gp.odometer_out ? ` · ${Number(gp.odometer_out).toLocaleString('en-US')} km` : ''}
                </div>
                {gp.notes && <div className="pk-cell-sub" style={{ whiteSpace: 'normal' }}>{gp.notes}</div>}
              </div>
              {tab === 'pending' && (confirmId === gp.id ? (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button className="pk-btn" onClick={() => setConfirmId(null)} disabled={busyId === gp.id}>{t('common.cancel', 'Cancel')}</button>
                  <button className="pk-btn pk-btn--primary" onClick={() => release(gp)} disabled={busyId === gp.id}>
                    <Check width={16} height={16} /> {busyId === gp.id ? t('gate.releasing', 'Releasing…') : t('gate.confirm_release', 'Yes, release it')}
                  </button>
                </div>
              ) : (
                <button className="pk-btn pk-btn--primary" style={{ minHeight: 48, paddingInline: 22 }} onClick={() => setConfirmId(gp.id)}>
                  <Key width={16} height={16} /> {t('gate.release', 'Release vehicle')}
                </button>
              ))}
              {tab === 'released' && <span className="pk-chip" style={{ background: 'var(--green-100)', color: 'var(--green-700)' }}><Check width={12} height={12} /> {t('gate.left', 'Left the workshop')}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
