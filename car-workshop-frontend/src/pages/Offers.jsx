/**
 * Customers → Offers (13 Dec 2026): the offers shown on pioneeruae.com/offers.
 *
 * Every login may look; managers add, change, hide, reorder and delete
 * (the server checks: routes/offers.js). The website reads the live offers
 * through GET /api/v1/offers, so a change here shows on the site within a
 * minute. An offer is live when it is shown and today is within its dates.
 *
 * Data: GET /offers, GET /offers/meta (bookable services), POST/PUT/PATCH/DELETE.
 */
import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Gift, Plus, EditPencil, Trash, Eye, EyeClosed, ArrowUp, ArrowDown, Refresh, Calendar,
  MediaImage, Xmark, Check, OpenNewWindow, Link as LinkIcon,
} from 'iconoir-react';
import api from '../lib/api';
import { AuthContext } from '../context/AuthContext';
import { isManager } from '../lib/modules';
import Toast, { useToast } from '../components/Toast';
import './Offers.css';

const WEBSITE = 'https://pioneeruae.com';
const STATE_DEFAULT = { live: 'On the website', scheduled: 'Starts later', ended: 'Ended', hidden: 'Hidden' };
const EMPTY = {
  slug: '', title_en: '', title_ar: '', tag_en: '', tag_ar: '', description_en: '', description_ar: '',
  terms_en: '', terms_ar: '', image_url: '', price_aed: '', was_price_aed: '',
  cta_type: 'book', cta_label_en: '', cta_label_ar: '', cta_url: '', service_codes: [],
  starts_on: '', ends_on: '', is_active: true,
};
const fmtAed = n => `AED ${Number(n).toLocaleString('en-AE', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const fmtDay = (d, locale) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export default function Offers() {
  const { t, i18n } = useTranslation();
  const isAr = String(i18n.language || '').startsWith('ar');
  const locale = isAr ? 'ar-AE' : 'en-GB';
  const { user } = useContext(AuthContext) || {};
  const canEdit = isManager(user);
  const { toasts, showToast } = useToast();

  const [offers, setOffers] = useState([]);
  const [services, setServices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null); // null | { ...form, id? }
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [r, m] = await Promise.all([api.get('/offers'), api.get('/offers/meta')]);
      if (!r?.success) { setError(r?.message || t('offers.err_load', 'Could not load the offers.')); return; }
      setOffers(r.data || []);
      if (m?.success) setServices(m.data?.services || []);
    } catch {
      setError(t('offers.err_load', 'Could not load the offers.'));
    } finally { setLoading(false); }
  }, [t]);
  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => offers.reduce((a, o) => ({ ...a, [o.state]: (a[o.state] || 0) + 1 }), {}), [offers]);
  const serviceName = useCallback(code => {
    const s = services.find(x => x.code === code);
    return s ? (isAr ? s.ar : s.en) : code;
  }, [services, isAr]);

  const replace = o => setOffers(list => list.map(x => (x.id === o.id ? o : x)));

  const toggle = async (o) => {
    const r = await api.patch(`/offers/${o.id}/active`, { is_active: !o.is_active });
    if (!r?.success) return showToast(r?.message || t('offers.err_save', 'Could not save.'), 'error');
    replace(r.data);
    showToast(r.data.is_active ? t('offers.shown', 'Offer shown on the website') : t('offers.hidden', 'Offer hidden from the website'));
  };

  const move = async (idx, dir) => {
    const j = idx + dir;
    if (j < 0 || j >= offers.length) return;
    const list = [...offers];
    [list[idx], list[j]] = [list[j], list[idx]];
    setOffers(list);
    const r = await api.put('/offers/order', { ids: list.map(o => o.id) });
    if (!r?.success) { showToast(r?.message || t('offers.err_save', 'Could not save.'), 'error'); load(); }
  };

  const remove = async (o) => {
    setBusy(true);
    const r = await api.delete(`/offers/${o.id}`);
    setBusy(false); setConfirmDelete(null);
    if (!r?.success) return showToast(r?.message || t('offers.err_save', 'Could not save.'), 'error');
    setOffers(list => list.filter(x => x.id !== o.id));
    showToast(t('offers.deleted', 'Offer deleted'));
  };

  const openForm = (o = null) => setEditing(o ? {
    ...EMPTY, ...Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === null ? '' : v])),
    service_codes: o.service_codes || [], is_active: !!o.is_active,
  } : { ...EMPTY });

  return (
    <div className="of-wrap" dir={isAr ? 'rtl' : 'ltr'}>
      <Toast toasts={toasts} />
      <header className="of-hero">
        <div className="of-heroText">
          <span className="of-kicker"><Gift width={14} height={14} /> pioneeruae.com/offers</span>
          <h1 className="of-title">{t('offers.title', 'Website offers')}</h1>
          <p className="of-sub">{t('offers.sub', 'The offers customers see on the website. Changes show on the site within a minute. Bookings made from an offer are marked on Website bookings.')}</p>
        </div>
        <div className="of-heroActions">
          <a className="of-btn of-btnGhostLight" href={`${WEBSITE}/offers`} target="_blank" rel="noreferrer">
            <OpenNewWindow width={16} height={16} /> {t('offers.view_site', 'View on website')}
          </a>
          <button type="button" className="of-btn of-btnGhostLight" onClick={load} disabled={loading}>
            <Refresh width={16} height={16} className={loading ? 'of-spin' : ''} />
          </button>
          {canEdit && (
            <button type="button" className="of-btn of-btnLight" onClick={() => openForm()}>
              <Plus width={16} height={16} /> {t('offers.add', 'Add offer')}
            </button>
          )}
        </div>
      </header>

      <div className="of-stats">
        {['live', 'scheduled', 'ended', 'hidden'].map(k => (
          <div key={k} className={`of-stat of-stat-${k}`}>
            <strong>{counts[k] || 0}</strong><span>{t(`offers.state_${k}`, STATE_DEFAULT[k])}</span>
          </div>
        ))}
      </div>

      {!canEdit && <p className="of-note">{t('offers.view_only', 'Only a manager can change the offers.')}</p>}
      {error && <div className="of-error">{error}</div>}
      {!loading && !error && !offers.length && (
        <div className="of-empty">
          <Gift width={34} height={34} />
          <p>{t('offers.empty', 'No offers yet. Add one and it appears on pioneeruae.com/offers.')}</p>
        </div>
      )}

      <div className="of-list">
        {offers.map((o, idx) => {
          const w = o.website;
          const title = isAr ? (o.title_ar || o.title_en) : o.title_en;
          const tag = isAr ? (o.tag_ar || o.tag_en) : o.tag_en;
          const desc = isAr ? (o.description_ar || o.description_en) : o.description_en;
          return (
            <article key={o.id} className={`of-card ${o.state !== 'live' ? 'of-cardMuted' : ''}`}>
              <div className="of-img">
                {o.image_full_url ? <img src={o.image_full_url} alt="" loading="lazy" /> : <MediaImage width={30} height={30} />}
                <span className={`of-badge of-badge-${o.state}`}>{t(`offers.state_${o.state}`, STATE_DEFAULT[o.state])}</span>
              </div>
              <div className="of-body">
                {tag && <span className="of-tag">{tag}</span>}
                <h3 className="of-cardTitle">{title}</h3>
                {desc && <p className="of-desc">{desc}</p>}
                <div className="of-meta">
                  {w.price && (
                    <span className="of-price">
                      {fmtAed(w.price.amount_aed)}
                      {w.price.was_aed && <s>{fmtAed(w.price.was_aed)}</s>}
                      {w.price.discount_percent ? <em>-{w.price.discount_percent}%</em> : null}
                    </span>
                  )}
                  {(o.starts_on || o.ends_on) && (
                    <span className="of-chip"><Calendar width={13} height={13} />
                      {o.starts_on ? fmtDay(o.starts_on, locale) : t('offers.now', 'Now')} – {o.ends_on ? fmtDay(o.ends_on, locale) : t('offers.no_end', 'no end')}
                    </span>
                  )}
                  <span className="of-chip">
                    {o.cta_type === 'link' ? <LinkIcon width={13} height={13} /> : <Check width={13} height={13} />}
                    {o.cta_type === 'link'
                      ? `${isAr ? w.cta.label.ar : w.cta.label.en} → ${o.cta_url}`
                      : `${isAr ? w.cta.label.ar : w.cta.label.en}${o.service_codes.length ? `: ${o.service_codes.map(serviceName).join(', ')}` : ''}`}
                  </span>
                  <span className="of-chip of-chipMuted">/offers/{o.slug}</span>
                  {o.bookings > 0 && <span className="of-chip of-chipOk">{t('offers.bookings', '{{n}} bookings', { n: o.bookings })}</span>}
                </div>
              </div>
              {canEdit && (
                <div className="of-actions">
                  <button type="button" className="of-icon" title={t('offers.up', 'Move up')} onClick={() => move(idx, -1)} disabled={idx === 0}><ArrowUp width={16} height={16} /></button>
                  <button type="button" className="of-icon" title={t('offers.down', 'Move down')} onClick={() => move(idx, 1)} disabled={idx === offers.length - 1}><ArrowDown width={16} height={16} /></button>
                  <button type="button" className="of-icon" title={o.is_active ? t('offers.hide', 'Hide from website') : t('offers.show', 'Show on website')} onClick={() => toggle(o)}>
                    {o.is_active ? <Eye width={16} height={16} /> : <EyeClosed width={16} height={16} />}
                  </button>
                  <button type="button" className="of-icon" title={t('offers.edit', 'Edit')} onClick={() => openForm(o)}><EditPencil width={16} height={16} /></button>
                  <button type="button" className="of-icon of-iconDanger" title={t('offers.delete', 'Delete')} onClick={() => setConfirmDelete(o)}><Trash width={16} height={16} /></button>
                </div>
              )}
            </article>
          );
        })}
      </div>

      {editing && (
        <OfferForm
          initial={editing} services={services} isAr={isAr} t={t}
          onClose={() => setEditing(null)}
          onSaved={(o, isNew) => {
            setOffers(list => (isNew ? [...list, o] : list.map(x => (x.id === o.id ? o : x))));
            setEditing(null);
            showToast(isNew ? t('offers.added', 'Offer added') : t('offers.saved', 'Offer saved'));
          }}
        />
      )}

      {confirmDelete && (
        <div className="of-overlay" role="dialog" aria-modal="true" onClick={() => setConfirmDelete(null)}>
          <div className="of-dialog of-dialogSmall" onClick={e => e.stopPropagation()}>
            <h2>{t('offers.delete_q', 'Delete this offer?')}</h2>
            <p>{t('offers.delete_body', '"{{title}}" leaves the website now. Bookings already made from it keep their history. To bring it back later, hide it instead.', { title: confirmDelete.title_en })}</p>
            <div className="of-dialogActions">
              <button type="button" className="of-btn of-btnGhost" onClick={() => setConfirmDelete(null)}>{t('common.cancel', 'Cancel')}</button>
              <button type="button" className="of-btn of-btnDanger" disabled={busy} onClick={() => remove(confirmDelete)}><Trash width={15} height={15} /> {t('offers.delete', 'Delete')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function OfferForm({ initial, services, isAr, t, onClose, onSaved }) {
  const [f, setF] = useState(initial);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const isNew = !initial.id;
  const set = (k, v) => setF(prev => ({ ...prev, [k]: v }));
  const err = k => errors[k] && <span className="of-fieldErr">{errors[k]}</span>;

  const upload = async (file) => {
    if (!file) return;
    setUploading(true);
    const fd = new FormData(); fd.append('file', file);
    const r = await api.post('/offers/image', fd);
    setUploading(false);
    if (!r?.success) { setErrors(e => ({ ...e, image_url: r?.message || t('offers.err_image', 'Could not upload the image') })); return; }
    setErrors(e => ({ ...e, image_url: undefined }));
    set('image_url', r.data.url);
  };
  const preview = f.image_url ? (/^https?:/i.test(f.image_url) ? f.image_url : `${window.location.origin}${f.image_url}`) : null;

  const toggleService = code => set('service_codes', f.service_codes.includes(code)
    ? f.service_codes.filter(c => c !== code) : [...f.service_codes, code]);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true); setErrors({});
    const body = { ...f };
    delete body.id;
    const r = isNew ? await api.post('/offers', body) : await api.put(`/offers/${initial.id}`, body);
    setSaving(false);
    if (!r?.success) {
      const map = {};
      (r?.errors || []).forEach(x => { map[x.field] = x.message; });
      if (!r?.errors) map._ = r?.message || t('offers.err_save', 'Could not save.');
      setErrors(map);
      return;
    }
    onSaved(r.data, isNew);
  };

  const pair = (key, label, { area = false, max } = {}) => (
    <div className="of-pair">
      <label className="of-field">
        <span>{label} <small>EN</small></span>
        {area ? <textarea rows={3} value={f[`${key}_en`]} maxLength={max} onChange={e => set(`${key}_en`, e.target.value)} />
          : <input value={f[`${key}_en`]} maxLength={max} onChange={e => set(`${key}_en`, e.target.value)} />}
        {err(`${key}_en`)}
      </label>
      <label className="of-field" dir="rtl">
        <span>{label} <small>AR</small></span>
        {area ? <textarea rows={3} value={f[`${key}_ar`]} maxLength={max} onChange={e => set(`${key}_ar`, e.target.value)} />
          : <input value={f[`${key}_ar`]} maxLength={max} onChange={e => set(`${key}_ar`, e.target.value)} />}
      </label>
    </div>
  );

  return (
    <div className="of-overlay" role="dialog" aria-modal="true">
      <form className="of-dialog" onSubmit={save} dir={isAr ? 'rtl' : 'ltr'}>
        <div className="of-dialogHead">
          <h2>{isNew ? t('offers.add', 'Add offer') : t('offers.edit_title', 'Edit offer')}</h2>
          <button type="button" className="of-icon" onClick={onClose}><Xmark width={18} height={18} /></button>
        </div>
        <div className="of-dialogBody">
          <section className="of-section">
            <h4>{t('offers.sec_card', 'What customers see')}</h4>
            {pair('title', t('offers.f_title', 'Title'), { max: 160 })}
            {pair('tag', t('offers.f_tag', 'Tag above the title'), { max: 80 })}
            {pair('description', t('offers.f_description', 'Description'), { area: true, max: 2000 })}
            {pair('terms', t('offers.f_terms', 'Terms'), { max: 500 })}
          </section>

          <section className="of-section">
            <h4>{t('offers.sec_image', 'Image')}</h4>
            <div className="of-imageRow">
              <div className="of-imgPreview">{preview ? <img src={preview} alt="" /> : <MediaImage width={28} height={28} />}</div>
              <div>
                <label className="of-btn of-btnGhost of-upload">
                  <MediaImage width={15} height={15} /> {uploading ? t('offers.uploading', 'Uploading…') : t('offers.upload', 'Upload image')}
                  <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={e => upload(e.target.files?.[0])} />
                </label>
                <p className="of-hint">{t('offers.image_hint', 'JPG, PNG or WEBP, up to 5 MB. Wide images work best (about 684 × 470).')}</p>
                {f.image_url && <button type="button" className="of-link" onClick={() => set('image_url', '')}>{t('offers.remove_image', 'Remove image')}</button>}
                {err('image_url')}
              </div>
            </div>
          </section>

          <section className="of-section">
            <h4>{t('offers.sec_price', 'Price (optional)')}</h4>
            <div className="of-pair">
              <label className="of-field"><span>{t('offers.f_price', 'Offer price, AED incl. VAT')}</span>
                <input type="number" min="0" step="0.01" value={f.price_aed} onChange={e => set('price_aed', e.target.value)} />{err('price_aed')}</label>
              <label className="of-field"><span>{t('offers.f_was', '"Was" price, AED (crossed out)')}</span>
                <input type="number" min="0" step="0.01" value={f.was_price_aed} onChange={e => set('was_price_aed', e.target.value)} />{err('was_price_aed')}</label>
            </div>
          </section>

          <section className="of-section">
            <h4>{t('offers.sec_button', 'Button')}</h4>
            <div className="of-seg">
              <button type="button" className={f.cta_type === 'book' ? 'on' : ''} onClick={() => set('cta_type', 'book')}>{t('offers.cta_book', 'Opens the booking form')}</button>
              <button type="button" className={f.cta_type === 'link' ? 'on' : ''} onClick={() => set('cta_type', 'link')}>{t('offers.cta_link', 'Goes to a page')}</button>
            </div>
            {pair('cta_label', t('offers.f_cta_label', 'Button text'), { max: 60 })}
            {f.cta_type === 'book' ? (
              <div className="of-field">
                <span>{t('offers.f_services', 'Services picked for the customer in the booking form')}</span>
                <div className="of-services">
                  {services.map(s => (
                    <button type="button" key={s.code} className={`of-svc ${f.service_codes.includes(s.code) ? 'on' : ''}`} onClick={() => toggleService(s.code)}>
                      {f.service_codes.includes(s.code) && <Check width={13} height={13} />} {isAr ? s.ar : s.en}
                    </button>
                  ))}
                </div>
                {err('service_codes')}
              </div>
            ) : (
              <label className="of-field"><span>{t('offers.f_cta_url', 'Page on the website, e.g. /fleet-management')}</span>
                <input value={f.cta_url} onChange={e => set('cta_url', e.target.value)} placeholder="/fleet-management" />{err('cta_url')}</label>
            )}
          </section>

          <section className="of-section">
            <h4>{t('offers.sec_when', 'When and where')}</h4>
            <div className="of-pair">
              <label className="of-field"><span>{t('offers.f_starts', 'Show from (optional)')}</span>
                <input type="date" value={f.starts_on} onChange={e => set('starts_on', e.target.value)} />{err('starts_on')}</label>
              <label className="of-field"><span>{t('offers.f_ends', 'Show until (optional, inclusive)')}</span>
                <input type="date" value={f.ends_on} onChange={e => set('ends_on', e.target.value)} />{err('ends_on')}</label>
            </div>
            <label className="of-field"><span>{t('offers.f_slug', 'Web address')}</span>
              <div className="of-slug"><small>pioneeruae.com/offers/</small>
                <input value={f.slug} placeholder={t('offers.slug_auto', 'made from the title')} onChange={e => set('slug', e.target.value.toLowerCase())} /></div>
              {err('slug')}</label>
            <label className="of-check">
              <input type="checkbox" checked={!!f.is_active} onChange={e => set('is_active', e.target.checked)} />
              {t('offers.f_active', 'Show on the website')}
            </label>
          </section>
          {errors._ && <div className="of-error">{errors._}</div>}
        </div>
        <div className="of-dialogActions">
          <button type="button" className="of-btn of-btnGhost" onClick={onClose}>{t('common.cancel', 'Cancel')}</button>
          <button type="submit" className="of-btn of-btnNavy" disabled={saving || uploading}><Check width={15} height={15} /> {saving ? t('offers.saving', 'Saving…') : t('offers.save', 'Save')}</button>
        </div>
      </form>
    </div>
  );
}
