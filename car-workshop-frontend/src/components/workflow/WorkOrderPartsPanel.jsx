/**
 * WorkOrderPartsPanel — the work order's "Parts" tab (9 Dec 2026: "make the
 * storekeeper easy to open the work order and update the parts").
 *
 * Everything the Store does for one job, on the job:
 *   1. the estimate's part lines still to price → "Price the parts" opens
 *      the estimate (the pricing itself is done there, per part type);
 *   2. the parts requested on the job cards (MRN lines) → Issue (with the
 *      unit cost) or Not available (with the expected date), the same
 *      PATCH /workflow/requisition-items/:id the Store page uses.
 *
 * Data: the workflow payload the page already has (wf.job_cards[].parts,
 * wf.estimates, wf.estimate.pricing). After a change it asks the page to
 * reload (onChanged) and shows the line's new state at once.
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Package, CheckCircle, Calendar, Xmark, Check, Page, WarningTriangle, Refresh } from 'iconoir-react';
import api from '../../lib/api';
import { canDo } from '../../lib/permissions';

const ymd = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); return ymd(d); };

export default function WorkOrderPartsPanel({ wf, user, onChanged }) {
  const { t } = useTranslation();
  const mayIssue = canDo(user, 'store.issue');
  const mayPrice = canDo(user, 'estimate.price_parts') || mayIssue;
  const [local, setLocal] = useState({});     // id → patched fields, until the reload arrives
  const [open, setOpen] = useState({});       // id → 'issue' | 'na'
  const [cost, setCost] = useState({});
  const [date, setDate] = useState({});
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState(null);

  const lines = useMemo(() => (wf?.job_cards || []).flatMap(jc => (jc.parts || []).map(p => ({
    ...p, ...(local[p.id] || {}), job_card_number: jc.job_card_number, job_card_title: jc.title,
  }))), [wf, local]);

  const toPrice = useMemo(() => {
    const est = wf?.estimate;
    const list = [];
    if (est && est.status === 'draft' && est.pricing?.unpricedParts > 0) list.push({ id: est.id, number: est.estimate_number, n: est.pricing.unpricedParts, of: est.pricing.partLines });
    for (const s of wf?.supplementary_estimates || []) {
      if (s.status === 'draft' && s.pricing?.unpricedParts > 0) list.push({ id: s.id, number: s.estimate_number, n: s.pricing.unpricedParts, of: s.pricing.partLines, supp: true });
    }
    return list;
  }, [wf]);
  const draftEstimates = (wf?.estimates || []).filter(e => e.status === 'draft' && !toPrice.some(x => x.id === e.id));

  if (!wf) return <section className="wojc"><p className="jt-empty"><Refresh width={14} height={14} /> {t('common.loading', 'Loading…')}</p></section>;

  const waiting = lines.filter(l => !['issued', 'cancelled', 'returned'].includes(l.status));
  const done = lines.filter(l => l.status === 'issued');

  const patch = async (line, body, ok) => {
    setBusy(line.id); setMsg(null);
    try {
      const r = await api.patch(`/workflow/requisition-items/${line.id}`, body);
      if (r?.success) {
        setLocal(s => ({ ...s, [line.id]: body.availability === 'available'
          ? { availability: 'available', status: 'issued', quantity_issued: line.quantity_requested }
          : { availability: 'not_available', expected_date: body.expected_date } }));
        setOpen(o => ({ ...o, [line.id]: null }));
        setMsg({ tone: 'ok', text: ok });
        onChanged?.();
      } else setMsg({ tone: 'err', text: r?.message || t('store.update_failed', 'Could not update the part.') });
    } catch {
      setMsg({ tone: 'err', text: t('store.network_error', 'Network error — check the connection and try again.') });
    } finally { setBusy(null); }
  };

  const state = (l) => {
    if (l.status === 'issued') return <span className="wop-badge ok"><CheckCircle width={12} height={12} /> {t('wop.issued', 'Issued')}</span>;
    if (l.availability === 'not_available') return <span className="wop-badge warn"><Calendar width={12} height={12} /> {l.expected_date ? t('wop.expected', 'Expected {{d}}', { d: String(l.expected_date).slice(0, 10) }) : t('wop.not_available', 'Not available')}</span>;
    return <span className="wop-badge new">{t('wop.to_check', 'To check')}</span>;
  };

  return (
    <section className="wojc wop">
      {msg && <p className={`wop-msg ${msg.tone}`}>{msg.tone === 'err' ? <WarningTriangle width={15} height={15} /> : <CheckCircle width={15} height={15} />} {msg.text}</p>}

      {/* 1. The estimate's parts to price */}
      <div className="wop-card">
        <h3 className="wop-h"><Page width={17} height={17} /> {t('wop.price_title', 'Parts to price on the estimate')}</h3>
        {toPrice.length === 0 && draftEstimates.length === 0 && (
          <p className="wop-empty">{wf.estimate
            ? t('wop.all_priced', 'Every part on the estimate is priced.')
            : t('wop.no_estimate', 'No estimate yet — the parts come to the Store when the advisor raises it.')}</p>
        )}
        <ul className="wop-est">
          {toPrice.map(e => (
            <li key={e.id}>
              <span><b dir="ltr">{e.number}</b>{e.supp ? ` · ${t('wop.supplementary', 'supplementary')}` : ''}</span>
              <span className="wop-badge warn">{t('wop.n_to_price', '{{n}} of {{of}} part lines to price', { n: e.n, of: e.of })}</span>
              {mayPrice && <Link className="wop-btn primary" to={`/estimates?id=${e.id}`}><Package width={15} height={15} /> {t('wop.price_btn', 'Price the parts')}</Link>}
            </li>
          ))}
          {draftEstimates.map(e => (
            <li key={e.id}>
              <span><b dir="ltr">{e.estimate_number}</b> · {t('wop.draft', 'draft')}</span>
              <Link className="wop-btn" to={`/estimates?id=${e.id}`}>{t('wop.open_estimate', 'Open the estimate')}</Link>
            </li>
          ))}
        </ul>
      </div>

      {/* 2. The parts requested on the job cards */}
      <div className="wop-card">
        <h3 className="wop-h"><Package width={17} height={17} /> {t('wop.req_title', 'Parts requested (MRN)')}
          <span className="wop-count">{waiting.length} {t('wop.waiting', 'waiting')} · {done.length} {t('wop.issued_l', 'issued')}</span>
        </h3>
        {lines.length === 0 ? (
          <p className="wop-empty">{t('wop.no_mrn', 'No parts requested yet. The request (MRN) is raised when the customer approves the estimate.')}</p>
        ) : (
          <ul className="wop-lines">
            {[...waiting, ...done].map(l => {
              const isBusy = busy === l.id;
              const mode = open[l.id];
              const canAct = mayIssue && l.status !== 'issued';
              return (
                <li key={l.id} className={`wop-line${l.status === 'issued' ? ' is-done' : ''}`}>
                  <div className="wop-line-top">
                    <div className="wop-part">
                      <b>{Number(l.quantity_requested) || 1}×</b> {l.description}
                      {l.part_number && <span className="wop-pn" dir="ltr">{l.part_number}</span>}
                      <div className="wop-meta"><span dir="ltr">{l.req_number}</span> · <span dir="ltr">{l.job_card_number}</span>{l.job_card_title ? ` · ${l.job_card_title}` : ''}</div>
                    </div>
                    {state(l)}
                  </div>
                  {canAct && !mode && (
                    <div className="wop-actions">
                      <button type="button" className="wop-btn ok" disabled={isBusy} onClick={() => setOpen(o => ({ ...o, [l.id]: 'issue' }))}><Check width={15} height={15} /> {t('wop.issue', 'Issue')}</button>
                      <button type="button" className="wop-btn" disabled={isBusy} onClick={() => { setDate(d => ({ ...d, [l.id]: d[l.id] || tomorrow() })); setOpen(o => ({ ...o, [l.id]: 'na' })); }}><Calendar width={15} height={15} /> {t('wop.not_available_btn', 'Not available')}</button>
                    </div>
                  )}
                  {canAct && mode === 'issue' && (
                    <div className="wop-actions">
                      <label className="wop-field">{t('wop.unit_cost', 'Unit cost (optional)')}
                        <input type="number" min="0" step="0.01" value={cost[l.id] ?? ''} onChange={e => setCost(c => ({ ...c, [l.id]: e.target.value }))} />
                      </label>
                      <button type="button" className="wop-btn ok" disabled={isBusy}
                        onClick={() => patch(l, { availability: 'available', ...(cost[l.id] !== undefined && cost[l.id] !== '' ? { unit_cost: cost[l.id] } : {}) }, t('wop.issued_ok', 'Issued to the job card.'))}>
                        {isBusy ? <Refresh width={15} height={15} className="wb-spin" /> : <Check width={15} height={15} />} {t('wop.confirm_issue', 'Confirm issue')}
                      </button>
                      <button type="button" className="wop-btn ghost" onClick={() => setOpen(o => ({ ...o, [l.id]: null }))}><Xmark width={15} height={15} /></button>
                    </div>
                  )}
                  {canAct && mode === 'na' && (
                    <div className="wop-actions">
                      <label className="wop-field">{t('wop.expected_date', 'Expected delivery')}
                        <input type="date" min={ymd()} value={date[l.id] || ''} onChange={e => setDate(d => ({ ...d, [l.id]: e.target.value }))} />
                      </label>
                      <button type="button" className="wop-btn warn" disabled={isBusy || !date[l.id]}
                        onClick={() => patch(l, { availability: 'not_available', expected_date: date[l.id] }, t('wop.na_ok', 'Marked not available — the floor is told the date.'))}>
                        {t('wop.save', 'Save')}
                      </button>
                      <button type="button" className="wop-btn ghost" onClick={() => setOpen(o => ({ ...o, [l.id]: null }))}><Xmark width={15} height={15} /></button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {mayIssue && <p className="wop-foot"><Link to="/store">{t('wop.all_store', 'All jobs in the Store queue →')}</Link></p>}
      </div>
    </section>
  );
}
