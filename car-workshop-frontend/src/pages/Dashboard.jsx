/*
 * Dashboard. Layout: Figma "Traseallo Admin Dashboard — Redesign" → Dashboard ·
 * populated (9:2): greeting and period, five number cards, the week as bars,
 * recent work orders, and on the right the team right now and the workshop by
 * step. Traseallo admin look (admin-tokens.css). Data: GET /stats?period=week|month|all.
 */
import { useState, useEffect, useContext, useCallback, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Plus, ArrowRight, ClipboardCheck, Garage, Clock, CheckCircle, Group,
} from 'iconoir-react';
import { AuthContext } from '../context/AuthContext';
import api from '../lib/api';
import { fmtCurrency } from '../utils/currency';
import MyTasks from '../components/workflow/MyTasks';
import { DashboardSkeleton } from '../components/Loader';
import { canDo, hasModule } from '../lib/permissions';
import { woLabel, woTone, woDisplayKey } from '../lib/statusLabels';
import './Dashboard.css';
import './Home.css';
import { serverTime } from '../lib/serverTime';

const REFRESH_MS = 60000;
const PERIODS = ['week', 'month', 'all'];

const num = (v) => Number(v || 0);
const fmtInt = (v) => num(v).toLocaleString('en-AE');

function greetingKey(date = new Date()) {
  const h = date.getHours();
  if (h < 12) return ['ui.home.morning', 'Good morning, {{name}}'];
  if (h < 17) return ['ui.home.afternoon', 'Good afternoon, {{name}}'];
  return ['ui.home.evening', 'Good evening, {{name}}'];
}

function Delta({ value }) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return null;
  const v = Math.round(Number(value));
  const cls = v > 0 ? 'up' : v < 0 ? 'down' : '';
  return <span className={`eh-delta ${cls}`}>{v > 0 ? '+' : ''}{v}%</span>;
}

function Kpi({ to, label, Icon, value, chip, chipTone = '', foot }) {
  const body = (
    <>
      <span className="eh-kpi-top">
        <span className="eh-kpi-label">{label}</span>
        <Icon width={18} height={18} strokeWidth={1.6} aria-hidden="true" />
      </span>
      <span className="eh-kpi-value">{value}</span>
      <span className="eh-kpi-foot">
        {chip !== undefined && chip !== null && (typeof chip === 'object' ? chip : <span className={`eh-delta ${chipTone}`}>{chip}</span>)}
        {foot && <span>{foot}</span>}
      </span>
    </>
  );
  return to ? <Link to={to} className="eh-kpi">{body}</Link> : <div className="eh-kpi">{body}</div>;
}

/** Opened vs completed per day: completed in the brand dark, the rest light; today in orange */
function WeekBars({ days, locale, t, granularity = 'day' }) {
  const max = Math.max(1, ...days.map(d => num(d.orders)));
  const step = Math.max(1, Math.ceil(max / 4));
  const top = step * 4;
  const todayIso = new Date().toISOString().slice(0, 10);
  return (
    <>
      <div className="eh-legend">
        <span><i style={{ background: 'var(--ad-chart-1)' }} />{t('ui.home.completed', 'Completed')}</span>
        <span><i style={{ background: 'var(--neutral-200)' }} />{t('ui.home.open_still', 'Opened, not completed')}</span>
      </div>
      <div className="eh-chart">
        <div className="eh-yaxis" aria-hidden="true">
          {[4, 3, 2, 1, 0].map(i => <span key={i}>{step * i}</span>)}
        </div>
        <div className="eh-plot">
          <div className="eh-gridlines" aria-hidden="true">{[0, 1, 2, 3, 4].map(i => <i key={i} />)}</div>
          {days.map(d => {
            const iso = String(d.date).slice(0, 10);
            const opened = num(d.orders);
            const done = Math.min(opened, num(d.delivered));
            const rest = opened - done;
            const isToday = iso === todayIso || (iso.length === 7 && todayIso.startsWith(iso));
            const when = new Date(`${iso.length === 7 ? `${iso}-15` : iso}T12:00:00`);
            const day = granularity === 'month' ? when.toLocaleDateString(locale, { month: 'short' })
              : days.length > 8 ? when.toLocaleDateString(locale, { day: 'numeric' })
              : when.toLocaleDateString(locale, { weekday: 'short' });
            return (
              <div key={iso} className={`eh-bar-col${isToday ? ' is-today' : ''}`}
                aria-label={t('ui.home.bar_label', '{{day}}: {{opened}} opened, {{done}} completed', { day, opened, done })}>
                <span className="eh-bar-tip">{opened} · {done}</span>
                <div className="eh-bar-stack">
                  <div className="eh-bar eh-bar--rest" style={{ height: `${(rest / top) * 100}%` }} />
                  <div className="eh-bar eh-bar--done" style={{ height: `${(done / top) * 100}%` }} />
                </div>
                <span className="eh-bar-day">{isToday ? t('ui.home.today', 'Today') : day}</span>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

export default function Dashboard() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { user } = useContext(AuthContext);
  const [period, setPeriod] = useState('week');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const locale = String(i18n.language).startsWith('ar') ? 'ar-AE' : 'en-AE';

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api.get(`/stats?period=${period}`);
      if (res?.success) setData(res.data || {});
    } catch { /* keep the last numbers */ }
    finally { if (!silent) setLoading(false); }
  }, [period]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === 'visible') load(true); }, REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  const k = data?.kpis || {};
  const days = data?.daily_chart || [];
  const granularity = data?.period?.granularity || 'day';
  const recent = (data?.recent_orders || []).slice(0, 6);
  const byStep = useMemo(() => {
    const merged = new Map();
    (data?.orders_by_status || []).forEach(r => {
      const key = woDisplayKey(r.status);
      if (key === 'cancelled') return;
      merged.set(key, (merged.get(key) || 0) + num(r.count));
    });
    return [...merged.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count);
  }, [data]);
  const stepMax = Math.max(1, ...byStep.map(s => s.count));

  const periodWord = {
    week: t('ui.home.this_week', 'This week'),
    month: t('ui.home.this_month', 'This month'),
    all: t('ui.home.all_time', 'All time'),
  };
  const vs = period === 'week' ? t('ui.home.vs_last_week', 'vs this point last week')
    : period === 'month' ? t('ui.home.vs_last_month', 'vs this point last month') : '';

  const name = (user?.full_name || user?.username || '').split(' ')[0];
  const [gKey, gDef] = greetingKey();
  const today = new Date().toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });

  const techTotal = num(k.total_mechanics);
  const techBusy = num(k.busy_mechanics);
  const techFree = num(k.available_mechanics);
  const techOff = Math.max(0, techTotal - techBusy - techFree);
  const pct = (n) => (techTotal ? `${(n / techTotal) * 100}%` : '0');

  const periodOrders = period === 'all' ? k.total_orders_all_time : k.orders_period;
  const periodDone = period === 'all' ? k.completed_orders_all_time : k.completed_period;
  const doneRate = num(periodOrders) ? Math.round((num(periodDone) / num(periodOrders)) * 100) : 0;
  const fmtWhen = (iso) => {
    if (!iso) return '';
    const d = serverTime(iso);
    const sameDay = d.toDateString() === new Date().toDateString();
    return sameDay ? d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
  };

  if (loading && !data) return <DashboardSkeleton />;

  return (
    <div className="eh">
      <header className="eh-head">
        <div>
          <h1 className="eh-hello">{t(gKey, gDef, { name })}</h1>
          <p className="eh-meta">
            {today} · <b>{t('ui.home.in_workshop_n', '{{count}} in the workshop', { count: num(k.active_orders) + num(k.waiting_orders) })}</b>
            {techTotal > 0 && <> · <b>{t('ui.home.techs_n', '{{count}} technicians', { count: techTotal })}</b></>}
          </p>
        </div>
        <div className="eh-head-actions">
          <div className="eh-seg" role="tablist" aria-label={t('ui.home.period', 'Period')}>
            {PERIODS.map(p => (
              <button key={p} type="button" role="tab" aria-selected={period === p} className={period === p ? 'is-on' : ''} onClick={() => setPeriod(p)}>
                {periodWord[p]}
              </button>
            ))}
          </div>
          {canDo(user, 'job.open') && (
            <Link to="/work-orders?new=1" className="pk-btn pk-btn--primary">
              <Plus width={16} height={16} strokeWidth={2} /> {t('dashboard.new_order', 'New Work Order')}
            </Link>
          )}
        </div>
      </header>

      <section className="eh-kpis" aria-label={t('ui.home.numbers', 'Numbers')}>
        <Kpi to="/work-orders" Icon={ClipboardCheck}
          label={period === 'all' ? t('ui.home.k_orders_all', 'Work orders') : t('ui.home.k_orders', 'Work orders opened')}
          value={fmtInt(periodOrders)}
          chip={period !== 'all' ? <Delta value={k.delta_orders_period} /> : null}
          foot={period === 'all' ? t('ui.home.today_n', '{{count}} today', { count: num(k.orders_today) }) : vs} />
        <Kpi to="/vehicle-board" Icon={Garage} label={t('ui.home.k_in_work', 'In the workshop')}
          value={fmtInt(k.active_orders)} chip={t('ui.home.n_in_work', '{{count}} in work', { count: num(k.in_progress_orders) })} chipTone="info"
          foot={t('ui.home.right_now', 'right now')} />
        <Kpi to="/work-orders" Icon={Clock} label={t('ui.home.k_waiting', 'Waiting')}
          value={fmtInt(k.waiting_orders)} chip={num(k.waiting_orders) > 0 ? t('ui.home.to_start', 'to start') : null} chipTone="warn"
          foot={t('ui.home.waiting_sub', 'checked in, not started')} />
        <Kpi to="/work-orders" Icon={CheckCircle} label={t('ui.home.k_done', 'Completed')}
          value={fmtInt(periodDone)} chip={`${doneRate}%`} chipTone={doneRate >= 80 ? 'up' : ''}
          foot={t('ui.home.of_opened', 'of work orders opened')} />
        <Kpi to={hasModule(user, 'mechanics') ? '/mechanics' : undefined} Icon={Group} label={t('ui.home.k_techs', 'Technicians busy')}
          value={techTotal ? `${techBusy}/${techTotal}` : '0'} chip={t('ui.home.n_free', '{{count}} free', { count: techFree })}
          foot={t('ui.home.on_shift', 'on shift now')} />
      </section>

      <div className="eh-grid">
        <div className="eh-col">
          <section className="eh-card">
            <div className="eh-card-head">
              <div>
                <h2 className="eh-card-title">{t('ui.home.chart_title', 'Work orders · {{period}}', { period: periodWord[period].toLowerCase() })}</h2>
                <p className="eh-card-sub">{granularity === 'month' ? t('ui.home.chart_sub_month', 'Opened vs completed, by month') : t('ui.home.chart_sub_day', 'Opened vs completed, by day')}</p>
              </div>
              {hasModule(user, 'reports') && <Link to="/reports" className="eh-link">{t('ui.home.open_report', 'Open report')} <ArrowRight width={14} height={14} /></Link>}
            </div>
            <div className="eh-card-body">
              {days.length ? <WeekBars days={days} locale={locale} t={t} granularity={granularity} /> : <div className="eh-empty">{t('ui.home.no_chart', 'No work orders in this period.')}</div>}
            </div>
          </section>

          <section className="eh-card">
            <div className="eh-card-head">
              <div>
                <h2 className="eh-card-title">{t('ui.home.recent', 'Recent work orders')}</h2>
                <p className="eh-card-sub">{t('ui.home.recent_sub', 'The last {{count}} opened', { count: recent.length })}</p>
              </div>
              <Link to="/work-orders" className="eh-link">{t('ui.home.view_all', 'View all')} <ArrowRight width={14} height={14} /></Link>
            </div>
            {recent.length ? (
              <div style={{ overflowX: 'auto' }}>
                <table className="pk-table">
                  <thead>
                    <tr>
                      <th>{t('ui.home.col_order', 'Work order')}</th>
                      <th>{t('ui.home.col_vehicle', 'Vehicle')}</th>
                      <th>{t('ui.home.col_tech', 'Technician')}</th>
                      <th>{t('ui.home.col_status', 'Status')}</th>
                      <th style={{ textAlign: 'end' }}>{t('ui.home.col_cost', 'Cost')}</th>
                      <th style={{ textAlign: 'end' }}>{t('ui.home.col_time', 'Opened')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map(o => {
                      const tone = woTone(o);
                      const cost = num(o.total_amount || o.service_fee);
                      return (
                        <tr key={o.id} onClick={() => navigate(`/work-orders/${o.id}`)}>
                          <td>
                            <div className="pk-cell-main" style={{ fontWeight: 600 }}>{o.work_order_number}</div>
                            <div className="pk-cell-sub">{o.customer_name || ''}</div>
                          </td>
                          <td>
                            <div className="pk-cell-main">{[o.vehicle_make, o.vehicle_model].filter(Boolean).join(' ') || '—'}</div>
                            {o.vehicle_plate_number && <div className="pk-cell-sub">{o.vehicle_plate_number}</div>}
                          </td>
                          <td>{o.mechanic_name ? <span className="pk-cell-main">{o.mechanic_name}</span> : <span className="pk-nil">{t('ui.home.unassigned', 'Unassigned')}</span>}</td>
                          <td><span className="pk-chip" style={{ background: tone.bg, color: tone.color }}>{woLabel(t, o, 'short')}</span></td>
                          <td style={{ textAlign: 'end' }}>{cost > 0 ? <span className="pk-cell-main">{fmtCurrency(cost)}</span> : <span className="pk-nil">—</span>}</td>
                          <td style={{ textAlign: 'end' }}><span className="pk-cell-sub">{fmtWhen(o.created_at)}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : <div className="eh-card-body"><div className="eh-empty">{t('ui.home.no_recent', 'No work orders yet.')}</div></div>}
          </section>

          <MyTasks />
        </div>

        <div className="eh-col">
          <section className="eh-card">
            <div className="eh-card-head">
              <div>
                <h2 className="eh-card-title">{t('ui.home.team_title', 'Technicians right now')}</h2>
                <p className="eh-card-sub">{t('ui.home.techs_n', '{{count}} technicians', { count: techTotal })}</p>
              </div>
              {hasModule(user, 'team-leader') && <Link to="/team-leader" className="eh-link">{t('ui.home.team_board', 'Team board')} <ArrowRight width={14} height={14} /></Link>}
            </div>
            <div className="eh-card-body">
              <div className="eh-stack" aria-hidden="true">
                <i style={{ width: pct(techBusy), background: 'var(--ad-chart-2)' }} />
                <i style={{ width: pct(techFree), background: 'var(--green-600)' }} />
                <i style={{ width: pct(techOff), background: 'var(--neutral-300)' }} />
              </div>
              <div className="eh-rows">
                {[
                  ['busy', 'var(--ad-chart-2)', t('ui.home.busy', 'On a job'), t('ui.home.busy_sub', 'clocked on to a task'), techBusy],
                  ['free', 'var(--green-600)', t('ui.home.free', 'Free'), t('ui.home.free_sub', 'ready for the next job'), techFree],
                  ['off', 'var(--neutral-300)', t('ui.home.off', 'Off shift'), t('ui.home.off_sub', 'not signed in today'), techOff],
                ].map(([key, color, label, sub, n]) => (
                  <div key={key} className="eh-row">
                    <span className="eh-row-dot" style={{ background: color }} />
                    <span className="eh-row-text"><span className="eh-row-name" style={{ display: 'block' }}>{label}</span><span className="eh-row-sub">{sub}</span></span>
                    <span className="eh-row-value">{n}</span>
                  </div>
                ))}
              </div>
            </div>
          </section>

          <section className="eh-card">
            <div className="eh-card-head">
              <div>
                <h2 className="eh-card-title">{t('ui.home.steps_title', 'Workshop by step')}</h2>
                <p className="eh-card-sub">{t('ui.home.steps_sub', 'Work orders at each step')}</p>
              </div>
              {hasModule(user, 'service-status') && <Link to="/vehicle-board" className="eh-link">{t('ui.home.board', 'Board')} <ArrowRight width={14} height={14} /></Link>}
            </div>
            <div className="eh-card-body">
              {byStep.length ? (
                <div className="eh-rank">
                  {byStep.slice(0, 6).map((s, i) => (
                    <div key={s.key} className="eh-rank-item">
                      <span className="eh-rank-n">{i + 1}</span>
                      <span>
                        <span className="eh-rank-name" style={{ display: 'block' }}>{woLabel(t, s.key)}</span>
                        <span className="eh-rank-track" style={{ display: 'block' }}><i style={{ width: `${(s.count / stepMax) * 100}%` }} /></span>
                      </span>
                      <span className="eh-rank-value">{s.count}<small>{t('ui.home.orders_word', 'work orders')}</small></span>
                    </div>
                  ))}
                </div>
              ) : <div className="eh-empty">{t('ui.home.no_steps', 'Nothing in the workshop.')}</div>}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
