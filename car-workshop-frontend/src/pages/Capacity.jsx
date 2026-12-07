/**
 * Workshop capacity — the planner (backend lib/capacity.js, /api/capacity).
 *
 * Gap list (ADNOC WS2, "Appointments & Workshop Planning"): a clear cycle that
 * defines the workshop's capacity from its labour and its bays. Each day:
 *   labour  = technicians on duty × shift × efficiency (leave taken off)
 *   bays    = active bays × opening hours
 * against bookings, technicians' booked windows on jobs, and the approved
 * labour still to do on open jobs (carried over into the free hours).
 *
 *   - two weeks, a column a day, coloured by utilisation (green / amber / red);
 *   - the chosen day: each technician (shift, booked, free, leave) and each
 *     bay's timeline of bookings and jobs;
 *   - by service type (technicians' skills against the work asked for), what
 *     needs attention, the next free booking times, the work in hand;
 *   - for managers, a side panel: technician leave (the HR system feeds the
 *     same list later) and the workshop's settings (opening hours per
 *     weekday, shift, efficiency, booking buffer, booking lengths).
 *
 * URL: /capacity?from=YYYY-MM-DD&date=YYYY-MM-DD
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  DashboardSpeed, NavArrowLeft, NavArrowRight, Refresh, Settings, WarningTriangle, WarningCircle, InfoCircle,
  Group, Garage, Clock, CalendarPlus, UserXmark, Xmark, Plus, Trash, Tools, Calendar,
} from 'iconoir-react';
import api from '../lib/api';
import './Capacity.css';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const p2 = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const addDays = (s, n) => { const [y, m, d] = s.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
const asDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const WEEK_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const TONE = { ok: 'green', busy: 'amber', over: 'red', closed: 'grey', none: 'grey' };
const toMin = hm => { const [h, m] = String(hm || '0:0').split(':').map(Number); return h * 60 + m; };

/** A service type → the booking form's service (Appointments ?service=). */
const BOOKING_SERVICE = { service: 'general_maintenance', diagnostic: 'diagnostic', bodywork: 'bodywork', accident: 'Accident repair', repair: 'Repair' };

export default function Capacity() {
  const { t, i18n } = useTranslation();
  const lng = i18n.language || undefined;
  const [params, setParams] = useSearchParams();
  const fromParam = DATE_RE.test(params.get('from') || '') ? params.get('from') : null;

  const [plan, setPlan] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(DATE_RE.test(params.get('date') || '') ? params.get('date') : null);
  const [day, setDay] = useState(null);
  const [dayLoading, setDayLoading] = useState(false);
  const [panel, setPanel] = useState(null); // 'leave' | 'settings'
  const [toast, setToast] = useState('');
  const [slotType, setSlotType] = useState('');
  const [slots, setSlots] = useState(null);
  const reqRef = useRef(0);
  const dayReq = useRef(0);
  const toastTimer = useRef(null);

  const fh = useCallback(n => (n == null ? '—' : Number(n).toLocaleString(lng, { maximumFractionDigits: 1 })), [lng]);
  const flash = useCallback(m => {
    if (!m) return;
    setToast(m);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3800);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const loadPlan = useCallback(async () => {
    const req = ++reqRef.current;
    setLoading(true);
    setError('');
    try {
      const r = await api.get(`/capacity?days=14${fromParam ? `&from=${fromParam}` : ''}`);
      if (req !== reqRef.current) return;
      if (!r?.success) { setError(r?.message || t('capacity.err_load', 'Could not load the capacity.')); return; }
      setPlan(r.data);
      setSlots(null);
      setSelected(sel => (sel && r.data.days.some(d => d.date === sel) ? sel
        : (r.data.days.find(d => d.is_today) || r.data.days[0])?.date || null));
    } catch {
      if (req === reqRef.current) setError(t('capacity.err_network', 'Network error — please try again.'));
    } finally {
      if (req === reqRef.current) setLoading(false);
    }
  }, [fromParam, t]);
  useEffect(() => { loadPlan(); }, [loadPlan]);

  const loadDay = useCallback(async date => {
    if (!date) return;
    const req = ++dayReq.current;
    setDayLoading(true);
    try {
      const r = await api.get(`/capacity/day?date=${date}`);
      if (req === dayReq.current) setDay(r?.success ? r.data : null);
    } catch {
      if (req === dayReq.current) setDay(null);
    } finally {
      if (req === dayReq.current) setDayLoading(false);
    }
  }, []);
  useEffect(() => { loadDay(selected); }, [selected, loadDay, plan]);

  // The next free times for one service type (its booking length).
  useEffect(() => {
    if (!slotType || !plan) { setSlots(null); return undefined; }
    let live = true;
    api.get(`/capacity/slots?service_type=${slotType}&from=${plan.from}&days=14&limit=8`)
      .then(r => { if (live) setSlots(r?.success ? r.data.slots : []); })
      .catch(() => { if (live) setSlots([]); });
    return () => { live = false; };
  }, [slotType, plan]);

  const pick = date => {
    setSelected(date);
    const next = new URLSearchParams(params);
    next.set('date', date);
    setParams(next, { replace: true });
  };
  const shift = n => {
    const base = plan?.from || plan?.today;
    if (!base) return;
    let to = n === 'today' ? plan.today : addDays(base, n);
    if (plan.today && to < plan.today) to = plan.today;
    const next = new URLSearchParams(params);
    if (to === plan.today) next.delete('from'); else next.set('from', to);
    next.delete('date');
    setSelected(null);
    setParams(next, { replace: true });
  };
  const onChanged = msg => { flash(msg); loadPlan(); };

  const dayName = useCallback((date, opts = { weekday: 'short', day: 'numeric', month: 'short' }) => {
    try { return asDate(date).toLocaleDateString(lng, opts); } catch { return date; }
  }, [lng]);

  const warnText = useCallback(w => t(`capacity.warn_${w.code}`, w.message, { ...w.params, day: w.date ? dayName(w.date) : w.params?.day }), [t, dayName]);

  const sel = plan?.days.find(d => d.date === selected) || null;

  return (
    <div className="cap">
      <header className="cap-head">
        <div className="cap-head-text">
          <h1><DashboardSpeed width={22} height={22} /> {t('capacity.title', 'Workshop capacity')}</h1>
          <p>{t('capacity.subtitle', 'Technician and bay hours against bookings and work in hand, two weeks ahead.')}</p>
        </div>
        <div className="cap-head-actions">
          <div className="cap-seg" role="group" aria-label={t('capacity.period', 'Period')}>
            <button type="button" onClick={() => shift(-7)} disabled={!plan || plan.from <= plan.today} aria-label={t('capacity.prev_week', 'Previous week')}>
              <NavArrowLeft width={16} height={16} className="cap-flip" />
            </button>
            <button type="button" className={!fromParam ? 'on' : ''} onClick={() => shift('today')}>{t('capacity.today', 'Today')}</button>
            <button type="button" onClick={() => shift(7)} disabled={!plan} aria-label={t('capacity.next_week', 'Next week')}>
              <NavArrowRight width={16} height={16} className="cap-flip" />
            </button>
          </div>
          <button type="button" className="cap-icon-btn" onClick={loadPlan} disabled={loading} title={t('capacity.refresh', 'Refresh')} aria-label={t('capacity.refresh', 'Refresh')}>
            <Refresh width={16} height={16} />
          </button>
          {plan?.can_manage && (
            <button type="button" className="cap-btn-primary" onClick={() => setPanel('leave')}>
              <Settings width={16} height={16} /> {t('capacity.manage', 'Leave & settings')}
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="cap-alert"><WarningCircle width={16} height={16} /> {error}
          <button type="button" onClick={loadPlan}>{t('capacity.retry', 'Try again')}</button>
        </div>
      )}
      {!plan && loading && <div className="cap-empty"><span className="cap-spinner" />{t('capacity.loading', 'Working out the capacity…')}</div>}

      {plan && (
        <>
          <Kpis plan={plan} t={t} fh={fh} />

          {plan.warnings.length > 0 && (
            <section className="cap-card cap-warnings">
              <div className="cap-card-head">
                <h2><WarningTriangle width={16} height={16} /> {t('capacity.attention', 'Needs attention')}</h2>
                <span className="cap-muted">{t('capacity.n_items', '{{count}} item(s)', { count: plan.warnings.length })}</span>
              </div>
              <ul className="cap-warn-list">
                {plan.warnings.slice(0, 8).map((w, i) => (
                  <li key={`${w.code}-${w.date || ''}-${i}`} className={`lv-${w.level}`}>
                    {w.level === 'info' ? <InfoCircle width={15} height={15} /> : <WarningTriangle width={15} height={15} />}
                    {w.date ? <button type="button" className="cap-linkish" onClick={() => pick(w.date)}>{warnText(w)}</button> : <span>{warnText(w)}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="cap-card">
            <div className="cap-card-head">
              <div>
                <h2><Calendar width={16} height={16} /> {t('capacity.two_weeks', 'Labour capacity, day by day')}</h2>
                <p>{t('capacity.two_weeks_hint', 'Bar height is demand against the day\'s technician hours (the line is 100 %). Pick a day for the detail.')}</p>
              </div>
              <Legend t={t} />
            </div>
            <DayColumns plan={plan} selected={selected} onPick={pick} t={t} fh={fh} dayName={dayName} />
          </section>

          {sel && (
            <DayDetail sel={sel} day={day && day.date === sel.date ? day : null} loading={dayLoading} t={t} fh={fh} dayName={dayName}
              canManage={plan.can_manage} onManageLeave={() => setPanel('leave')} />
          )}

          <div className="cap-grid-3">
            <SkillTable plan={plan} t={t} fh={fh} />
            <NextSlots plan={plan} slots={slots ?? plan.next_free_slots} slotType={slotType} setSlotType={setSlotType} t={t} dayName={dayName} />
            <WorkInHand plan={plan} t={t} fh={fh} />
          </div>
        </>
      )}

      {panel && plan && (
        <SidePanel tab={panel} setTab={setPanel} onClose={() => setPanel(null)} plan={plan} day={day}
          selected={selected} t={t} dayName={dayName} onChanged={onChanged} />
      )}
      {toast && <div className="cap-toast" role="status">{toast}</div>}
    </div>
  );
}

/* ── KPI tiles ─────────────────────────────────────────────────────── */
function Kpis({ plan, t, fh }) {
  const today = plan.days.find(d => d.is_today) || plan.days[0];
  const tot = plan.totals;
  const w = plan.work_in_hand;
  const tiles = [
    {
      key: 'today', icon: Clock, tone: TONE[today.status],
      label: today.is_today ? t('capacity.kpi_today', 'Today') : t('capacity.kpi_first_day', 'First day'),
      value: today.closed ? t('capacity.closed', 'Closed') : today.utilisation_pct == null ? '—' : `${today.utilisation_pct}%`,
      meta: today.closed ? '' : t('capacity.kpi_today_meta', '{{free}} h free of {{cap}} h', { free: fh(today.free_h), cap: fh(today.capacity_h) }),
    },
    {
      key: 'period', icon: Calendar, tone: tot.over_days ? 'red' : tot.busy_days ? 'amber' : 'green',
      label: t('capacity.kpi_period', 'Next {{n}} days', { n: plan.days.length }),
      value: tot.utilisation_pct == null ? '—' : `${tot.utilisation_pct}%`,
      meta: tot.over_days ? t('capacity.kpi_over_days', '{{count}} day(s) over capacity', { count: tot.over_days })
        : t('capacity.kpi_period_meta', '{{free}} h free', { free: fh(tot.free_h) }),
    },
    {
      key: 'techs', icon: Group, tone: today.on_leave.length ? 'amber' : 'navy',
      label: t('capacity.kpi_techs', 'Technicians today'),
      value: <>{today.on_duty}<small> / {today.technicians}</small></>,
      meta: today.on_leave.length ? t('capacity.kpi_on_leave', '{{count}} on leave', { count: today.on_leave.length }) : t('capacity.kpi_nobody_off', 'Nobody on leave'),
    },
    {
      key: 'bays', icon: Garage, tone: tot.bay_utilisation_pct > 100 ? 'red' : tot.bay_utilisation_pct >= plan.settings.warn_pct ? 'amber' : 'navy',
      label: t('capacity.kpi_bays', 'Bay usage'),
      value: tot.bay_utilisation_pct == null ? '—' : `${tot.bay_utilisation_pct}%`,
      meta: t('capacity.kpi_bays_meta', '{{count}} bay(s) · {{h}} h booked', { count: plan.bays.total, h: fh(tot.bay_used_h) }),
    },
    {
      key: 'work', icon: Tools, tone: w.carried_beyond_h > 0 ? 'red' : 'navy',
      label: t('capacity.kpi_work', 'Work in hand'),
      value: <>{fh(w.remaining_h)}<small> h</small></>,
      meta: t('capacity.kpi_work_meta', '{{count}} job(s) · {{h}} h not scheduled yet', { count: w.jobs_n, h: fh(w.backlog_h) }),
    },
  ];
  return (
    <div className="cap-kpis">
      {tiles.map(k => {
        const Icon = k.icon;
        return (
          <div key={k.key} className={`cap-kpi tone-${k.tone}`}>
            <div className="cap-kpi-top"><span className="cap-kpi-icon"><Icon width={15} height={15} /></span><span className="cap-kpi-label">{k.label}</span></div>
            <div className="cap-kpi-value">{k.value}</div>
            {k.meta && <div className="cap-kpi-meta">{k.meta}</div>}
          </div>
        );
      })}
    </div>
  );
}

function Legend({ t }) {
  return (
    <div className="cap-legend">
      <span><i className="sw booked" />{t('capacity.lg_booked', 'Booked')}</span>
      <span><i className="sw sched" />{t('capacity.lg_scheduled', 'Scheduled on jobs')}</span>
      <span><i className="sw carry" />{t('capacity.lg_carry', 'Work in hand (carried over)')}</span>
      <span><i className="sw line" />{t('capacity.lg_capacity', 'Capacity')}</span>
    </div>
  );
}

/* ── Two weeks, a column a day ─────────────────────────────────────── */
function DayColumns({ plan, selected, onPick, t, fh, dayName }) {
  const scale = Math.min(1.6, Math.max(1.15, ...plan.days.map(d => (d.capacity_h > 0 ? d.load_h / d.capacity_h : 0))));
  const h = (d, hours) => (d.capacity_h > 0 ? `${Math.min(100, (hours / d.capacity_h / scale) * 100)}%` : '0%');
  return (
    <div className="cap-cols-scroll">
      <div className="cap-cols" style={{ '--cap-line': `${(1 / scale) * 100}%` }}>
        {plan.days.map(d => {
          const tone = TONE[d.status];
          const bayTone = TONE[d.bays.status];
          const title = d.closed ? t('capacity.closed_day', 'Closed')
            : t('capacity.col_title', '{{day}}: {{load}} h of {{cap}} h ({{pct}}%) — booked {{b}} h, scheduled {{s}} h, carried over {{c}} h', {
              day: dayName(d.date), load: fh(d.load_h), cap: fh(d.capacity_h), pct: d.utilisation_pct ?? '—', b: fh(d.booked_h), s: fh(d.scheduled_h), c: fh(d.carry_over_h) });
          return (
            <button type="button" key={d.date} onClick={() => onPick(d.date)} title={title} aria-pressed={selected === d.date}
              className={`cap-col tone-${tone}${selected === d.date ? ' is-sel' : ''}${d.is_today ? ' is-today' : ''}${d.weekday === 'mon' ? ' is-mon' : ''}`}>
              <span className="cap-col-head">
                <b>{dayName(d.date, { weekday: 'short' })}</b>
                <span>{dayName(d.date, { day: 'numeric', month: 'short' })}</span>
              </span>
              <span className={`cap-bar${d.closed ? ' is-closed' : ''}`}>
                {d.closed ? <span className="cap-bar-closed">{t('capacity.closed', 'Closed')}</span> : d.capacity_h <= 0 && d.load_h > 0 ? (
                  <span className="cap-bar-none">{t('capacity.no_techs', 'No one on duty')}</span>
                ) : (
                  <>
                    <span className="cap-stack">
                      <span className="seg booked" style={{ height: h(d, d.booked_h) }} />
                      <span className="seg sched" style={{ height: h(d, d.scheduled_h) }} />
                      <span className="seg carry" style={{ height: h(d, d.carry_over_h) }} />
                    </span>
                    <span className="cap-line" />
                  </>
                )}
              </span>
              <span className={`cap-pct tone-${tone}`}>{d.closed ? '—' : d.utilisation_pct == null ? '!' : `${d.utilisation_pct}%`}</span>
              <span className="cap-col-free">{d.closed ? '\u00a0' : <><b dir="ltr">{fh(d.free_h)} h</b><span className="cap-free-word"> {t('capacity.free_word', 'free')}</span></>}</span>
              <span className={`cap-baybar tone-${bayTone}`} title={t('capacity.bays_used', 'Bays {{pct}}% used', { pct: d.bays.utilisation_pct ?? 0 })}>
                <i style={{ width: `${Math.min(100, d.bays.utilisation_pct || 0)}%` }} />
              </span>
              <span className="cap-col-foot">
                {d.on_leave.length > 0
                  ? <span className="cap-col-leave" title={d.on_leave.map(x => x.full_name).join(', ')}><UserXmark width={12} height={12} /> {d.on_leave.length}</span>
                  : <span className="cap-col-leave is-empty">{' '}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ── The chosen day ────────────────────────────────────────────────── */
function DayDetail({ sel, day, loading, t, fh, dayName, canManage, onManageLeave }) {
  const off = day ? day.technicians.filter(x => x.leave) : [];
  return (
    <section className="cap-day">
      <div className="cap-day-head">
        <h2>
          {dayName(sel.date, { weekday: 'long', day: 'numeric', month: 'long' })}
          {sel.is_today && <span className="cap-tag">{t('capacity.today', 'Today')}</span>}
        </h2>
        <div className="cap-chips">
          <span className="cap-chip">{sel.closed ? t('capacity.closed_day', 'Closed') : t('capacity.open_hours', 'Open {{open}}–{{close}}', { open: sel.open, close: sel.close })}</span>
          {!sel.closed && <span className="cap-chip">{t('capacity.on_duty', '{{n}} of {{total}} technicians on duty', { n: sel.on_duty, total: sel.technicians })}</span>}
          {!sel.closed && (
            <span className={`cap-chip tone-${TONE[sel.status]}`}>
              {t('capacity.labour_chip', 'Labour {{pct}}% · {{free}} h free', { pct: sel.utilisation_pct ?? '—', free: fh(sel.free_h) })}
            </span>
          )}
          {!sel.closed && <span className={`cap-chip tone-${TONE[sel.bays.status]}`}>{t('capacity.bays_chip', 'Bays {{pct}}%', { pct: sel.bays.utilisation_pct ?? 0 })}</span>}
          {sel.bookings_n > 0 && <span className="cap-chip">{t('capacity.bookings_chip', '{{count}} booking(s) · {{h}} h', { count: sel.bookings_n, h: fh(sel.booked_h) })}</span>}
          <Link className="cap-chip cap-chip-link" to={`/appointments?date=${sel.date}`}><Calendar width={13} height={13} /> {t('capacity.open_bookings', 'Bookings of the day')}</Link>
        </div>
      </div>

      <div className="cap-grid-2">
        <section className="cap-card">
          <div className="cap-card-head">
            <div>
              <h2><Group width={16} height={16} /> {t('capacity.technicians', 'Technicians')}</h2>
              <p>{t('capacity.tech_hint', 'Shift, time booked on jobs, and productive hours still free ({{eff}}% of the shift).', { eff: day?.settings?.efficiency_pct ?? '' })}</p>
            </div>
            {off.length > 0 && <span className="cap-pill tone-amber"><UserXmark width={13} height={13} /> {t('capacity.n_off', '{{count}} off', { count: off.length })}</span>}
          </div>
          {!day ? <div className="cap-empty sm">{loading ? <span className="cap-spinner" /> : null}{loading ? t('capacity.loading_day', 'Loading the day…') : t('capacity.err_day', 'Could not load this day.')}</div>
            : !day.technicians.length ? <div className="cap-empty sm">{t('capacity.no_technicians', 'No active technicians.')}</div> : (
              <ul className="cap-techs">
                {day.technicians.map(x => <TechRow key={x.id} x={x} t={t} fh={fh} today={sel.is_today} />)}
              </ul>
            )}
          {canManage && (
            <button type="button" className="cap-btn-ghost cap-mt" onClick={onManageLeave}>
              <UserXmark width={15} height={15} /> {t('capacity.add_leave', 'Add leave')}
            </button>
          )}
        </section>

        <section className="cap-card">
          <div className="cap-card-head">
            <div>
              <h2><Garage width={16} height={16} /> {t('capacity.bays', 'Bays')}</h2>
              <p>{t('capacity.bays_hint', 'Bookings and technicians\' booked windows on jobs, through the opening hours.')}</p>
            </div>
          </div>
          {sel.closed ? <div className="cap-empty sm">{t('capacity.closed_day', 'Closed')}</div>
            : !day ? <div className="cap-empty sm">{loading ? <span className="cap-spinner" /> : null}</div>
              : <BayTimeline day={day} t={t} />}
        </section>
      </div>
    </section>
  );
}

function TechRow({ x, t, fh, today }) {
  const initials = x.full_name.split(/\s+/).filter(Boolean).slice(0, 2).map(s => s[0]).join('').toUpperCase();
  const fullLeave = x.leave && !x.shift;
  const used = x.productive_h > 0 ? Math.min(100, (x.scheduled_h / x.productive_h) * 100) : 0;
  const stateLabel = {
    working: t('capacity.st_working', 'Clock running'), busy: t('capacity.st_busy', 'Busy'), available: t('capacity.st_available', 'Available'),
    on_break: t('capacity.st_on_break', 'On break'), off: t('capacity.st_off', 'Off'),
  };
  return (
    <li className={`cap-tech${fullLeave ? ' is-off' : ''}`}>
      <span className="cap-avatar" aria-hidden="true">{initials}</span>
      <div className="cap-tech-main">
        <strong>{x.full_name}</strong>
        <span className="cap-skills">
          {x.skills?.length ? x.skills.map(k => <i key={k}>{t(`capacity.type_${k}`, k)}</i>) : <em>{t('capacity.no_skills', 'No skills on file')}</em>}
        </span>
      </div>
      <div className="cap-tech-shift">
        {x.leave ? (
          <span className="cap-leave-chip" title={x.leave.note || undefined}>
            {t(`capacity.leave_${x.leave.type}`, x.leave.label)}{x.leave.hours_off ? ` · ${t('capacity.hours_off', '{{h}} h off', { h: fh(x.leave.hours_off) })}` : ''}
            {x.leave.source === 'hr' && <b>HR</b>}
          </span>
        ) : null}
        {x.shift && <span className="cap-shift" dir="ltr">{x.shift.start}–{x.shift.end}</span>}
      </div>
      <div className="cap-tech-load">
        {x.shift ? (
          <>
            <span className="cap-minibar"><i style={{ width: `${used}%` }} /></span>
            <span className="cap-tech-hours">
              {t('capacity.tech_hours', '{{b}} h booked · {{f}} h free', { b: fh(x.scheduled_h), f: fh(x.free_h) })}
            </span>
            {x.windows.length > 0 && (
              <span className="cap-tech-wins">
                {x.windows.map(w => <Link key={`${w.work_order_id}-${w.start}`} to={`/work-orders/${w.work_order_id}`} dir="ltr">{w.start}–{w.end} {w.plate_number || w.work_order_number}</Link>)}
              </span>
            )}
          </>
        ) : <span className="cap-muted">{t('capacity.not_working', 'Not working')}</span>}
      </div>
      {today && x.state && !fullLeave && <span className={`cap-state is-${x.state}`}>{stateLabel[x.state] || x.state}</span>}
    </li>
  );
}

/** Each bay's day: bookings and job windows placed on the opening hours. */
function BayTimeline({ day, t }) {
  const open = toMin(day.day.open), close = toMin(day.day.close);
  const span = Math.max(60, close - open);
  const hours = [];
  for (let m = Math.ceil(open / 60) * 60; m <= close; m += 60) hours.push(m);
  const pos = m => `${Math.max(0, Math.min(100, ((m - open) / span) * 100))}%`;
  const lanes = [...day.bays.map(b => ({ key: `b${b.id}`, name: b.name, pct: b.utilisation_pct, items: b.items })),
    ...(day.unassigned.length ? [{ key: 'none', name: t('capacity.no_bay', 'No bay yet'), pct: null, items: day.unassigned }] : [])];
  // Overlapping items in one lane go on rows of their own.
  const rowsOf = items => {
    const ends = [];
    return items.map(it => {
      const s = toMin(it.start), e = Math.max(toMin(it.end), s + 15);
      let r = ends.findIndex(x => x <= s);
      if (r < 0) { r = ends.length; ends.push(e); } else ends[r] = e;
      return { ...it, s, e, row: r };
    });
  };
  if (!lanes.length) return <div className="cap-empty sm">{t('capacity.no_bays', 'No active bays.')}</div>;
  return (
    <div className="cap-tl-scroll">
      <div className="cap-tl">
        <div className="cap-tl-row cap-tl-hours">
          <span className="cap-tl-name" />
          <div className="cap-tl-track">
            {hours.map(m => <span key={m} className={`cap-tl-tick${m >= close - 20 ? ' is-end' : m <= open + 20 ? ' is-start' : ''}`} style={{ insetInlineStart: pos(m) }} dir="ltr">{String(Math.floor(m / 60)).padStart(2, '0')}</span>)}
          </div>
        </div>
        {lanes.map(l => {
          const items = rowsOf(l.items);
          const rows = Math.max(1, ...items.map(i => i.row + 1));
          return (
            <div key={l.key} className="cap-tl-row">
              <span className="cap-tl-name" title={l.name}>
                <span>{l.name}</span>
                {l.pct != null && <small className={l.pct > 100 ? 'is-over' : ''}>{l.pct}%</small>}
              </span>
              <div className="cap-tl-track" style={{ height: rows * 24 + 6 }}>
                {hours.map(m => <span key={m} className="cap-tl-grid" style={{ insetInlineStart: pos(m) }} />)}
                {items.map(it => {
                  const label = it.kind === 'job'
                    ? `${it.start}–${it.end} ${it.sub || ''} ${it.technician ? `· ${it.technician}` : ''}`
                    : `${it.start}–${it.end} ${it.title}${it.sub ? ` · ${it.sub}` : ''} · ${t(`capacity.type_${it.service_type}`, it.service_type)}`;
                  return (
                    <span key={`${it.kind}${it.id}${it.start}`} className={`cap-tl-item k-${it.kind} st-${it.service_type}${it.status ? ` s-${it.status}` : ''}`} title={label}
                      style={{ insetInlineStart: pos(it.s), width: `calc(${pos(it.e)} - ${pos(it.s)})`, top: it.row * 24 + 3 }}>
                      <span dir="ltr">{it.kind === 'job' ? (it.sub || it.title) : it.title}</span>
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <div className="cap-legend cap-legend-sm">
        <span><i className="sw booked" />{t('capacity.lg_booking', 'Booking')}</span>
        <span><i className="sw sched" />{t('capacity.lg_job', 'Job (technician booked)')}</span>
      </div>
    </div>
  );
}

/* ── By service type ───────────────────────────────────────────────── */
function SkillTable({ plan, t, fh }) {
  const none = plan.technicians.total > 0 && plan.technicians.skills_recorded === 0;
  return (
    <section className="cap-card cap-span-2">
      <div className="cap-card-head">
        <div>
          <h2><Tools width={16} height={16} /> {t('capacity.by_skill', 'By service type')}</h2>
          <p>{t('capacity.by_skill_hint', 'Hours of technicians qualified for each type against the bookings and work asked for, over the period.')}</p>
        </div>
      </div>
      {none ? (
        <div className="cap-note">
          <InfoCircle width={15} height={15} />
          <span>{t('capacity.skills_missing', 'No technician has skills on file yet, so capacity by service type cannot be shown.')} <Link to="/mechanics">{t('capacity.go_technicians', 'Add skills on the Technicians page')}</Link></span>
        </div>
      ) : (
        <div className="cap-table-scroll">
          <table className="cap-table">
            <thead>
              <tr>
                <th>{t('capacity.th_type', 'Service type')}</th>
                <th className="num">{t('capacity.th_techs', 'Technicians')}</th>
                <th className="num">{t('capacity.th_capacity', 'Capacity')}</th>
                <th className="num">{t('capacity.th_booked', 'Booked')}</th>
                <th className="num">{t('capacity.th_work', 'Jobs')}</th>
                <th className="cap-th-util">{t('capacity.th_util', 'Utilisation')}</th>
              </tr>
            </thead>
            <tbody>
              {plan.by_skill.map(s => {
                const tone = TONE[s.status];
                const w = s.supply_h > 0 ? Math.min(100, (s.demand_h / s.supply_h) * 100) : (s.demand_h > 0 ? 100 : 0);
                return (
                  <tr key={s.type}>
                    <td><b>{t(`capacity.type_${s.type}`, s.label)}</b></td>
                    <td className="num">{s.technicians}</td>
                    <td className="num">{fh(s.supply_h)} h</td>
                    <td className="num">{fh(s.booked_h)} h</td>
                    <td className="num">{fh(s.work_h)} h</td>
                    <td>
                      <span className={`cap-util tone-${s.status === 'none' ? 'grey' : tone}`}>
                        <span className="cap-util-bar"><i style={{ width: `${w}%` }} /></span>
                        <b>{s.status === 'none' ? '—' : s.utilisation_pct == null ? t('capacity.nobody', 'Nobody') : `${s.utilisation_pct}%`}</b>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/* ── Next free booking times ───────────────────────────────────────── */
function NextSlots({ plan, slots, slotType, setSlotType, t, dayName }) {
  const types = plan.meta?.job_types || {};
  const dur = slotType ? plan.settings.durations[slotType] : 60;
  return (
    <section className="cap-card">
      <div className="cap-card-head">
        <div>
          <h2><CalendarPlus width={16} height={16} /> {t('capacity.next_slots', 'Next free times')}</h2>
          <p>{t('capacity.next_slots_hint', 'A free bay, a free technician and room in the day for {{n}} min.', { n: dur })}</p>
        </div>
      </div>
      <select className="cap-input" value={slotType} onChange={e => setSlotType(e.target.value)} aria-label={t('capacity.th_type', 'Service type')}>
        <option value="">{t('capacity.any_service', 'Any service — 60 min')}</option>
        {Object.keys(types).map(k => (
          <option key={k} value={k}>{t(`capacity.type_${k}`, types[k])} — {plan.settings.durations[k]} min</option>
        ))}
      </select>
      {!slots ? <div className="cap-empty sm"><span className="cap-spinner" /></div> : !slots.length ? (
        <div className="cap-empty sm">{t('capacity.no_slots', 'Nothing free in these two weeks.')}</div>
      ) : (
        <ul className="cap-slots">
          {slots.map(s => {
            const q = new URLSearchParams({ new: '1', date: s.date, time: s.time, duration: String(s.duration_min) });
            if (slotType && BOOKING_SERVICE[slotType]) q.set('service', BOOKING_SERVICE[slotType]);
            return (
              <li key={`${s.date}${s.time}`}>
                <span className="cap-slot-when"><b>{dayName(s.date, { weekday: 'short', day: 'numeric', month: 'short' })}</b> <span dir="ltr">{s.time}</span></span>
                <span className="cap-slot-meta">
                  {t('capacity.slot_meta', '{{tech}} technician(s) · {{bays}} bay(s) free', { tech: s.technicians_free ?? '—', bays: s.bays_free })}
                  {s.labour_tight && <em> · {t('capacity.slot_tight', 'buffer')}</em>}
                </span>
                <Link className="cap-btn-mini" to={`/appointments?${q.toString()}`}>{t('capacity.book', 'Book')}</Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ── Work in hand ──────────────────────────────────────────────────── */
function WorkInHand({ plan, t, fh }) {
  const w = plan.work_in_hand;
  return (
    <section className="cap-card">
      <div className="cap-card-head">
        <div>
          <h2><Tools width={16} height={16} /> {t('capacity.work', 'Work in hand')}</h2>
          <p>{t('capacity.work_hint', 'Approved labour still to do on open jobs. What isn\'t scheduled fills the free hours from today.')}</p>
        </div>
      </div>
      <div className="cap-work-sum">
        <span><b>{fh(w.remaining_h)} h</b>{t('capacity.work_left', 'to do')}</span>
        <span><b>{fh(w.scheduled_h)} h</b>{t('capacity.work_sched', 'scheduled')}</span>
        <span className={w.carried_beyond_h > 0 ? 'is-red' : ''}><b>{fh(w.carried_beyond_h)} h</b>{t('capacity.work_beyond', 'beyond the period')}</span>
      </div>
      {!w.jobs.length ? <div className="cap-empty sm">{t('capacity.no_work', 'No approved labour waiting.')}</div> : (
        <ul className="cap-jobs">
          {w.jobs.slice(0, 8).map(j => (
            <li key={j.id}>
              <Link to={`/work-orders/${j.id}`} className="cap-job-no" dir="ltr">{j.work_order_number}</Link>
              <span className="cap-job-meta">{[j.plate_number, t(`capacity.type_${j.service_type}`, j.service_type)].filter(Boolean).join(' · ')}</span>
              <span className="cap-job-h">{fh(j.remaining_h)} h</span>
            </li>
          ))}
        </ul>
      )}
      {w.unsized_n > 0 && <p className="cap-muted cap-mt">{t('capacity.unsized', '{{count}} job(s) have no approved labour yet and are not counted.', { count: w.unsized_n })}</p>}
    </section>
  );
}

/* ── Side panel: leave and settings (managers) ─────────────────────── */
function SidePanel({ tab, setTab, onClose, plan, day, selected, t, dayName, onChanged }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="cap-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="cap-panel" role="dialog" aria-modal="true" aria-labelledby="cap-panel-title">
        <div className="cap-panel-head">
          <h2 id="cap-panel-title">{t('capacity.manage', 'Leave & settings')}</h2>
          <button type="button" className="cap-icon-btn" onClick={onClose} aria-label={t('capacity.close', 'Close')}><Xmark width={16} height={16} /></button>
        </div>
        <div className="cap-seg cap-panel-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'leave'} className={tab === 'leave' ? 'on' : ''} onClick={() => setTab('leave')}>{t('capacity.tab_leave', 'Technician leave')}</button>
          <button type="button" role="tab" aria-selected={tab === 'settings'} className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')}>{t('capacity.tab_settings', 'Workshop settings')}</button>
          <button type="button" role="tab" aria-selected={tab === 'booking'} className={tab === 'booking' ? 'on' : ''} onClick={() => setTab('booking')}>{t('capacity.tab_booking', 'Online booking')}</button>
        </div>
        <div className="cap-panel-body">
          {tab === 'leave'
            ? <LeavePanel plan={plan} day={day} selected={selected} t={t} dayName={dayName} onChanged={onChanged} />
            : tab === 'booking'
              ? <OnlineBookingPanel plan={plan} t={t} onChanged={onChanged} />
              : <SettingsPanel plan={plan} t={t} onChanged={onChanged} />}
        </div>
      </aside>
    </div>
  );
}

function LeavePanel({ plan, day, selected, t, dayName, onChanged }) {
  const types = { annual: 'Annual leave', sick: 'Sick leave', training: 'Training', day_off: 'Day off', public_holiday: 'Public holiday', other: 'Other' };
  const start = selected && selected >= plan.today ? selected : plan.today;
  const [list, setList] = useState(null);
  const [f, setF] = useState({ mechanic_id: '', start_date: start, end_date: start, leave_type: 'annual', partial: false, hours_off: '4', note: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = patch => setF(prev => ({ ...prev, ...patch }));
  const techs = useMemo(() => (day?.technicians || []).slice().sort((a, b) => a.full_name.localeCompare(b.full_name)), [day]);
  const offSel = (day?.technicians || []).filter(x => x.leave);

  const load = useCallback(async () => {
    try {
      const r = await api.get(`/capacity/leave?from=${plan.today}&to=${addDays(plan.today, 60)}`);
      setList(r?.success ? r.data.leave : []);
    } catch { setList([]); }
  }, [plan.today]);
  useEffect(() => { load(); }, [load]);

  const save = async e => {
    e.preventDefault();
    setErr('');
    if (!f.mechanic_id) { setErr(t('capacity.err_pick_tech', 'Choose the technician.')); return; }
    if (f.end_date < f.start_date) { setErr(t('capacity.err_dates', 'The last day is before the first day.')); return; }
    setBusy(true);
    try {
      const r = await api.post('/capacity/leave', {
        mechanic_id: Number(f.mechanic_id), start_date: f.start_date, end_date: f.end_date, leave_type: f.leave_type,
        hours_off: f.partial ? Number(f.hours_off) : null, note: f.note.trim() || null,
      });
      if (!r?.success) { setErr(r?.message || t('capacity.err_save', 'Could not save.')); return; }
      set({ mechanic_id: '', note: '' });
      await load();
      onChanged(t('capacity.leave_saved', 'Leave saved — the plan is updated.'));
    } catch { setErr(t('capacity.err_network', 'Network error — please try again.')); } finally { setBusy(false); }
  };
  const remove = async row => {
    if (!window.confirm(t('capacity.confirm_remove', 'Remove {{name}}\'s leave ({{from}} – {{to}})?', { name: row.full_name, from: row.start_date, to: row.end_date }))) return;
    const r = await api.delete(`/capacity/leave/${row.id}`).catch(() => null);
    if (!r?.success) { setErr(r?.message || t('capacity.err_save', 'Could not save.')); return; }
    await load();
    onChanged(t('capacity.leave_removed', 'Leave removed.'));
  };

  return (
    <>
      <div className="cap-panel-sec">
        <h3>{t('capacity.off_on', 'Off on {{day}}', { day: selected ? dayName(selected) : '' })}</h3>
        {!offSel.length ? <p className="cap-muted">{t('capacity.nobody_off', 'Nobody is on leave that day.')}</p> : (
          <ul className="cap-off">
            {offSel.map(x => (
              <li key={x.id}><b>{x.full_name}</b><span>{t(`capacity.leave_${x.leave.type}`, x.leave.label)}{x.leave.hours_off ? ` · ${x.leave.hours_off} h` : ''}</span></li>
            ))}
          </ul>
        )}
      </div>

      <form className="cap-panel-sec cap-form" onSubmit={save}>
        <h3>{t('capacity.add_leave', 'Add leave')}</h3>
        <label className="cap-field">
          <span>{t('capacity.technician', 'Technician')}</span>
          <select className="cap-input" value={f.mechanic_id} onChange={e => set({ mechanic_id: e.target.value })}>
            <option value="">{t('capacity.choose', 'Choose…')}</option>
            {techs.map(x => <option key={x.id} value={x.id}>{x.full_name}</option>)}
          </select>
        </label>
        <div className="cap-row2">
          <label className="cap-field"><span>{t('capacity.first_day', 'First day')}</span>
            <input className="cap-input" type="date" dir="ltr" value={f.start_date} min={plan.today}
              onChange={e => set({ start_date: e.target.value, end_date: f.end_date < e.target.value ? e.target.value : f.end_date })} /></label>
          <label className="cap-field"><span>{t('capacity.last_day', 'Last day')}</span>
            <input className="cap-input" type="date" dir="ltr" value={f.end_date} min={f.start_date} onChange={e => set({ end_date: e.target.value })} /></label>
        </div>
        <div className="cap-row2">
          <label className="cap-field"><span>{t('capacity.leave_type', 'Type')}</span>
            <select className="cap-input" value={f.leave_type} onChange={e => set({ leave_type: e.target.value })}>
              {Object.entries(types).map(([k, v]) => <option key={k} value={k}>{t(`capacity.leave_${k}`, v)}</option>)}
            </select></label>
          <label className="cap-field"><span>{t('capacity.part_day', 'Part of the day')}</span>
            <span className="cap-inline">
              <input type="checkbox" checked={f.partial} onChange={e => set({ partial: e.target.checked })} />
              <input className="cap-input" type="number" min="0.5" max="16" step="0.5" dir="ltr" disabled={!f.partial} value={f.hours_off}
                onChange={e => set({ hours_off: e.target.value })} aria-label={t('capacity.hours_off_label', 'Hours off')} />
              <span className="cap-muted">h</span>
            </span></label>
        </div>
        <label className="cap-field"><span>{t('capacity.note', 'Note')}</span>
          <input className="cap-input" value={f.note} maxLength={255} onChange={e => set({ note: e.target.value })} /></label>
        {err && <div className="cap-alert sm"><WarningCircle width={15} height={15} /> {err}</div>}
        <button type="submit" className="cap-btn-primary" disabled={busy}><Plus width={15} height={15} /> {busy ? t('capacity.saving', 'Saving…') : t('capacity.save_leave', 'Save leave')}</button>
      </form>

      <div className="cap-panel-sec">
        <h3>{t('capacity.upcoming', 'Upcoming leave (60 days)')}</h3>
        {!list ? <span className="cap-spinner" /> : !list.length ? <p className="cap-muted">{t('capacity.no_leave', 'No leave recorded.')}</p> : (
          <ul className="cap-leave-list">
            {list.map(row => (
              <li key={row.id}>
                <div>
                  <b>{row.full_name}</b>
                  <span dir="ltr">{row.start_date === row.end_date ? row.start_date : `${row.start_date} → ${row.end_date}`}</span>
                  <span>{t(`capacity.leave_${row.leave_type}`, row.label)}{row.hours_off ? ` · ${row.hours_off} h` : ''}{row.note ? ` · ${row.note}` : ''}</span>
                </div>
                {row.source === 'hr'
                  ? <span className="cap-pill tone-navy" title={t('capacity.from_hr', 'From the HR system')}>HR</span>
                  : <button type="button" className="cap-icon-btn sm" onClick={() => remove(row)} aria-label={t('capacity.remove', 'Remove')}><Trash width={14} height={14} /></button>}
              </li>
            ))}
          </ul>
        )}
        <p className="cap-muted cap-mt">{t('capacity.hr_note', 'Once the HR system is connected, its leave appears here too (marked HR) and is changed there.')}</p>
      </div>
    </>
  );
}

function SettingsPanel({ plan, t, onChanged }) {
  const types = plan.meta?.job_types || {};
  const labels = plan.meta?.weekday_labels || {};
  const [s, setS] = useState(() => JSON.parse(JSON.stringify(plan.settings)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = patch => setS(prev => ({ ...prev, ...patch }));
  const setDay = (d, v) => setS(prev => ({ ...prev, opening_hours: { ...prev.opening_hours, [d]: v } }));
  const hoursOf = v => (v ? (toMin(v.close) - toMin(v.open)) / 60 : 0);
  const week = WEEK_ORDER.reduce((sum, d) => sum + hoursOf(s.opening_hours[d]), 0);

  const save = async e => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const { configured, ...body } = s; // eslint-disable-line no-unused-vars
      const r = await api.put('/capacity/settings', body);
      if (!r?.success) { setErr(r?.message || t('capacity.err_save', 'Could not save.')); return; }
      onChanged(t('capacity.settings_saved', 'Settings saved — the plan is updated.'));
    } catch { setErr(t('capacity.err_network', 'Network error — please try again.')); } finally { setBusy(false); }
  };

  return (
    <form className="cap-form" onSubmit={save}>
      {!plan.settings.configured && <div className="cap-note"><InfoCircle width={15} height={15} /> <span>{t('capacity.defaults_note', 'These are the defaults. Save them to make them this workshop\'s.')}</span></div>}
      <div className="cap-panel-sec">
        <h3>{t('capacity.opening_hours', 'Opening hours')} <span className="cap-muted">· {t('capacity.week_hours', '{{h}} h a week', { h: Math.round(week * 10) / 10 })}</span></h3>
        <div className="cap-hours">
          {WEEK_ORDER.map(d => {
            const v = s.opening_hours[d];
            return (
              <div key={d} className={`cap-hours-row${v ? '' : ' is-closed'}`}>
                <label className="cap-inline">
                  <input type="checkbox" checked={!!v} onChange={e => setDay(d, e.target.checked ? { open: '08:00', close: '18:00' } : null)} />
                  <span>{t(`capacity.wd_${d}`, labels[d] || d)}</span>
                </label>
                {v ? (
                  <span className="cap-inline">
                    <input className="cap-input" type="time" dir="ltr" value={v.open} onChange={e => setDay(d, { ...v, open: e.target.value })} aria-label={t('capacity.opens', 'Opens')} />
                    <span>–</span>
                    <input className="cap-input" type="time" dir="ltr" value={v.close} onChange={e => setDay(d, { ...v, close: e.target.value })} aria-label={t('capacity.closes', 'Closes')} />
                  </span>
                ) : <span className="cap-muted">{t('capacity.closed', 'Closed')}</span>}
              </div>
            );
          })}
        </div>
      </div>

      <div className="cap-panel-sec">
        <h3>{t('capacity.labour', 'Labour')}</h3>
        <div className="cap-row2">
          <label className="cap-field"><span>{t('capacity.shift_hours', 'Shift (hours a day)')}</span>
            <input className="cap-input" type="number" min="1" max="16" step="0.25" dir="ltr" value={s.shift_hours} onChange={e => set({ shift_hours: e.target.value })} /></label>
          <label className="cap-field"><span>{t('capacity.efficiency', 'Efficiency %')}</span>
            <input className="cap-input" type="number" min="30" max="100" dir="ltr" value={s.efficiency_pct} onChange={e => set({ efficiency_pct: e.target.value })} /></label>
        </div>
        <div className="cap-row2">
          <label className="cap-field"><span>{t('capacity.buffer', 'Booking buffer %')}</span>
            <input className="cap-input" type="number" min="0" max="50" dir="ltr" value={s.booking_buffer_pct} onChange={e => set({ booking_buffer_pct: e.target.value })} /></label>
          <label className="cap-field"><span>{t('capacity.warn_at', 'Amber from %')}</span>
            <input className="cap-input" type="number" min="50" max="100" dir="ltr" value={s.warn_pct} onChange={e => set({ warn_pct: e.target.value })} /></label>
        </div>
        <p className="cap-muted">{t('capacity.labour_hint', 'A technician gives shift × efficiency productive hours a day (never more than the opening hours). The buffer is kept for walk-ins and overruns: bookings past it are saved with a warning; past 100 % they are refused.')}</p>
      </div>

      <div className="cap-panel-sec">
        <h3>{t('capacity.durations', 'Booking length by service type')}</h3>
        <div className="cap-durations">
          {Object.keys(types).map(k => (
            <label key={k} className="cap-field">
              <span>{t(`capacity.type_${k}`, types[k])}</span>
              <span className="cap-inline">
                <input className="cap-input" type="number" min="15" max="600" step="15" dir="ltr" value={s.durations[k]}
                  onChange={e => setS(prev => ({ ...prev, durations: { ...prev.durations, [k]: e.target.value } }))} />
                <span className="cap-muted">min</span>
              </span>
            </label>
          ))}
        </div>
      </div>
      {err && <div className="cap-alert sm"><WarningCircle width={15} height={15} /> {err}</div>}
      <div className="cap-panel-foot">
        <button type="submit" className="cap-btn-primary" disabled={busy}>{busy ? t('capacity.saving', 'Saving…') : t('capacity.save_settings', 'Save settings')}</button>
      </div>
    </form>
  );
}

/**
 * Online booking (backend lib/online-booking.js, /api/capacity/online-booking):
 * the services the website offers, their price and booking length, how much
 * notice and how far ahead. Free times come from this page's capacity.
 */
function OnlineBookingPanel({ plan, t, onChanged }) {
  const types = plan.meta?.job_types || {};
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    let live = true;
    api.get('/capacity/online-booking')
      .then(r => { if (live) { if (r?.success) setS(r.data.settings); else setErr(r?.message || t('capacity.err_load', 'Could not load.')); } })
      .catch(() => live && setErr(t('capacity.err_network', 'Network error — please try again.')));
    return () => { live = false; };
  }, [t]);

  if (!s) return err ? <div className="cap-alert sm"><WarningCircle width={15} height={15} /> {err}</div> : <p className="cap-muted">{t('capacity.loading', 'Loading…')}</p>;

  const set = patch => setS(prev => ({ ...prev, ...patch }));
  const setSvc = (i, patch) => setS(prev => ({ ...prev, services: prev.services.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
  const addSvc = () => setS(prev => ({ ...prev, services: [...prev.services, { key: '', name: '', service_type: 'service', price_aed: '', price_from: true, duration_min: plan.settings?.durations?.service || 60, active: true }] }));
  const delSvc = i => setS(prev => ({ ...prev, services: prev.services.filter((_, j) => j !== i) }));

  const save = async e => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const { configured, ...body } = s; // eslint-disable-line no-unused-vars
      const r = await api.put('/capacity/online-booking', body);
      if (!r?.success) { setErr(r?.message || t('capacity.err_save', 'Could not save.')); return; }
      setS(r.data.settings);
      onChanged(t('capacity.booking_saved', 'Online booking saved.'));
    } catch (ex) { setErr(ex?.response?.data?.message || t('capacity.err_network', 'Network error — please try again.')); } finally { setBusy(false); }
  };

  return (
    <form className="cap-form" onSubmit={save}>
      <div className="cap-panel-sec">
        <label className="cap-inline">
          <input type="checkbox" checked={!!s.enabled} onChange={e => set({ enabled: e.target.checked })} />
          <strong>{t('capacity.booking_on', 'Customers can book online')}</strong>
        </label>
        <p className="cap-muted">{t('capacity.booking_hint', 'The website shows the services below and the free times from this page (opening hours, bays, technicians, leave). Online bookings arrive in Appointments as pending, and the Service Advisors are notified.')}</p>
        <div className="cap-row2">
          <label className="cap-field"><span>{t('capacity.min_notice', 'Minimum notice (hours)')}</span>
            <input className="cap-input" type="number" min="0" max="168" step="0.5" dir="ltr" value={s.min_notice_hours} onChange={e => set({ min_notice_hours: e.target.value })} /></label>
          <label className="cap-field"><span>{t('capacity.max_days', 'Book up to (days ahead)')}</span>
            <input className="cap-input" type="number" min="1" max="180" dir="ltr" value={s.max_days_ahead} onChange={e => set({ max_days_ahead: e.target.value })} /></label>
        </div>
      </div>

      <div className="cap-panel-sec">
        <h3>{t('capacity.booking_services', 'Services and prices')}</h3>
        <p className="cap-muted">{t('capacity.price_hint', 'Price in AED including 5% VAT, as the customer pays it; leave it blank for "Price on inspection". Tick "from" to show "From AED …".')}</p>
        {s.services.map((x, i) => (
          <div key={i} className="cap-panel-sec" style={{ borderTop: '1px solid var(--border, #e5e7eb)', paddingTop: 8 }}>
            <div className="cap-row2">
              <label className="cap-field"><span>{t('capacity.svc_name', 'Service')}</span>
                <input className="cap-input" value={x.name} maxLength={100} required onChange={e => setSvc(i, { name: e.target.value })} /></label>
              <label className="cap-field"><span>{t('capacity.svc_type', 'Service type')}</span>
                <select className="cap-input" value={x.service_type} onChange={e => setSvc(i, { service_type: e.target.value })}>
                  {Object.keys(types).map(k => <option key={k} value={k}>{t(`capacity.type_${k}`, types[k])}</option>)}
                </select></label>
            </div>
            <div className="cap-row2">
              <label className="cap-field"><span>{t('capacity.svc_price', 'Price incl. VAT (AED)')}</span>
                <input className="cap-input" type="number" min="0" step="0.01" dir="ltr" value={x.price_aed ?? ''} onChange={e => setSvc(i, { price_aed: e.target.value })} /></label>
              <label className="cap-field"><span>{t('capacity.svc_length', 'Booking length (min)')}</span>
                <input className="cap-input" type="number" min="15" max="600" step="15" dir="ltr" value={x.duration_min} onChange={e => setSvc(i, { duration_min: e.target.value })} /></label>
            </div>
            <div className="cap-inline" style={{ justifyContent: 'space-between' }}>
              <label className="cap-inline"><input type="checkbox" checked={x.price_from !== false} onChange={e => setSvc(i, { price_from: e.target.checked })} /> <span>{t('capacity.svc_from', 'Show as "from"')}</span></label>
              <label className="cap-inline"><input type="checkbox" checked={x.active !== false} onChange={e => setSvc(i, { active: e.target.checked })} /> <span>{t('capacity.svc_active', 'Offered online')}</span></label>
              <button type="button" className="cap-icon-btn" onClick={() => delSvc(i)} aria-label={t('capacity.svc_remove', 'Remove service')}><Trash width={15} height={15} /></button>
            </div>
          </div>
        ))}
        <button type="button" className="cap-btn-ghost" onClick={addSvc}><Plus width={14} height={14} /> {t('capacity.svc_add', 'Add service')}</button>
      </div>
      {err && <div className="cap-alert sm"><WarningCircle width={15} height={15} /> {err}</div>}
      <div className="cap-panel-foot">
        <button type="submit" className="cap-btn-primary" disabled={busy}>{busy ? t('capacity.saving', 'Saving…') : t('capacity.save_booking', 'Save online booking')}</button>
      </div>
    </form>
  );
}
