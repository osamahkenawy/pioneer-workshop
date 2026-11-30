/**
 * RecipientsPicker — who an estimate or an invoice goes to (client feedback,
 * 27 Nov 2026, point 14): the customer, and for an internal account the
 * people at its entity (Customers → entity contacts). Several can be ticked.
 * GET /api/customers/:id/recipients.
 *
 * `channel` 'email' lists those with an e-mail, 'whatsapp' those with a phone.
 * onChange(list of e-mails or phone numbers).
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import api from '../lib/api';

export default function RecipientsPicker({ customerId, channel = 'email', onChange, fallback = null }) {
  const { t } = useTranslation();
  const [data, setData] = useState(null);
  const [picked, setPicked] = useState(() => new Set());

  useEffect(() => {
    let live = true;
    if (!customerId) { setData({ entity: null, recipients: [] }); return undefined; }
    api.get(`/customers/${customerId}/recipients`)
      .then(r => { if (live) setData(r?.success ? r.data : { entity: null, recipients: [] }); })
      .catch(() => { if (live) setData({ entity: null, recipients: [] }); });
    return () => { live = false; };
  }, [customerId]);

  const field = channel === 'whatsapp' ? 'phone' : 'email';
  const usable = (data?.recipients || []).filter(r => {
    const v = String(r[field] || '').trim();
    return field === 'phone' ? v.replace(/[^\d]/g, '').length >= 7 : /@/.test(v);
  });

  // Start with the customer (or the first one) ticked.
  useEffect(() => {
    if (!data) return;
    const first = usable.find(r => r.is_customer) || usable[0];
    setPicked(first ? new Set([first.key]) : new Set());
  }, [data, channel]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    onChange?.(usable.filter(r => picked.has(r.key)).map(r => r[field]));
  }, [picked, data, channel]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return <div className="rcp-note">{t('recipients.loading', 'Loading…')}</div>;
  if (!usable.length) {
    return <div className="rcp-note">{fallback || (field === 'phone'
      ? t('recipients.no_phone', 'No phone number on file.')
      : t('recipients.no_email', 'No e-mail on file.'))}</div>;
  }
  const toggle = key => setPicked(prev => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  return (
    <div className="rcp">
      {data.entity && usable.length > 1 && (
        <div className="rcp-note">{t('recipients.entity_hint', 'People at {{entity}} — tick everyone who should receive it.', { entity: data.entity.name })}</div>
      )}
      {usable.map(r => (
        <label key={r.key} className={`rcp-row${picked.has(r.key) ? ' is-on' : ''}`}>
          <input type="checkbox" checked={picked.has(r.key)} onChange={() => toggle(r.key)} />
          <span className="rcp-name">{r.name || '—'}{r.job_title ? <span className="rcp-title"> · {r.job_title}</span> : null}</span>
          <span className="rcp-addr" dir="ltr">{r[field]}</span>
        </label>
      ))}
    </div>
  );
}
