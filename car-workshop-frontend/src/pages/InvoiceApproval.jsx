/**
 * InvoiceApproval — public, no-login page a customer reaches from the
 * invoice link (client feedback, 27 Nov 2026, point 20): after the quality
 * check passes, the invoice goes to the customer for approval; once they
 * approve it, the Service Advisor issues the gate pass. Same look as the
 * estimate approval page (EstimateApproval.css).
 * GET /api/public/invoices/approval/:token, POST …/:token/approve { name }.
 */
import { useCallback, useEffect, useState } from 'react';
import { FALLBACK_LOGO } from '../components/service-status/workshopLogo';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import './EstimateApproval.css';

const API_BASE = import.meta.env.VITE_API_URL || '/api';
const money = (n, cur = 'AED') => `${cur} ${Number(n || 0).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function InvoiceApproval() {
  const { t } = useTranslation();
  const { token } = useParams();
  const [phase, setPhase] = useState('loading'); // loading | ready | invalid | error
  const [inv, setInv] = useState(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/public/invoices/approval/${token}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) { setPhase(res.status === 404 ? 'invalid' : 'error'); return; }
      setInv(json.data);
      setName(n => n || String(json.data?.customer_name || '').trim());
      setPhase('ready');
    } catch {
      setPhase('error');
    }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  const approve = async () => {
    if (name.trim().length < 2) { setBanner(t('invApprove.name_needed', 'Type your full name to approve.')); return; }
    setBusy(true); setBanner('');
    try {
      const res = await fetch(`${API_BASE}/public/invoices/approval/${token}/approve`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) { setBanner(json.message || t('invApprove.err', 'Could not record your approval. Please try again.')); return; }
      await load();
    } catch {
      setBanner(t('invApprove.err_network', 'Network error — please try again.'));
    } finally { setBusy(false); }
  };

  if (phase === 'loading') return <div className="ea-page"><div className="ea-card ea-center"><div className="ea-spinner" aria-hidden />{t('invApprove.loading', 'Loading your invoice…')}</div></div>;
  if (phase !== 'ready') {
    return (
      <div className="ea-page"><div className="ea-card ea-center">
        <h1>{phase === 'invalid' ? t('invApprove.invalid', 'Link not found') : t('invApprove.error', 'Something went wrong')}</h1>
        <p>{phase === 'invalid' ? t('invApprove.invalid_body', 'This link is not valid any more. Please contact the workshop.') : t('invApprove.error_body', 'Please refresh the page, or contact the workshop.')}</p>
      </div></div>
    );
  }

  const cur = inv.currency || 'AED';
  const approved = !!inv.approved_at;
  return (
    <div className="ea-page">
      <div className="ea-card">
        <div className="ea-header">
          <div className="ea-brandrow">
            <img className="ea-logo" src={FALLBACK_LOGO} alt="Pioneer" />
            <div className="ea-brand">{inv.workshop_name || 'Pioneer Car Service Center'}</div>
          </div>
          <h1>{t('invApprove.title', 'Invoice {{n}}', { n: inv.invoice_number })}</h1>
          <div className="ea-meta">
            {inv.customer_name && <span>{inv.customer_name}</span>}
            {inv.plate_number && <span className="ea-plate">{inv.plate_number}</span>}
            {inv.vehicle && <span>{inv.vehicle}</span>}
          </div>
        </div>

        {approved ? (
          <div className="ea-banner ea-banner-ok">
            {t('invApprove.done', 'Approved by {{name}} — thank you. The workshop will arrange the release of your vehicle.', { name: inv.approved_name || '' })}
          </div>
        ) : (
          <p className="ea-instructions">{t('invApprove.intro', 'The work on your vehicle has passed our quality check. Please review the invoice and approve it — the vehicle is released once it is approved.')}</p>
        )}
        {banner && <div className="ea-banner ea-banner-warn" role="alert">{banner}</div>}

        <section className="ea-job">
          {inv.items.map((it, i) => (
            <div key={i} className="ea-line">
              <div className="ea-line-top">
                <div className="ea-line-main">
                  <div className="ea-line-desc">{it.description}{it.quantity > 1 && <span className="ea-line-qty"> × {it.quantity}</span>}</div>
                </div>
                <div className="ea-line-price">{money(it.total, cur)}</div>
              </div>
            </div>
          ))}
        </section>

        <div className="ea-totals">
          <div><span>{t('invApprove.subtotal', 'Subtotal')}</span><span>{money(inv.subtotal, cur)}</span></div>
          {inv.discount_amount > 0 && <div><span>{t('invApprove.discount', 'Discount')}</span><span>− {money(inv.discount_amount, cur)}</span></div>}
          <div><span>{t('invApprove.vat', 'VAT ({{v}}%)', { v: inv.tax_rate })}</span><span>{money(inv.tax_amount, cur)}</span></div>
          <div className="ea-total-grand"><span>{t('invApprove.total', 'Total')}</span><span>{money(inv.total_amount, cur)}</span></div>
        </div>
        <p className="ea-valid"><a href={`${API_BASE}/public/invoices/approval/${token}/pdf`} target="_blank" rel="noreferrer">{t('invApprove.pdf', 'Download the invoice (PDF)')}</a></p>

        {!approved && (
          <>
            <div className="ea-fields">
              <label className="ea-name-field">
                {t('invApprove.name', 'Your full name')}
                <input value={name} onChange={e => setName(e.target.value)} placeholder={t('invApprove.name_ph', 'Full name')} autoComplete="name" />
              </label>
            </div>
            <div className="ea-line-actions" style={{ marginTop: 12 }}>
              <button type="button" className="ea-btn ea-btn-approve" disabled={busy || name.trim().length < 2} onClick={approve}>
                {busy ? '…' : t('invApprove.approve', 'Approve the invoice')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
