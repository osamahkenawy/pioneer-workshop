/**
 * Website bookings — the bookings customers make on pioneeruae.com
 * (POST /api/v1/bookings, source = 'website'), under the Customers menu.
 *
 * A website booking arrives as "pending" with a customer, a vehicle, an
 * enquiry and a work order. The front desk confirms it here (the website and
 * the customer are told: appointment.confirmed), or cancels it with a reason.
 * On the day, the car is checked in on Appointments as any other booking.
 *
 * Tabs: to confirm · upcoming · in the workshop · past · cancelled · all.
 * Data: GET /appointments/website?tab=&search= (counts for the tiles + list).
 * URLs: /website-bookings?tab=upcoming&q=BK-20261208-12
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Globe, Calendar, Phone, Car, Check, Xmark, Refresh, Search, MapPin, Clock, OpenNewWindow,
  User, Whatsapp, DeliveryTruck, Shop, Hourglass, WarningCircle, LogIn, CheckCircle, Sparks,
  ClockRotateRight,
} from 'iconoir-react';
import api from '../lib/api';
import { AuthContext } from '../context/AuthContext';
import { canDo } from '../lib/permissions';
import './WebsiteBookings.css';

const TABS = ['to_confirm', 'upcoming', 'in_workshop', 'past', 'cancelled', 'all'];
const TAB_DEFAULT = {
  to_confirm: 'To confirm', upcoming: 'Upcoming', in_workshop: 'In the workshop',
  past: 'Past', cancelled: 'Cancelled', all: 'All',
};
const STATUS_DEFAULT = {
  pending: 'Waiting to confirm', confirmed: 'Confirmed', arrived: 'Confirmed · checked in', in_progress: 'Confirmed · in the workshop',
  completed: 'Completed', cancelled: 'Cancelled', no_show: 'No-show',
};
const EMPTY_DEFAULT = {
  to_confirm: 'Nothing to confirm. New bookings from the website will appear here.',
  upcoming: 'No confirmed bookings ahead.',
  in_workshop: 'No website customer is in the workshop right now.',
  past: 'No past website bookings yet.',
  cancelled: 'No cancelled website bookings.',
  all: 'No bookings have come from the website yet.',
};

const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
const waNumber = (phone) => String(phone || '').replace(/[^\d]/g, '');
const dayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
// The server sends DATETIMEs as 'YYYY-MM-DD HH:MM:SS' in UTC, without a zone;
// read without one, the browser takes them as local time (4 h off in Dubai).
const serverTime = (v) => {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(v)) return new Date(`${v.replace(' ', 'T')}Z`);
  return new Date(v);
};
const ymdOf = (v) => (typeof v === 'string' ? v.slice(0, 10) : v ? new Date(v).toISOString().slice(0, 10) : '');

export default function WebsiteBookings() {
  const { t, i18n } = useTranslation();
  const isAr = String(i18n.language || '').startsWith('ar');
  const locale = isAr ? 'ar-AE' : 'en-GB';
  const { user } = useContext(AuthContext) || {};
  const mayAct = canDo(user, 'job.open');
  const [params, setParams] = useSearchParams();

  const tab = TABS.includes(params.get('tab')) ? params.get('tab') : 'to_confirm';
  const [search, setSearch] = useState(params.get('q') || '');
  const [query, setQuery] = useState(params.get('q') || '');
  const [data, setData] = useState({ counts: {}, bookings: [], today: '' });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [cancelFor, setCancelFor] = useState(null);
  const [historyFor, setHistoryFor] = useState(null);
  // Check in from here, any day (9 Dec 2026: a booking confirmed for another
  // day had no way forward — only the customer's old jobs).
  const [checkInFor, setCheckInFor] = useState(null);
  const [toast, setToast] = useState(null); // { text, tone }
  const [updatedAt, setUpdatedAt] = useState(null);
  const reqRef = useRef(0);
  const toastTimer = useRef(null);

  const flash = useCallback((text, tone = 'ok') => {
    setToast({ text, tone });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3800);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  // Search waits for a pause in typing.
  useEffect(() => {
    const h = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(h);
  }, [search]);

  const setParam = useCallback((key, value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next, { replace: true });
  }, [params, setParams]);

  useEffect(() => { if ((params.get('q') || '') !== query) setParam('q', query); }, [query]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async () => {
    const req = ++reqRef.current;
    setLoading(true);
    setError('');
    try {
      const r = await api.get(`/appointments/website?tab=${tab}${query ? `&search=${encodeURIComponent(query)}` : ''}`);
      if (req !== reqRef.current) return;
      if (!r?.success) { setError(r?.message || t('website_bookings.err_load', 'Could not load the website bookings.')); return; }
      setData({ counts: r.counts || {}, bookings: r.bookings || [], today: r.today || '' });
      setUpdatedAt(new Date());
    } catch {
      if (req === reqRef.current) setError(t('website_bookings.err_load', 'Could not load the website bookings.'));
    } finally {
      if (req === reqRef.current) setLoading(false);
    }
  }, [tab, query, t]);

  useEffect(() => { load(); }, [load]);
  // New bookings arrive while the page is open: look again every minute.
  useEffect(() => {
    const h = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 60000);
    return () => clearInterval(h);
  }, [load]);

  const setStatus = useCallback(async (b, status, reason) => {
    setBusyId(b.id);
    try {
      const r = await api.patch(`/appointments/${b.id}/status`, { status, ...(reason ? { cancelled_reason: reason } : {}) });
      if (!r?.success) { flash(r?.message || t('website_bookings.err_save', 'Could not update the booking.'), 'err'); return false; }
      flash(status === 'confirmed'
        ? t('website_bookings.confirmed_moved', '{{n}} confirmed — it is now under Upcoming. Check in when the car arrives.', { n: b.booking_number })
        : t('website_bookings.cancelled_toast', '{{n}} cancelled.', { n: b.booking_number }));
      // Follow the booking to its new tab (9 Dec 2026: "I confirmed the
      // booking but it disappeared").
      if (status === 'confirmed' && tab === 'to_confirm') setParam('tab', 'upcoming');
      else load();
      return true;
    } catch {
      flash(t('website_bookings.err_save', 'Could not update the booking.'), 'err');
      return false;
    } finally {
      setBusyId(null);
    }
  }, [flash, load, t, tab, setParam]);

  const c = data.counts || {};
  const fmtDay = useCallback((d) => {
    if (!d) return {};
    const dt = new Date(`${d}T12:00:00Z`);
    return {
      day: dt.toLocaleDateString(locale, { day: 'numeric', timeZone: 'UTC' }),
      month: dt.toLocaleDateString(locale, { month: 'short', timeZone: 'UTC' }),
      weekday: dt.toLocaleDateString(locale, { weekday: 'short', timeZone: 'UTC' }),
      long: dt.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }),
    };
  }, [locale]);

  const whenLabel = useCallback((d) => {
    if (!d || !data.today) return '';
    const n = dayDiff(d, data.today);
    if (n === 0) return t('website_bookings.today', 'Today');
    if (n === 1) return t('website_bookings.tomorrow', 'Tomorrow');
    if (n === -1) return t('website_bookings.yesterday', 'Yesterday');
    if (n > 1 && n < 7) return t('website_bookings.in_days', 'In {{n}} days', { n });
    return '';
  }, [data.today, t]);

  const received = useCallback((v) => {
    if (!v) return '';
    const at = serverTime(v);
    const ms = Date.now() - at.getTime();
    const min = Math.round(ms / 60000);
    if (min < 1) return t('website_bookings.just_now', 'just now');
    if (min < 60) return t('website_bookings.min_ago', '{{n}} min ago', { n: min });
    const h = Math.round(min / 60);
    if (h < 24) return t('website_bookings.h_ago', '{{n}} h ago', { n: h });
    return at.toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' });
  }, [locale, t]);

  const tiles = useMemo(() => [
    { key: 'to_confirm', tab: 'to_confirm', Icon: Hourglass, tone: 'warn', value: c.to_confirm, label: t('website_bookings.tile_to_confirm', 'Waiting to confirm'),
      hint: c.to_confirm > 0 ? t('website_bookings.tile_to_confirm_hint', 'Call and confirm') : t('website_bookings.tile_all_clear', 'All clear') },
    { key: 'today', tab: 'upcoming', Icon: Calendar, tone: 'navy', value: c.today, label: t('website_bookings.tile_today', 'Booked for today') },
    { key: 'next_7_days', tab: 'upcoming', Icon: Clock, tone: 'navy', value: c.next_7_days, label: t('website_bookings.tile_week', 'Next 7 days') },
    { key: 'pickups_ahead', tab: 'upcoming', Icon: DeliveryTruck, tone: 'teal', value: c.pickups_ahead, label: t('website_bookings.tile_pickups', 'Cars to collect') },
    { key: 'received_this_month', tab: 'all', Icon: Globe, tone: 'brand', value: c.received_this_month, label: t('website_bookings.tile_month', 'Received this month') },
  ], [c, t]);

  // The list under day headings ("Today · Tuesday 8 December · 2 bookings").
  const groups = useMemo(() => {
    const out = [];
    for (const b of data.bookings) {
      const d = ymdOf(b.appointment_date);
      if (!out.length || out[out.length - 1].date !== d) out.push({ date: d, items: [] });
      out[out.length - 1].items.push(b);
    }
    return out;
  }, [data.bookings]);

  const isNew = (b) => b.status === 'pending' && b.created_at && (Date.now() - serverTime(b.created_at).getTime()) < 2 * 3600 * 1000;
  const updatedLabel = updatedAt ? updatedAt.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) : '';

  return (
    <div className="wb-wrap">
      <header className="wb-hero">
        <div className="wb-heroText">
          <div className="wb-kickers">
            <span className="wb-kicker"><Globe width={14} height={14} /> pioneeruae.com</span>
            {updatedLabel && (
              <span className="wb-live" title={t('website_bookings.auto_refresh', 'Checks for new bookings every minute')}>
                <span className="wb-liveDot" /> {t('website_bookings.updated', 'Live · updated {{time}}', { time: updatedLabel })}
              </span>
            )}
          </div>
          <h1 className="wb-title">{t('website_bookings.title', 'Website bookings')}</h1>
          <p className="wb-sub">
            {t('website_bookings.subtitle', 'Bookings customers made on the website. Confirm each one: the customer and the website are told. When the car arrives, check it in on Appointments.')}
          </p>
        </div>
        <div className="wb-heroActions">
          <Link to="/appointments" className="wb-btn wb-btnGhostLight"><Calendar width={16} height={16} /> {t('website_bookings.open_appointments', 'Appointments')}</Link>
          <button type="button" className="wb-btn wb-btnLight" onClick={load} disabled={loading}>
            <Refresh width={16} height={16} className={loading ? 'wb-spin' : ''} /> {t('website_bookings.refresh', 'Refresh')}
          </button>
        </div>
      </header>

      <section className="wb-tiles">
        {tiles.map(({ key, tab: to, Icon, tone, value, label, hint }) => (
          <button key={key} type="button" className={`wb-tile wb-tone-${tone}${key === 'to_confirm' && value > 0 ? ' is-alert' : ''}${tab === to && key === 'to_confirm' ? ' is-current' : ''}`}
            onClick={() => setParam('tab', to === 'to_confirm' ? '' : to)}>
            <span className="wb-tileIcon"><Icon width={20} height={20} /></span>
            <span className="wb-tileNum">{value ?? '–'}</span>
            <span className="wb-tileLabel">{label}</span>
            {hint && <span className="wb-tileHint">{hint}</span>}
          </button>
        ))}
      </section>

      <div className="wb-toolbar">
        <nav className="wb-tabs" role="tablist">
          {TABS.map(k => (
            <button key={k} type="button" role="tab" aria-selected={tab === k}
              className={`wb-tab${tab === k ? ' is-on' : ''}`} onClick={() => setParam('tab', k === 'to_confirm' ? '' : k)}>
              {t(`website_bookings.tab_${k}`, TAB_DEFAULT[k])}
              <span className="wb-tabCount">{c[k] ?? 0}</span>
            </button>
          ))}
        </nav>
        <label className="wb-search">
          <Search width={16} height={16} />
          <input type="search" value={search} onChange={e => setSearch(e.target.value)}
            placeholder={t('website_bookings.search', 'Name, mobile, plate or BK number')} />
        </label>
      </div>

      {error && <div className="wb-error"><WarningCircle width={18} height={18} /> {error}</div>}

      {!error && !loading && data.bookings.length === 0 && (
        <div className="wb-empty">
          <span className="wb-emptyIcon"><Globe width={30} height={30} /></span>
          <p>{query ? t('website_bookings.no_match', 'No website booking matches "{{q}}".', { q: query }) : t(`website_bookings.empty_${tab}`, EMPTY_DEFAULT[tab])}</p>
          {query
            ? <button type="button" className="wb-btn wb-btnGhost" onClick={() => setSearch('')}>{t('website_bookings.clear_search', 'Clear search')}</button>
            : tab !== 'all' && c.all > 0 && <button type="button" className="wb-btn wb-btnGhost" onClick={() => setParam('tab', 'all')}>{t('website_bookings.see_all', 'See all {{n}} bookings', { n: c.all })}</button>}
        </div>
      )}

      {loading && data.bookings.length === 0 && !error && (
        <div className="wb-list">{[0, 1, 2].map(i => <div key={i} className="wb-card wb-skel" />)}</div>
      )}

      {data.bookings.length > 0 && (
        <div className={`wb-groups${loading ? ' is-loading' : ''}`}>
          {groups.map(g => {
            const day = fmtDay(g.date);
            const when = whenLabel(g.date);
            const isToday = g.date === data.today;
            return (
              <section key={g.date} className="wb-group">
                <h2 className={`wb-dayHead${isToday ? ' is-today' : ''}`}>
                  {when && <span className="wb-dayWhen">{when}</span>}
                  <span className="wb-dayLong">{day.long}</span>
                  <span className="wb-dayCount">{g.items.length === 1 ? t('website_bookings.one_booking', '1 booking') : t('website_bookings.n_bookings', '{{n}} bookings', { n: g.items.length })}</span>
                </h2>
                <div className="wb-list">
                  {g.items.map(b => (
                    <BookingCard key={b.id} b={b} t={t} isAr={isAr} mayAct={mayAct} busy={busyId === b.id}
                      day={day} when={when} isToday={isToday} isNew={isNew(b)} received={received(b.created_at)}
                      onConfirm={() => setStatus(b, 'confirmed')} onCancel={() => setCancelFor(b)} onHistory={() => setHistoryFor(b)}
                      onCheckIn={() => setCheckInFor(b)} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {historyFor && <HistoryDialog b={historyFor} t={t} onClose={() => setHistoryFor(null)} />}
      {checkInFor && <CheckInDialog b={checkInFor} t={t} isToday={String(checkInFor.appointment_date).slice(0, 10) === todayYmd()} onClose={() => setCheckInFor(null)} />}

      {cancelFor && (
        <CancelDialog b={cancelFor} t={t} busy={busyId === cancelFor.id} onClose={() => setCancelFor(null)}
          onCancel={async (reason) => { if (await setStatus(cancelFor, 'cancelled', reason)) setCancelFor(null); }} />
      )}

      {toast && (
        <div className={`wb-toast wb-toast-${toast.tone}`} role="status">
          {toast.tone === 'err' ? <WarningCircle width={18} height={18} /> : <CheckCircle width={18} height={18} />} {toast.text}
        </div>
      )}
    </div>
  );
}

function BookingCard({ b, t, isAr, mayAct, busy, day, when, isToday, isNew, received, onConfirm, onCancel, onHistory, onCheckIn }) {
  const name = b.customer_full_name || b.customer_name || t('website_bookings.no_name', 'No name');
  const phone = b.customer_phone || (b.customer_phone_db && b.customer_phone_db !== '-' ? b.customer_phone_db : '');
  const vehicle = [b.make, b.model, b.vehicle_year].filter(Boolean).join(' ');
  const plate = b.plate_number || b.vehicle_plate_db;
  const services = (b.website_services || []).map(s => (isAr ? s.ar : s.en)).filter(Boolean);
  const packages = b.website_packages || [];
  const pickup = b.service_mode === 'pickup';
  const branch = b.branch_label ? (isAr ? b.branch_label.ar : b.branch_label.en) : '';
  const time = String(b.appointment_time || '').slice(0, 5);
  const open = ['pending', 'confirmed'].includes(b.status);
  const status = t(`website_bookings.status_${b.status}`, STATUS_DEFAULT[b.status] || b.status);

  return (
    <article className={`wb-card wb-st-${b.status}${isNew ? ' is-new' : ''}`}>
      <div className="wb-date">
        <span className="wb-time" dir="ltr">{time}</span>
        <span className="wb-dur"><Clock width={12} height={12} /> {t('website_bookings.n_min', '{{n}} min', { n: b.slot_duration_min || 60 })}</span>
        <span className="wb-dateSmall">{day.weekday} {day.day} {day.month}</span>
      </div>

      <div className="wb-body">
        <div className="wb-top">
          <span className="wb-avatar" aria-hidden="true">{initials(name)}</span>
          <div className="wb-who">
            <div className="wb-name">
              {b.customer_id ? <Link to={`/crm/customers/${b.customer_id}`}>{name}</Link> : name}
              {isNew && <span className="wb-new"><Sparks width={12} height={12} /> {t('website_bookings.new', 'New')}</span>}
            </div>
            <div className="wb-meta">
              <span className="wb-bk" dir="ltr">{b.booking_number}</span>
              {received && <span className="wb-received">{t('website_bookings.received', 'Received {{when}}', { when: received })}</span>}
            </div>
          </div>
          <span className={`wb-status wb-status-${b.status}`}>{status}</span>
        </div>

        <HistoryChip h={b.history} t={t} onOpen={onHistory} />

        <div className="wb-facts">
          {phone && (
            <span className="wb-fact">
              <Phone width={15} height={15} />
              <a href={`tel:${phone.replace(/\s/g, '')}`} dir="ltr">{phone}</a>
              <a className="wb-wa" href={`https://wa.me/${waNumber(phone)}`} target="_blank" rel="noreferrer" title="WhatsApp">
                <Whatsapp width={15} height={15} />
              </a>
            </span>
          )}
          {(vehicle || plate) && (
            <span className="wb-fact"><Car width={15} height={15} /> {vehicle}{plate && <span className="wb-plate" dir="ltr">{plate}</span>}</span>
          )}
          <span className="wb-fact">
            {pickup ? <DeliveryTruck width={15} height={15} /> : <Shop width={15} height={15} />}
            {pickup ? t('website_bookings.mode_pickup', 'We collect the car') : (branch || t('website_bookings.mode_branch', 'At the branch'))}
          </span>
        </div>

        {pickup && b.pickup_address && (
          <p className="wb-pickup"><MapPin width={15} height={15} /> {b.pickup_address}{b.pickup_emirate ? `, ${b.pickup_emirate}` : ''}</p>
        )}

        {(services.length > 0 || packages.length > 0 || b.offer_title) && (
          <div className="wb-chips">
            {/* Booked from a website offer (Customers → Offers, 13 Dec 2026) */}
            {b.offer_title && (
              <Link to="/offers" className="wb-chip wb-chipOffer" title={`/offers/${b.offer_slug}`}>
                {t('website_bookings.offer', 'Offer')}: {b.offer_title}
              </Link>
            )}
            {services.map(s => <span key={s} className="wb-chip">{s}</span>)}
            {packages.map(p => <span key={`p-${p}`} className="wb-chip wb-chipPkg">{p}</span>)}
          </div>
        )}

        {b.notes && <p className="wb-notes">{b.notes}</p>}
        {b.status === 'cancelled' && b.cancelled_reason && (
          <p className="wb-reason"><b>{t('website_bookings.reason', 'Reason')}:</b> {b.cancelled_reason}</p>
        )}

        <footer className="wb-foot">
          <div className="wb-links">
            {b.customer_id && <Link to={`/crm/customers/${b.customer_id}`} className="wb-link"><User width={14} height={14} /> {t('website_bookings.customer', 'Customer')}</Link>}
            {b.enquiry_id && <Link to={`/customers?enquiry=${b.enquiry_id}`} className="wb-link">{t('website_bookings.enquiry', 'Enquiry')} <span dir="ltr">{b.enquiry_number || `#${b.enquiry_id}`}</span></Link>}
            {b.work_order_id && <Link to={`/work-orders/${b.work_order_id}`} className="wb-link">{t('website_bookings.job', 'Job')} <span dir="ltr">{b.work_order_number || `#${b.work_order_id}`}</span></Link>}
            {b.external_reference && <span className="wb-ref" title={t('website_bookings.website_ref', "The website's reference")} dir="ltr">{b.external_reference}</span>}
          </div>

          {mayAct && open && (
            <div className="wb-actions">
              {phone && (
                <a className="wb-btn wb-btnGhost wb-callBtn" href={`tel:${phone.replace(/\s/g, '')}`} aria-label={t('website_bookings.call', 'Call')}>
                  <Phone width={16} height={16} /> <span>{t('website_bookings.call', 'Call')}</span>
                </a>
              )}
              {b.status === 'pending' && (
                <button type="button" className="wb-btn wb-btnOk" onClick={onConfirm} disabled={busy}>
                  {busy ? <Refresh width={16} height={16} className="wb-spin" /> : <Check width={16} height={16} />} {t('website_bookings.confirm', 'Confirm')}
                </button>
              )}
              {/* Any day: the car may come early, or the booking is moved at the counter. */}
              <button type="button" className={`wb-btn ${isToday ? 'wb-btnNavy' : 'wb-btnGhost'}`} onClick={onCheckIn} disabled={busy}>
                <LogIn width={16} height={16} /> {t('website_bookings.check_in', 'Check in')}
              </button>
              <button type="button" className="wb-btn wb-btnDanger" onClick={onCancel} disabled={busy}>
                <Xmark width={16} height={16} /> {t('website_bookings.cancel', 'Cancel')}
              </button>
            </div>
          )}
          {['arrived', 'in_progress'].includes(b.status) && b.work_order_id && (
            <div className="wb-actions">
              <Link className="wb-btn wb-btnNavy" to={`/work-orders/${b.work_order_id}`}>
                <OpenNewWindow width={16} height={16} /> {t('website_bookings.open_job', 'Open job card')}
              </Link>
            </div>
          )}
        </footer>
      </div>
    </article>
  );
}

/** Returning car / returning customer / first visit — opens the history. */
function HistoryChip({ h, t, onOpen }) {
  if (!h) return null;
  let tone; let text;
  if (h.car_visits > 0) {
    tone = 'back';
    text = t('website_bookings.hist_car_visits', 'Car seen before · {{n}} visits', { n: h.car_visits });
    if (h.car_visits === 1) text = t('website_bookings.hist_car_visit', 'Car seen before · 1 visit');
  } else if (h.car_known) {
    tone = 'back'; text = t('website_bookings.hist_car_known', 'Car registered before');
  } else if (h.customer_visits > 0) {
    tone = 'cust';
    text = t('website_bookings.hist_cust_visits', 'Returning customer · {{n}} visits', { n: h.customer_visits });
  } else {
    tone = 'new'; text = t('website_bookings.hist_new', 'New car — first visit');
  }
  return (
    <button type="button" className={`wb-hist wb-hist-${tone}`} onClick={onOpen}>
      <ClockRotateRight width={14} height={14} /> {text}
      <span className="wb-histMore">{t('website_bookings.hist_view', 'View history')}</span>
    </button>
  );
}

function HistoryDialog({ b, t, onClose }) {
  const [state, setState] = useState({ loading: true, data: null, error: '' });
  useEffect(() => {
    let live = true;
    api.get(`/appointments/${b.id}/history`)
      .then(r => { if (live) setState({ loading: false, data: r?.data || null, error: r?.success ? '' : (r?.message || 'Failed') }); })
      .catch(e => { if (live) setState({ loading: false, data: null, error: e?.message || 'Failed' }); });
    return () => { live = false; };
  }, [b.id]);
  useEffect(() => {
    const k = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);
  const d = state.data;
  const fmt = v => { if (!v) return ''; const x = serverTime(v); return Number.isNaN(x.getTime()) ? '' : x.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
  const money = v => (v == null ? '' : `AED ${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  const car = d?.booking_car || {};
  const carVisits = (d?.visits || []).filter(v => v.same_car);
  const otherVisits = (d?.visits || []).filter(v => !v.same_car);

  const Visit = ({ v }) => (
    <li className="wb-visit">
      <div className="wb-visitTop">
        <Link to={`/work-orders/${v.id}`} dir="ltr">{v.work_order_number}</Link>
        <span className={`wb-visitSt wb-visitSt-${v.status}`}>{t(`website_bookings.wo_${v.status}`, String(v.status).replace(/_/g, ' '))}</span>
      </div>
      <div className="wb-visitMeta">
        <span><Calendar width={13} height={13} /> {fmt(v.vehicle_received_at)}</span>
        {(v.plate_number || v.make) && <span><Car width={13} height={13} /> {[v.make, v.model].filter(Boolean).join(' ')} {v.plate_number && <b dir="ltr">{v.plate_number}</b>}</span>}
        {v.odometer_in != null && <span dir="ltr">{Number(v.odometer_in).toLocaleString()} km</span>}
        {v.invoiced != null && <span>{money(v.invoiced)}</span>}
      </div>
      {v.description && <p className="wb-visitDesc">{v.description}</p>}
    </li>
  );

  return (
    <div className="wb-overlay" role="dialog" aria-modal="true" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="wb-dialog wb-histDialog">
        <div className="wb-histHead">
          <h2><ClockRotateRight width={20} height={20} /> {t('website_bookings.hist_title', 'Car history')}</h2>
          <button type="button" className="wb-histClose" onClick={onClose} aria-label={t('common.close', 'Close')}><Xmark width={18} height={18} /></button>
        </div>
        <p className="wb-dialogSub">
          <span dir="ltr">{b.booking_number}</span>
          {(car.make || car.plate) && <> · {[car.make, car.model, car.year].filter(Boolean).join(' ')} {car.plate && <b className="wb-plate" dir="ltr">{car.plate}</b>}</>}
        </p>

        {state.loading && <p className="wb-histEmpty"><Refresh width={16} height={16} className="wb-spin" /> {t('common.loading', 'Loading…')}</p>}
        {state.error && <p className="wb-histEmpty wb-histErr">{state.error}</p>}

        {d && (
          <>
            <h3 className="wb-histH3">{t('website_bookings.hist_car_on_file', 'This car on file')}</h3>
            {d.vehicles.length === 0
              ? <p className="wb-histEmpty">{car.plate
                ? t('website_bookings.hist_no_car', 'No car with this plate was registered before. This is its first booking.')
                : t('website_bookings.hist_no_plate', 'The website did not send a plate, so the car cannot be matched yet. It is matched at check-in.')}</p>
              : (
                <ul className="wb-histCars">
                  {d.vehicles.map(v => (
                    <li key={v.id}>
                      <Car width={16} height={16} />
                      <span><b>{[v.make, v.model, v.year].filter(Boolean).join(' ')}</b> {v.plate_number && <span className="wb-plate" dir="ltr">{v.plate_number}</span>}</span>
                      <span className="wb-histOwner">{v.owner_name ? t('website_bookings.hist_owner', 'Owner: {{name}}', { name: v.owner_name }) : ''}</span>
                      <span className={`wb-histTag${v.registered_before ? ' is-old' : ''}`}>
                        {v.registered_before
                          ? t('website_bookings.hist_since', 'On file since {{date}}', { date: fmt(v.created_at) })
                          : t('website_bookings.hist_new_tag', 'Added by this booking')}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

            <h3 className="wb-histH3">{t('website_bookings.hist_car_visits_h', 'Visits of this car')} <span>{carVisits.length}</span></h3>
            {carVisits.length === 0
              ? <p className="wb-histEmpty">{t('website_bookings.hist_no_visits', 'No earlier visits.')}</p>
              : <ul className="wb-visits">{carVisits.map(v => <Visit key={v.id} v={v} />)}</ul>}

            {d.customer && (
              <>
                <h3 className="wb-histH3">{t('website_bookings.hist_cust_h', "Customer's other visits")} <span>{otherVisits.length}</span></h3>
                <p className="wb-histCust">
                  <User width={14} height={14} />
                  <Link to={`/crm/customers/${d.customer.id}`}>{d.customer.name}</Link>
                  {d.customer.since && <> · {t('website_bookings.hist_cust_since', 'customer since {{date}}', { date: fmt(d.customer.since) })}</>}
                  {d.customer.other_bookings > 0 && <> · {t('website_bookings.hist_bookings', '{{n}} other bookings', { n: d.customer.other_bookings })}</>}
                </p>
                {otherVisits.length > 0 && <ul className="wb-visits">{otherVisits.map(v => <Visit key={v.id} v={v} />)}</ul>}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function todayYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The car is here: record the reading and the complaint, open its NEW work order. */
function CheckInDialog({ b, t, isToday, onClose }) {
  const navigate = useNavigate();
  const [odo, setOdo] = useState('');
  const [complaint, setComplaint] = useState(b.notes || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    try {
      const r = await api.post(`/appointments/${b.id}/check-in`, {
        odometer_in: odo.trim() === '' ? null : odo.trim(), complaint: complaint.trim() || undefined,
      });
      if (r?.success && r.work_order_id) { navigate(`/work-orders/${r.work_order_id}`); return; }
      setErr(r?.message || t('website_bookings.checkin_failed', 'Could not check the car in.'));
    } catch {
      setErr(t('website_bookings.err_network', 'Network error — please try again.'));
    } finally { setBusy(false); }
  };
  return (
    <div className="wb-overlay" role="dialog" aria-modal="true" onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="wb-dialog">
        <h2>{t('website_bookings.checkin_title', 'Check in {{n}}', { n: b.booking_number })}</h2>
        <p className="wb-dialogSub">{t('website_bookings.checkin_sub', 'The car is at the workshop: a new work order opens for this visit.')}</p>
        {!isToday && (
          <p className="wb-reason"><b>{t('website_bookings.checkin_early', 'This booking is for {{d}}. The car is here now, so the visit opens today.', { d: String(b.appointment_date).slice(0, 10) })}</b></p>
        )}
        <label className="wb-field">
          <span>{t('website_bookings.odometer', 'Odometer (km)')}</span>
          <input className="wb-input" inputMode="numeric" value={odo} onChange={e => setOdo(e.target.value)} placeholder="e.g. 85000" dir="ltr" />
        </label>
        <label className="wb-field">
          <span>{t('website_bookings.complaint', 'What the customer reports')}</span>
          <textarea className="wb-textarea" rows={3} value={complaint} onChange={e => setComplaint(e.target.value)} />
        </label>
        {err && <p className="wb-reason" role="alert">{err}</p>}
        <div className="wb-dialogActions">
          <button type="button" className="wb-btn wb-btnGhost" onClick={onClose} disabled={busy}>{t('website_bookings.close', 'Close')}</button>
          <button type="button" className="wb-btn wb-btnNavy" onClick={go} disabled={busy || !complaint.trim()}>
            {busy ? <Refresh width={16} height={16} className="wb-spin" /> : <LogIn width={16} height={16} />} {t('website_bookings.checkin_go', 'Check in & open the work order')}
          </button>
        </div>
      </div>
    </div>
  );
}

function CancelDialog({ b, t, busy, onClose, onCancel }) {
  const [reason, setReason] = useState('');
  const presets = [
    t('website_bookings.reason_customer', 'Customer asked to cancel'),
    t('website_bookings.reason_full', 'Workshop fully booked'),
    t('website_bookings.reason_duplicate', 'Duplicate booking'),
    t('website_bookings.reason_unreachable', 'Could not reach the customer'),
  ];
  return (
    <div className="wb-overlay" role="dialog" aria-modal="true" onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="wb-dialog">
        <h2>{t('website_bookings.cancel_title', 'Cancel {{n}}?', { n: b.booking_number })}</h2>
        <p className="wb-dialogSub">{t('website_bookings.cancel_sub', 'The customer and the website are told, and the unstarted job is closed.')}</p>
        <div className="wb-presets">
          {presets.map(p => (
            <button key={p} type="button" className={`wb-preset${reason === p ? ' is-on' : ''}`} onClick={() => setReason(p)}>{p}</button>
          ))}
        </div>
        <textarea className="wb-textarea" rows={3} value={reason} onChange={e => setReason(e.target.value)}
          placeholder={t('website_bookings.reason_ph', 'Reason (the website can show it to the customer)')} />
        <div className="wb-dialogActions">
          <button type="button" className="wb-btn wb-btnGhost" onClick={onClose} disabled={busy}>{t('website_bookings.keep', 'Keep the booking')}</button>
          <button type="button" className="wb-btn wb-btnDangerSolid" onClick={() => onCancel(reason.trim())} disabled={busy || !reason.trim()}>
            <Xmark width={16} height={16} /> {t('website_bookings.cancel_booking', 'Cancel booking')}
          </button>
        </div>
      </div>
    </div>
  );
}
