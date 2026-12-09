/**
 * EstimateApproval — public, no-login page a customer reaches from the
 * "Review and approve" link in the estimate email or WhatsApp message
 * (routes/estimates.js POST /:id/send), and from "Review & approve" in the
 * customer portal. Plain fetch against /api/public/..., no auth headers, its
 * own small CSS file. Most customers open it on a phone, from WhatsApp.
 *
 * Client feedback (27 Nov 2026):
 *   point 15 — the customer approves or rejects each JOB as a whole, and
 *     cannot submit until every job is decided; they accept the terms and
 *     conditions and type their name. One request: POST /:token/submit.
 *   point 13 — nothing on the page but what is being decided: the jobs, what
 *     each includes, its price, and the part type where there is a choice
 *     (no part numbers, dates or urgency).
 *
 * Parts priced in more than one category (Genuine / After-Market / Used), or
 * offered as an alternative, are chosen per part inside the job. A
 * supplementary estimate (SEST-…) is extra work at a fixed cost: approving it
 * states that cost, and the statement is sent as the customer's consent.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { FALLBACK_LOGO } from '../components/service-status/workshopLogo';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import './EstimateApproval.css';

const API_BASE = import.meta.env.VITE_API_URL || '/api';

const fmt = n => `AED ${Number(n || 0).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const jobKey = l => String(l.job_name || l.description || 'Job').trim() || 'Job';
const qtyOf = l => Number(l.quantity) || 1;
const discOf = l => 1 - Number(l.discount_pct || 0) / 100;
const lineAmount = l => Number(l.line_total ?? qtyOf(l) * Number(l.unit_price || 0) * discOf(l));
const CATEGORY_EN = { genuine: 'Genuine', after_market: 'After-Market', used: 'Used' };
const fmtDay = d => new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const r2 = n => Math.round(Number(n || 0) * 100) / 100;
/** 1234.5 → "1,234.50" — the amount exactly as the consent statement gives it (the server words it the same way). */
const consentAmount = n => r2(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** The options a part line offers (server-computed), or null for a line priced as one price. */
/** Labour, parts, and anything else (sublet, fees), shown apart to the customer. */
const KINDS = [
  { key: 'labour', label: 'Labour', icon: '🔧' },
  { key: 'parts', label: 'Parts', icon: '⚙️' },
  { key: 'other', label: 'Other charges', icon: '•' },
];
const kindOf = l => (l.line_type === 'labour' || l.line_type === 'labor' ? 'labour' : l.line_type === 'parts' ? 'parts' : 'other');

function optionsOf(l) {
  if (l.line_type !== 'parts' || !l.options) return null;
  const requested = l.options.requested || [];
  const alternative = l.options.alternative || null;
  return { requested, alternative, choices: [...requested.filter(o => o.usable), ...(alternative ? [alternative] : [])] };
}

export default function EstimateApproval() {
  const { t } = useTranslation();
  const { token } = useParams();
  const [phase, setPhase] = useState('loading'); // loading | ready | invalid | expired | error
  const [estimate, setEstimate] = useState(null);
  const [lines, setLines] = useState([]);
  const [terms, setTerms] = useState(null);
  const [choice, setChoice] = useState({}); // lineId → 'genuine' | 'after_market' | 'used'
  const [decision, setDecision] = useState({}); // job → 'approved' | 'rejected'
  const [agree, setAgree] = useState(false);
  const [banner, setBanner] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setNameState] = useState('');
  const nameTouched = useRef(false);
  const setName = v => { nameTouched.current = true; setNameState(v); };
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/public/estimates/${token}`);
      const json = await res.json().catch(() => ({}));
      if (res.status === 410) { setPhase('expired'); return; }
      if (!res.ok || !json.success) { setPhase('invalid'); return; }
      setEstimate(json.estimate);
      if (!nameTouched.current) setNameState(String(json.estimate?.customer_name || '').trim());
      setLines((json.lines || []).filter(l => l.line_type !== 'discount' || Number(l.line_total || l.unit_price) !== 0));
      setTerms(json.terms || null);
      setPhase('ready');
    } catch {
      setPhase('error');
    }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  const pref = useMemo(() => (Array.isArray(estimate?.parts_preference) && estimate.parts_preference.length
    ? estimate.parts_preference : ['genuine']), [estimate]);
  const catName = useCallback(k => t(`estimates.pub_cat_${k}`, CATEGORY_EN[k] || k), [t]);
  const vatRate = Number(estimate?.vat_rate || 0);
  const supplementary = estimate?.kind === 'supplementary';
  const consentNeeded = !!estimate?.consent_required;

  /** The option picked (or the one it counts at) for a pending part line; never the alternative by default. */
  const selectedOf = useCallback(l => {
    const o = optionsOf(l);
    if (!o) return null;
    const pick = choice[l.id];
    if (pick && o.choices.some(c => c.option === pick)) return pick;
    const counted = l.options.counted;
    if (counted && o.requested.some(c => c.usable && c.option === counted)) return counted;
    return o.requested.find(c => c.usable)?.option || null;
  }, [choice]);

  /** What a line costs as things stand (pending parts: at the option picked). */
  const amountOf = useCallback(l => {
    const o = optionsOf(l);
    if (o && l.customer_status === 'pending') {
      const sel = o.choices.find(c => c.option === selectedOf(l));
      return sel ? qtyOf(l) * sel.price * discOf(l) : 0;
    }
    return lineAmount(l);
  }, [selectedOf]);

  const groups = useMemo(() => {
    const by = new Map();
    for (const l of lines) {
      if (l.line_type === 'discount') continue;
      const k = jobKey(l);
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(l);
    }
    return [...by.entries()].map(([job, rows]) => {
      const pending = rows.filter(l => l.customer_status === 'pending');
      // A part with nothing on offer can only be declined: the job with it too.
      const blocked = pending.filter(l => optionsOf(l) && !optionsOf(l).choices.length);
      const state = pending.length ? 'pending' : rows.some(l => l.customer_status === 'approved') ? 'approved' : 'rejected';
      return { job, rows, pending, blocked, state };
    });
  }, [lines]);
  const open = groups.filter(g => g.state === 'pending');
  const decidedCount = open.filter(g => decision[g.job]).length;
  const allDecided = open.length > 0 && decidedCount === open.length;
  const anyRejected = open.some(g => decision[g.job] === 'rejected');
  const jobCardCreated = estimate?.work_order_id != null;
  const canDecide = !jobCardCreated && !['expired', 'converted', 'rejected'].includes(estimate?.status) && open.length > 0;

  const jobTotal = g => g.rows.reduce((s2, l) => s2 + amountOf(l), 0);
  const approvedLines = open.filter(g => decision[g.job] === 'approved').flatMap(g => g.pending);
  const fixedCost = r2(approvedLines.reduce((s2, l) => s2 + r2(amountOf(l)), 0) * (1 + vatRate / 100));
  const yourSub = groups.reduce((s2, g) => s2 + ((g.state === 'approved' || decision[g.job] === 'approved') ? g.rows.filter(l => l.customer_status !== 'rejected').reduce((a, l) => a + amountOf(l), 0) : 0), 0);
  const consentStatement = amount => t('estimates.pub_consent_statement',
    'I agree to the additional work at the fixed cost of AED {{amount}} (incl. VAT) — supplementary estimate {{n}}.',
    { amount: consentAmount(amount), n: estimate?.estimate_number });

  // All the part types on offer, side by side (client feedback, 9 Dec 2026):
  // the estimate's total in each, and one tap to take that type for every
  // part that has it. Parts not quoted in a type stay at their own choice.
  const CATS = ['genuine', 'after_market', 'used'];
  const pendingParts = open.flatMap(g => g.pending).filter(l => optionsOf(l));
  const offered = CATS.filter(c => pendingParts.some(l => optionsOf(l).requested.some(o => o.usable && o.option === c)));
  const offersType = (l, c) => optionsOf(l)?.requested.some(o => o.usable && o.option === c);
  const totalIn = c => open.flatMap(g => g.pending).reduce((sum, l) => {
    if (!optionsOf(l)) return sum + lineAmount(l);
    const o = optionsOf(l).choices.find(x => x.option === (offersType(l, c) ? c : selectedOf(l)));
    return sum + (o ? qtyOf(l) * o.price * discOf(l) : 0);
  }, 0);
  const allIn = c => pendingParts.filter(l => offersType(l, c)).every(l => selectedOf(l) === c);
  const chooseAll = c => setChoice(prev => {
    const next = { ...prev };
    for (const l of pendingParts) if (offersType(l, c)) next[l.id] = c;
    return next;
  });

  const setJob = (job, d) => { setDecision(prev => ({ ...prev, [job]: prev[job] === d ? undefined : d })); setBanner(''); };

  async function submit() {
    if (!allDecided) { setBanner(t('estimates.pub_decide_all', 'Approve or reject every job before you submit.')); return; }
    if (!agree) { setBanner(t('estimates.pub_accept_terms', 'Please accept the terms and conditions.')); return; }
    if (name.trim().length < 2) { setBanner(t('estimates.pub_name_needed', 'Please type your full name.')); return; }
    const decisions = {};
    const part_options = {};
    for (const g of open) {
      for (const l of g.pending) {
        decisions[l.id] = decision[g.job];
        if (decision[g.job] === 'approved' && optionsOf(l) && selectedOf(l)) part_options[l.id] = selectedOf(l);
      }
    }
    setBusy(true); setBanner('');
    try {
      const body = {
        decisions, part_options, name: name.trim(), accept_terms: true,
        reason: anyRejected ? (reason.trim() || undefined) : undefined,
        ...(consentNeeded && approvedLines.length ? { consent: { agreed: true, name: name.trim(), amount: fixedCost, text: consentStatement(fixedCost) } } : {}),
      };
      const res = await fetch(`${API_BASE}/public/estimates/${token}/submit`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        const more = (json.problems || []).map(p2 => p2.message).filter(Boolean);
        setBanner(more.length ? `${json.message} ${more.join(' ')}` : (json.message || t('estimates.pub_err_decide', 'Could not record your decision. Please try again.')));
        if (res.status === 409) await load();
        return;
      }
      setDone(anyRejected && !approvedLines.length
        ? t('estimates.pub_done_rejected', 'Thank you — your decision is recorded. The workshop will contact you.')
        : t('estimates.pub_done', 'Thank you — your decision is recorded. The workshop will start the approved work.'));
      setDecision({});
      await load();
    } catch {
      setBanner(t('estimates.pub_err_network', 'Network error — please try again.'));
    } finally { setBusy(false); }
  }

  if (phase === 'loading') {
    return <div className="ea-page"><div className="ea-card ea-center"><div className="ea-spinner" aria-hidden />{t('estimates.pub_loading', 'Loading your estimate…')}</div></div>;
  }
  if (phase !== 'ready') {
    const [title, body] = phase === 'expired'
      ? [t('estimates.pub_expired_title', 'This link has expired'), t('estimates.pub_expired_body', 'Ask the workshop to resend your estimate.')]
      : phase === 'invalid'
        ? [t('estimates.pub_invalid_title', 'Link not found'), t('estimates.pub_invalid_body', "This approval link isn't valid. Please contact the workshop for a new one.")]
        : [t('estimates.pub_error_title', 'Something went wrong'), t('estimates.pub_error_body', 'Please refresh the page, or contact the workshop directly.')];
    return <div className="ea-page"><div className="ea-card ea-center"><h1>{title}</h1><p>{body}</p></div></div>;
  }

  return (
    <div className="ea-page">
      <div className="ea-card">
        <div className="ea-header">
          <div className="ea-brandrow">
            <img className="ea-logo" src={FALLBACK_LOGO} alt="Pioneer" />
            <div className="ea-brand">Pioneer Car Service Center</div>
          </div>
          <h1>{supplementary
            ? t('estimates.pub_supp_n', 'Supplementary estimate {{n}}', { n: estimate.estimate_number })
            : t('estimates.pub_estimate_n', 'Estimate {{n}}', { n: estimate.estimate_number })}</h1>
          <div className="ea-meta">
            {estimate.customer_name && <span>{estimate.customer_name}</span>}
            {estimate.vehicle_plate && <span className="ea-plate">{estimate.vehicle_plate}</span>}
          </div>
        </div>

        {done && <div className="ea-banner ea-banner-ok" role="status">{done}</div>}
        {!done && jobCardCreated && <div className="ea-banner ea-banner-ok">{t('estimates.pub_jc_created', 'Every item has been decided. The approved work is on your job card — the workshop has been notified and will begin work.')}</div>}
        {!done && !jobCardCreated && estimate.status === 'rejected' && <div className="ea-banner ea-banner-warn">{t('estimates.pub_rejected', "You've declined this estimate. No job card was created. Contact the workshop if you'd like to discuss it.")}</div>}
        {canDecide && (
          <p className="ea-instructions">{t('estimates.pub_instructions_jobs', 'Approve or reject each job. When every job is decided, accept the terms and submit — the workshop only starts the jobs you approve.')}</p>
        )}

        {canDecide && offered.length > 1 && (
          <section className="ea-compare" aria-labelledby="ea-compare-title">
            <h2 id="ea-compare-title" className="ea-compare-title">{t('estimates.pub_compare_title', 'Your estimate in each part type')}</h2>
            <p className="ea-compare-hint">{t('estimates.pub_compare_hint', 'Pick the part type you prefer — it is chosen for every part below. You can still change a single part, then approve or reject each job.')}</p>
            <div className="ea-compare-grid">
              {offered.map(c => {
                const on = allIn(c);
                return (
                  <button key={c} type="button" className={`ea-compare-card ea-compare-${c}${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => chooseAll(c)}>
                    <span className="ea-compare-name">{catName(c)}</span>
                    <span className="ea-compare-total">{fmt(totalIn(c) * (1 + vatRate / 100))}</span>
                    <span className="ea-compare-vat">{t('estimates.pub_incl_vat', 'incl. VAT')}</span>
                    <span className="ea-compare-pick">{on ? t('estimates.pub_compare_chosen', '✓ Chosen') : t('estimates.pub_compare_choose', 'Choose {{type}}', { type: catName(c) })}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {groups.map(g => {
          const d = decision[g.job];
          const mayApprove = !g.blocked.length;
          return (
            <section key={g.job} className={`ea-job${d === 'approved' ? ' ea-job-picked' : ''}`}>
              <div className="ea-job-head">
                <h2 className="ea-job-title">{g.job}
                  {/* Every part of the job in one type: the type beside the job, no choice per part */}
                  {(() => {
                    const typesOfLine = l => CATS.filter(c => String(l.part_type || '').split(',').includes(c));
                    const parts = g.rows.filter(l => l.line_type === 'parts');
                    const one = parts.length && parts.every(l => typesOfLine(l).length === 1 && typesOfLine(l)[0] === typesOfLine(parts[0])[0]) ? typesOfLine(parts[0])[0] : null;
                    return one ? <> <span className={`ea-tag ea-tag-${one}`}>{catName(one)}</span></> : null; })()}
                </h2>
                <div className="ea-job-totals"><span><b>{fmt(jobTotal(g))}</b></span></div>
              </div>
              {/* Labour and parts apart (9 Dec 2026: "the customer cannot tell the labour price from the parts") */}
              {KINDS.map(k => {
                const rows = g.rows.filter(l => kindOf(l) === k.key);
                if (!rows.length) return null;
                return (
                  <div key={k.key} className={`ea-kind ea-kind-${k.key}`}>
                    <div className="ea-kind-head">
                      <span className="ea-kind-name"><span className="ea-kind-icon" aria-hidden="true">{k.icon}</span>{t(`estimates.pub_kind_${k.key}`, k.label)}</span>
                      <span className="ea-kind-sum">{fmt(rows.reduce((a, l) => a + amountOf(l), 0))}</span>
                    </div>
                    {rows.map(l => (
                      <LineRow key={l.id} t={t} line={l} catName={catName} canChoose={canDecide && g.state === 'pending' && d !== 'rejected'}
                        selected={optionsOf(l) ? selectedOf(l) : null} amount={amountOf(l)}
                        onSelect={opt => setChoice(c => ({ ...c, [l.id]: opt }))} />
                    ))}
                  </div>
                );
              })}
              {g.state !== 'pending' ? (
                <div className={`ea-decided ea-decided-${g.state}`}>{g.state === 'approved' ? t('estimates.pub_job_approved', '✓ Job approved') : t('estimates.pub_job_rejected', '✕ Job rejected')}</div>
              ) : canDecide && (
                <>
                  {!mayApprove && <p className="ea-line-note">{t('estimates.pub_job_blocked', 'A part of this job is not available in the types you asked for — the job can only be rejected; the workshop will contact you.')}</p>}
                  <div className="ea-line-actions">
                    <button type="button" className={`ea-btn ea-btn-reject${d === 'rejected' ? ' is-on' : ''}`} aria-pressed={d === 'rejected'} disabled={busy} onClick={() => setJob(g.job, 'rejected')}>
                      {d === 'rejected' ? t('estimates.pub_rejected_mark', '✕ Rejected') : t('estimates.pub_reject_job', 'Reject job')}
                    </button>
                    <button type="button" className={`ea-btn ea-btn-approve${d === 'approved' ? ' is-on' : ''}`} aria-pressed={d === 'approved'} disabled={busy || !mayApprove} onClick={() => setJob(g.job, 'approved')}>
                      {d === 'approved' ? t('estimates.pub_approved_mark', '✓ Approved') : t('estimates.pub_approve_job', 'Approve job')}
                    </button>
                  </div>
                </>
              )}
            </section>
          );
        })}

        <div className="ea-totals">
          {(() => {
            // What the customer is taking (decided or approved jobs; while
            // nothing is decided, everything at the types chosen), by kind.
            const taking = groups.filter(g => g.state === 'approved' || decision[g.job] === 'approved');
            const basis = (taking.length ? taking : groups.filter(g => g.state === 'pending'))
              .flatMap(g => g.rows.filter(l => l.customer_status !== 'rejected'));
            const sums = KINDS.map(k => ({ ...k, sum: basis.filter(l => kindOf(l) === k.key).reduce((a, l) => a + amountOf(l), 0) }))
              .filter(k => k.sum !== 0);
            const sub = sums.reduce((a, k) => a + k.sum, 0);
            return (
              <div className="ea-breakdown">
                <div className="ea-breakdown-title">{taking.length ? t('estimates.pub_breakdown_yours', 'Your approved work') : t('estimates.pub_breakdown', 'Price breakdown')}</div>
                {sums.map(k => (
                  <div key={k.key} className={`ea-bd-row ea-bd-${k.key}`}><span><span className="ea-kind-icon" aria-hidden="true">{k.icon}</span>{t(`estimates.pub_kind_${k.key}_total`, `${k.label} total`)}</span><span>{fmt(k.sum)}</span></div>
                ))}
                <div className="ea-bd-row"><span>{t('estimates.pub_vat', 'VAT {{r}}%', { r: vatRate })}</span><span>{fmt(sub * vatRate / 100)}</span></div>
              </div>
            );
          })()}
          <div><span>{t('estimates.pub_quoted_total', 'Quoted total')}</span><span>{fmt(estimate.total_amount)}</span></div>
          <div className="ea-total-grand"><span>{t('estimates.pub_your_total', 'Your total (incl. VAT)')}</span><span>{fmt(yourSub * (1 + vatRate / 100))}</span></div>
        </div>

        {canDecide && (
          <div className="ea-submit">
            <div className="ea-progress">{t('estimates.pub_progress', '{{a}} of {{b}} jobs decided', { a: decidedCount, b: open.length })}</div>
            {anyRejected && (
              <label className="ea-name-field">
                {t('estimates.pub_reason', 'If you reject anything, please tell us why (optional)')}
                <input value={reason} onChange={e => setReason(e.target.value)} placeholder={t('estimates.pub_reason_ph', 'e.g. too expensive, will do it later')} maxLength={500} />
              </label>
            )}
            <div className="ea-terms">
              <div className="ea-terms-title">{t('estimates.pub_terms', 'Terms and conditions')}</div>
              <div className="ea-terms-text">{terms?.text}</div>
              {consentNeeded && approvedLines.length > 0 && <div className="ea-terms-text"><b>{consentStatement(fixedCost)}</b></div>}
            </div>
            <label className="ea-consent-check">
              <input type="checkbox" checked={agree} onChange={e => setAgree(e.target.checked)} disabled={busy} />
              <span>{t('estimates.pub_terms_accept', 'I have read and accept the terms and conditions.')}</span>
            </label>
            <label className="ea-name-field">
              {t('estimates.pub_name_full', 'Your full name')}
              <input value={name} onChange={e => setName(e.target.value)} placeholder={t('estimates.pub_name_ph', 'Full name')} autoComplete="name" />
            </label>
            {banner && <div className="ea-banner ea-banner-warn" role="alert">{banner}</div>}
            <button type="button" className="ea-btn ea-btn-approve ea-btn-block" disabled={busy || !allDecided || !agree || name.trim().length < 2} onClick={submit}
              title={!allDecided ? t('estimates.pub_decide_all', 'Approve or reject every job before you submit.') : undefined}>
              {busy ? '…' : t('estimates.pub_submit', 'Submit my decision')}
            </button>
          </div>
        )}
        {terms?.accepted_at && !canDecide && (
          <p className="ea-valid">{t('estimates.pub_terms_done', 'Terms accepted by {{name}}.', { name: terms.accepted_name || '' })}</p>
        )}
      </div>
    </div>
  );
}

/** One line of a job: what it is and its price; a part with a choice of type shows the options. */
function LineRow({ t, line: l, catName, canChoose, selected, amount, onSelect }) {
  const pending = l.customer_status === 'pending';
  const qty = qtyOf(l);
  const o = optionsOf(l);
  const showChoice = !!o && pending && canChoose && (o.choices.length > 1 || !!o.alternative);
  const decidedTag = !pending && o && l.part_option ? catName(l.part_option) : null;
  return (
    <div className={`ea-line ea-line-${l.customer_status}`}>
      <div className="ea-line-top">
        <div className="ea-line-main">
          <div className="ea-line-desc">{l.description}{qty > 1 && <span className="ea-line-qty"> × {qty}</span>}</div>
          {decidedTag && <div className="ea-line-tags"><span className={`ea-tag ea-tag-${l.part_option}`}>{decidedTag}</span></div>}
        </div>
        {!showChoice && <div className="ea-line-price">{o && pending && !o.choices.length ? t('estimates.pub_not_available', 'Not available') : fmt(amount)}</div>}
      </div>
      {showChoice && (
        <div className="ea-opts" role="radiogroup" aria-label={t('estimates.pub_choose_type', 'Choose the part type')}>
          {[...o.requested, ...(o.alternative ? [{ ...o.alternative, usable: true, isAlt: true }] : [])].map(c => (
            <label key={c.option} className={`ea-opt${selected === c.option ? ' ea-opt-on' : ''}${c.usable ? '' : ' ea-opt-na'}${c.isAlt ? ' ea-opt-alt' : ''}`}>
              <input type="radio" name={`opt-${l.id}`} value={c.option} checked={selected === c.option} disabled={!c.usable} onChange={() => onSelect(c.option)} />
              <span className="ea-opt-radio" aria-hidden />
              <span className="ea-opt-label">{c.isAlt ? t('estimates.pub_alt_short', '{{cat}} (alternative)', { cat: catName(c.option) }) : catName(c.option)}</span>
              {c.usable
                ? <span className="ea-opt-price">{fmt(c.price * qty * (1 - Number(l.discount_pct || 0) / 100))}</span>
                : <span className="ea-opt-unavail">{t('estimates.pub_not_available', 'Not available')}</span>}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
