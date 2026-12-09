/**
 * ServiceStatusPageView — the public live-tracking page, full width.
 *
 * Same payload as ServiceStatusCard (GET /api/public/service-status/:token),
 * laid out for the whole screen: a hero band with the car, the stage and a
 * progress ring; the seven stages across the page with an icon each; then
 * two columns — what to do now, the booking details, the activity log and
 * photos on the left, job details and contact on the right. One column on a
 * phone. The portal keeps ServiceStatusCard's "full" variant.
 */
import { useTranslation } from 'react-i18next';
import {
  Check, Clock, Phone, MapPin, MediaImage, Car, Search, PageEdit, Tools,
  ShieldCheck, Key, DoubleCheck, Calendar, Hashtag, Activity, InfoCircle, ChatBubble,
} from 'iconoir-react';
import {
  ActionCard, WhatsAppIcon, fmtWhen, fmtMoney, stageLabel, stageTitle, stageSentence,
  stageTone, vehicleName, waDigits, telHref,
} from './ServiceStatusCard';
import './ServiceStatusCard.css';
import './ServiceStatusPageView.css';

const STAGE_ICON = {
  received: Car, inspection_estimate: Search, approval: PageEdit, repair: Tools,
  quality_check: ShieldCheck, ready: Key, collected: DoubleCheck,
};

/** "Online booking … Services: X Packages: Y Slot: Z Drop-off at … Car: …" → rows. */
const BOOKING_LABELS = ['Services', 'Packages', 'Package', 'Slot', 'Car', 'Vehicle', 'Branch', 'Notes', 'Customer notes'];
function parseIssue(text) {
  const src = String(text || '').trim();
  const re = new RegExp(`\\b(${BOOKING_LABELS.join('|')}):\\s*`, 'g');
  const parts = src.split(re);
  if (parts.length < 3) return { lead: src, rows: [] };
  const lead = parts[0].trim();
  const rows = [];
  for (let i = 1; i < parts.length; i += 2) {
    let value = (parts[i + 1] || '').trim();
    // "2026-12-09 14:00 (60 min) Drop-off at the Abu Dhabi branch" → two rows
    const hand = /\s((?:Drop-off|Drop off|Pick-up|Pickup|Pick up|Collection)\b.*)$/i.exec(value);
    if (hand) value = value.slice(0, hand.index).trim();
    if (value) rows.push({ label: parts[i], value });
    if (hand) rows.push({ label: 'Handover', value: hand[1].trim() });
  }
  return { lead, rows };
}

function ProgressRing({ pct, label, sub }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  return (
    <div className="ssv-ring" role="img" aria-label={`${label} ${sub}`}>
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r={r} className="ssv-ring-track" />
        <circle cx="60" cy="60" r={r} className="ssv-ring-fill"
          strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)} />
      </svg>
      <div className="ssv-ring-text">
        <strong>{pct}%</strong>
        <span>{sub}</span>
      </div>
    </div>
  );
}

function Stages({ t, status, lang }) {
  const stages = status.stages || [];
  return (
    <ol className="ssv-stages" aria-label={t('serviceStatus.progress', 'Progress')}>
      {stages.map((s, i) => {
        const Icon = STAGE_ICON[s.key] || Car;
        const when = s.at ? fmtWhen(s.at, lang) : '';
        return (
          <li key={s.key} className={`ssv-stage is-${s.state}`} aria-current={s.state === 'current' ? 'step' : undefined}>
            <span className="ssv-stage-dot" aria-hidden="true">
              {s.state === 'done' ? <Check width={20} height={20} strokeWidth={2.4} /> : <Icon width={20} height={20} />}
            </span>
            <span className="ssv-stage-text">
              <span className="ssv-stage-n">{t('serviceStatus.step_n', 'Step {{n}}', { n: i + 1 })}</span>
              <span className="ssv-stage-label">{stageLabel(t, s.key)}</span>
              <span className="ssv-stage-when">
                {s.state === 'current'
                  ? <span className="ssv-now">{t('serviceStatus.state.current', 'Now')}</span>
                  : s.state === 'skipped' ? t('serviceStatus.state.skipped', 'Not needed') : when}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Activity_({ t, status, lang }) {
  const done = (status.stages || []).filter(s => s.at && (s.state === 'done' || s.state === 'current')).reverse();
  if (!done.length) return null;
  return (
    <div className="ssc-card ssv-card">
      <h3 className="ssv-card-title"><Activity width={18} height={18} aria-hidden="true" /> {t('serviceStatus.activity', 'Activity')}</h3>
      <ul className="ssv-log">
        {done.map(s => (
          <li key={s.key} className={s.state === 'current' ? 'is-current' : ''}>
            <span className="ssv-log-dot" aria-hidden="true" />
            <div>
              <strong>{stageLabel(t, s.key)}</strong>
              <span>{fmtWhen(s.at, lang)}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DetailRow({ icon: Icon, label, children }) {
  if (children == null || children === '' || children === false) return null;
  return (
    <div className="ssv-detail">
      <dt><Icon width={16} height={16} aria-hidden="true" /> {label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export default function ServiceStatusPageView({ status, updatedAt }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const s = status;
  const v = s.vehicle || {};
  const job = s.job || {};
  const w = s.workshop || {};
  const cur = w.currency || 'AED';
  const tone = stageTone(s);
  const stages = s.stages || [];
  const total = stages.length || 7;
  const curIdx = stages.findIndex(x => x.state === 'current');
  const doneN = stages.filter(x => x.state === 'done' || x.state === 'skipped').length;
  const stepN = curIdx >= 0 ? curIdx + 1 : Math.min(total, doneN);
  const pct = s.stage?.key === 'collected' ? 100 : Math.round((stepN / total) * 100);
  const wa = waDigits(w.whatsapp);
  const issue = !s.reduced && job.reported_issue ? parseIssue(job.reported_issue) : null;
  const isBooking = issue && issue.rows.length > 0;

  return (
    <section className="ssc ssv">
      {/* ── Hero ── */}
      <div className={`ssv-hero ssc-tone-${tone}`}>
        <div className="ssv-wrap ssv-hero-grid">
          <div className="ssv-hero-main">
            <div className="ssv-vehicle">
              {v.plate && <span className="ssv-plate" dir="ltr">{v.plate}</span>}
              <span className="ssv-car">{vehicleName(v) || t('serviceStatus.your_car', 'Your car')}</span>
              {v.colour && <span className="ssv-colour">{v.colour}</span>}
            </div>
            <p className="ssv-chip">
              {s.special ? t('serviceStatus.closed', 'Closed') : t('serviceStatus.step_of', 'Step {{n}} of {{total}}', { n: stepN, total })}
            </p>
            <h1 className="ssv-title">{stageTitle(t, s)}</h1>
            <p className="ssv-sentence">{stageSentence(t, s, lang)}</p>
            <div className="ssv-hero-meta">
              {!s.reduced && job.work_order_number && (
                <span><Hashtag width={16} height={16} aria-hidden="true" /> <bdi dir="ltr">{job.work_order_number}</bdi></span>
              )}
              {s.stage?.since && (
                <span><Clock width={16} height={16} aria-hidden="true" /> {t('serviceStatus.since', 'Since {{when}}', { when: fmtWhen(s.stage.since, lang) })}</span>
              )}
              {s.expected_ready_at && (
                <span className="ssv-eta"><Calendar width={16} height={16} aria-hidden="true" /> {t('serviceStatus.expected_ready', 'Expected ready: {{when}}', { when: fmtWhen(s.expected_ready_at, lang) })}</span>
              )}
            </div>
          </div>
          <ProgressRing pct={pct}
            label={t('serviceStatus.progress', 'Progress')}
            sub={s.special ? t('serviceStatus.closed', 'Closed') : t('serviceStatus.complete', 'complete')} />
        </div>
      </div>

      <div className="ssv-wrap ssv-body">
        {/* ── Stages ── */}
        <div className="ssc-card ssv-card ssv-stages-card">
          <h3 className="ssv-card-title">{t('serviceStatus.journey', 'Your car’s journey')}</h3>
          <div className="ssv-bar" aria-hidden="true"><span style={{ inlineSize: `${pct}%` }} /></div>
          <Stages t={t} status={s} lang={lang} />
        </div>

        {s.reduced && (
          <p className="ssc-note">{t('serviceStatus.reduced_note', 'For your privacy this link shows only the stage of the work. Ask the workshop for your full status link.')}</p>
        )}

        <div className="ssv-grid">
          <div className="ssv-col">
            {!s.reduced && <ActionCard t={t} status={s} lang={lang} />}

            {issue && (
              <div className="ssc-card ssv-card">
                <h3 className="ssv-card-title">
                  {isBooking ? <Calendar width={18} height={18} aria-hidden="true" /> : <ChatBubble width={18} height={18} aria-hidden="true" />}
                  {isBooking ? t('serviceStatus.your_booking', 'Your booking') : t('serviceStatus.you_told_us', 'What you told us')}
                </h3>
                {issue.lead && <p className="ssv-lead">{issue.lead}</p>}
                {isBooking && (
                  <dl className="ssv-booking">
                    {issue.rows.map((r, i) => (
                      <div key={i}>
                        <dt>{t(`serviceStatus.booking.${r.label.toLowerCase().replace(/\s+/g, '_')}`, r.label)}</dt>
                        <dd>{r.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            )}

            {!s.reduced && s.photos?.length > 0 && (
              <div className="ssc-card ssv-card">
                <h3 className="ssv-card-title"><MediaImage width={18} height={18} aria-hidden="true" /> {t('serviceStatus.photos', 'Work photos')}</h3>
                <ul className="ssv-photos">
                  {s.photos.map((p, i) => (
                    <li key={`${p.url}-${i}`}>
                      <a href={p.url} target="_blank" rel="noopener noreferrer">
                        <img src={p.url} alt={p.caption || t('serviceStatus.photo_n', 'Photo {{n}}', { n: i + 1 })} loading="lazy" />
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <Activity_ t={t} status={s} lang={lang} />
          </div>

          <aside className="ssv-col">
            {!s.reduced && (
              <div className="ssc-card ssv-card">
                <h3 className="ssv-card-title"><InfoCircle width={18} height={18} aria-hidden="true" /> {t('serviceStatus.job_details', 'Job details')}</h3>
                <dl className="ssv-details">
                  <DetailRow icon={Hashtag} label={t('serviceStatus.work_order', 'Work order')}>{job.work_order_number && <bdi dir="ltr">{job.work_order_number}</bdi>}</DetailRow>
                  <DetailRow icon={Hashtag} label={t('serviceStatus.job_card_label', 'Job card')}>{job.job_card_number && <bdi dir="ltr">{job.job_card_number}</bdi>}</DetailRow>
                  <DetailRow icon={Calendar} label={t('serviceStatus.opened', 'Opened')}>{job.opened_at && fmtWhen(job.opened_at, lang)}</DetailRow>
                  <DetailRow icon={Clock} label={t('serviceStatus.expected', 'Expected ready')}>{s.expected_ready_at && fmtWhen(s.expected_ready_at, lang)}</DetailRow>
                  <DetailRow icon={PageEdit} label={t('serviceStatus.estimate', 'Estimate')}>{s.estimate && `${s.estimate.number} · ${fmtMoney(s.estimate.total, cur, lang)}`}</DetailRow>
                  <DetailRow icon={PageEdit} label={t('serviceStatus.invoice', 'Invoice')}>{s.invoice && `${s.invoice.number}${s.invoice.balance > 0 ? ` · ${t('serviceStatus.due', 'due')} ${fmtMoney(s.invoice.balance, cur, lang)}` : ''}`}</DetailRow>
                  <DetailRow icon={Tools} label={t('serviceStatus.parts', 'Parts')}>{s.parts_wait && (s.parts_wait.expected_date
                    ? t('serviceStatus.parts_due', 'Due {{date}}', { date: fmtWhen(s.parts_wait.expected_date, lang, { time: false }) })
                    : t('serviceStatus.parts_waiting', 'On order'))}</DetailRow>
                </dl>
              </div>
            )}

            {(w.phone || wa || w.address || w.map_url) && (
              <div className="ssc-card ssv-card ssv-contact">
                <h3 className="ssv-card-title"><Phone width={18} height={18} aria-hidden="true" /> {t('serviceStatus.contact', 'Contact us')}</h3>
                <p className="ssv-contact-name">{w.name}</p>
                {w.address && <p className="ssv-contact-line"><MapPin width={16} height={16} aria-hidden="true" /> <span>{w.address}</span></p>}
                <div className="ssv-contact-btns">
                  {wa && (
                    <a className="ssc-btn ssc-btn-whatsapp" href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer">
                      <WhatsAppIcon /> {t('serviceStatus.whatsapp', 'WhatsApp')}
                    </a>
                  )}
                  {w.phone && (
                    <a className="ssc-btn ssc-btn-ghost" href={telHref(w.phone)}>
                      <Phone width={18} height={18} /> <bdi dir="ltr">{w.phone}</bdi>
                    </a>
                  )}
                  {w.map_url && (
                    <a className="ssc-btn ssc-btn-ghost" href={w.map_url} target="_blank" rel="noopener noreferrer">
                      <MapPin width={18} height={18} /> {t('serviceStatus.directions', 'Get directions')}
                    </a>
                  )}
                </div>
              </div>
            )}

            {updatedAt && (
              <p className="ssv-updated">
                {t('serviceStatus.updated', 'Updated {{time}}', {
                  time: updatedAt.toLocaleTimeString(lang || undefined, { hour: 'numeric', minute: '2-digit' }),
                })}
              </p>
            )}
          </aside>
        </div>
      </div>
    </section>
  );
}
