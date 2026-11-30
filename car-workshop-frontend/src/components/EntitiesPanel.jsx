/**
 * EntitiesPanel — the group's entities (Aman Taxi, Aman Public Transport, …)
 * and, for each (client feedback, 27 Nov 2026):
 *   point 3  — the Service Advisor who looks after its fleet: its new work
 *              orders go to them;
 *   point 14 — the people an estimate or invoice can go to, several at once.
 * Opened from the Customers page. Managers set the advisor; the advisors and
 * managers keep the contacts. Routes: /api/customers/entities…
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Xmark, Plus, Trash, User } from 'iconoir-react';
import api from '../lib/api';

export default function EntitiesPanel({ onClose, canManage }) {
  const { t } = useTranslation();
  const [entities, setEntities] = useState([]);
  const [advisors, setAdvisors] = useState([]);
  const [openId, setOpenId] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const [e, a] = await Promise.all([
      api.get('/customers/entities').catch(() => null),
      api.get('/workflow/service-advisors').catch(() => null),
    ]);
    if (e?.success) setEntities(e.data || []);
    if (a?.success) setAdvisors(a.data || []);
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { const k = ev => ev.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);

  const setAdvisor = async (entity, userId) => {
    setError('');
    const r = await api.patch(`/customers/entities/${entity.id}`, { advisor_user_id: userId ? Number(userId) : null }).catch(() => null);
    if (r?.success) setEntities(list => list.map(x => (x.id === entity.id ? { ...x, ...r.data } : x)));
    else setError(r?.message || t('entities.err_save', 'Could not save.'));
  };

  return (
    <div className="pk-modal-scrim" onClick={onClose}>
      <div className="pk-modal" style={{ width: 'min(720px, 100%)' }} role="dialog" aria-modal="true" aria-labelledby="ent-title" onClick={e => e.stopPropagation()}>
        <div className="pk-modal-head">
          <h2 id="ent-title">{t('entities.title', 'Entities')}</h2>
          <button className="pk-iconbtn" onClick={onClose} aria-label={t('common.close', 'Close')}><Xmark width={16} height={16} /></button>
        </div>
        <div className="pk-modal-body">
          <p className="pk-hint" style={{ margin: 0 }}>
            {t('entities.hint', "Each entity's fleet is looked after by one Service Advisor — its new work orders go to them. The contacts are the people an estimate or invoice can be sent to.")}
          </p>
          {error && <div className="pk-error">{error}</div>}
          {entities.map(en => (
            <div key={en.id} className="pk-card" style={{ padding: 12 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                <strong style={{ flex: '1 1 180px' }}>{en.name}</strong>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                  <User width={14} height={14} />
                  {canManage ? (
                    <select className="pk-input pk-input--auto" style={{ height: 34 }} value={en.advisor_user_id || ''} onChange={e => setAdvisor(en, e.target.value)}
                      aria-label={t('entities.advisor', 'Service Advisor')}>
                      <option value="">{t('entities.no_advisor', 'No Service Advisor')}</option>
                      {advisors.map(a => <option key={a.id} value={a.id}>{a.full_name}</option>)}
                    </select>
                  ) : <span>{en.advisor_name || t('entities.no_advisor', 'No Service Advisor')}</span>}
                </label>
                <button className="pk-btn pk-btn--sm" onClick={() => setOpenId(openId === en.id ? null : en.id)} aria-expanded={openId === en.id}>
                  {t('entities.contacts_n', 'Contacts ({{n}})', { n: Number(en.contacts) || 0 })}
                </button>
              </div>
              {openId === en.id && <Contacts entity={en} t={t} onCount={n => setEntities(list => list.map(x => (x.id === en.id ? { ...x, contacts: n } : x)))} />}
            </div>
          ))}
          {!entities.length && <p className="pk-hint">{t('entities.none', 'No entities yet — add one from a customer’s form (Internal).')}</p>}
        </div>
      </div>
    </div>
  );
}

function Contacts({ entity, t, onCount }) {
  const [rows, setRows] = useState(null);
  const [form, setForm] = useState({ name: '', job_title: '', email: '', phone: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await api.get(`/customers/entities/${entity.id}/contacts`).catch(() => null);
    const list = r?.success ? r.data || [] : [];
    setRows(list); onCount(list.length);
  }, [entity.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  const add = async () => {
    setBusy(true); setError('');
    const r = await api.post(`/customers/entities/${entity.id}/contacts`, form).catch(() => null);
    setBusy(false);
    if (r?.success) { setForm({ name: '', job_title: '', email: '', phone: '' }); load(); }
    else setError(r?.message || t('entities.err_add', 'Could not add the contact.'));
  };
  const remove = async c => {
    const r = await api.patch(`/customers/entities/${entity.id}/contacts/${c.id}`, { is_active: false }).catch(() => null);
    if (r?.success) load();
  };

  return (
    <div style={{ marginTop: 10, display: 'grid', gap: 8 }}>
      {rows === null ? <span className="pk-hint">{t('common.loading', 'Loading…')}</span> : rows.map(c => (
        <div key={c.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <strong>{c.name}</strong>
          {c.job_title && <span className="pk-hint">{c.job_title}</span>}
          <span dir="ltr" style={{ color: 'var(--ad-text-secondary)' }}>{[c.email, c.phone].filter(Boolean).join(' · ')}</span>
          <button className="pk-iconbtn pk-iconbtn--danger" style={{ marginInlineStart: 'auto' }} onClick={() => remove(c)} aria-label={t('entities.remove', 'Remove')}>
            <Trash width={14} height={14} />
          </button>
        </div>
      ))}
      <div className="pk-row2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}>
        <input className="pk-input" placeholder={t('entities.name', 'Name')} value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
        <input className="pk-input" placeholder={t('entities.job_title', 'Role (optional)')} value={form.job_title} onChange={e => setForm(f => ({ ...f, job_title: e.target.value }))} />
        <input className="pk-input" type="email" dir="ltr" placeholder={t('entities.email', 'E-mail')} value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} />
        <input className="pk-input" type="tel" dir="ltr" placeholder={t('entities.phone', 'Mobile')} value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} />
      </div>
      {error && <div className="pk-error">{error}</div>}
      <div>
        <button className="pk-btn pk-btn--sm" disabled={busy || !form.name.trim() || (!form.email.trim() && !form.phone.trim())} onClick={add}>
          <Plus width={14} height={14} /> {t('entities.add', 'Add contact')}
        </button>
      </div>
    </div>
  );
}
