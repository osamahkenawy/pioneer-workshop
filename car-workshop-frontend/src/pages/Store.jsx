/**
 * Store — the storekeeper's queue (Step 6, materials).
 *
 *   GET   /api/workflow/store/queue            requisition lines
 *   GET   /api/estimates?view=parts_to_price   estimates with part lines to price
 *   PATCH /api/workflow/requisition-items/:id  { availability: 'available', unit_cost? }
 *                                              { availability: 'not_available', expected_date }
 *
 * Requisitions: each line raised by a technician is checked against the
 * shelf. On the shelf → issued to the job card. Not on the shelf → the
 * expected delivery date is recorded, the floor is alerted 24 h before it,
 * and on (or after) that date the line comes back here as "Re-check now".
 *
 * Parts to price: draft estimates with a part line the Store has still to
 * price — a category of the customer's parts preference (Genuine /
 * After-Market / Used) neither priced nor marked not available. Each shows
 * the categories asked for; the pricing itself (availability, price,
 * quantity, delivery, an alternative) is done on the estimate.
 */
import { useState, useEffect, useCallback, useContext, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Refresh, CheckCircle, WarningTriangle, Calendar, Package,
  NavArrowRight, Bell, Hourglass, Search, Car, Xmark, User, Clock, Check,
} from 'iconoir-react';
import api from '../lib/api';
import Toast, { useToast } from '../components/Toast';
import { categoryLabel, preferenceOf } from '../components/NewEstimateModal';
import { AuthContext } from '../context/AuthContext';
// Integrations hub: stock, price and ETA from the parts vendors (Sandbox in the demo).
import VendorCheckDialog from '../components/integrations/VendorCheckDialog';
import './Store.css';
import { serverTime } from '../lib/serverTime';

const POLL_MS = 60000;

/* Mirrors userInGroups(user, ['storekeeper']) in the backend (lib/workflow.js):
 * the Store group plus managers and the owner. The server stays the judge —
 * this only decides whether to show the action buttons or a view-only note. */
const STORE_ROLES = ['admin', 'super_admin', 'part_advisor', 'general_manager', 'workshop_manager'];
const STORE_SLUGS = ['storekeeper', 'part_advisor', 'general_manager', 'workshop_manager'];
function canActOnStore(user) {
  if (!user) return false;
  if (user.is_owner === 1 || user.is_owner === true) return true;
  return STORE_ROLES.includes(user.role) || STORE_SLUGS.includes(user.role_slug);
}

/* Local calendar day as YYYY-MM-DD (not toISOString, which is UTC and is
 * yesterday for most of the morning in the Gulf). */
function ymdLocal(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return ymdLocal(new Date(y, m - 1, d + n));
}
function fmtDay(ymd, lang) {
  if (!ymd) return '';
  const [y, m, d] = String(ymd).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return String(ymd);
  return new Date(y, m - 1, d).toLocaleDateString(lang || undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}
function fmtStamp(s, lang) {
  if (!s) return '';
  const str = String(s);
  const d = serverTime(str);
  return Number.isNaN(d.getTime()) ? str : d.toLocaleString(lang || undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/* What the Store has to do with a line. */
function lineState(item, today) {
  if (item.availability === 'not_available') {
    const exp = item.expected_date ? String(item.expected_date).slice(0, 10) : '';
    return exp && exp <= today ? 'recheck' : 'waiting';
  }
  return 'check';
}
const STATE_RANK = { recheck: 0, check: 1, waiting: 2 };

export default function Store() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { user } = useContext(AuthContext);
  const canAct = canActOnStore(user);
  const { toasts, showToast } = useToast();

  const [search, setSearch] = useState('');
  const [items, setItems] = useState([]);
  const [estimates, setEstimates] = useState([]);
  const [issued, setIssued] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [panel, setPanel] = useState({});                // itemId → 'issue' | 'na'
  const [cost, setCost] = useState({});                  // itemId → unit cost text
  const [dates, setDates] = useState({});                // itemId → YYYY-MM-DD
  const [busy, setBusy] = useState(null);
  const [today, setToday] = useState(() => ymdLocal());
  const [vendorFor, setVendorFor] = useState(null);        // requisition line in the vendor check

  const load = useCallback(async () => {
    try {
      const [res, est] = await Promise.all([
        api.get('/workflow/store/queue'),
        api.get('/estimates?view=parts_to_price&limit=100').catch(() => null),
      ]);
      if (res.success) {
        setItems(res.data?.items || []);
        setIssued(res.data?.issued || []);
        setEstimates(est?.success ? est.estimates || [] : []);
        setLoadError('');
      } else {
        setLoadError(res.message || t('store.load_failed', 'Could not load the Store queue.'));
      }
    } catch {
      setLoadError(t('store.network_error', 'Network error — check the connection and try again.'));
    } finally {
      setLoading(false);
      setToday(ymdLocal());
    }
  }, [t]);

  useEffect(() => {
    load();
    const id = setInterval(load, POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  /* ── derived ── */
  const withState = useMemo(
    () => items.map(i => ({ ...i, _state: lineState(i, today) })),
    [items, today]
  );
  const counts = useMemo(() => ({
    all: withState.length,
    check: withState.filter(i => i._state === 'check').length,
    recheck: withState.filter(i => i._state === 'recheck').length,
    waiting: withState.filter(i => i._state === 'waiting').length,
  }), [withState]);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const visible = withState.filter(i => {
      if (!q) return true;
      const flat = q.replace(/[\s\-/]/g, '');
      return [i.description, i.part_number, i.work_order_number, i.plate_number, i.job_card_number, i.req_number, i.requested_by_name, i.customer_name, i.make, i.model]
        .some(v => String(v || '').toLowerCase().includes(q))
        || (flat.length >= 2 && String(i.plate_number || '').toLowerCase().replace(/[\s\-/]/g, '').includes(flat));
    });
    const map = new Map();
    for (const i of visible) {
      const key = i.work_order_id;
      if (!map.has(key)) {
        map.set(key, {
          work_order_id: i.work_order_id, work_order_number: i.work_order_number,
          plate_number: i.plate_number, car: [i.make, i.model, i.year].filter(Boolean).join(' '),
          customer_name: i.customer_name, mrns: new Set(), newest: '', lines: [], rank: 9,
        });
      }
      const g = map.get(key);
      g.lines.push(i);
      if (i.req_number) g.mrns.add(i.req_number);
      if (String(i.requested_at || '') > g.newest) g.newest = String(i.requested_at || '');
      g.rank = Math.min(g.rank, STATE_RANK[i._state]);
    }
    const list = [...map.values()].map(g => ({ ...g, mrns: [...g.mrns] }));
    list.forEach(g => g.lines.sort((a, b) => STATE_RANK[a._state] - STATE_RANK[b._state]));
    // The newest work order first (9 Dec 2026: "show the new work order first").
    return list.sort((a, b) => (a.newest < b.newest ? 1 : a.newest > b.newest ? -1 : a.rank - b.rank));
  }, [withState, search]);

  // One page (9 Dec 2026: "the storekeeper should see all his requests in one
  // single page"): what to issue now, what to price, what is on order, what
  // went out — each a section, one search for all of them.
  const splitGroups = (keep) => groups
    .map(g => ({ ...g, lines: g.lines.filter(keep) }))
    .filter(g => g.lines.length);
  const todoGroups = splitGroups(i => i._state !== 'waiting');
  const waitingGroups = splitGroups(i => i._state === 'waiting');
  const qAll = search.trim().toLowerCase();
  const qFlat = qAll.replace(/[\s\-/]/g, '');
  const matches = (...vals) => !qAll || vals.some(v => String(v || '').toLowerCase().includes(qAll))
    || (qFlat.length >= 2 && vals.some(v => String(v || '').toLowerCase().replace(/[\s\-/]/g, '').includes(qFlat)));
  const pricing = [...estimates]
    .filter(e => matches(e.estimate_number, e.customer_full_name, e.customer_name, e.plate_number, e.vehicle_plate, e.work_order_number, e.intake_work_order_number))
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const issuedShown = issued.filter(r => matches(r.description, r.part_number, r.work_order_number, r.plate_number, r.req_number, r.customer_name, r.job_card_number));
  const jump = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  /* ── actions ── */
  const openPanel = (item, kind) => {
    setPanel(p => ({ ...p, [item.id]: p[item.id] === kind ? null : kind }));
    if (kind === 'na' && !dates[item.id]) {
      const exp = item.expected_date ? String(item.expected_date).slice(0, 10) : '';
      setDates(d => ({ ...d, [item.id]: exp && exp > today ? exp : addDays(today, 1) }));
    }
  };
  const closePanel = (id) => setPanel(p => ({ ...p, [id]: null }));

  const patch = async (item, body, okMsg) => {
    setBusy(item.id);
    try {
      const res = await api.patch(`/workflow/requisition-items/${item.id}`, body);
      if (res.success) {
        showToast(okMsg, 'success');
        closePanel(item.id);
        setCost(c => ({ ...c, [item.id]: '' }));
        await load();
      } else {
        showToast(res.message || t('store.update_failed', 'Could not update the part.'), 'error', 5500);
        if (res.status === 409) load();
      }
    } catch {
      showToast(t('store.network_error', 'Network error — check the connection and try again.'), 'error');
    } finally {
      setBusy(null);
    }
  };

  const issue = (item) => {
    const raw = String(cost[item.id] ?? '').trim();
    if (raw !== '' && (!Number.isFinite(Number(raw)) || Number(raw) < 0)) {
      showToast(t('store.bad_cost', 'Unit cost must be a number, 0 or more.'), 'error');
      return;
    }
    const body = { availability: 'available' };
    if (raw !== '') body.unit_cost = Number(raw);
    patch(item, body, t('store.issued_toast', { qty: Number(item.quantity_requested) || 1, part: item.description, defaultValue: 'Issued {{qty}} × {{part}}' }));
  };

  const notAvailable = (item) => {
    const date = dates[item.id];
    if (!date) { showToast(t('store.date_required', 'Pick the expected arrival date.'), 'error'); return; }
    if (date < today) { showToast(t('store.date_past', 'The expected date cannot be in the past.'), 'error'); return; }
    patch(item, { availability: 'not_available', expected_date: date },
      t('store.eta_toast', { date: fmtDay(date, lang), defaultValue: 'Recorded — expected {{date}}. The floor is alerted 24 h before.' }));
  };

  /* ── pieces ── */
  const stateBadge = (i) => {
    if (i._state === 'recheck') {
      return (
        <span className="st-badge st-badge-recheck">
          <WarningTriangle width={12} height={12} /> {t('store.recheck_now', 'Re-check now')}
        </span>
      );
    }
    if (i._state === 'waiting') {
      return (
        <span className="st-badge st-badge-waiting">
          <Hourglass width={12} height={12} /> {t('store.not_available', 'Not available')}
        </span>
      );
    }
    return (
      <span className="st-badge st-badge-check">
        <Search width={12} height={12} /> {t('store.needs_check', 'Check the shelf')}
      </span>
    );
  };

  const etaLine = (i) => {
    if (i.availability !== 'not_available' || !i.expected_date) return null;
    const exp = String(i.expected_date).slice(0, 10);
    const overdue = exp < today;
    return (
      <div className={`st-eta${i._state === 'recheck' ? ' st-eta-hot' : ''}`}>
        <span>
          <Calendar width={13} height={13} />
          {exp === today
            ? t('store.expected_today', 'Expected today')
            : overdue
              ? t('store.expected_overdue', { date: fmtDay(exp, lang), defaultValue: 'Was expected {{date}}' })
              : t('store.expected_on', { date: fmtDay(exp, lang), defaultValue: 'Expected {{date}}' })}
        </span>
        <span className="st-alert">
          <Bell width={13} height={13} />
          {i.eta_alerted_at
            ? t('store.alert_sent', { when: fmtStamp(i.eta_alerted_at, lang), defaultValue: 'Floor alerted {{when}}' })
            : t('store.alert_due', { date: fmtDay(addDays(exp, -1), lang), defaultValue: '24 h alert due {{date}}' })}
        </span>
      </div>
    );
  };


  const renderGroups = (list) => (
            <div className="st-groups">
              {list.map(g => (
                <section key={g.work_order_id} className={`st-group${g.rank === 0 ? ' st-group-hot' : ''}`}>
                  <header className="st-group-head st-mrn-head">
                    <div className="st-mrn-left">
                      <div className="st-mrn-no">
                        <Package width={16} height={16} />
                        {g.mrns.length ? g.mrns.join(', ') : t('store.mrn', 'MRN')}
                        {g.newest && (Date.now() - serverTime(g.newest).getTime()) < 24 * 3600 * 1000 && <span className="st-new">{t('store.new', 'New')}</span>}
                      </div>
                      <div className="st-mrn-meta">
                        <b dir="ltr">{g.work_order_number}</b>
                        {g.plate_number && <span className="st-plate"><Car width={13} height={13} /> <span dir="ltr">{g.plate_number}</span></span>}
                        {g.car && <span>{g.car}</span>}
                        {g.customer_name && <span className="st-mrn-cust">{g.customer_name}</span>}
                        {g.newest && <span className="st-nowrap"><Clock width={12} height={12} /> {fmtStamp(g.newest, lang)}</span>}
                      </div>
                    </div>
                    <div className="st-mrn-right">
                      <span className="st-group-n">
                        {t('store.lines_count', { count: g.lines.length, defaultValue: '{{count}} line(s)' })}
                      </span>
                      <Link to={`/work-orders/${g.work_order_id}?tab=parts`} className="st-open-wo">
                        {t('store.open_wo', 'Open work order')} <NavArrowRight width={14} height={14} />
                      </Link>
                    </div>
                  </header>

                  <ul className="st-lines">
                    {g.lines.map(i => {
                      const open = panel[i.id];
                      const isBusy = busy === i.id;
                      return (
                        <li key={i.id} className={`st-line st-line-${i._state}`}>
                          <div className="st-line-top">
                            <div className="st-line-main">
                              <div className="st-part">
                                <span className="st-qty">{Number(i.quantity_requested) || 1}×</span> {i.description}
                                {i.part_number && <span className="st-pn">{i.part_number}</span>}
                              </div>
                              <div className="st-meta">
                                <Link to={`/work-orders/${i.work_order_id}?tab=parts`} className="st-meta-link">
                                  {i.job_card_number}{i.job_card_title ? ` · ${i.job_card_title}` : ''}
                                </Link>
                                <span>· {i.req_number}</span>
                                {i.requested_by_name && <span>· {i.requested_by_name}</span>}
                                {i.requested_at && <span className="st-nowrap">· <Clock width={11} height={11} /> {fmtStamp(i.requested_at, lang)}</span>}
                              </div>
                            </div>
                            {stateBadge(i)}
                          </div>

                          {etaLine(i)}

                          {canAct && (
                            <div className="st-actions">
                              <button type="button" className={`st-btn st-btn-issue${open === 'issue' ? ' is-on' : ''}`}
                                disabled={isBusy} onClick={() => openPanel(i, 'issue')}>
                                <CheckCircle width={15} height={15} /> {t('store.on_shelf', 'On the shelf — Issue')}
                              </button>
                              <button type="button" className={`st-btn st-btn-na${open === 'na' ? ' is-on' : ''}`}
                                disabled={isBusy} onClick={() => openPanel(i, 'na')}>
                                <Calendar width={15} height={15} />
                                {i.availability === 'not_available'
                                  ? t('store.change_date', 'Still not here — new date')
                                  : t('store.not_on_shelf', 'Not available')}
                              </button>
                              <button type="button" className="st-btn st-btn-ghost" disabled={isBusy} onClick={() => setVendorFor(i)}>
                                <Package width={15} height={15} /> {t('store.check_vendors', 'Check vendors')}
                              </button>
                            </div>
                          )}

                          {canAct && open === 'issue' && (
                            <div className="st-panel st-panel-issue">
                              <label className="st-field">
                                <span>{t('store.unit_cost', 'Unit cost (optional)')}</span>
                                <input type="number" inputMode="decimal" min="0" step="0.01" className="st-input"
                                  value={cost[i.id] ?? ''} placeholder="0.00"
                                  onChange={e => setCost(c => ({ ...c, [i.id]: e.target.value }))} />
                              </label>
                              <div className="st-panel-actions">
                                <button type="button" className="st-btn st-btn-ghost" onClick={() => closePanel(i.id)}>
                                  {t('store.cancel', 'Cancel')}
                                </button>
                                <button type="button" className="st-btn st-btn-primary" disabled={isBusy} onClick={() => issue(i)}>
                                  {isBusy ? <span className="st-spin" /> : <CheckCircle width={15} height={15} />}
                                  {t('store.issue_confirm', { qty: Number(i.quantity_requested) || 1, defaultValue: 'Issue {{qty}} to the job card' })}
                                </button>
                              </div>
                            </div>
                          )}

                          {canAct && open === 'na' && (
                            <div className="st-panel st-panel-na">
                              <label className="st-field">
                                <span>{t('store.expected_date', 'Expected arrival date')}</span>
                                <input type="date" className="st-input" min={today}
                                  value={dates[i.id] || ''}
                                  onChange={e => setDates(d => ({ ...d, [i.id]: e.target.value }))} />
                              </label>
                              <div className="st-panel-hint">
                                {t('store.eta_hint', 'The floor and the technician are told now, and alerted again 24 hours before this date.')}
                              </div>
                              <div className="st-panel-actions">
                                <button type="button" className="st-btn st-btn-ghost" onClick={() => closePanel(i.id)}>
                                  {t('store.cancel', 'Cancel')}
                                </button>
                                <button type="button" className="st-btn st-btn-warn" disabled={isBusy || !dates[i.id]} onClick={() => notAvailable(i)}>
                                  {isBusy ? <span className="st-spin" /> : <Calendar width={15} height={15} />}
                                  {t('store.save_date', 'Save expected date')}
                                </button>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
  );

  return (
    <div className="pk-page st-wrap">
      <div className="pk-head">
        <div>
          <h1 className="pk-title">{t('store.title', 'Store')}</h1>
          <p className="pk-sub">{t('store.subtitle', 'Parts requested from the floor, and estimate parts waiting for a price.')}</p>
        </div>
        <div className="pk-actions">
          <button type="button" className="pk-btn" onClick={() => { setLoading(true); load(); }}>
            <Refresh width={16} height={16} /> {t('store.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      {!canAct && (
        <div className="pk-banner">
          <User width={15} height={15} />
          {t('store.view_only', 'View only — issuing parts and recording expected arrival dates is done by the Store (Storekeeper or Part Advisor) or a manager.')}
        </div>
      )}

      {/* At a glance — tap a tile to jump to its section */}
      <div className="st-tiles">
        <button type="button" className={`st-tile is-red${counts.recheck ? ' is-pulse' : ''}`} onClick={() => jump('st-sec-issue')}>
          <span className="st-tile-n">{counts.check + counts.recheck}</span>
          <span className="st-tile-l">{t('store.tile_issue', 'To issue now')}</span>
          {counts.recheck > 0 && <span className="st-tile-s">{t('store.tile_recheck', '{{n}} expected today — check again', { n: counts.recheck })}</span>}
        </button>
        <button type="button" className="st-tile is-blue" onClick={() => jump('st-sec-price')}>
          <span className="st-tile-n">{estimates.length}</span>
          <span className="st-tile-l">{t('store.tile_price', 'Estimates to price')}</span>
        </button>
        <button type="button" className="st-tile is-amber" onClick={() => jump('st-sec-wait')}>
          <span className="st-tile-n">{counts.waiting}</span>
          <span className="st-tile-l">{t('store.tile_wait', 'Waiting to arrive')}</span>
        </button>
        <button type="button" className="st-tile is-green" onClick={() => jump('st-sec-issued')}>
          <span className="st-tile-n">{issued.length}</span>
          <span className="st-tile-l">{t('store.tile_issued', 'Issued (14 days)')}</span>
        </button>
      </div>

      <div className="pk-filters st-searchbar">
        <div className="pk-search">
          <Search width={16} height={16} />
          <input className="pk-input" value={search} onChange={e => setSearch(e.target.value)}
            placeholder={t('store.search_all', 'Search everything — plate, work order, part, customer, MRN…')} />
        </div>
        {search && (
          <button type="button" className="pk-btn" onClick={() => setSearch('')}>
            <Xmark width={14} height={14} /> {t('store.clear', 'Clear')}
          </button>
        )}
      </div>

      <StoreJobFinder q={search} t={t} />

      {loadError && !loading && (
        <div className="st-error">
          <WarningTriangle width={16} height={16} /> {loadError}
          <button type="button" className="st-link" onClick={() => { setLoading(true); load(); }}>{t('store.retry', 'Try again')}</button>
        </div>
      )}

      {/* 1 · Issue now */}
      <section id="st-sec-issue" className="st-sec is-red">
        <h2 className="st-sec-h"><CheckCircle width={18} height={18} /> {t('store.sec_issue', 'Issue now')} <span className="st-sec-n">{todoGroups.reduce((n, g) => n + g.lines.length, 0)}</span></h2>
        <p className="st-sec-sub">{t('store.sec_issue_sub', 'Requested by the floor — issue from the shelf, or give the date it arrives. Newest first.')}</p>
        {loading && items.length === 0 ? <div className="st-sec-empty">{t('store.loading', 'Loading…')}</div>
          : todoGroups.length ? renderGroups(todoGroups)
          : <div className="st-sec-empty"><CheckCircle width={16} height={16} /> {search ? t('store.none_match', 'Nothing matches the search.') : t('store.none_issue', 'Nothing to issue — all caught up.')}</div>}
      </section>

      {/* 2 · Parts to price on estimates */}
      <section id="st-sec-price" className="st-sec is-blue">
        <h2 className="st-sec-h"><Package width={18} height={18} /> {t('store.sec_price', 'Price parts for estimates')} <span className="st-sec-n">{pricing.length}</span></h2>
        <p className="st-sec-sub">{t('store.sec_price_sub', 'The Service Advisor is waiting for these prices before the estimate goes to the customer.')}</p>
        {loading && estimates.length === 0 ? <div className="st-sec-empty">{t('store.loading', 'Loading…')}</div>
          : pricing.length ? (
          <ul className="st-estimates">
            {pricing.map(e => (
              <li key={e.id}>
                <Link to={`/estimates?id=${e.id}`} className="st-est">
                  <div className="st-est-main">
                    <div className="st-est-no">{e.estimate_number}</div>
                    <div className="st-est-meta">
                      {e.customer_full_name || e.customer_name || t('store.no_customer', 'No customer name')}
                      {(e.plate_number || e.vehicle_plate) && <span className="st-plate st-plate-sm">{e.plate_number || e.vehicle_plate}</span>}
                    </div>
                    <div className="st-est-pref">
                      <span>{t('store.customer_asked', 'Customer asked for')}</span>
                      {preferenceOf(e).map(c => <span key={c} className={`st-cat st-cat-${c}`}>{categoryLabel(t, c)}</span>)}
                    </div>
                  </div>
                  <div className="st-est-side">
                    <span className="st-badge st-badge-check">
                      {t('store.part_lines', { count: Number(e.unpriced_parts) || 0, defaultValue: '{{count}} part line(s) to price' })}
                    </span>
                    <span className="st-est-date">{fmtStamp(e.created_at, lang)}</span>
                  </div>
                  <NavArrowRight width={18} height={18} className="st-est-arrow" />
                </Link>
                {(e.intake_work_order_id || e.work_order_id) && (
                  <Link to={`/work-orders/${e.intake_work_order_id || e.work_order_id}?tab=parts`} className="st-est-wo">
                    {t('store.open_work_order', 'Open the work order')} {e.intake_work_order_number || e.work_order_number ? <span dir="ltr">{e.intake_work_order_number || e.work_order_number}</span> : null} →
                  </Link>
                )}
              </li>
            ))}
          </ul>
          ) : <div className="st-sec-empty"><CheckCircle width={16} height={16} /> {search ? t('store.none_match', 'Nothing matches the search.') : t('store.none_price', 'No estimates are waiting for part prices.')}</div>}
      </section>

      {/* 3 · On order */}
      <section id="st-sec-wait" className="st-sec is-amber">
        <h2 className="st-sec-h"><Hourglass width={18} height={18} /> {t('store.sec_wait', 'Waiting for parts to arrive')} <span className="st-sec-n">{waitingGroups.reduce((n, g) => n + g.lines.length, 0)}</span></h2>
        <p className="st-sec-sub">{t('store.sec_wait_sub', 'Not on the shelf — with the date they are expected. Issue them when they come in.')}</p>
        {waitingGroups.length ? renderGroups(waitingGroups)
          : <div className="st-sec-empty"><CheckCircle width={16} height={16} /> {search ? t('store.none_match', 'Nothing matches the search.') : t('store.none_wait', 'Nothing on order.')}</div>}
      </section>

      {/* 4 · Issued */}
      <section id="st-sec-issued" className="st-sec is-green">
        <h2 className="st-sec-h"><Check width={18} height={18} /> {t('store.sec_issued', 'Issued — last 14 days')} <span className="st-sec-n">{issuedShown.length}</span></h2>
        <IssuedList rows={issuedShown} t={t} lang={lang} />
      </section>

      {vendorFor && <VendorCheckDialog item={vendorFor} canRequest={canAct} onClose={() => setVendorFor(null)} />}
      <Toast toasts={toasts} />
    </div>
  );
}

/**
 * Any job by plate, work order, VIN or customer (9 Dec 2026: "add search by
 * plate number in the storekeeper") — not only the ones with an open
 * requisition. Each opens the work order on its Parts tab.
 */
function StoreJobFinder({ q, t }) {
  const [jobs, setJobs] = useState([]);
  useEffect(() => {
    const needle = q.trim();
    if (needle.replace(/[\s\-/]/g, '').length < 2) { setJobs([]); return undefined; }
    let live = true;
    const timer = setTimeout(() => {
      api.get(`/nav/find?q=${encodeURIComponent(needle)}`)
        .then(r => { if (live && r?.success) setJobs(r.data || []); })
        .catch(() => {});
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [q]);
  if (!jobs.length) return null;
  return (
    <div className="pk-card st-finder">
      <div className="st-finder-h"><Search width={14} height={14} /> {t('store.jobs_matching', 'Jobs matching “{{q}}”', { q: q.trim() })}</div>
      <ul>
        {jobs.map(j => (
          <li key={j.id}>
            <Link to={`/work-orders/${j.id}?tab=parts`}>
              <b dir="ltr">{j.work_order_number}</b>
              {j.plate_number && <span className="st-plate st-plate-sm" dir="ltr">{j.plate_number}</span>}
              <span>{[j.make, j.model].filter(Boolean).join(' ')}</span>
              {j.customer_name && <span className="st-finder-c">{j.customer_name}</span>}
              <span className="st-finder-st">{String(j.status || '').replace(/_/g, ' ')}</span>
              <NavArrowRight width={14} height={14} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Requisition lines issued in the last 14 days, by MRN, newest first; filtered by the search above. */
function IssuedList({ rows, t, lang }) {
  const [q, setQ] = useState('');
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const flat = needle.replace(/[\s\-/]/g, '');
    const by = new Map();
    for (const r of rows) {
      if (needle && ![r.req_number, r.work_order_number, r.plate_number, r.customer_name, r.description, r.part_number, r.job_card_number]
        .some(v => String(v || '').toLowerCase().includes(needle))
        && !(flat.length >= 2 && String(r.plate_number || '').toLowerCase().replace(/[\s\-/]/g, '').includes(flat))) continue;
      if (!by.has(r.requisition_id)) by.set(r.requisition_id, { ...r, lines: [] });
      by.get(r.requisition_id).lines.push(r);
    }
    return [...by.values()];
  }, [rows, q]);
  return (
    <>
      <div className="pk-filters">
        <div className="pk-search">
          <Search width={16} height={16} />
          <input className="pk-input" value={q} onChange={e => setQ(e.target.value)}
            placeholder={t('store.issued_search', 'MRN, plate, work order, part…')} />
        </div>
      </div>
      {groups.length === 0 ? (
        <div className="pk-card pk-empty"><p>{t('store.issued_empty', 'Nothing issued in the last 14 days.')}</p></div>
      ) : (
        <div className="st-groups">
          {groups.map(g => (
            <section key={g.requisition_id} className="st-group st-group-issued">
              <header className="st-group-head st-mrn-head">
                <div className="st-mrn-left">
                  <div className="st-mrn-no"><Package width={16} height={16} /> {g.req_number}</div>
                  <div className="st-mrn-meta">
                    <b dir="ltr">{g.work_order_number}</b>
                    {g.plate_number && <span className="st-plate"><Car width={13} height={13} /> <span dir="ltr">{g.plate_number}</span></span>}
                    {[g.make, g.model].filter(Boolean).length > 0 && <span>{[g.make, g.model].filter(Boolean).join(' ')}</span>}
                    {g.customer_name && <span className="st-mrn-cust">{g.customer_name}</span>}
                    {g.checked_at && <span className="st-nowrap"><CheckCircle width={12} height={12} /> {fmtStamp(g.checked_at, lang)}</span>}
                  </div>
                </div>
                <Link to={`/work-orders/${g.work_order_id}?tab=parts`} className="st-open-wo">
                  {t('store.open_wo', 'Open work order')} <NavArrowRight width={14} height={14} />
                </Link>
              </header>
              <ul className="st-issued-lines">
                {g.lines.map(l => (
                  <li key={l.id}>
                    <span><b>{Number(l.quantity_issued || l.quantity_requested) || 1}×</b> {l.description}{l.part_number && <span className="st-pn">{l.part_number}</span>}</span>
                    <span className="st-badge st-badge-ok"><CheckCircle width={12} height={12} /> {t('store.issued', 'Issued')}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
