/**
 * VehicleHealthLink — the customer's vehicle health check (WS2 2A.4.3).
 * Public, no login: /vehicle-health/:token, sent by WhatsApp, SMS or e-mail
 * (routes/dvi.js POST /:id/share). Phone first.
 *
 * Flagged items come first, each with what we found, the reading, photos and
 * video, and our recommendation; the customer approves or declines each one,
 * types their name and sends. Everything that was checked follows, by
 * section. Backend: routes/public-dvi.js. The link expires (410).
 *
 * Words: t('health.*', 'English default').
 */
import { useState, useEffect, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { logoSrc } from '../components/service-status/workshopLogo';
import './VehicleHealthLink.css';
import { serverTime } from '../lib/serverTime';

const PIONEER_LOGO = '/assets/images/logos/pioneer/pioneer_logo_main.svg';
const API_BASE = import.meta.env.VITE_API_URL || '/api';
const fmt = d => (d ? serverTime(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');

export default function VehicleHealthLink() {
  const { t } = useTranslation();
  const { token } = useParams();
  const [phase, setPhase] = useState('loading');
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [pick, setPick] = useState({});
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [viewer, setViewer] = useState(null);
  const [done, setDone] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/public/dvi/${token}`);
      const json = await res.json().catch(() => ({}));
      if (res.status === 410) { setErr(json.message || ''); setPhase('expired'); return; }
      if (!res.ok || !json.success) { setPhase(res.status >= 500 || res.status === 429 ? 'error' : 'invalid'); return; }
      setData(json.data); setPhase('ready');
    } catch { setPhase('error'); }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  const RL = { green: t('health.green', 'Good'), amber: t('health.amber', 'Needs attention soon'), red: t('health.red', 'Needs attention now'), na: t('health.na', 'Not checked') };
  const shell = body => <div className="vh-page"><div className="vh-card vh-center">{body}</div></div>;
  if (phase === 'loading') return shell(<><div className="vh-spinner" aria-hidden />{t('health.loading', 'Loading your health check…')}</>);
  if (phase === 'invalid') return shell(<><h1>{t('health.invalid_title', 'Link not found')}</h1><p>{t('health.invalid_body', "This link isn't valid. Please contact the workshop.")}</p></>);
  if (phase === 'expired') return shell(<><h1>{t('health.expired_title', 'This link has expired')}</h1><p>{err || t('health.expired_body', 'Please contact the workshop for a new one.')}</p></>);
  if (phase === 'error') return shell(<><p>{t('health.error', 'Something went wrong. Please try again.')}</p><button type="button" className="vh-btn" onClick={() => { setPhase('loading'); load(); }}>{t('health.retry', 'Try again')}</button></>);

  const all = data.sections.flatMap(s => s.items);
  const flagged = all.filter(i => i.decision).sort((a, b) => (a.rating === 'red' ? 0 : 1) - (b.rating === 'red' ? 0 : 1));
  const pending = flagged.filter(i => i.decision === 'pending');
  const chosen = Object.keys(pick).length;
  const media = (token_, m) => `${API_BASE}/public/dvi/${token_}/media/${m.id}`;

  const submit = async () => {
    setBusy(true); setErr('');
    try {
      const res = await fetch(`${API_BASE}/public/dvi/${token}/decide`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decisions: pick, name }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) { setErr(json.message || t('health.send_failed', 'Your decision was not sent. Please try again.')); if (res.status === 409) load(); return; }
      setDone(json); setPick({}); await load();
    } catch { setErr(t('health.send_failed', 'Your decision was not sent. Please try again.')); }
    finally { setBusy(false); }
  };

  const Media = ({ item }) => (item.media.length ? (
    <div className="vh-media">
      {item.media.map(m => (
        <button type="button" key={m.id} className="vh-thumb" onClick={() => setViewer(m)} aria-label={m.kind === 'video' ? t('health.play', 'Play the video') : t('health.view', 'View the photo')}>
          {m.has_thumb ? <img src={`${media(token, m)}?thumb=1`} alt="" loading="lazy" /> : <span>{m.kind === 'video' ? '▶' : '🖼'}</span>}
          {m.kind === 'video' && <span className="vh-play">▶</span>}
        </button>
      ))}
    </div>
  ) : null);
  const reading = i => (i.check_type === 'measurement' && i.value != null ? `${i.value} ${i.unit || ''}` : null);

  return (
    <div className="vh-page">
      <header className="vh-head">
        <img src={logoSrc(data.workshop.logo) || PIONEER_LOGO} alt={data.workshop.name || ''} className="vh-logo" onError={e => { e.currentTarget.src = PIONEER_LOGO; }} />
        <div>
          <h1>{t('health.title', 'Vehicle health check')}</h1>
          <p className="vh-muted"><span dir="ltr">{data.vehicle.plate}</span>{data.vehicle.make && <> · {[data.vehicle.year, data.vehicle.make, data.vehicle.model].filter(Boolean).join(' ')}</>}</p>
          <p className="vh-muted">{t('health.checked_on', 'Checked on {{date}}', { date: fmt(data.completed_at) })}</p>
        </div>
      </header>

      <div className="vh-card">
        {data.customer_first_name && <p>{t('health.hello', 'Hello {{name}},', { name: data.customer_first_name })}</p>}
        <p>{flagged.length
          ? t('health.intro', 'Our technician checked your vehicle. Below are the items that need your decision, with photos. Approve the work you want done; nothing is done without your approval.')
          : t('health.intro_ok', 'Our technician checked your vehicle and everything is in good order.')}</p>
        <div className="vh-counts">
          <span className="vh-count red">{data.summary.red} {RL.red}</span>
          <span className="vh-count amber">{data.summary.amber} {RL.amber}</span>
          <span className="vh-count green">{data.summary.green} {RL.green}</span>
        </div>
      </div>

      {done && <div className="vh-card vh-ok" role="status">{t('health.thanks', 'Thank you. We received your decision: {{a}} approved, {{d}} declined. The workshop will contact you with the price of the approved work.', { a: done.approved, d: done.declined })}</div>}

      {flagged.length > 0 && (
        <section className="vh-card">
          <h2>{t('health.needs_decision', 'Your decision')}</h2>
          {flagged.map(i => (
            <article key={i.id} className={`vh-item ${i.rating}`}>
              <div className="vh-item-head">
                <span className={`vh-badge ${i.rating}`}>{RL[i.rating]}</span>
                <b>{i.recommendation || i.label}</b>
              </div>
              <p className="vh-muted">{i.label}{reading(i) ? `: ${reading(i)}` : ''}{i.note ? `. ${i.note}` : ''}</p>
              <Media item={i} />
              {i.decision === 'pending' ? (
                <div className="vh-seg" role="group" aria-label={i.recommendation || i.label}>
                  <button type="button" className={pick[i.id] === 'approved' ? 'on yes' : ''} aria-pressed={pick[i.id] === 'approved'} onClick={() => setPick(p => ({ ...p, [i.id]: 'approved' }))}>{t('health.approve', 'Approve')}</button>
                  <button type="button" className={pick[i.id] === 'declined' ? 'on no' : ''} aria-pressed={pick[i.id] === 'declined'} onClick={() => setPick(p => ({ ...p, [i.id]: 'declined' }))}>{t('health.decline', 'Not now')}</button>
                </div>
              ) : (
                <p className={`vh-decided ${i.decision}`}>
                  {i.decision === 'approved' ? t('health.you_approved', 'Approved') : t('health.you_declined', 'Declined')}
                  {i.decided_at && <span className="vh-muted"> · {i.decided_by_name} · {fmt(i.decided_at)}</span>}
                </p>
              )}
            </article>
          ))}
          {pending.length > 0 && (
            <div className="vh-submit">
              <label>{t('health.your_name', 'Your name')}
                <input type="text" value={name} onChange={e => setName(e.target.value)} maxLength={150} autoComplete="name" /></label>
              {err && <p className="vh-err" role="alert">{err}</p>}
              <button type="button" className="vh-btn" disabled={busy || !chosen || name.trim().length < 2} onClick={submit}>
                {chosen ? t('health.send', 'Send my decision ({{n}} of {{all}})', { n: chosen, all: pending.length }) : t('health.choose', 'Choose approve or not now for each item')}
              </button>
              <p className="vh-muted vh-small">{t('health.price_note', 'Prices are confirmed on your estimate before any work starts. Declined items: we will remind you later.')}</p>
            </div>
          )}
        </section>
      )}

      <section className="vh-card">
        <h2>{t('health.all_checked', 'Everything we checked')}</h2>
        {data.sections.map(s => (
          <details key={s.title} className="vh-sec" open={s.items.some(i => i.rating === 'red')}>
            <summary>{s.title} <span className="vh-dots">{s.items.map(i => <span key={i.id} className={`vh-dot ${i.rating || ''}`} />)}</span></summary>
            <ul>
              {s.items.map(i => (
                <li key={i.id}>
                  <span className={`vh-dot ${i.rating || ''}`} />
                  <span>{i.label}{reading(i) ? `: ${reading(i)}` : ''}{i.check_type === 'note' && i.value ? `: ${i.value}` : ''}{i.note && !i.decision ? `. ${i.note}` : ''}</span>
                  {!i.decision && <Media item={i} />}
                </li>
              ))}
            </ul>
          </details>
        ))}
        {data.template.interim && <p className="vh-muted vh-small">{t('health.interim', 'Standard health check')} · v{data.template.version}</p>}
      </section>

      <footer className="vh-foot vh-muted">
        {data.workshop.name}{data.workshop.phone && <> · <a href={`tel:${data.workshop.phone}`} dir="ltr">{data.workshop.phone}</a></>}
        <div className="vh-small">{t('health.expires', 'This link works until {{date}}.', { date: fmt(data.expires_at) })}</div>
      </footer>

      {viewer && (
        <div className="vh-viewer" role="dialog" aria-modal="true" onClick={() => setViewer(null)}>
          {viewer.kind === 'video'
            ? <video src={media(token, viewer)} controls autoPlay playsInline onClick={e => e.stopPropagation()} />
            : <img src={media(token, viewer)} alt="" />}
          <button type="button" className="vh-close" onClick={() => setViewer(null)}>{t('health.close', 'Close')}</button>
        </div>
      )}
    </div>
  );
}
