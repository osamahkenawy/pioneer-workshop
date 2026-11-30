/**
 * VendorCheckDialog — "Check vendors" on a Store requisition line (pages/Store.jsx).
 *
 *   POST /api/integrations-hub/vendors/check             { requisition_item_id } → stock, price, ETA per vendor
 *   POST /api/integrations-hub/vendors/purchase-request  { vendor_key, requisition_item_id } (Store / managers)
 *
 * The parts vendor connector runs in Sandbox in the demo: the three vendors and their answers
 * are simulated and every call is logged in the Integrations hub. Sending a purchase request
 * changes nothing on the requisition — the Store still issues the part or records the
 * expected date as usual.
 */
import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Package, Xmark, CheckCircle, Send } from 'iconoir-react';
import api from '../../lib/api';
import './integrations.css';

const aed = n => (n == null ? '—' : `AED ${Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

export default function VendorCheckDialog({ item, canRequest, onClose }) {
  const { t } = useTranslation();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null);
  const [sent, setSent] = useState(null);

  useEffect(() => {
    let live = true;
    api.post('/integrations-hub/vendors/check', { requisition_item_id: item.id }).then(r => {
      if (!live) return;
      if (r.success) setData(r.data); else setError(r.message || t('vendors.failed', 'Could not reach the vendors.'));
    }).catch(() => live && setError(t('vendors.network', 'Network error — try again.')));
    return () => { live = false; };
  }, [item.id, t]);
  useEffect(() => { const k = e => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);

  const request = async q => {
    setBusy(q.vendor_key);
    const r = await api.post('/integrations-hub/vendors/purchase-request', { vendor_key: q.vendor_key, requisition_item_id: item.id }).catch(() => null);
    setBusy(null);
    if (r?.success) setSent(r.data); else setError(r?.message || t('vendors.pr_failed', 'The purchase request was not sent.'));
  };

  const qty = data?.quantity ?? (Number(item.quantity_requested) || 1); // as the vendors were asked
  return createPortal(
    <div className="ixc-overlay" onClick={onClose}>
      <div className="ixc-dialog" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
        <header className="ixc-dialog-head">
          <div>
            <h3><Package width={16} height={16} /> {t('vendors.title', 'Check vendors')} <span className="ixc-sbx">{t('ihub.mode_sandbox', 'Sandbox')}</span></h3>
            <p>{qty}× {item.description}{item.part_number ? <> · <code>{item.part_number}</code></> : null}{item.req_number ? ` · ${item.req_number}` : ''}</p>
          </div>
          <button type="button" className="ixc-x" onClick={onClose} aria-label={t('common.close', 'Close')}><Xmark width={16} height={16} /></button>
        </header>

        {error && <p className="ixc-error">{error}</p>}
        {!data && !error && <div className="ixc-loading"><span className="ixc-spin" /> {t('vendors.asking', 'Asking the vendors for stock, price and ETA…')}</div>}

        {data && (
          <div className="ixc-table-wrap">
            <table className="ixc-table">
              <thead><tr>
                <th>{t('vendors.vendor', 'Vendor')}</th><th>{t('vendors.stock', 'Stock')}</th>
                <th className="num">{t('vendors.unit', 'Unit price')}</th><th className="num">{t('vendors.total', 'Total ({{q}})', { q: qty })}</th>
                <th>{t('vendors.eta', 'ETA')}</th>{canRequest && <th />}
              </tr></thead>
              <tbody>
                {data.quotes.map(q => (
                  <tr key={q.vendor_key} className={q.vendor_key === data.recommended ? 'is-best' : ''}>
                    <td><b>{q.vendor}</b>{q.vendor_key === data.recommended && <span className="ixc-best">{t('vendors.best', 'Best')}</span>}
                      <small>{q.type} · {q.location}</small></td>
                    <td>{q.in_stock ? <span className="ixc-in">{t('vendors.in_stock', 'In stock')} · {q.stock}</span> : <span className="ixc-out">{t('vendors.out', 'To order')}</span>}</td>
                    <td className="num">{aed(q.unit_price)}</td>
                    <td className="num"><b>{aed(q.total)}</b><small>+ {t('vendors.vat', 'VAT')} {aed(q.vat)}</small></td>
                    <td className="nowrap">{q.eta_label}<small>{q.eta_date}</small></td>
                    {canRequest && (
                      <td className="nowrap">
                        <button type="button" className="ixc-btn sm" disabled={!!busy || !!sent} onClick={() => request(q)}>
                          {busy === q.vendor_key ? <span className="ixc-spin" /> : <Send width={13} height={13} />} {t('vendors.send_pr', 'Send purchase request')}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {sent && (
          <div className="ixc-done">
            <CheckCircle width={15} height={15} />
            <span>{t('vendors.sent', 'Purchase request {{no}} sent to {{v}} — confirmed ETA {{eta}}.', { no: sent.vendor_order_no, v: sent.vendor, eta: sent.eta_label || sent.confirmed_eta })}</span>
          </div>
        )}
        <p className="ixc-foot">
          {t('vendors.note', 'Sandbox vendors — answers are simulated and logged in the Integrations hub. Issue the part or record its expected date on the line as usual.')}{' '}
          <Link to="/integrations-hub?tab=log&connector=parts_vendor">{t('vendors.open_log', 'Message log')}</Link>
        </p>
      </div>
    </div>,
    document.body,
  );
}
