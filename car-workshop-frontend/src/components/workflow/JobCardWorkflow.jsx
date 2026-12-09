/**
 * JobCardWorkflow — the workshop workflow, Steps 1–7, on the job card screen
 * (Pioneer_Complete_Workshop_Workflow_Steps_1_to_7.pdf).
 *
 * Where the job stands (stepper), what has to happen next and whose job it is
 * (banner), and the actions for each step. Everything comes from
 * GET /api/workflow/work-orders/:id (backend lib/workflow.js); the actions call
 * the workflow, job card, estimate and invoice routes and then reload.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Check, Xmark, User, Car, Page, Search, Wrench, ShieldCheck, Key, Phone, Mail, Plus,
  Play, Pause, Square, Box3dPoint, Clock, WarningTriangle, Printer, NavArrowRight, Refresh, Calendar,
} from 'iconoir-react';
import api from '../../lib/api';
import { fmtCurrency } from '../../utils/currency';
import { jcLabel, timeStateLabel } from '../../lib/statusLabels';
import { buildStatusMessage } from '../../lib/whatsapp';
import { customerStatusUrl } from '../../lib/customerLink';
import { hasModule } from '../../lib/modules';
import { useJobTypes } from '../../lib/intakeOptions';
import JobTasksPanel from './JobTasksPanel';
import { VehicleFormFields, EMPTY_VEHICLE } from '../NewWorkOrderModal';
import RecipientsPicker from '../RecipientsPicker';
import './JobCardWorkflow.css';

const STEP_ICONS = { classification: User, intake: Car, job_card: Page, inspection_pricing: Search, estimate: Mail, work: Wrench, closure: ShieldCheck };
const DEPARTMENTS = [
  ['mechanical', 'Mechanical'], ['body_paint', 'Body & paint'], ['electrical', 'Electrical'], ['tyres', 'Tyres'], ['other', 'Other'],
];
// Job card status → pill colour. The words are the shared job card labels
// (lib/statusLabels.js jcLabel), the same ones the technician sees.
const JC_TONE = {
  open: 'neutral', parts_requested: 'warn', parts_issued: 'info', in_progress: 'info', qc_pending: 'warn',
  qc_passed: 'good', qc_failed: 'bad', ready_for_billing: 'good', billed: 'good', cancelled: 'neutral',
};
const jcPill = (t, status) => [jcLabel(t, status), JC_TONE[status] || 'neutral'];
/** The main card is the Inspection job card until it is converted to the Main job card (client feedback, 27 Nov 2026, point 5). */
const cardName = (t, c) => (c.parent_job_card_id ? `${t('workflow.sub', 'Sub-job card')}: ${c.title || ''}`
  : c.converted_at ? t('workflow.main_card', 'Main job card') : t('workflow.inspection_card', 'Inspection job card'));
const SUBCATS = { internal: [['fleet', 'Fleet'], ['insurance', 'Insurance'], ['asset', 'Asset'], ['staff', 'Staff']], external: [['fleet', 'Fleet'], ['insurance', 'Insurance'], ['walkin', 'Walk-in']] };
/** English names of the subcategories (the fallback when a key is not translated). */
const SUB_NAMES = { fleet: 'Fleet', insurance: 'Insurance', asset: 'Asset', walkin: 'Walk-in', staff: 'Staff' };

// What the viewer may do comes from the server (lib/roles.js capabilities),
// so the screen and the API agree — including roles changed in Settings.
function rolesFrom(capabilities = []) {
  const can = c => capabilities.includes(c);
  return {
    can,
    open: can('job.open'), estimate: can('estimate.raise'), approval: can('customer.approval'),
    techInspect: can('tech.inspect'),
    leader: can('job.assign'), time: can('time.book'), parts: can('parts.request'),
    store: can('store.issue'), qc: can('qc.perform'), handover: can('delivery.handover'),
  };
}
/** The capability the "next" action needs (to mark it "your turn"). */
const NEXT_CAP = {
  classify: 'job.open', intake: 'job.open', intake_missing: 'job.open', open_job_card: 'job.open',
  physical_inspection: 'job.open', finish_physical_inspection: 'job.open', send_inspection_link: 'estimate.raise', counter_needs_estimate: 'estimate.raise', create_estimate: 'estimate.raise', create_estimate_from_inspection: 'estimate.raise', price_labour: 'estimate.raise',
  technical_inspection: 'tech.inspect', create_estimate_from_report: 'estimate.raise',
  send_estimate: 'estimate.raise', price_parts: 'estimate.price_parts', price_parts_categories: 'estimate.price_parts', approve_estimate: 'estimate.approve', record_approval: 'customer.approval',
  request_parts: 'parts.request', assign: 'job.assign', parts_waiting: 'store.issue', work: 'time.book', qc_failed: 'job.assign', qc: 'qc.perform',
  contact: 'delivery.handover', payment: 'delivery.handover', gate_pass: 'delivery.handover', close: 'delivery.handover', rejected_all: 'customer.approval',
  // Client feedback, 27 Nov 2026
  assign_advisor: 'job.open', confirm_received: 'job.open', convert_main: 'estimate.raise',
  raise_invoice: 'delivery.handover', send_invoice: 'delivery.handover', await_invoice: 'delivery.handover',
  gate_pass_stopped: 'delivery.handover', await_release: 'gate.release',
};

// Reclassifying an account (the class, or a subcategory already set) is the
// Workshop Manager's call (backend customers.js); job.open may only fill in a
// missing external subcategory.
const MANAGER_ROLES = ['admin', 'super_admin', 'general_manager', 'workshop_manager'];
const isManager = u => !!u && (u.is_owner === true || Number(u.is_owner) === 1
  || MANAGER_ROLES.includes(u.role) || MANAGER_ROLES.includes(u.role_slug));

/** Odometer as typed → digits only (Arabic-Indic digits converted; spaces and
 *  thousands commas dropped). Anything else ('12.5', '1e5', '-500') is kept so
 *  the check below refuses it instead of silently turning it into another number. */
const normKm = v => String(v ?? '')
  .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x660))
  .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x6F0))
  .replace(/[\s,]/g, '');
const normVin = v => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const fmtMin = m => { const h = Math.floor(m / 60), mm = Math.round(m % 60); return h ? `${h}h ${String(mm).padStart(2, '0')}m` : `${mm}m`; };
const hhmm = s => (s ? String(s).replace('T', ' ').slice(11, 16) : '');
const dateOnly = s => (s ? String(s).slice(0, 10) : '');
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/*
 * `range` — the steps this page shows (client meeting, 3 Nov 2026, point 6):
 * the work order is Steps 1–3 and is completed once its job card opens; the
 * job card (Job Cards module) is Steps 4–7. Each side points to the other
 * when the next action is there. Default: all seven (older jobs without a job card).
 */
/*
 * onData(payload) — called after every load, so the page can show what the
 * workflow knows (the Work Order page lists the job cards from it).
 * collapseWhenDone — the Work Order page (30 Nov 2026): once Steps 1–3 are
 * done the section folds to one line ("Intake done"), with "Show steps";
 * where the job stands is shown by the job cards list above it.
 */
export default function JobCardWorkflow({ workOrderId, user, currency = 'AED', mechanics = [], workshopName, onChanged, version, range = [1, 7], onData, collapseWhenDone = false }) {
  const onDataRef = useRef(onData);
  onDataRef.current = onData;
  const [expanded, setExpanded] = useState(false);
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [capsState, setCapsState] = useState([]);
  const roles = useMemo(() => rolesFrom(capsState), [capsState]);
  const money = v => fmtCurrency(v, currency);
  // Server strings come with an i18n key + params; English is the fallback.
  const tx = (i18n, fallback) => {
    if (!i18n?.key) return fallback;
    // "Internal · Fleet": both halves translated separately
    if (i18n.key.startsWith('sum.class_') && i18n.params?.sub) {
      return `${t(`workflow.val.${i18n.key.slice(4)}`)} · ${t(`workflow.val.sub_${i18n.params.sub}`, SUB_NAMES[i18n.params.sub] || i18n.params.sub)}`;
    }
    return t(`workflow.${i18n.key}`, { defaultValue: fallback, ...(i18n.params || {}) });
  };

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState(null);
  const [modal, setModal] = useState(null); // { type, ... }
  const loadedAt = useRef(Date.now());
  const [, setTick] = useState(0);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const r = await api.get(`/workflow/work-orders/${workOrderId}`);
      if (r.success) { setData(r.data); setCapsState(r.data?.you?.capabilities || []); setLoadError(''); loadedAt.current = Date.now(); onDataRef.current?.(r.data); }
      else setLoadError(r.message || t('workflow.load_failed', 'Could not load the workflow.'));
    } catch {
      setLoadError(t('workflow.network', 'Network error — check the connection.'));
    } finally { setLoading(false); }
  }, [workOrderId, t]);

  useEffect(() => { load(); }, [load]);
  // The rest of the job card page changed the work order (status, technician…)
  useEffect(() => { if (version !== undefined) load(true); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const i = setInterval(() => load(true), 30000); return () => clearInterval(i); }, [load]);
  // live timers tick between reloads
  const running = data?.job_cards?.some(c => c.time?.state === 'running');
  useEffect(() => { if (!running) return; const i = setInterval(() => setTick(x => x + 1), 15000); return () => clearInterval(i); }, [running]);
  const inRange = n => n >= range[0] && n <= range[1];
  useEffect(() => {
    if (data && selected == null) setSelected(Math.min(Math.max(data.current_step || 7, range[0]), range[1]));
  }, [data, selected]); // eslint-disable-line react-hooks/exhaustive-deps
  // On a phone the stepper scrolls sideways: keep the selected step in view.
  const stepperRef = useRef(null);
  useEffect(() => {
    const el = stepperRef.current?.querySelector('.is-selected');
    const box = stepperRef.current;
    if (el && box && box.scrollWidth > box.clientWidth) box.scrollTo({ left: el.offsetLeft - box.clientWidth / 2 + el.clientWidth / 2, behavior: 'smooth' });
  }, [selected, data?.current_step]);
  useEffect(() => { if (!toast) return; const i = setTimeout(() => setToast(null), 4500); return () => clearTimeout(i); }, [toast]);

  // "Go" on the next-step bar: bring the step's panel into view and point at
  // its main button (the panel may already be the one showing).
  const panelRef = useRef(null);
  const [cue, setCue] = useState(0);
  useEffect(() => {
    if (!cue) return undefined;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let timer;
    const frame = requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (!panel) return;
      panel.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
      const btn = panel.querySelector('.wf-btn.primary:not(:disabled)');
      if (!btn) return;
      btn.focus({ preventScroll: true });
      btn.classList.add('wf-cue');
      timer = setTimeout(() => btn.classList.remove('wf-cue'), 1800);
    });
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [cue]);

  /** Run an action, show its message, reload. */
  const act = async (key, fn, okMsg) => {
    setBusy(key);
    try {
      const r = await fn();
      if (r && r.success === false) { setToast({ kind: 'bad', text: r.message || t('workflow.failed', 'That did not work.') }); return r; }
      setToast({ kind: 'good', text: okMsg || r?.message || t('workflow.done', 'Done') });
      await load(true);
      onChanged?.();
      return r;
    } catch {
      setToast({ kind: 'bad', text: t('workflow.network', 'Network error — check the connection.') });
      return null;
    } finally { setBusy(''); }
  };

  if (loading && !data) return <section className="wf"><div className="wf-skel" /></section>;
  if (!data) return (
    <section className="wf wf-error">
      <WarningTriangle width={18} height={18} /> {loadError}
      <button className="wf-btn ghost sm" onClick={() => load()}><Refresh width={14} height={14} /> {t('common.retry', 'Try again')}</button>
    </section>
  );

  const wo = data.work_order;
  if (data.legacy) {
    const when = String(wo.completed_at || wo.cancelled_at || '').slice(0, 10);
    return (
      <section className="wf wf-legacy" aria-label={t('workflow.title', 'Workshop workflow')}>
        <div className="wf-eyebrow">{t('workflow.eyebrow', 'Workshop workflow · Steps 1–7')}</div>
        <p className="wf-note">
          {wo.status === 'cancelled'
            ? t('workflow.legacy_cancelled', 'Imported from the previous system and cancelled there{{when}}. The Steps 1–7 workflow applies to job cards opened in this system.', { when: when ? ` (${when})` : '' })
            : t('workflow.legacy_completed', 'Imported from the previous system and completed there{{when}}. The Steps 1–7 workflow applies to job cards opened in this system.', { when: when ? ` (${when})` : '' })}
        </p>
      </section>
    );
  }
  const steps = data.steps.filter(s => inRange(s.n));
  const doneCount = steps.filter(s => s.state === 'done').length;
  const step = steps.find(s => s.n === selected) || steps[0];
  const partial = steps.length < data.steps.length;
  // The job has moved past this page's steps (the work order once its job
  // card is open) or not reached them yet (the job card before it opens).
  const beyond = partial && (data.current_step || 7) > range[1];
  const before = partial && (data.current_step || 1) < range[0];
  // The Work Order page once Steps 1–3 are done: one line, the steps on demand.
  const folded = collapseWhenDone && beyond && wo.status !== 'cancelled';
  const collapsed = folded && !expanded;
  const mainCard = (data.job_cards || []).find(c => !c.parent_job_card_id);
  const elapsed = Math.floor((Date.now() - loadedAt.current) / 60000);
  const closed = wo.status === 'completed' || wo.status === 'cancelled';

  // Step 4: the technical report's page (routes/technical-inspections.js).
  const techPage = `/work-orders/${wo.id}/technical-inspection`;
  /** Start the technical inspection (a draft) and open it. */
  const startTechnical = async () => {
    setBusy('ti_start');
    try {
      const r = await api.post('/technical-inspections', { work_order_id: wo.id });
      if (r?.success) { navigate(techPage); return; }
      setToast({ kind: 'bad', text: r?.message || t('workflow.failed', 'That did not work.') });
    } catch {
      setToast({ kind: 'bad', text: t('workflow.network', 'Network error — check the connection.') });
    } finally { setBusy(''); }
  };

  /** The next-step bar's Go: open the page the step needs, or point at it here. */
  const goNext = () => {
    const action = data.next?.action;
    // Step 3: the physical inspection (walk-around, photos, the customer's signature, the link).
    if (action === 'inspect') { navigate(`/work-orders/${wo.id}/inspection?type=intake`); return; }
    // Step 4: the technical inspection — its page; the Supervisor / Foreman's Go starts it first.
    if (action === 'tech_inspect') {
      if (data.technical_inspection) { navigate(techPage); return; }
      if (roles.techInspect) { startTechnical(); return; }
    }
    if (action === 'create_estimate' && roles.estimate && !data.estimate) { navigate(`/estimates?new=1&wo=${wo.id}`); return; }
    if (action === 'open_estimate' && data.estimate?.id && hasModule(user, 'estimates')) {
      navigate(`/estimates?id=${data.estimate.id}`);
      return;
    }
    setSelected(actionStep(action, data.current_step));
    setCue(c => c + 1);
  };

  return (
    <section className="wf" aria-label={t('workflow.title', 'Workshop workflow')}>
      <header className="wf-head">
        <div>
          <div className="wf-eyebrow">
            {!partial ? t('workflow.eyebrow', 'Workshop workflow · Steps 1–7')
              : range[1] <= 3 ? t('workflow.eyebrow_wo', 'Work order · Steps 1–3')
              : t('workflow.eyebrow_jc', 'Job card · Steps 4–7')}
          </div>
          <h3 className="wf-title">
            {wo.status === 'cancelled' ? t('workflow.cancelled', 'Job closed — no work carried out')
              : folded ? t('workflow.wo_intake_done', 'Intake done · steps 1 to 3 complete')
              : beyond ? t('workflow.wo_completed', 'Work order completed — the job continues on job card {{n}}', { n: mainCard?.job_card_number || '' })
              : before ? t('workflow.jc_not_open', 'The job card opens once the physical inspection is acknowledged')
              : wo.status === 'completed' ? t('workflow.closed', 'Job closed')
              : data.current_step ? `${t('workflow.step', 'Step')} ${data.current_step} · ${stepTitle(t, data.steps[data.current_step - 1])}` : ''}
          </h3>
        </div>
        <div className="wf-meter" title={`${doneCount}/${steps.length}`}>
          <div className="wf-meter-bar"><span style={{ width: `${(doneCount / steps.length) * 100}%` }} /></div>
          <span className="wf-meter-txt">{doneCount}/{steps.length}</span>
          {folded && (
            <button type="button" className="wf-btn ghost sm" onClick={() => setExpanded(x => !x)} aria-expanded={expanded}>
              {expanded ? t('workflow.hide_steps', 'Hide steps') : t('workflow.show_steps', 'Show steps')}
            </button>
          )}
          <button className="wf-icon-btn" onClick={() => load()} aria-label={t('workflow.refresh', 'Refresh')}><Refresh width={15} height={15} /></button>
        </div>
      </header>

      {!collapsed && <>
      <ol className="wf-stepper" ref={stepperRef}>
        {steps.map(s => {
          const Icon = STEP_ICONS[s.key] || Page;
          return (
            <li key={s.n} className={`wf-step is-${s.state}${selected === s.n ? ' is-selected' : ''}`}>
              <button onClick={() => setSelected(s.n)} aria-current={s.state === 'current' ? 'step' : undefined}>
                <span className="wf-dot">{s.state === 'done' ? <Check width={16} height={16} strokeWidth={2.4} /> : s.state === 'stopped' ? <Xmark width={15} height={15} /> : <Icon width={15} height={15} />}</span>
                <span className="wf-step-n">{s.n}</span>
                <span className="wf-step-title">{stepTitle(t, s)}</span>
                <span className="wf-step-sum">{tx(s.summary_i18n, s.summary)}</span>
              </button>
            </li>
          );
        })}
      </ol>

      {/* The next action is on the other page: say where, and link to it.
          Not when folded: the job cards list above says who is next. */}
      {data.next && !closed && !folded && (beyond || before) && (
        <div className="wf-next">
          <div className="wf-next-who">{data.next.who_key ? t(`workflow.who.${data.next.who_key}`, data.next.who) : '—'}</div>
          <div className="wf-next-text">{t(`workflow.next.${data.next.key}`, { defaultValue: data.next.text, ...(data.next.params || {}) })}</div>
          {beyond && hasModule(user, 'job-cards') && (
            <button className="wf-btn primary" onClick={() => navigate(`/job-cards/${wo.id}`)}>
              {t('workflow.open_job_card_page', 'Open job card {{n}}', { n: mainCard?.job_card_number || '' })} <NavArrowRight width={15} height={15} />
            </button>
          )}
          {before && hasModule(user, 'work-orders') && (
            <button className="wf-btn primary" onClick={() => navigate(`/work-orders/${wo.id}`)}>
              {t('workflow.open_work_order', 'Open work order {{n}}', { n: wo.work_order_number })} <NavArrowRight width={15} height={15} />
            </button>
          )}
        </div>
      )}

      {data.next && !closed && !beyond && !before && (
        <div className={`wf-next${roles.can(NEXT_CAP[data.next.key]) ? ' is-mine' : ''}`}>
          {roles.can(NEXT_CAP[data.next.key]) && <div className="wf-next-mine">{t('workflow.your_turn', 'Your turn')}</div>}
          <div className="wf-next-who">{data.next.who_key ? t(`workflow.who.${data.next.who_key}`, data.next.who) : '—'}</div>
          <div className="wf-next-text">{t(`workflow.next.${data.next.key}`, { defaultValue: data.next.text, ...(data.next.params || {}) })}</div>
          {data.next.action && (
            <button className="wf-btn primary" onClick={goNext}>
              {t('workflow.go', 'Go')} <NavArrowRight width={15} height={15} />
            </button>
          )}
        </div>
      )}

      <div className="wf-panel" key={step.n} ref={panelRef}>
        <div className="wf-panel-head">
          <span className={`wf-chip is-${step.state}`}>{stateLabel(step.state, t)}</span>
          <h4>{step.n}. {stepTitle(t, step)}</h4>
        </div>
        <ul className="wf-checks">
          {step.checks.map(c => (
            <li key={c.key || c.label} className={c.done ? 'ok' : ''}>
              <span className="wf-check-ico">{c.done ? <Check width={13} height={13} strokeWidth={2.6} /> : null}</span>
              <span className="wf-check-label">{t(`workflow.chk.${c.label_key || c.key}`, c.label)}</span>
              {c.detail && <span className="wf-check-detail">{tx(c.detail_i18n, c.detail)}</span>}
            </li>
          ))}
        </ul>

        {step.key === 'classification' && <ClassifyBody data={data} t={t} closed={closed} mayOpen={roles.open} manager={isManager(user)}
          openClassify={() => setModal({ type: 'classify' })} onEditWizard={() => navigate(`/work-orders?edit=${wo.id}`)} />}
        {step.key === 'intake' && <IntakeBody data={data} t={t} tx={tx} closed={closed} mayFix={roles.open}
          onEditWizard={() => navigate(`/work-orders?edit=${wo.id}`)}
          onSaved={(msg, partial) => { if (!partial) setToast({ kind: 'good', text: msg }); load(true); onChanged?.(); }} />}
        {step.key === 'job_card' && (
          <AdvisorBody data={data} t={t} closed={closed} mayEdit={roles.open || roles.estimate || roles.handover} busy={busy}
            onSave={uid => act('advisor', () => api.patch(`/workflow/work-orders/${wo.id}/service-advisor`, { user_id: uid || null }),
              t('workflow.advisor_saved', 'Service Advisor assigned'))}
            onReceived={() => act('received', () => api.post(`/workflow/work-orders/${wo.id}/vehicle-received`),
              t('workflow.received_ok', 'Vehicle received — the Inspection job card is open'))} />
        )}
        {step.key === 'job_card' && wo.customer_class !== 'internal' && (
          <PhysicalBody data={data} t={t} closed={closed} mayOpen={roles.open} canOverride={!!data.you?.can_override_job_card}
            busy={busy} onInspect={() => navigate(`/work-orders/${wo.id}/inspection?type=intake`)}
            onOpen={() => act('open', () => api.post(`/workflow/work-orders/${wo.id}/job-card`), t('workflow.inspection_card_opened', 'Inspection job card opened'))}
            onOverride={() => setModal({ type: 'override' })} />
        )}
        {step.key === 'job_card' && wo.customer_class === 'internal' && <JobCardList data={data} t={t} />}
        {step.key === 'inspection_pricing' && (
          <TechInspectionBody data={data} t={t} closed={closed} mayInspect={roles.techInspect} busy={busy}
            onStart={startTechnical} onOpen={() => navigate(techPage)} />
        )}
        {step.key === 'inspection_pricing' && (
          <ConvertBody data={data} t={t} closed={closed} mayDecide={roles.estimate || roles.open} busy={busy}
            onStop={() => setModal({ type: 'stop' })} />
        )}
        {step.key === 'inspection_pricing' && (
          <JobTypesBody t={t} value={wo.job_types || []} closed={closed} canEdit={roles.estimate || roles.open} busy={busy === 'job_types'}
            onSave={list => act('job_types', () => api.patch(`/workflow/work-orders/${wo.id}/job-types`, { job_types: list }),
              t('workflow.jt_saved', 'Job types saved'))} />
        )}
        {(step.key === 'inspection_pricing' || step.key === 'estimate') && (
          <EstimateBody data={data} t={t} money={money} closed={closed} step={step.key} canRaise={roles.estimate}
            canOpen={hasModule(user, 'estimates')}
            onNew={kind => navigate(`/estimates?new=1&wo=${wo.id}${kind === 'supplementary' ? '&kind=supplementary' : ''}`)}
            onOpen={id => navigate(`/estimates?id=${id}`)} />
        )}
        {step.key === 'work' && (
          <WorkBody data={data} t={t} money={money} roles={roles} busy={busy} act={act} elapsed={elapsed} closed={closed}
            mechanics={mechanics} openModal={setModal} />
        )}
        {step.key === 'closure' && (
          <ClosureBody data={data} t={t} money={money} currency={currency} workshopName={workshopName} roles={roles} busy={busy} act={act} closed={closed} openModal={setModal} />
        )}
      </div>
      </>}

      <HistoryPanel woId={wo.id} t={t} money={money} />

      {toast && <div className={`wf-toast ${toast.kind}`} role="status">{toast.text}</div>}

      {modal?.type === 'override' && <OverrideModal t={t} onClose={() => setModal(null)}
        onSave={reason => act('override', () => api.post(`/workflow/work-orders/${wo.id}/job-card`, { override_reason: reason }),
          t('workflow.pi_override_done', 'Inspection job card opened without the customer\'s acknowledgement')).then(r => r?.success !== false && setModal(null))} />}
      {modal?.type === 'classify' && <ClassifyModal t={t} wo={wo} manager={isManager(user)} onClose={() => setModal(null)}
        onSave={(cls, sub) => act('classify', () => api.put(`/customers/${wo.customer_id}`,
          // A non-manager only fills in the missing subcategory (the class stays as it is).
          isManager(user) ? { customer_class: cls, customer_subcategory: sub } : { customer_subcategory: sub }),
          t('workflow.classified', 'Customer classified')).then(r => r?.success !== false && setModal(null))} />}
      {modal?.type === 'sub' && <SubJobCardModal t={t} data={data} mechanics={mechanics} onClose={() => setModal(null)}
        onSave={body => act('sub', () => api.post(`/workflow/work-orders/${wo.id}/sub-job-cards`, body), t('workflow.sub_created', 'Sub-job card created')).then(r => r?.success !== false && setModal(null))} />}
      {modal?.type === 'qc' && <QcModal t={t} card={modal.card} checklist={data.qc_checklist} onClose={() => setModal(null)}
        onSave={body => act('qc', () => api.post(`/job-cards/${modal.card.id}/qc`, body)).then(r => r?.success !== false && setModal(null))} />}
      {modal?.type === 'parts' && <PartsModal t={t} card={modal.card} onClose={() => setModal(null)}
        onSave={items => act('parts', () => api.post(`/job-cards/${modal.card.id}/requisitions`, { items }), t('workflow.parts_requested', 'Requisition sent to the Store')).then(r => r?.success !== false && setModal(null))} />}
      {modal?.type === 'eta' && <EtaModal t={t} item={modal.item} onClose={() => setModal(null)}
        onSave={date => act(`eta${modal.item.id}`, () => api.patch(`/workflow/requisition-items/${modal.item.id}`, { availability: 'not_available', expected_date: date })).then(r => r?.success !== false && setModal(null))} />}
      {modal?.type === 'gatepass' && <GatePassModal t={t} data={data} onClose={() => setModal(null)}
        onSave={body => act('gp', () => api.post(`/workflow/work-orders/${wo.id}/gate-pass`, body)).then(r => r?.success !== false && setModal(null))} />}
      {modal?.type === 'contact' && <ContactModal t={t} wo={wo} channel={modal.channel} onClose={() => setModal(null)}
        onSave={body => act('contact', () => api.post(`/workflow/work-orders/${wo.id}/contacts`, body), t('workflow.contact_logged', 'Contact logged')).then(r => r?.success !== false && setModal(null))} />}
      {modal?.type === 'stop' && <StopModal t={t} onClose={() => setModal(null)}
        onSave={reason => act('stop', () => api.post(`/workflow/work-orders/${wo.id}/stop-at-inspection`, { reason })).then(r => r?.success !== false && setModal(null))} />}
      {modal?.type === 'send_invoice' && <SendInvoiceModal t={t} wo={wo} invoice={data.invoice} money={money} onClose={() => setModal(null)}
        onSend={async body => {
          const r = await act('send_invoice', () => api.post(`/invoices/${data.invoice.id}/send-for-approval`, body));
          if (r?.success && Array.isArray(r.whatsapp_urls)) r.whatsapp_urls.forEach(w => window.open(w.url, '_blank', 'noopener'));
          if (r?.success !== false) setModal(null);
        }} />}
      {modal?.type === 'record_invoice' && <RecordInvoiceModal t={t} wo={wo} onClose={() => setModal(null)}
        onSave={body => act('record_invoice', () => api.post(`/invoices/${data.invoice.id}/record-approval`, body)).then(r => r?.success !== false && setModal(null))} />}
      {modal?.type === 'pay' && <PayModal t={t} invoice={data.invoice} money={money} onClose={() => setModal(null)}
        onSave={body => act('pay', () => api.post(`/invoices/${data.invoice.id}/record-payment`, body), t('workflow.paid', 'Payment recorded')).then(r => r?.success !== false && setModal(null))} />}
    </section>
  );
}

/** A step's title: the server's title_key names the translation when a step was renamed (its key stays). */
function stepTitle(t, s) {
  return t(`workflow.steps.${s.title_key || s.key}`, s.title);
}

function actionStep(action, current) {
  return ({ classify: 1, edit: 2, open_job_card: 3, inspect: 3, assign_advisor: 3, vehicle_received: 3, tech_inspect: 4, convert_main: 4, create_estimate: 4, price_parts: 4, open_estimate: 5, record_approval: 6, assign: 6, parts: 6, time: 6,
    qc: 7, contact: 7, invoice: 7, send_invoice: 7, gate_pass: 7, close: 7 })[action] || current || 1;
}
function stateLabel(s, t) {
  return ({ done: t('workflow.state.done', 'Done'), current: t('workflow.state.current', 'Now'), upcoming: t('workflow.state.upcoming', 'Later'), stopped: t('workflow.state.stopped', 'Stopped') })[s] || s;
}

/* ── Step 1 ─────────────────────────────────────────────────────────── */
function ClassifyBody({ data, t, closed, mayOpen, manager, openClassify, onEditWizard }) {
  const wo = data.work_order;
  // An external customer with no subcategory yet: the Service Advisor completes
  // Step 1 by choosing Fleet / Insurance / Walk-in. Anything else is a
  // reclassification, which only a manager may make.
  const missingSub = wo.customer_class !== 'internal' && !wo.customer_subcategory;
  const mayClassify = manager || (mayOpen && missingSub);
  return (
    <div className="wf-body">
      <div className="wf-facts">
        <Fact label={t('workflow.customer', 'Customer')} value={wo.customer_name} />
        <Fact label={t('workflow.category', 'Main category')} value={wo.customer_class ? (wo.customer_class === 'internal' ? t('workflow.internal', 'Internal') : t('workflow.external', 'External')) : '—'} />
        <Fact label={t('workflow.subcategory', 'Subcategory')} value={wo.customer_subcategory ? t(`workflow.val.sub_${wo.customer_subcategory}`, SUB_NAMES[wo.customer_subcategory] || wo.customer_subcategory) : '—'} />
      </div>
      {wo.customer_id && !closed && mayClassify && (
        <button className="wf-btn ghost" onClick={openClassify}><User width={15} height={15} /> {wo.customer_class && wo.customer_subcategory ? t('workflow.reclassify', 'Change classification') : t('workflow.classify', 'Classify customer')}</button>
      )}
      {wo.customer_id && !closed && mayOpen && !mayClassify && (
        <p className="wf-note">{t('workflow.reclassify_manager', 'Only the Workshop Manager can change a customer\'s classification.')}</p>
      )}
      {!wo.customer_id && (
        <>
          <p className="wf-note">{t('workflow.no_customer', 'This job has no customer record to classify.')}</p>
          {!closed && mayOpen && (
            <button className="wf-btn ghost" onClick={onEditWizard}><User width={15} height={15} /> {t('workflow.attach_customer_wo', 'Choose the customer (edit the work order)')}</button>
          )}
        </>
      )}
    </div>
  );
}

/* ── Step 2 ─────────────────────────────────────────────────────────── */
function IntakeBody({ data, t, tx, closed, mayFix, onEditWizard, onSaved }) {
  const wo = data.work_order;
  const checks = data.steps[1].checks;
  // By key, not position: the server adds checks (VIN) over time.
  const chk = k => checks.find(c => c.key === k) || null;
  const vehicleC = chk('vehicle') || {}, issueC = chk('reported_issue') || {}, odoC = chk('odometer') || {}, viaC = chk('received_via') || {}, vinC = chk('vin');

  // The job card itself: the full complaint (the step check carries a short
  // copy), the vehicle, its VIN, the odometer and updated_at for the edit —
  // from the workflow payload, or the work order where an older server
  // does not send them.
  const [fetched, setFetched] = useState(null);
  const [lastKm, setLastKm] = useState(null);
  const inPayload = 'updated_at' in wo && 'vehicle_id' in wo;
  const needKm = mayFix && !closed && !odoC.done;
  const sig = `${wo.id}|${vehicleC.detail}|${odoC.detail}|${issueC.done}|${vinC?.done}`;
  useEffect(() => {
    let live = true;
    const vehicleKm = vid => {
      // The last reading on file: shown as a hint, and a lower one is confirmed.
      if (vid && needKm) api.get(`/vehicles/${vid}`).then(v => { if (live && v?.success) setLastKm(v.data?.mileage != null ? Number(v.data.mileage) : null); }).catch(() => {});
    };
    if (inPayload) vehicleKm(wo.vehicle_id);
    else api.get(`/work-orders/${wo.id}`).then(r => {
      if (!live || !r?.success) return;
      setFetched(r.data);
      vehicleKm(r.data?.vehicle_id);
    }).catch(() => {});
    return () => { live = false; };
  }, [sig, needKm]); // eslint-disable-line react-hooks/exhaustive-deps
  const src = inPayload ? null : fetched;
  const full = inPayload || fetched ? {
    id: wo.id, vehicle_id: src?.vehicle_id ?? wo.vehicle_id,
    vehicle_vin: src?.vehicle_vin ?? wo.vin ?? null,
    description: wo.description ?? src?.description ?? null,
    // As last loaded (the workflow reloads every 30 s and after each action).
    updated_at: wo.updated_at ?? src?.updated_at,
  } : null;

  const hasVin = vinC ? !!vinC.done : !!String(full?.vehicle_vin || '').trim();
  const missing = {
    vehicle: !vehicleC.done,
    issue: !issueC.done,
    odometer: !odoC.done,
    vin: !vehicleC.done ? false : (vinC ? !vinC.done : (full ? !hasVin : false)),
  };
  const anyMissing = Object.values(missing).some(Boolean);
  const fullText = wo.description ?? full?.description;
  const quote = fullText || issueC.detail;
  const cut = !fullText && issueC.detail && String(issueC.detail).length >= 160 && !String(issueC.detail).endsWith('…');

  return (
    <div className="wf-body">
      <div className="wf-facts">
        <Fact label={t('workflow.vehicle', 'Vehicle')} value={vehicleC.detail} />
        <Fact label={t('workflow.odometer', 'Odometer')} value={tx(odoC.detail_i18n, odoC.detail)} />
        {vehicleC.done && !vinC && full && <Fact label={t('workflow.vin', 'VIN')} value={full.vehicle_vin} />}
        <Fact label={t('workflow.channel', 'Received via')} value={viaC.detail_i18n ? t(`workflow.${viaC.detail_i18n.key}`, viaC.detail) : viaC.detail} />
      </div>
      {quote && <blockquote className="wf-quote" style={{ whiteSpace: 'pre-wrap' }}>{quote}{cut ? '…' : ''}</blockquote>}
      {anyMissing && !closed && (
        <IntakeFix t={t} wo={wo} full={full} missing={missing} lastKm={lastKm} mayFix={mayFix}
          onEditWizard={onEditWizard} onSaved={onSaved} />
      )}
    </div>
  );
}

/** Step 2 (document): the vehicle information and the reported issue. The
 *  odometer and the VIN are optional — recorded when known, never holding the
 *  step. Says what is missing and, for job.open, records it here:
 *  PUT /work-orders/:id (odometer_in, description) and PUT /vehicles/:id (vin). */
function IntakeFix({ t, wo, full, missing, lastKm, mayFix, onEditWizard, onSaved }) {
  const [odo, setOdo] = useState('');
  const [vin, setVin] = useState('');
  const [issue, setIssue] = useState('');
  const [lowOk, setLowOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const km = normKm(odo);
  const low = missing.odometer && lastKm != null && /^\d+$/.test(km) && Number(km) < lastKm;
  useEffect(() => { setLowOk(false); }, [km]);
  const names = [
    missing.vehicle && t('workflow.miss_vehicle', 'the vehicle'),
    missing.issue && t('workflow.miss_issue', 'the reported issue'),
  ].filter(Boolean);
  const optional = [
    missing.odometer && t('workflow.miss_odometer', 'the odometer reading'),
    missing.vin && t('workflow.miss_vin', 'the VIN / chassis number'),
  ].filter(Boolean);
  const canInline = mayFix && !missing.vehicle && (missing.odometer || missing.vin || missing.issue);

  // Saves whatever has been filled in; each missing item can be added on its own.
  const save = async () => {
    setErr('');
    const v = normVin(vin);
    const doIssue = missing.issue && !!issue.trim();
    const doKm = missing.odometer && !!km;
    const doVin = missing.vin && !!v;
    if (!doIssue && !doKm && !doVin) return setErr(t('workflow.err_nothing', 'Fill in what is missing, then save.'));
    if (doKm) {
      if (!/^\d{1,7}$/.test(km)) return setErr(t('workflow.err_km', 'Enter the odometer in whole kilometres, digits only.'));
      if (low && !lowOk) return setErr(t('workflow.err_km_low', 'The reading is lower than the last one recorded — tick the box to confirm it.'));
    }
    if (doVin && (v.length < 8 || v.length > 20)) return setErr(t('workflow.err_vin', 'Enter the VIN / chassis number (letters and digits, usually 17).'));
    if (!full?.id) return setErr(t('workflow.failed', 'That did not work.'));
    setBusy(true);
    try {
      if (doVin) {
        const r = await api.put(`/vehicles/${full.vehicle_id}`, { vin: v });
        if (!r?.success) { setErr(r?.message || t('workflow.failed', 'That did not work.')); return; }
        setVin('');
      }
      if (doKm || doIssue) {
        const body = { expected_updated_at: full.updated_at };
        if (doKm) body.odometer_in = Number(km);
        if (doIssue) body.description = issue.trim();
        const r = await api.put(`/work-orders/${wo.id}`, body);
        if (!r?.success) {
          const stale = r?.code === 'STALE_EDIT';
          setErr(stale
            ? t('workflow.err_stale', 'Someone else changed this job card just now. It has been reloaded — check it and save again.')
            : (r?.message || t('workflow.failed', 'That did not work.')));
          if (doVin || stale) onSaved?.(null, true); // reload what is saved
          return;
        }
        setOdo(''); setIssue('');
      }
      onSaved?.(t('workflow.intake_saved', 'Vehicle information saved'));
    } catch {
      setErr(t('workflow.network', 'Network error — check the connection.'));
    } finally { setBusy(false); }
  };

  return (
    <div className="wf-inline-form">
      {names.length > 0
        ? <div className="wf-inline-title"><WarningTriangle width={14} height={14} /> {t('workflow.intake_missing', 'Still needed to complete Step 2: {{list}}.', { list: names.join(', ') })}</div>
        : <div className="wf-inline-title" style={{ color: '#64748b' }}>{t('workflow.intake_optional', 'Not recorded yet (optional): {{list}}.', { list: optional.join(', ') })}</div>}
      {canInline && (
        <>
          {missing.issue && (
            <label className="wf-label">{t('workflow.reported_issue', 'Reported issue')}
              <textarea className="wf-input" rows={2} maxLength={5000} value={issue} onChange={e => setIssue(e.target.value)} />
            </label>
          )}
          <div className="wf-grid2">
            {missing.odometer && (
              <label className="wf-label">{t('workflow.odometer_in', 'Odometer at arrival (km)')}
                <input className="wf-input" inputMode="numeric" dir="ltr" value={odo} onChange={e => setOdo(e.target.value)}
                  placeholder={t('workflow.odometer_ph', 'Today\'s reading')} />
                {lastKm != null && (
                  <span className={`wf-muted sm${low ? ' wf-warn' : ''}`}>
                    {low ? t('workflow.km_low', 'Lower than the last reading ({{km}} km) — check it.', { km: lastKm.toLocaleString('en-US') })
                      : t('workflow.km_last', 'Last reading: {{km}} km', { km: lastKm.toLocaleString('en-US') })}
                  </span>
                )}
              </label>
            )}
            {missing.vin && (
              <label className="wf-label">{t('workflow.vin', 'VIN / chassis number')}
                <input className="wf-input" dir="ltr" maxLength={20} value={vin} onChange={e => setVin(normVin(e.target.value))}
                  placeholder={t('workflow.vin_ph', '17 letters and digits')} style={{ fontFamily: 'ui-monospace, monospace' }} />
                {vin && normVin(vin).length !== 17 && <span className="wf-muted sm">{t('workflow.vin_17', 'A VIN is usually 17 characters — check it.')}</span>}
              </label>
            )}
          </div>
          {low && (
            <label className="wf-cb"><input type="checkbox" checked={lowOk} onChange={e => setLowOk(e.target.checked)} /> {t('workflow.km_low_ok', 'The reading is correct (e.g. the cluster was replaced)')}</label>
          )}
          {err && <p className="wf-bad">{err}</p>}
          <div className="wf-row">
            <button className="wf-btn primary" disabled={busy} onClick={save}><Check width={15} height={15} /> {t('common.save', 'Save')}</button>
          </div>
        </>
      )}
      {mayFix && missing.vehicle && (
        <VehicleInline t={t} wo={wo} full={full} needIssue={missing.issue} onEditWizard={onEditWizard} onSaved={onSaved} />
      )}
      {!mayFix && <p className="wf-muted sm">{t('workflow.intake_by_sa', 'The Service Advisor records these.')}</p>}
    </div>
  );
}

/**
 * Step 2, no vehicle yet (client feedback 18 Nov 2026, point 5): pick one of
 * the customer's cars or add a new one right here, with today's odometer
 * and — when missing — the reported issue. POST /vehicles (a new car), then
 * PUT /work-orders/:id { vehicle_id, odometer_in, description }.
 */
function VehicleInline({ t, wo, full, needIssue, onEditWizard, onSaved }) {
  const [cars, setCars] = useState(null);
  const [pick, setPick] = useState('');
  const [adding, setAdding] = useState(false);
  const [car, setCar] = useState({ ...EMPTY_VEHICLE });
  const [odo, setOdo] = useState('');
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [badField, setBadField] = useState('');
  useEffect(() => {
    let live = true;
    if (!wo.customer_id) { setCars([]); setAdding(true); return undefined; }
    api.get(`/vehicles?customer_id=${encodeURIComponent(wo.customer_id)}&limit=50&page=1`).then(r => {
      if (!live) return;
      const list = r?.success ? r.data || [] : [];
      setCars(list);
      if (!list.length) setAdding(true);
    }).catch(() => { if (live) { setCars([]); setAdding(true); } });
    return () => { live = false; };
  }, [wo.customer_id]);

  const picked = cars?.find(v => String(v.id) === pick) || null;
  const lastKm = picked?.mileage != null && picked.mileage !== '' ? Number(picked.mileage) : null;
  const km = normKm(odo);
  const bad = k => badField === k;
  const badCls = k => (badField === k ? 'nwo-invalid' : undefined);

  const save = async () => {
    setErr(''); setBadField('');
    if (!wo.customer_id) return setErr(t('workflow.veh_no_customer', 'Choose the customer first (edit the work order).'));
    if (!adding && !picked) return setErr(t('workflow.veh_pick', 'Choose the vehicle, or add a new one.'));
    if (adding) {
      const need = [['make', car.make], ['model', car.model], ['plate', car.plate_number], ['emirate', car.plate_emirate], ['year', car.year], ['vin', car.vin]];
      const miss = need.find(([, v]) => !String(v || '').trim());
      if (miss) { setBadField(miss[0]); return setErr(t('workflow.veh_fill', 'Fill in the make, model, plate, emirate, year and VIN.')); }
    }
    if (!km) { setBadField('odometer'); return setErr(t('workflow.veh_odo', 'Enter the odometer reading from the dashboard.')); }
    if (!/^\d{1,7}$/.test(km)) { setBadField('odometer'); return setErr(t('workflow.err_km', 'Enter the odometer in whole kilometres, digits only.')); }
    if (!adding && lastKm != null && Number(km) < lastKm) {
      setBadField('odometer');
      return setErr(t('workflow.km_low', 'Lower than the last reading ({{km}} km) — check it.', { km: lastKm.toLocaleString('en-US') }));
    }
    if (needIssue && !issue.trim()) return setErr(t('workflow.veh_issue', 'Enter the reported issue.'));
    if (!full?.updated_at) return setErr(t('workflow.failed', 'That did not work.'));
    setBusy(true);
    try {
      let vehicleId = picked?.id;
      if (adding) {
        const r = await api.post('/vehicles', {
          customer_id: wo.customer_id,
          make: car.make.trim(), model: car.model.trim(), year: car.year ? Number(car.year) : null,
          plate_number: car.plate_number.trim().replace(/\s+/g, ' ').toUpperCase(),
          plate_code: car.plate_code.trim().toUpperCase() || null, plate_emirate: car.plate_emirate || null,
          vehicle_type: car.vehicle_type || null, vin: normVin(car.vin),
          engine_no: car.engine_no.trim() || null, fleet_code: car.fleet_code.trim() || null, color: car.color.trim() || null,
          fuel_type: car.fuel_type, transmission: car.transmission, mileage: Number(km),
        });
        if (!r?.success) {
          setBadField({ VIN_INVALID: 'vin', VIN_REQUIRED: 'vin', VIN_DUPLICATE: 'vin', YEAR_INVALID: 'year', EMIRATE_INVALID: 'emirate' }[r?.code] || '');
          return setErr(r?.message || t('workflow.failed', 'That did not work.'));
        }
        vehicleId = r.data?.id ?? r.data?.vehicle_id ?? r.id;
        // Shown in the list if the work order save below fails, so it is not added twice.
        setCars(c => [...(c || []), { ...r.data, id: vehicleId }]); setAdding(false); setPick(String(vehicleId)); setCar({ ...EMPTY_VEHICLE });
      }
      const body = { expected_updated_at: full.updated_at, vehicle_id: vehicleId, odometer_in: Number(km) };
      if (needIssue) body.description = issue.trim();
      const r = await api.put(`/work-orders/${wo.id}`, body);
      if (!r?.success) {
        if (r?.code === 'STALE_EDIT') onSaved?.(null, true);
        return setErr(r?.code === 'STALE_EDIT'
          ? t('workflow.err_stale', 'Someone else changed this job card just now. It has been reloaded — check it and save again.')
          : (r?.message || t('workflow.failed', 'That did not work.')));
      }
      onSaved?.(t('workflow.vehicle_saved', 'Vehicle added to the work order'));
    } catch {
      setErr(t('workflow.network', 'Network error — check the connection.'));
    } finally { setBusy(false); }
  };

  if (cars === null) return <p className="wf-muted sm">{t('workflow.veh_loading', 'Loading the customer\'s vehicles…')}</p>;
  return (
    <div className="wf-veh-inline">
      {!adding ? (
        <>
          <label className="wf-label">{t('workflow.veh_choose', 'Vehicle')}
            <select className="wf-input" value={pick} onChange={e => setPick(e.target.value)}>
              <option value="">{t('workflow.veh_choose_ph', 'Choose one of the customer\'s vehicles…')}</option>
              {cars.map(v => (
                <option key={v.id} value={v.id}>{[[v.plate_number, v.plate_code].filter(Boolean).join(' '), [v.make, v.model, v.year].filter(Boolean).join(' ')].filter(Boolean).join(' · ')}</option>
              ))}
            </select>
          </label>
          <button type="button" className="wf-btn ghost" onClick={() => { setAdding(true); setPick(''); }}>
            <Car width={15} height={15} /> {t('workflow.veh_add_new', 'Add a new vehicle')}
          </button>
        </>
      ) : (
        <>
          <div className="wf-inline-title" style={{ color: '#0f172a' }}>{t('workflow.veh_new_title', 'New vehicle')}</div>
          <VehicleFormFields newVehicle={car} setNewVehicle={setCar} badCls={badCls} bad={bad} />
          {cars.length > 0 && (
            <button type="button" className="wf-btn ghost" onClick={() => setAdding(false)}>{t('workflow.veh_pick_existing', 'Choose an existing vehicle instead')}</button>
          )}
        </>
      )}
      <div className="wf-grid2">
        <label className="wf-label">{t('workflow.odometer_in', 'Odometer at arrival (km)')}
          <input className={`wf-input${badField === 'odometer' ? ' nwo-invalid' : ''}`} inputMode="numeric" dir="ltr" value={odo} onChange={e => setOdo(e.target.value)}
            placeholder={t('workflow.odometer_ph', 'Today\'s reading')} />
          {lastKm != null && <span className="wf-muted sm">{t('workflow.km_last', 'Last reading: {{km}} km', { km: lastKm.toLocaleString('en-US') })}</span>}
        </label>
      </div>
      {needIssue && (
        <label className="wf-label">{t('workflow.reported_issue', 'Reported issue')}
          <textarea className="wf-input" rows={2} maxLength={5000} value={issue} onChange={e => setIssue(e.target.value)} />
        </label>
      )}
      {err && <p className="wf-bad" role="alert">{err}</p>}
      <div className="wf-row">
        <button className="wf-btn primary" disabled={busy} onClick={save}><Check width={15} height={15} /> {t('workflow.veh_save', 'Save the vehicle')}</button>
        <button type="button" className="wf-btn ghost" onClick={onEditWizard}>{t('workflow.edit_wo', 'Edit the whole work order')}</button>
      </div>
    </div>
  );
}

/* ── Step 3 ─────────────────────────────────────────────────────────── */
/** "Signed at the car by Sara · 29 Oct, 10:42" — how the customer acknowledged the physical inspection. */
function ackLine(t, p) {
  const name = p.signed_by_name;
  const when = p.signed_at ? ` · ${String(p.signed_at).replace('T', ' ').slice(0, 16)}` : '';
  if (p.via === 'paper') return t('workflow.pi_paper', 'Acknowledged on the paper form (uploaded)');
  const line = ({
    on_site: name ? t('workflow.pi_on_site_by', 'Signed at the car by {{name}}', { name }) : t('workflow.pi_on_site', 'Signed at the car'),
    link: name ? t('workflow.pi_link_by', 'Signed from the link by {{name}}', { name }) : t('workflow.pi_link', 'Signed from the link'),
    portal: name ? t('workflow.pi_portal_by', 'Signed in the customer portal by {{name}}', { name }) : t('workflow.pi_portal', 'Signed in the customer portal'),
  })[p.via] || t('workflow.pi_signed', 'Signed by the customer');
  return line + when;
}

/**
 * Step 3: the physical inspection with the customer, then the main job card.
 * An external customer's card opens by itself when they acknowledge the
 * inspection (signed at the car, from the link or in the portal, or the paper
 * form); a manager may open it without that, giving a reason. An internal
 * customer's opens with the job.
 */
function PhysicalBody({ data, t, closed, mayOpen, canOverride, busy, onInspect, onOpen, onOverride }) {
  const p = data.physical_inspection || { needed: false, status: 'none' };
  const hasCard = data.job_cards.length > 0;
  const waiting = p.needed && !p.acknowledged && !p.override && !hasCard;
  // An internal customer who did one anyway sees how it was signed.
  const state = p.acknowledged ? ackLine(t, p)
    : !p.needed ? t('workflow.pi_internal', 'Internal customer — no physical inspection needed; the job card opens with the job.')
    : p.override ? t('workflow.pi_overridden', 'Job card opened by {{name}} without the customer\'s acknowledgement: {{reason}}', { name: p.override.by || t('workflow.a_manager', 'a manager'), reason: p.override.reason || '—' })
    : hasCard ? t('workflow.pi_before_rule', 'The job card was opened before the acknowledgement was required.')
    : p.status === 'none' ? t('workflow.pi_none', 'Not started. Walk round the car with the customer: its condition, any damage, photos — and their signature.')
    : p.status === 'draft' ? t('workflow.pi_draft', 'In progress — finish it and ask the customer to sign.')
    : p.shared_at ? t('workflow.pi_link_sent', 'Completed — waiting for the customer\'s signature (link sent {{when}}).', { when: String(p.shared_at).replace('T', ' ').slice(0, 16) })
    : t('workflow.pi_unsigned', 'Completed, not signed yet — send the customer the link from the inspection page.');
  // Only the roles that open job cards record it; the others may look once it has begun.
  const inspectLabel = !mayOpen ? t('workflow.pi_view', 'View the physical inspection')
    : p.status === 'none' ? t('workflow.pi_start', 'Start the physical inspection')
    : p.status === 'draft' ? t('workflow.pi_continue', 'Continue the physical inspection')
    : waiting ? t('workflow.pi_send', 'Send the link to sign')
    : t('workflow.pi_view', 'View the physical inspection');
  return (
    <JobCardList data={data} t={t}>
      <p className={waiting ? 'wf-warn' : 'wf-note'}>{state}</p>
      {waiting && <p className="wf-note">{t('workflow.pi_opens_itself', 'The main job card opens by itself once the customer has acknowledged the inspection — the floor is told then.')}</p>}
      {!closed && (
        <div className="wf-row">
          {(p.needed || p.status !== 'none') && (mayOpen || p.status !== 'none') && (
            <button className={`wf-btn ${waiting && mayOpen ? 'primary' : 'ghost'}`} onClick={onInspect}>
              <Search width={15} height={15} /> {inspectLabel}
            </button>
          )}
          {!hasCard && mayOpen && !waiting && (
            <button className="wf-btn primary" disabled={busy === 'open'} onClick={onOpen}>
              <Plus width={15} height={15} /> {t('workflow.open_jc', 'Open the main job card')}
            </button>
          )}
          {waiting && canOverride && (
            <button className="wf-btn ghost" disabled={busy === 'override'} onClick={onOverride}>
              <WarningTriangle width={15} height={15} /> {t('workflow.pi_override', 'Open without the acknowledgement…')}
            </button>
          )}
        </div>
      )}
    </JobCardList>
  );
}

function JobCardList({ data, t, children }) {
  // A job card is shown from the customer's approval (9 Dec 2026).
  const shown = data.job_cards.filter(c => c.parent_job_card_id || c.converted_at);
  return (
    <div className="wf-body">
      {shown.length > 0 && (
        <div className="wf-jc-mini">
          {shown.map(c => {
            const [label, tone] = jcPill(t, c.status);
            return (
              <div key={c.id} className="wf-jc-mini-row">
                <Page width={15} height={15} />
                <strong>{c.job_card_number}</strong>
                <span className="wf-muted">{cardName(t, c)}</span>
                {!c.parent_job_card_id && c.stopped_at_inspection_at && <span className="wf-pill bad">{t('workflow.stopped_pill', 'Stopped at inspection')}</span>}
                <span className={`wf-pill ${tone}`}>{label}</span>
              </div>
            );
          })}
        </div>
      )}
      {children}
    </div>
  );
}

/* ── Steps 4–5 ──────────────────────────────────────────────────────── */
/**
 * Step 4: the technical inspection (client review, 2 Nov 2026). Once the job
 * card is open the Supervisor or Workshop Foreman inspects the car and writes
 * the technical report — each service line a labour with its parts — on its
 * own page; the Service Advisor raises the estimate from it (pre-filled).
 * Everyone may read the report once it exists.
 */
function TechInspectionBody({ data, t, closed, mayInspect, busy, onStart, onOpen }) {
  const ti = data.technical_inspection;
  const p = data.physical_inspection || {};
  const ready = !!p.job_card_open || !p.needed;   // internal customers' job cards open with the job
  const done = ti?.status === 'completed';
  const n = ti?.lines || 0;
  // An estimate raised without a report (older jobs): nothing to start any more.
  const skipped = !ti && !!data.estimate;
  const status = done
    ? t('workflow.ti_done', 'Completed by {{name}} on {{date}} — {{n}} service line(s).',
      { name: ti.completed_by_name || '—', date: String(ti.completed_at || '').replace('T', ' ').slice(0, 16), n })
    : ti ? t('workflow.ti_draft', 'In progress — {{n}} service line(s) so far.', { n })
    : skipped ? t('workflow.ti_skipped', 'Not recorded — the estimate was raised without a technical report.')
    : !ready ? t('workflow.ti_wait_jc', 'Starts once the job card is open.')
    : mayInspect ? t('workflow.ti_not_started', 'Not started. Inspect the car and write the technical report: each service line with its labour and parts.')
    : t('workflow.ti_waiting', "Waiting for the Supervisor / Foreman's technical inspection.");
  const [pill, tone] = done ? [t('workflow.ti_state_done', 'Completed'), 'good'] : ti ? [t('workflow.ti_state_draft', 'In progress'), 'warn'] : [t('workflow.ti_state_none', 'Not started'), 'neutral'];
  const mayWrite = !closed && mayInspect && !done && ready && !skipped;
  return (
    <div className="wf-ti">
      <div className="wf-ti-head">
        <Wrench width={16} height={16} />
        <b>{t('workflow.ti_title', 'Technical inspection')}</b>
        <span className={`wf-pill ${tone}`}>{pill}</span>
      </div>
      <p className="wf-note">{status}</p>
      {done && (
        <p className="wf-note">
          {ti.shared_at
            ? t('workflow.ti_shared', 'Report sent to the customer ({{via}}) on {{date}}.', { via: ti.shared_via || '—', date: String(ti.shared_at).replace('T', ' ').slice(0, 16) })
            : t('workflow.ti_not_shared', 'Not sent to the customer yet — open the report and send them their copy.')}
        </p>
      )}
      {(mayWrite || ti) && (
        <div className="wf-row">
          {mayWrite && (
            <button className="wf-btn primary" disabled={busy === 'ti_start'} onClick={ti ? onOpen : onStart}>
              <Search width={15} height={15} /> {ti ? t('workflow.ti_continue', 'Continue the technical inspection') : t('workflow.ti_start', 'Start the technical inspection')}
            </button>
          )}
          {ti && !mayWrite && (
            <button className="wf-btn ghost" onClick={onOpen}><Page width={15} height={15} /> {t('workflow.ti_view', 'View the technical report')}</button>
          )}
        </div>
      )}
      {/* The digital inspection (WS2 2A.4): checklist, photos and video, the customer's decision per item */}
      {(ready || ti) && (
        <div className="wf-row">
          <Link className="wf-btn ghost" to={`/work-orders/${data.work_order.id}/digital-inspection`}>
            <Search width={15} height={15} /> {t('workflow.dvi_open', 'Vehicle health check (photos, customer approval)')}
          </Link>
        </div>
      )}
    </div>
  );
}

/**
 * Step 4: the job types of the visit — a multi-select the Service Advisor
 * ticks once the car has been inspected (client review, 2 Nov 2026). The
 * options are the workshop's active job types (Settings → Categories); an
 * inactive one the visit already has still shows, so it can be unticked.
 */
function JobTypesBody({ t, value, closed, canEdit, busy, onSave }) {
  const jobTypes = useJobTypes();
  const key = value.join(',');
  const [sel, setSel] = useState(value);
  useEffect(() => { setSel(value); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!canEdit || closed) {
    return value.length ? <p className="wf-note"><b>{t('workflow.jt_title', 'Job type')}:</b> {value.map(jobTypes.label).join(' · ')}</p> : null;
  }
  const dirty = sel.join(',') !== key;
  // In the list's order; a type not on the list (yet) is kept as it is.
  const toggle = v => setSel(prev => jobTypes.order(prev.includes(v) ? prev.filter(x => x !== v) : [...prev, v]));
  return (
    <div className="wf-jobtypes">
      <div className="wf-jobtypes-head">
        <b>{t('workflow.jt_title', 'Job type')}</b>
        <span>{t('workflow.jt_hint', 'Tick every type of work this visit needs.')}</span>
      </div>
      <div className="wf-jobtypes-chips" role="group" aria-label={t('workflow.jt_title', 'Job type')}>
        {jobTypes.choices([...new Set([...value, ...sel])]).map(o => {
          const on = sel.includes(o.value);
          return (
            <button key={o.value} type="button" aria-pressed={on} className={`wf-jt-chip${on ? ' on' : ''}`} onClick={() => toggle(o.value)}
              title={o.active ? undefined : t('workflow.jt_inactive', 'No longer offered (inactive in Settings) — kept on this visit until unticked')}>
              {on ? '✓ ' : ''}{o.label}
            </button>
          );
        })}
        {dirty && (
          <button type="button" className="wf-btn primary" disabled={busy} onClick={() => onSave(sel)}>
            {t('workflow.jt_save', 'Save job types')}
          </button>
        )}
      </div>
    </div>
  );
}

function EstimateBody({ data, t, money, closed, step, canRaise, canOpen, onNew, onOpen }) {
  const est = data.estimate;
  // Priced at the counter (the server says; a supplementary estimate raised on its own is not that).
  const counter = !est && (data.counter_priced ?? (data.job_cards.length && data.steps[3].done));
  // The customer's parts preference and the totals per category (Genuine /
  // After-Market / Used) come with the estimate itself (GET /estimates/:id,
  // the same summary as lib/workflow.js); until it loads, the workflow's own.
  const [full, setFull] = useState(null);
  useEffect(() => {
    if (!est?.id) { setFull(null); return undefined; }
    let live = true;
    api.get(`/estimates/${est.id}`).then(r => { if (live && r?.success) setFull(r); }).catch(() => {});
    return () => { live = false; };
  }, [est?.id, est?.status, est?.total_amount]);
  const pricing = (full?.estimate?.id === est?.id && full?.pricing) || est?.pricing || null;
  const pref = pricing?.preference || ['genuine', 'after_market'];
  const CAT = { genuine: t('workflow.cat_genuine', 'Genuine'), after_market: t('workflow.cat_after_market', 'After-Market'), used: t('workflow.cat_used', 'Used') };
  const catTotal = (row, c) => row?.totals?.[c] ?? (c === 'genuine' ? row?.total_genuine : c === 'after_market' ? row?.total_after_market : null);
  // One part type per job (30 Nov 2026): one total column, the type beside each job.
  const perJobType = !!pricing?.per_job_type;
  const cols = perJobType ? [pref[0]] : pref;
  const alternatives = pricing?.alternatives || [];
  const hasParts = (pricing?.partLines || 0) > 0;
  // The estimate is raised from the completed technical report (client
  // meeting, 3 Nov 2026: estimation follows the technical inspection; POST
  // /estimates refuses one without it).
  const fromReport = data.technical_inspection?.status === 'completed';
  // Supplementary estimates (SEST-…): the technical report's jobs beyond the
  // main estimate, or extra work found later, at a fixed cost the customer
  // consents to. Raised as soon as the technical inspection is completed —
  // whether the main estimate is decided, still open, empty or not raised
  // (client feedback, 16 Nov 2026) — one open at a time.
  const sests = data.supplementary_estimates || [];
  const sestOpen = sests.some(e => ['draft', 'sent_to_customer'].includes(e.status));
  const mayRaiseSest = fromReport && !closed && canRaise && !sestOpen;
  return (
    <div className="wf-body">
      {step === 'inspection_pricing' && !est && !closed && canRaise && (fromReport ? (
        <div className="wf-row">
          <button className="wf-btn primary" onClick={onNew}>
            <Plus width={15} height={15} /> {t('workflow.raise_from_report', 'Raise the estimate from the technical report')}
          </button>
        </div>
      ) : <p className="wf-note">{t('workflow.estimate_after_report', 'The estimate is raised once the technical inspection is completed.')}</p>)}
      {counter ? <p className="wf-note">{t('workflow.counter_priced', 'This job card was priced at the counter when it was opened; no separate estimate.')}</p> : null}
      {est && (
        <>
          <div className="wf-est-head">
            <div>
              <strong>{est.estimate_number}</strong>
              <span className="wf-muted"> · {String(est.status).replace(/_/g, ' ')}{hasParts ? ` · ${t('workflow.parts_pref', 'Parts: {{cats}}', { cats: pref.map(c => CAT[c]).join(', ') })}` : ''}</span>
            </div>
            {/* The Estimates page is a menu module (the Team Leader's role has none) */}
            {canOpen && <button className="wf-btn ghost sm" onClick={() => onOpen(est.id)}>{t('workflow.open_estimate', 'Open estimate')} <NavArrowRight width={14} height={14} /></button>}
          </div>
          {pricing?.jobs?.length > 0 && (
            <div className="wf-table-wrap">
              {/* The total per category of the preference — a part not available in it is left out (N/A), never priced in another type */}
              <table className="wf-table">
                <thead>
                  <tr>
                    <th>{t('workflow.job', 'Job')}</th><th>{t('workflow.labour', 'Labour')}</th>
                    {cols.map(c => <th key={c}>{perJobType ? t('workflow.total', 'Total') : t('workflow.total_cat', 'Total {{cat}}', { cat: CAT[c] })}</th>)}
                    {alternatives.length > 0 && <th>{t('workflow.alternative', 'Alternative')}</th>}
                  </tr>
                </thead>
                <tbody>
                  {pricing.jobs.map(j => {
                    const alt = alternatives.filter(a => a.job === j.job);
                    return (
                      <tr key={j.job}>
                        <td>{j.job}{perJobType && j.part_type ? <span className="wf-muted"> · {CAT[j.part_type]}</span> : null}</td>
                        <td>{money(j.labour)}</td>
                        {cols.map(c => (
                          <td key={c} className="b">{money(catTotal(j, c))}{(j.na?.[c] ?? (c === 'genuine' ? j.genuine_na : c === 'after_market' ? j.after_market_na : false))
                            && <> <span className="wf-na" title={t('workflow.na_cat', 'A part is not available in {{cat}}', { cat: CAT[c] })}>N/A</span></>}</td>
                        ))}
                        {alternatives.length > 0 && (
                          <td>{alt.length ? `${money(alt.reduce((s, a) => s + Number(a.amount || 0), 0))} · ${alt.map(a => CAT[a.option]).join(', ')}` : '—'}</td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={2}>{t('workflow.before_vat', 'Total before VAT')}</td>
                    {cols.map(c => <td key={c} className="b">{money(catTotal(pricing, c))}</td>)}
                    {alternatives.length > 0 && <td />}
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          {alternatives.length > 0 && (
            <p className="wf-note">{t('workflow.alternatives_offered', '{{n}} part(s) not available as asked — the Store offered an alternative; it counts only if the customer approves it.', { n: alternatives.length })}</p>
          )}
          {pricing?.unpricedParts > 0 && <p className="wf-warn"><Box3dPoint width={14} height={14} /> {t('workflow.waiting_store', '{{n}} part line(s) waiting for the Storekeeper', { n: pricing.unpricedParts })}</p>}
          {est.customer_notes && <p className="wf-note">{t('workflow.customer_said', 'Customer')}: {est.customer_notes}</p>}
        </>
      )}
      {(sests.length > 0 || mayRaiseSest) && (
        <div className="wf-sest">
          <div className="wf-est-head">
            <strong>{t('workflow.sest_title', 'Supplementary estimates')}</strong>
            {mayRaiseSest && (
              <button className="wf-btn ghost sm" onClick={() => onNew('supplementary')}>
                <Plus width={13} height={13} /> {t('workflow.sest_raise', 'Raise a supplementary estimate')}
              </button>
            )}
          </div>
          {sests.length === 0
            ? <p className="wf-muted sm">{t('workflow.sest_none_report', 'None yet. A supplementary estimate shares the technical report’s jobs with the customer — tick them on it — at a fixed cost they consent to. It can go out before the main estimate is decided, or without one.')}</p>
            : (
              <ul className="wf-part-list">
                {sests.map(e => (
                  <li key={e.id}>
                    <span><b>{e.estimate_number}</b> · {String(e.status).replace(/_/g, ' ')} · {money(e.total_amount)}</span>
                    {canOpen && <button className="wf-btn ghost sm" onClick={() => onOpen(e.id)}>{t('workflow.open_estimate', 'Open estimate')} <NavArrowRight width={14} height={14} /></button>}
                  </li>
                ))}
              </ul>
            )}
        </div>
      )}
    </div>
  );
}

/* ── Step 6 ─────────────────────────────────────────────────────────── */
function WorkBody({ data, t, money, roles, busy, act, elapsed, closed, mechanics, openModal }) {
  const wo = data.work_order;
  const [channel, setChannel] = useState('in_person');
  const [note, setNote] = useState('');
  const approved = data.steps[5].checks[0].done;
  // Priced at the counter: no estimate at all — not a job whose only estimate
  // is a stand-alone supplementary one (counter_priced comes from the server).
  const counter = !data.estimate && data.counter_priced !== false;
  return (
    <div className="wf-body">
      {!approved && counter && !closed && roles.approval && (
        <div className="wf-inline-form">
          <div className="wf-inline-title">{t('workflow.record_approval', 'Record the customer\'s approval')} — {money(wo.total_amount)}</div>
          <div className="wf-row">
            <select value={channel} onChange={e => setChannel(e.target.value)} className="wf-input">
              <option value="in_person">{t('workflow.in_person', 'In person')}</option>
              <option value="phone">{t('workflow.phone', 'By phone')}</option>
              <option value="written">{t('workflow.written', 'In writing')}</option>
            </select>
            <input className="wf-input grow" placeholder={t('workflow.note_optional', 'Note (optional)')} value={note} onChange={e => setNote(e.target.value)} />
            <button className="wf-btn primary" disabled={busy === 'approve'}
              onClick={() => act('approve', () => api.patch(`/work-orders/${wo.id}/customer-approval`, { channel, note: note.trim() || undefined }), t('workflow.approval_recorded', 'Approval recorded'))}>
              <Check width={15} height={15} /> {t('workflow.record', 'Record')}
            </button>
          </div>
        </div>
      )}
      {!approved && !counter && <p className="wf-note">{t('workflow.await_customer', 'Waiting for the customer to approve or reject the estimate lines.')}</p>}

      {/* No main technician (9 Dec 2026): each job gets its own technician
          in the list below, with a searchable picker. */}
      {approved && <JobTasksPanel workOrderId={wo.id} closed={closed} />}
      <div className="wf-cards">
        {data.job_cards.filter(c => c.parent_job_card_id || c.converted_at).map(c => <JobCardCard key={c.id} card={c} t={t} roles={roles} busy={busy} act={act} elapsed={elapsed}
          closed={closed} approved={approved} mechanics={mechanics} openModal={openModal} />)}
      </div>
      {approved && !closed && data.job_cards.length > 0 && (roles.open || roles.leader) && (
        <button className="wf-btn ghost" onClick={() => openModal({ type: 'sub' })}><Plus width={15} height={15} /> {t('workflow.add_sub', 'Add a sub-job card')}</button>
      )}
    </div>
  );
}

function JobCardCard({ card, t, roles, busy, act, elapsed, closed, approved, mechanics, openModal }) {
  const [label, tone] = jcPill(t, card.status);
  const time = card.time || { minutes: 0, state: 'idle', running: [] };
  // Why the clock is paused, once the time logs carry it (WP-2 pause_reason).
  const pauseReason = time.state === 'paused' ? (card.time_logs || []).at(-1)?.pause_reason : null;
  const live = time.minutes + (time.state === 'running' ? elapsed * Math.max(1, time.running.length) : 0);
  const workable = approved && !closed && ['open', 'parts_requested', 'parts_issued', 'in_progress', 'qc_failed'].includes(card.status);
  const techId = card.mechanic_id;
  const body = techId ? { mechanic_id: techId } : {};
  const [subTech, setSubTech] = useState('');
  return (
    <article className={`wf-jc tone-${tone}`}>
      <header className="wf-jc-head">
        <div>
          <div className="wf-jc-num">{card.job_card_number}</div>
          <div className="wf-jc-title">{card.parent_job_card_id ? `${t('workflow.sub', 'Sub-job card')} · ${card.title || ''}` : cardName(t, card)}
            <span className="wf-muted"> · {t(`workflow.dept.${card.department}`, (DEPARTMENTS.find(d => d[0] === card.department) || [0, card.department])[1])}</span></div>
        </div>
        <span className={`wf-pill ${tone}`}>{label}</span>
      </header>

      <div className="wf-jc-tech">
        <User width={14} height={14} /> {card.mechanic_name || <span className="wf-muted">{t('workflow.unassigned', 'Not assigned')}</span>}
        {card.parent_job_card_id && roles.leader && !closed && (
          <span className="wf-row tight">
            <select className="wf-input sm" value={subTech} onChange={e => setSubTech(e.target.value)}>
              <option value="">{t('workflow.assign_to', 'Assign to…')}</option>
              {mechanics.map(m => <option key={m.id} value={m.id}>{m.full_name}</option>)}
            </select>
            <button className="wf-btn ghost sm" disabled={!subTech} onClick={() => act(`subtech${card.id}`, () => api.patch(`/workflow/job-cards/${card.id}/technician`, { mechanic_id: Number(subTech) })).then(() => setSubTech(''))}>{t('workflow.assign', 'Assign')}</button>
          </span>
        )}
      </div>

      {card.items?.length > 0 && (
        <ul className="wf-items">
          {card.items.map(i => <li key={i.id}><span>{i.name}</span><span className="wf-muted">× {Number(i.quantity)}</span></li>)}
        </ul>
      )}

      {card.status === 'qc_failed' && card.qc?.inspector_notes && (
        <p className="wf-bad"><WarningTriangle width={14} height={14} /> {t('workflow.rework', 'Rework')}: {card.qc.inspector_notes}</p>
      )}

      <div className="wf-time">
        <div className={`wf-clock ${time.state}`}>
          <Clock width={16} height={16} />
          <span className="wf-clock-val">{fmtMin(live)}</span>
          <span className="wf-clock-state">
            {time.state === 'running' ? `${t('workflow.running', 'Running')} · ${time.running.map(r => `${r.mechanic_name} ${t('workflow.since', 'since')} ${hhmm(r.since)}`).join(', ')}`
              : time.state === 'paused' ? (pauseReason ? timeStateLabel(t, 'paused', pauseReason) : t('workflow.paused', 'Paused')) : time.state === 'stopped' ? t('workflow.stopped', 'Stopped') : t('workflow.not_started', 'Not started')}
          </span>
        </div>
        {workable && techId && roles.time && (
          <div className="wf-time-btns">
            {time.state !== 'running'
              ? <button className="wf-btn go" disabled={busy === `start${card.id}`} onClick={() => act(`start${card.id}`, async () => {
                  // One clock per technician: when theirs runs on another job
                  // card, offer to pause that one and start here.
                  const r = await api.post(`/job-cards/${card.id}/time/start`, body);
                  if (r?.code !== 'CLOCK_RUNNING_ELSEWHERE') return r;
                  const ok = window.confirm(t('workflow.switch_confirm', 'Time is already running for this technician on {{wo}} / {{jc}}. Pause it and start here?',
                    { wo: r.running?.work_order_number || '', jc: r.running?.job_card_number || '' }));
                  return ok ? api.post(`/job-cards/${card.id}/time/start`, { ...body, pause_other: true }) : r;
                })}><Play width={15} height={15} /> {time.state === 'paused' ? t('workflow.resume', 'Resume') : t('workflow.start', 'Start')}</button>
              : <>
                  <button className="wf-btn ghost" disabled={busy === `pause${card.id}`} onClick={() => act(`pause${card.id}`, () => api.post(`/job-cards/${card.id}/time/pause`, body))}><Pause width={15} height={15} /> {t('workflow.pause', 'Pause')}</button>
                  <button className="wf-btn ghost" disabled={busy === `stop${card.id}`} onClick={() => act(`stop${card.id}`, () => api.post(`/job-cards/${card.id}/time/stop`, body))}><Square width={14} height={14} /> {t('workflow.stop', 'Stop')}</button>
                </>}
            <button className="wf-btn done" disabled={busy === `done${card.id}` || time.sessions === 0}
              title={time.sessions === 0 ? t('workflow.book_first', 'Book time first') : ''}
              onClick={() => {
                const waiting = (card.parts || []).filter(p => p.status !== 'issued').length;
                const msg = waiting
                  ? t('workflow.confirm_done_parts', '{{n}} requested part(s) not issued yet. Mark this job card done anyway and send it to the quality check?', { n: waiting })
                  : t('workflow.confirm_done', 'Mark this job card done and send it to the quality check?');
                if (window.confirm(msg)) act(`done${card.id}`, () => api.post(`/job-cards/${card.id}/done`));
              }}>
              <Check width={15} height={15} /> {t('workflow.job_done', 'Job done')}
            </button>
          </div>
        )}
        {workable && !techId && <p className="wf-note">{t('workflow.assign_first', 'Assign a technician to start time booking.')}</p>}
        {workable && techId && !roles.time && <p className="wf-note">{t('workflow.time_by_floor', 'Time is booked by the technician (or the Team Leader / Supervisor / Foreman).')}</p>}
      </div>

      <div className="wf-parts">
        <div className="wf-parts-head">
          <span><Box3dPoint width={14} height={14} /> {t('workflow.parts', 'Parts')}</span>
          {workable && roles.parts && <button className="wf-btn ghost sm" onClick={() => openModal({ type: 'parts', card })}><Plus width={13} height={13} /> {t('workflow.request_parts', 'Request parts')}</button>}
        </div>
        {!card.parts?.length ? <div className="wf-muted sm">{t('workflow.no_parts', 'No parts requested.')}</div> : (
          <ul className="wf-part-list">
            {card.parts.map(p => {
              const issued = p.status === 'issued';
              const overdue = p.availability === 'not_available' && p.expected_date && dateOnly(p.expected_date) <= todayISO();
              return (
                <li key={p.id} className={issued ? 'issued' : p.availability === 'not_available' ? (overdue ? 'overdue' : 'waiting') : 'unchecked'}>
                  <span className="wf-part-name">{Number(p.quantity_requested)} × {p.description}</span>
                  <span className="wf-part-state">
                    {issued ? t('workflow.issued', 'Issued')
                      : p.availability === 'not_available' ? `${overdue ? t('workflow.recheck', 'Re-check now') : t('workflow.expected', 'Expected')} ${dateOnly(p.expected_date)}${p.eta_alerted_at ? ' · ' + t('workflow.floor_alerted', 'floor alerted') : ''}`
                      : t('workflow.store_checking', 'Waiting for the Store')}
                  </span>
                  {roles.store && !issued && !closed && (
                    <span className="wf-row tight">
                      <button className="wf-btn go sm" disabled={busy === `issue${p.id}`} onClick={() => act(`issue${p.id}`, () => api.patch(`/workflow/requisition-items/${p.id}`, { availability: 'available' }))}>{t('workflow.on_shelf', 'On shelf — issue')}</button>
                      <button className="wf-btn ghost sm" onClick={() => openModal({ type: 'eta', item: p })}><Calendar width={13} height={13} /> {t('workflow.not_available', 'Not available')}</button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </article>
  );
}

/* ── Step 7 ─────────────────────────────────────────────────────────── */
/**
 * Step 7 (client feedback, 27 Nov 2026, point 20): the Quality Analyst passes
 * or fails the vehicle; the invoice is raised and goes to the customer for
 * approval; the Service Advisor issues the gate pass and Security releases
 * the vehicle at the gate; then the job is closed. A job stopped at the
 * inspection (point 5) only needs the gate pass.
 */
function ClosureBody({ data, t, money, roles, busy, act, closed, openModal }) {
  const wo = data.work_order;
  const inv = data.invoice;
  const gp = data.gate_pass;
  const stopped = !!data.main_job_card?.stopped_at;
  const check = k => !!data.steps[6].checks.find(c => c.key === k)?.done;
  const qcPassed = stopped || check('qc_passed');
  const approved = stopped || check('invoice_approved');
  const paid = stopped || check('payment');
  const released = gp?.status === 'released';
  const canGate = qcPassed && approved && paid;
  const due = inv ? Math.max(0, Number(inv.total_amount) - Number(inv.amount_paid || 0)) : 0;
  const when = v => String(v || '').replace('T', ' ').slice(0, 16);

  return (
    <div className="wf-body">
      {!stopped && (
        <div className="wf-sub">
          <div className="wf-sub-title"><ShieldCheck width={15} height={15} /> {t('workflow.qc_title', 'Quality check & test drive')}</div>
          <div className="wf-qc-list">
            {data.job_cards.map(c => {
              const [label, tone] = jcPill(t, c.status);
              return (
                <div key={c.id} className="wf-qc-row">
                  <span><strong>{c.job_card_number}</strong> <span className="wf-muted">{cardName(t, c)}</span></span>
                  <span className={`wf-pill ${tone}`}>{label}</span>
                  {c.qc?.qc_method && (
                    <span className="wf-muted sm">
                      {c.qc.qc_method === 'test_drive' ? t('workflow.qc_m_test_drive', 'Test drive') : t('workflow.qc_m_inspection', 'Inspection')}
                      {' · '}{c.qc.overall_result === 'passed' ? t('workflow.qc_r_pass', 'Pass') : c.qc.overall_result === 'failed' ? t('workflow.qc_r_fail', 'Fail') : ''}
                    </span>
                  )}
                  {c.status === 'qc_pending' && !closed && (roles.qc
                    ? <button className="wf-btn primary sm" onClick={() => openModal({ type: 'qc', card: c })}>{t('workflow.do_qc', 'Pass or fail')}</button>
                    : <span className="wf-muted sm">{t('workflow.qc_by_qa', 'Quality Analyst')}</span>)}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {!stopped && (
        <div className={`wf-sub ${qcPassed ? '' : 'muted'}`}>
          <div className="wf-sub-title"><Page width={15} height={15} /> {t('workflow.invoice_title', 'Invoice — customer approval')}</div>
          {inv ? (
            <>
              <div className="wf-row spread">
                <span><strong>{inv.invoice_number}</strong> <span className="wf-muted">· {money(inv.total_amount)}</span></span>
                <span className={`wf-pill ${inv.customer_approved_at ? 'good' : inv.sent_for_approval_at ? 'info' : 'warn'}`}>
                  {inv.customer_approved_at ? t('workflow.inv_approved', 'Approved')
                    : inv.sent_for_approval_at ? t('workflow.inv_sent', 'With the customer')
                    : t('workflow.inv_not_sent', 'Not sent yet')}
                </span>
              </div>
              {inv.customer_approved_at ? (
                <p className="wf-note">{t('workflow.inv_approved_by', 'Approved by {{name}} on {{when}}.', { name: inv.customer_approved_name || '—', when: when(inv.customer_approved_at) })}</p>
              ) : !closed && roles.handover && (
                <div className="wf-row">
                  <button className="wf-btn primary" onClick={() => openModal({ type: 'send_invoice' })}>
                    <Mail width={15} height={15} /> {inv.sent_for_approval_at ? t('workflow.inv_resend', 'Send again') : t('workflow.inv_send', 'Send for approval')}
                  </button>
                  <button className="wf-btn ghost" onClick={() => openModal({ type: 'record_invoice' })}>
                    <Check width={15} height={15} /> {t('workflow.inv_record', 'Approved in person…')}
                  </button>
                </div>
              )}
              {approved && !paid && !closed && roles.handover && due > 0 && (
                <div className="wf-row spread">
                  <span className="wf-muted">{t('workflow.due', 'Due')}: <strong>{money(due)}</strong></span>
                  <button className="wf-btn primary sm" onClick={() => openModal({ type: 'pay' })}>{t('workflow.take_payment', 'Take payment')}</button>
                </div>
              )}
              {paid && inv.status !== 'paid' && <div className="wf-muted sm">{t('workflow.on_account', 'Billed on account (internal / credit customer).')}</div>}
            </>
          ) : (
            <div className="wf-muted sm">{t('workflow.inv_after_qc', 'The invoice is raised when the quality check passes.')}</div>
          )}
        </div>
      )}

      <div className={`wf-sub ${canGate ? '' : 'muted'}`}>
        <div className="wf-sub-title"><Key width={15} height={15} /> {t('workflow.gatepass_title', 'Gate pass')}</div>
        {stopped && <p className="wf-note">{t('workflow.gp_stopped', 'The job stopped at the inspection — no work, no invoice. Issue the gate pass so the vehicle can leave.')}</p>}
        {gp ? (
          <div className="wf-row spread">
            <span>
              <strong>{gp.gate_pass_number}</strong>{' '}
              <span className={`wf-pill ${released ? 'good' : 'warn'}`}>{released ? t('workflow.gp_released', 'Released at the gate') : t('workflow.gp_with_security', 'With Security at the gate')}</span>
              <span className="wf-muted"> · {released
                ? `${when(gp.released_at)}${gp.released_by_name ? ` · ${gp.released_by_name}` : ''}`
                : t('workflow.gp_issued_by', 'Issued by {{name}}', { name: gp.issued_by_name || '—' })}</span>
            </span>
            <span className="wf-row" style={{ margin: 0 }}>
              <button className="wf-btn ghost sm" onClick={() => printGatePass(gp, wo, t)}><Printer width={14} height={14} /> {t('workflow.print', 'Print')}</button>
              {!released && !closed && roles.can('gate.release') && (
                <button className="wf-btn primary sm" disabled={busy === 'release'}
                  onClick={() => act('release', () => api.post(`/workflow/gate-passes/${gp.id}/release`), t('workflow.released_ok', 'Vehicle released — the Service Advisor has been told'))}>
                  {t('workflow.release', 'Release vehicle')}
                </button>
              )}
            </span>
          </div>
        ) : !closed && roles.handover && (
          <button className="wf-btn primary" disabled={!canGate} onClick={() => openModal({ type: 'gatepass' })}>
            <Key width={15} height={15} /> {t('workflow.issue_gatepass', 'Issue gate pass')}
          </button>
        )}
        {gp && !released && <p className="wf-note">{t('workflow.gp_waiting', 'Security checks the gate pass at the gate and releases the vehicle; you are told when it leaves.')}</p>}
      </div>

      {!closed && !roles.handover && qcPassed && <p className="wf-note">{t('workflow.handover_by2', 'The invoice approval, the gate pass and closing are done by the Service Advisor; Security releases the vehicle.')}</p>}
      {!closed && roles.handover && (
        <button className="wf-btn close" disabled={!released || busy === 'close'}
          onClick={() => window.confirm(t('workflow.confirm_close', 'Close this job? The vehicle has left with its gate pass.')) && act('close', () => api.post(`/workflow/work-orders/${wo.id}/close`), t('workflow.closed_ok', 'Job closed'))}>
          <Check width={16} height={16} /> {t('workflow.close_job', 'Close the job')}
        </button>
      )}
    </div>
  );
}

/**
 * Step 3 (client feedback, 27 Nov 2026, points 3–4): the Service Advisor in
 * charge of the job and — an internal customer, who has no walk-around —
 * confirming the vehicle is received, which opens the Inspection job card.
 */
function AdvisorBody({ data, t, closed, mayEdit, busy, onSave, onReceived }) {
  const wo = data.work_order;
  const [list, setList] = useState(null);
  const [editing, setEditing] = useState(false);
  const [pick, setPick] = useState(wo.service_advisor_id || '');
  useEffect(() => { setPick(wo.service_advisor_id || ''); }, [wo.service_advisor_id]);
  useEffect(() => {
    if (!mayEdit || closed) return undefined;
    let live = true;
    api.get('/workflow/service-advisors').then(r => { if (live && r?.success) setList(r.data || []); }).catch(() => {});
    return () => { live = false; };
  }, [mayEdit, closed]);
  const internal = wo.customer_class === 'internal';
  const hasCard = data.job_cards.length > 0;
  const received = !!wo.vehicle_received_at;
  const showPicker = mayEdit && !closed && (editing || !wo.service_advisor_id);
  return (
    <div className="wf-body">
      <div className="wf-sub">
        <div className="wf-sub-title"><User width={15} height={15} /> {t('workflow.advisor_title', 'Service Advisor')}</div>
        {wo.entity_name && <p className="wf-note">{t('workflow.entity_line', 'Entity: {{name}}', { name: wo.entity_name })}</p>}
        {showPicker ? (
          <div className="wf-row">
            <select className="wf-input" style={{ maxWidth: 280 }} value={pick} onChange={e => setPick(e.target.value)}
              aria-label={t('workflow.advisor_title', 'Service Advisor')}>
              <option value="">{t('workflow.advisor_pick', 'Choose a Service Advisor…')}</option>
              {(list || []).map(u => <option key={u.id} value={u.id}>{u.full_name}</option>)}
            </select>
            <button className="wf-btn primary" disabled={!pick || busy === 'advisor'} onClick={() => { onSave(Number(pick)); setEditing(false); }}>
              <Check width={15} height={15} /> {t('workflow.advisor_assign', 'Assign')}
            </button>
            {editing && <button className="wf-btn ghost" onClick={() => setEditing(false)}>{t('common.cancel', 'Cancel')}</button>}
          </div>
        ) : (
          <div className="wf-row spread">
            <strong>{wo.service_advisor_name || t('workflow.advisor_none', 'Not assigned')}</strong>
            {mayEdit && !closed && <button className="wf-btn ghost sm" onClick={() => setEditing(true)}>{t('workflow.change', 'Change')}</button>}
          </div>
        )}
      </div>
      {internal && (
        <div className="wf-sub">
          <div className="wf-sub-title"><Car width={15} height={15} /> {t('workflow.received_title', 'Vehicle received')}</div>
          {received || hasCard ? (
            <p className="wf-note">{received
              ? t('workflow.received_line', 'Received {{when}}{{by}}.', { when: String(wo.vehicle_received_at).replace('T', ' ').slice(0, 16), by: wo.vehicle_received_by_name ? ` · ${wo.vehicle_received_by_name}` : '' })
              : t('workflow.received_before', 'At the workshop (before this check existed).')}</p>
          ) : (
            <>
              <p className="wf-warn">{t('workflow.received_waiting', 'Internal customer: no physical inspection. Confirm the vehicle is at the workshop — the Inspection job card opens then.')}</p>
              {mayEdit && !closed && (
                <div className="wf-row">
                  <button className="wf-btn primary" disabled={busy === 'received'} onClick={onReceived}>
                    <Check width={15} height={15} /> {t('workflow.mark_received', 'Vehicle received')}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Step 4 (point 5): the job goes ahead or stops at the inspection. Since
 * 9 Dec 2026 the Inspection job card becomes the Main job card on its own
 * when the customer approves the estimate — there is no convert button; the
 * advisor may still stop the job here before an estimate is raised.
 */
function ConvertBody({ data, t, closed, mayDecide, busy, onStop }) {
  const main = data.main_job_card;
  if (!main) return null;
  if (main.stopped_at) return <p className="wf-warn">{t('workflow.stopped_line', 'Stopped at the Inspection job card: {{reason}}', { reason: main.stopped_reason || '—' })}</p>;
  if (main.converted_at) return <p className="wf-note">{t('workflow.converted_line', '{{n}} is the Main job card.', { n: main.job_card_number })}</p>;
  const reportDone = data.technical_inspection?.status === 'completed';
  if (!reportDone) return null;
  return (
    <div className="wf-sub">
      <div className="wf-sub-title"><Page width={15} height={15} /> {t('workflow.convert_title', 'Inspection job card → Main job card')}</div>
      <p className="wf-note">{t('workflow.convert_on_approval', '{{n}} becomes the Main job card when the customer approves the estimate.', { n: main.job_card_number })}</p>
      {!closed && mayDecide && !data.estimate && (
        <div className="wf-row">
          <button className="wf-btn ghost" disabled={busy === 'stop'} onClick={onStop}>
            <Xmark width={15} height={15} /> {t('workflow.stop_btn', 'Stop at the inspection')}
          </button>
        </div>
      )}
    </div>
  );
}

/** The vehicle's and the entity's earlier jobs (client feedback, 27 Nov 2026, point 2), folded under the steps. */
function HistoryPanel({ woId, t, money }) {
  const [open, setOpen] = useState(false);
  const [hist, setHist] = useState(null);
  useEffect(() => {
    let live = true;
    api.get(`/work-orders/${woId}/history`).then(r => { if (live && r?.success) setHist(r.data); }).catch(() => {});
    return () => { live = false; };
  }, [woId]);
  if (!hist || (!hist.vehicle && !hist.owner)) return null;
  const { vehicle: v, owner: o } = hist;
  const status = st => (st === 'completed' ? [t('workflow.hist_closed', 'Closed'), 'good'] : st === 'cancelled' ? [t('workflow.hist_cancelled', 'Cancelled'), 'neutral'] : [t('workflow.hist_open', 'Open'), 'info']);
  const rows = (list, plate) => (list.length ? (
    <ul className="wf-hist-list">
      {list.map(r => {
        const [label, tone] = status(r.status);
        return (
          <li key={r.id}>
            <Link to={`/work-orders/${r.id}`} className="wf-hist-num">{r.work_order_number}</Link>
            <span className="wf-muted">{String(r.created_at || '').slice(0, 10)}</span>
            {plate && r.plate_number && <span className="wf-hist-plate" dir="ltr">{r.plate_number}</span>}
            <span className="wf-hist-desc">{r.description || '—'}</span>
            {Number(r.total_amount) > 0 && <span className="wf-muted">{money(r.total_amount)}</span>}
            <span className={`wf-pill ${tone}`}>{label}</span>
          </li>
        );
      })}
    </ul>
  ) : <p className="wf-note">{t('workflow.hist_none', 'No earlier jobs.')}</p>);
  const summary = [
    v ? t('workflow.hist_vehicle_sum', 'This vehicle: {{n}} earlier job(s)', { n: v.jobs }) : null,
    o ? (o.kind === 'entity'
      ? t('workflow.hist_entity_sum', '{{name}}: {{n}} job(s) · {{v}} vehicle(s)', { name: o.name, n: o.jobs, v: o.vehicles })
      : t('workflow.hist_customer_sum', '{{name}}: {{n}} earlier job(s)', { name: o.name, n: o.jobs })) : null,
  ].filter(Boolean).join('  ·  ');
  return (
    <div className="wf-hist">
      <button className="wf-hist-head" onClick={() => setOpen(x => !x)} aria-expanded={open}>
        <Clock width={15} height={15} />
        <b>{t('workflow.hist_title', 'History')}</b>
        <span className="wf-muted wf-hist-sum">{summary}</span>
        <NavArrowRight width={14} height={14} className={`wf-hist-caret${open ? ' is-open' : ''}`} />
      </button>
      {open && (
        <div className="wf-hist-body">
          {v && (
            <div>
              <div className="wf-sub-title"><Car width={14} height={14} /> {t('workflow.hist_vehicle', 'Vehicle {{plate}}', { plate: v.plate_number || '' })}
                {v.last_visit && <span className="wf-muted"> · {t('workflow.hist_last', 'last in {{d}}', { d: String(v.last_visit).slice(0, 10) })}</span>}</div>
              {rows(v.recent, false)}
            </div>
          )}
          {o && (
            <div>
              <div className="wf-sub-title"><User width={14} height={14} /> {o.kind === 'entity' ? t('workflow.hist_entity', 'Entity: {{name}}', { name: o.name }) : t('workflow.hist_customer', 'Customer: {{name}}', { name: o.name })}
                {o.open_jobs > 0 && <span className="wf-muted"> · {t('workflow.hist_open_n', '{{n}} open now', { n: o.open_jobs })}</span>}</div>
              {rows(o.recent, true)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function printGatePass(gp, wo, t) {
  const w = window.open('', '_blank', 'width=720,height=900');
  if (!w) return;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(gp.gate_pass_number)}</title>
    <style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:40px;color:#0f172a}h1{font-size:22px;margin:0 0 4px}
    .muted{color:#64748b}.box{border:2px solid #0f172a;border-radius:12px;padding:22px;margin-top:18px}
    table{width:100%;border-collapse:collapse;margin-top:10px}td{padding:8px 0;border-bottom:1px solid #e2e8f0}td:first-child{color:#64748b;width:40%}
    .ok{display:inline-block;background:#dcfce7;color:#166534;border-radius:20px;padding:4px 12px;font-weight:700;font-size:13px}
    .sig{display:flex;gap:40px;margin-top:60px}.sig div{flex:1;border-top:1px solid #0f172a;padding-top:6px;font-size:12px;color:#64748b}</style></head>
    <body><h1>${esc(t('workflow.gatepass_doc', 'Gate pass — vehicle release'))}</h1><div class="muted">${esc(gp.gate_pass_number)}</div>
    <div class="box"><span class="ok">✓ ${esc(Number(gp.qc_confirmed) ? t('workflow.cleared', 'Payment confirmed · Quality check passed') : t('workflow.cleared_stopped', 'Stopped at the inspection — no work carried out'))}</span>
    <table><tr><td>Job</td><td>${esc(wo.work_order_number)}</td></tr><tr><td>Customer</td><td>${esc(gp.customer_name || wo.customer_name)}</td></tr>
    <tr><td>Vehicle</td><td>${esc([gp.vehicle_plate || wo.plate_number, wo.make, wo.model].filter(Boolean).join(' · '))}</td></tr>
    <tr><td>Odometer out</td><td>${gp.odometer_out ? esc(Number(gp.odometer_out).toLocaleString('en-US')) + ' km' : '—'}</td></tr>
    <tr><td>Released</td><td>${esc(String(gp.released_at || '').slice(0, 16).replace('T', ' '))}</td></tr></table></div>
    <div class="sig"><div>Released by</div><div>Security / Gate</div><div>Customer</div></div>
    <script>window.onload=()=>window.print()</script></body></html>`);
  w.document.close();
}

/* ── Modals ─────────────────────────────────────────────────────────── */
function Modal({ title, onClose, children, footer }) {
  useEffect(() => { const k = e => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return (
    <div className="wf-modal-bg" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="wf-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="wf-modal-head"><h4>{title}</h4><button className="wf-icon-btn" onClick={onClose} aria-label="Close"><Xmark width={18} height={18} /></button></div>
        <div className="wf-modal-body">{children}</div>
        {footer && <div className="wf-modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** A manager opens an external job's card without the customer's acknowledgement — the reason goes in the job's history. */
function OverrideModal({ t, onClose, onSave }) {
  const [reason, setReason] = useState('');
  return (
    <Modal title={t('workflow.pi_override_title', 'Open the job card without the acknowledgement')} onClose={onClose}
      footer={<><button className="wf-btn ghost" onClick={onClose}>{t('common.cancel', 'Cancel')}</button>
        <button className="wf-btn primary" disabled={!reason.trim()} onClick={() => onSave(reason.trim())}>{t('workflow.open_jc', 'Open the main job card')}</button></>}>
      <p className="wf-note" style={{ marginBottom: 10 }}>
        {t('workflow.pi_override_hint', 'The customer has not acknowledged the physical inspection. Say why the job card has to open anyway — it is recorded in the job\'s history.')}
      </p>
      <label className="wf-label">{t('workflow.pi_override_reason', 'Reason')}
        <textarea className="wf-input" rows={3} maxLength={500} autoFocus value={reason} onChange={e => setReason(e.target.value)} />
      </label>
    </Modal>
  );
}

function ClassifyModal({ t, wo, manager, onClose, onSave }) {
  const [cls, setCls] = useState(wo.customer_class || 'external');
  const [sub, setSub] = useState(wo.customer_subcategory || '');
  const options = SUBCATS[cls];
  useEffect(() => { if (!options.some(o => o[0] === sub)) setSub(''); }, [cls]); // eslint-disable-line react-hooks/exhaustive-deps
  // Only a manager changes the class (Internal removes the estimate approval);
  // the Service Advisor picks the missing external subcategory.
  const classes = manager ? [['internal', t('workflow.internal', 'Internal')], ['external', t('workflow.external', 'External')]]
    : [[cls, cls === 'internal' ? t('workflow.internal', 'Internal') : t('workflow.external', 'External')]];
  return (
    <Modal title={t('workflow.classify', 'Classify customer')} onClose={onClose}
      footer={<><button className="wf-btn ghost" onClick={onClose}>{t('common.cancel', 'Cancel')}</button><button className="wf-btn primary" disabled={!sub} onClick={() => onSave(cls, sub)}>{t('common.save', 'Save')}</button></>}>
      <p className="wf-muted sm">{t('workflow.classify_scope', 'This is saved on the customer\'s account and used for their job cards from now on. Job cards already opened keep the classification they were opened with, unless it was left incomplete.')}</p>
      <div className="wf-fact-label">{t('workflow.category', 'Main category')}</div>
      <div className="wf-seg">{classes.map(([k, l]) =>
        <button key={k} className={cls === k ? 'on' : ''} onClick={() => setCls(k)}>{l}</button>)}</div>
      {!manager && <p className="wf-muted sm">{t('workflow.class_manager_only', 'Changing Internal / External is done by the Workshop Manager.')}</p>}
      <div className="wf-fact-label" style={{ marginTop: 14 }}>{t('workflow.subcategory', 'Subcategory')}</div>
      <div className="wf-seg">{options.map(([k, l]) => <button key={k} className={sub === k ? 'on' : ''} onClick={() => setSub(k)}>{t(`workflow.val.sub_${k}`, l)}</button>)}</div>
    </Modal>
  );
}

function SubJobCardModal({ t, data, mechanics, onClose, onSave }) {
  const main = data.job_cards.find(c => !c.parent_job_card_id);
  const [title, setTitle] = useState('');
  const [dept, setDept] = useState('body_paint');
  const [tech, setTech] = useState('');
  const [items, setItems] = useState([]);
  const toggle = id => setItems(x => x.includes(id) ? x.filter(i => i !== id) : [...x, id]);
  return (
    <Modal title={t('workflow.add_sub', 'Add a sub-job card')} onClose={onClose}
      footer={<><button className="wf-btn ghost" onClick={onClose}>{t('common.cancel', 'Cancel')}</button>
        <button className="wf-btn primary" disabled={!title.trim()} onClick={() => onSave({ title: title.trim(), department: dept, mechanic_id: tech ? Number(tech) : undefined, item_ids: items })}>{t('workflow.create', 'Create')}</button></>}>
      <label className="wf-label">{t('workflow.sub_title', 'Title')}<input className="wf-input" autoFocus value={title} onChange={e => setTitle(e.target.value)} placeholder={t('workflow.sub_title_ph', 'e.g. Body & paint, AC re-gas')} /></label>
      <div className="wf-grid2">
        <label className="wf-label">{t('workflow.department', 'Department')}<select className="wf-input" value={dept} onChange={e => setDept(e.target.value)}>{DEPARTMENTS.map(([k, l]) => <option key={k} value={k}>{t(`workflow.dept.${k}`, l)}</option>)}</select></label>
        <label className="wf-label">{t('workflow.technician_short', 'Technician')}<select className="wf-input" value={tech} onChange={e => setTech(e.target.value)}><option value="">{t('workflow.later', 'Assign later')}</option>{mechanics.map(m => <option key={m.id} value={m.id}>{m.full_name}</option>)}</select></label>
      </div>
      {main?.items?.length > 0 && (
        <>
          <div className="wf-fact-label">{t('workflow.move_items', 'Move approved work to this card')}</div>
          <div className="wf-checklist">
            {main.items.map(i => <label key={i.id} className="wf-cb"><input type="checkbox" checked={items.includes(i.id)} onChange={() => toggle(i.id)} /> {i.name}</label>)}
          </div>
        </>
      )}
    </Modal>
  );
}

function QcModal({ t, card, checklist, onClose, onSave }) {
  // The client's points: how it was checked — Test drive or Inspection — and
  // the result, Pass or Fail (client feedback, 9 Dec 2026); the OK / Not OK
  // check(s), and free-text "any other issues or comments" (required on Fail).
  // The test drive is the method now, not a check point (an old checklist
  // from the server may still list it: it is left out).
  const checks = checklist.filter(c => c.type !== 'comment' && c.key !== 'test_drive');
  const commentItem = checklist.find(c => c.type === 'comment');
  const [method, setMethod] = useState('');
  const [result, setResult] = useState('');
  const [answers, setAnswers] = useState({});
  const [comments, setComments] = useState('');
  const allOk = checks.every(c => answers[c.key] === true);
  const anyNotOk = checks.some(c => answers[c.key] === false);
  const allAnswered = checks.every(c => answers[c.key] !== undefined);
  const why = !method ? t('workflow.qc_choose_method', 'Choose the method: Test drive or Inspection')
    : !allAnswered ? t('workflow.qc_answer_all', 'Mark each check OK or Not OK')
      : !result ? t('workflow.qc_choose_result', 'Choose the result: Pass or Fail')
        : result === 'passed' && !allOk ? t('workflow.qc_pass_needs_ok', 'A check is Not OK — the result is Fail')
          : result === 'failed' && !comments.trim() ? t('workflow.say_why', 'Say what failed') : '';
  const submit = () => onSave({
    qc_method: method,
    checklist_items: [
      ...checks.map(c => ({ key: c.key, item: c.label, passed: answers[c.key] === true })),
      ...(commentItem ? [{ key: commentItem.key, item: commentItem.label, passed: true, notes: comments.trim() || null }] : []),
    ],
    overall_result: result,
    inspector_notes: comments.trim() || undefined,
  });
  const Seg = ({ label, value, onPick, options }) => (
    <div className="wf-qc-item">
      <span><b>{label}</b></span>
      <span className="wf-seg" role="radiogroup" aria-label={label}>
        {options.map(([k, l, tone]) => (
          <button key={k} type="button" role="radio" aria-checked={value === k} className={value === k ? `on ${tone || ''}` : ''} onClick={() => onPick(k)}>{l}</button>
        ))}
      </span>
    </div>
  );
  return (
    <Modal title={`${t('workflow.do_qc', 'Quality check')} — ${card.job_card_number}`} onClose={onClose}
      footer={<>
        <button className="wf-btn ghost" onClick={onClose}>{t('common.cancel', 'Cancel')}</button>
        <button className={`wf-btn ${result === 'failed' ? 'bad' : 'go'}`} disabled={!!why} title={why} onClick={submit}>
          {result === 'failed' ? <><Xmark width={15} height={15} /> {t('workflow.qc_fail', 'Failed — rework')}</>
            : <><Check width={15} height={15} /> {result === 'passed' ? t('workflow.qc_pass', 'Passed — ready for collection') : t('workflow.qc_save', 'Save the quality check')}</>}
        </button>
      </>}>
      <div className="wf-qc">
        <Seg label={t('workflow.qc_method', 'Quality check method')} value={method} onPick={setMethod}
          options={[['test_drive', t('workflow.qc_m_test_drive', 'Test drive')], ['inspection', t('workflow.qc_m_inspection', 'Inspection')]]} />
        {checks.map((c, n) => (
          <div key={c.key} className={`wf-qc-item ${answers[c.key] === true ? 'ok' : answers[c.key] === false ? 'no' : ''}`}>
            <span><b className="wf-qc-n">{n + 1}</b> {t(`workflow.qc_item.${c.key}`, c.label)}</span>
            <span className="wf-yn">
              <button className={answers[c.key] === true ? 'on ok' : ''} onClick={() => setAnswers(a => ({ ...a, [c.key]: true }))} aria-label={t('workflow.ok', 'OK')}><Check width={15} height={15} /></button>
              <button className={answers[c.key] === false ? 'on no' : ''} onClick={() => { setAnswers(a => ({ ...a, [c.key]: false })); setResult('failed'); }} aria-label={t('workflow.not_ok', 'Not OK')}><Xmark width={15} height={15} /></button>
            </span>
          </div>
        ))}
        <Seg label={t('workflow.qc_result', 'Result')} value={result} onPick={setResult}
          options={[['passed', t('workflow.qc_r_pass', 'Pass'), 'ok'], ['failed', t('workflow.qc_r_fail', 'Fail'), 'no']]} />
      </div>
      {commentItem && (
        <div className="wf-qc-comment">
          <label htmlFor="wf-qc-comments">{t(`workflow.qc_item.${commentItem.key}`, commentItem.label)}{result === 'failed' ? ' *' : ''}</label>
          <textarea id="wf-qc-comments" className="wf-input" rows={3} value={comments} onChange={e => setComments(e.target.value)}
            placeholder={result === 'failed' || anyNotOk ? t('workflow.qc_say_what', 'Say what is not OK — the Team Leader sees this') : t('workflow.qc_optional', 'Optional')} />
        </div>
      )}
      {why && <p className="wf-muted sm" style={{ marginTop: 8 }}>{why}</p>}
    </Modal>
  );
}

function PartsModal({ t, card, onClose, onSave }) {
  const [rows, setRows] = useState([{ description: '', part_number: '', quantity: 1 }]);
  const upd = (i, k, v) => setRows(r => r.map((x, j) => j === i ? { ...x, [k]: v } : x));
  const valid = rows.filter(r => r.description.trim());
  return (
    <Modal title={`${t('workflow.request_parts', 'Request parts')} — ${card.job_card_number}`} onClose={onClose}
      footer={<><button className="wf-btn ghost" onClick={onClose}>{t('common.cancel', 'Cancel')}</button><button className="wf-btn primary" disabled={!valid.length} onClick={() => onSave(valid.map(r => ({ ...r, quantity: Number(r.quantity) || 1 })))}>{t('workflow.send_store', 'Send to the Store')}</button></>}>
      {rows.map((r, i) => (
        <div key={i} className="wf-part-row">
          <input className="wf-input grow" placeholder={t('workflow.part_desc', 'Part description')} value={r.description} onChange={e => upd(i, 'description', e.target.value)} />
          <input className="wf-input" style={{ width: 120 }} placeholder={t('workflow.part_no', 'Part no.')} value={r.part_number} onChange={e => upd(i, 'part_number', e.target.value)} />
          <input className="wf-input" style={{ width: 70 }} type="number" min="1" value={r.quantity} onChange={e => upd(i, 'quantity', e.target.value)} />
        </div>
      ))}
      <button className="wf-btn ghost sm" onClick={() => setRows(r => [...r, { description: '', part_number: '', quantity: 1 }])}><Plus width={13} height={13} /> {t('workflow.add_line', 'Add line')}</button>
    </Modal>
  );
}

function EtaModal({ t, item, onClose, onSave }) {
  const [date, setDate] = useState(dateOnly(item.expected_date) || '');
  return (
    <Modal title={t('workflow.not_on_shelf', 'Not on the shelf')} onClose={onClose}
      footer={<><button className="wf-btn ghost" onClick={onClose}>{t('common.cancel', 'Cancel')}</button><button className="wf-btn primary" disabled={!date} onClick={() => onSave(date)}>{t('common.save', 'Save')}</button></>}>
      <p className="wf-note">{Number(item.quantity_requested)} × {item.description}</p>
      <label className="wf-label">{t('workflow.expected_date', 'Expected arrival date')}<input className="wf-input" type="date" min={todayISO()} value={date} onChange={e => setDate(e.target.value)} /></label>
      <p className="wf-muted sm">{t('workflow.eta_hint', 'The floor is alerted 24 hours before this date. Re-check the shelf when it arrives.')}</p>
    </Modal>
  );
}

function GatePassModal({ t, data, onClose, onSave }) {
  const [odo, setOdo] = useState('');
  const [notes, setNotes] = useState('');
  return (
    <Modal title={t('workflow.issue_gatepass', 'Issue gate pass')} onClose={onClose}
      footer={<><button className="wf-btn ghost" onClick={onClose}>{t('common.cancel', 'Cancel')}</button><button className="wf-btn primary" onClick={() => onSave({ odometer_out: odo ? Number(odo) : undefined, notes: notes.trim() || undefined })}><Key width={15} height={15} /> {t('workflow.issue_to_security', 'Issue — send to Security')}</button></>}>
      <p className="wf-note">{data.work_order.plate_number} · {data.work_order.customer_name}</p>
      <label className="wf-label">{t('workflow.odometer_out', 'Odometer out (km)')}<input className="wf-input" type="number" min="0" value={odo} onChange={e => setOdo(e.target.value)} /></label>
      <label className="wf-label">{t('workflow.notes', 'Notes')}<input className="wf-input" value={notes} onChange={e => setNotes(e.target.value)} /></label>
    </Modal>
  );
}

function ContactModal({ t, channel, onClose, onSave }) {
  const [outcome, setOutcome] = useState('reached');
  const [note, setNote] = useState('');
  return (
    <Modal title={t('workflow.log_call', 'Log the call')} onClose={onClose}
      footer={<><button className="wf-btn ghost" onClick={onClose}>{t('common.cancel', 'Cancel')}</button><button className="wf-btn primary" onClick={() => onSave({ channel, outcome, note: note.trim() || undefined, purpose: 'pickup' })}>{t('common.save', 'Save')}</button></>}>
      <div className="wf-seg">{[['reached', t('workflow.reached', 'Reached')], ['no_answer', t('workflow.no_answer', 'No answer')]].map(([k, l]) =>
        <button key={k} className={outcome === k ? 'on' : ''} onClick={() => setOutcome(k)}>{l}</button>)}</div>
      <label className="wf-label" style={{ marginTop: 12 }}>{t('workflow.pickup_note', 'Collection arrangement')}<input className="wf-input" placeholder={t('workflow.pickup_ph', 'e.g. Collecting today at 6 pm')} value={note} onChange={e => setNote(e.target.value)} /></label>
    </Modal>
  );
}

function PayModal({ t, invoice, money, onClose, onSave }) {
  const due = Math.max(0, Number(invoice.total_amount) - Number(invoice.amount_paid || 0));
  const [amount, setAmount] = useState(due.toFixed(2));
  const [method, setMethod] = useState('cash');
  return (
    <Modal title={`${t('workflow.take_payment', 'Take payment')} — ${invoice.invoice_number}`} onClose={onClose}
      footer={<><button className="wf-btn ghost" onClick={onClose}>{t('common.cancel', 'Cancel')}</button><button className="wf-btn primary" disabled={!(Number(amount) > 0)} onClick={() => onSave({ amount: Number(amount), payment_method: method })}>{t('workflow.record_payment', 'Record payment')}</button></>}>
      <p className="wf-note">{t('workflow.due', 'Due')}: <strong>{money(due)}</strong></p>
      <div className="wf-grid2">
        <label className="wf-label">{t('workflow.amount', 'Amount')}<input className="wf-input" type="number" min="0" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} /></label>
        <label className="wf-label">{t('workflow.method', 'Method')}<select className="wf-input" value={method} onChange={e => setMethod(e.target.value)}>
          <option value="cash">{t('workflow.cash', 'Cash')}</option><option value="card">{t('workflow.card', 'Card')}</option><option value="bank_transfer">{t('workflow.bank', 'Bank transfer')}</option></select></label>
      </div>
    </Modal>
  );
}

function StopModal({ t, onClose, onSave }) {
  const [reason, setReason] = useState('');
  return (
    <Modal title={t('workflow.stop_title', 'Stop the job at the inspection')} onClose={onClose}
      footer={<><button className="wf-btn ghost" onClick={onClose}>{t('common.cancel', 'Cancel')}</button>
        <button className="wf-btn primary" disabled={!reason.trim()} onClick={() => onSave(reason.trim())}>{t('workflow.stop_confirm', 'Stop the job')}</button></>}>
      <p className="wf-note">{t('workflow.stop_hint', 'The job ends on the Inspection job card: no estimate and no work. The vehicle leaves with a gate pass.')}</p>
      <label className="wf-label">{t('workflow.stop_reason', 'Reason')}
        <input className="wf-input" value={reason} maxLength={500} onChange={e => setReason(e.target.value)}
          placeholder={t('workflow.stop_ph', 'e.g. No fault found; the entity will not go ahead')} />
      </label>
    </Modal>
  );
}

function SendInvoiceModal({ t, wo, invoice, money, onClose, onSend }) {
  const [channel, setChannel] = useState('email');
  const [to, setTo] = useState([]);
  return (
    <Modal title={t('workflow.inv_send_title', 'Send invoice {{n}} for approval', { n: invoice.invoice_number })} onClose={onClose}
      footer={<><button className="wf-btn ghost" onClick={onClose}>{t('common.cancel', 'Cancel')}</button>
        <button className="wf-btn primary" disabled={!to.length} onClick={() => onSend(channel === 'email' ? { channel, emails: to } : { channel, phones: to })}>
          {channel === 'email' ? t('workflow.send_email', 'Send e-mail') : t('workflow.open_whatsapp', 'Open WhatsApp')}
        </button></>}>
      <p className="wf-note">{money(invoice.total_amount)} · {wo.customer_name}</p>
      <div className="wf-seg">{[['email', t('workflow.email', 'E-mail')], ['whatsapp', 'WhatsApp']].map(([k, l]) =>
        <button key={k} className={channel === k ? 'on' : ''} onClick={() => setChannel(k)}>{l}</button>)}</div>
      <div style={{ marginTop: 12 }}><RecipientsPicker customerId={wo.customer_id} channel={channel} onChange={setTo} /></div>
    </Modal>
  );
}

function RecordInvoiceModal({ t, wo, onClose, onSave }) {
  const [channel, setChannel] = useState('in_person');
  const [name, setName] = useState(wo.customer_name || '');
  return (
    <Modal title={t('workflow.inv_record_title', "Record the customer's approval")} onClose={onClose}
      footer={<><button className="wf-btn ghost" onClick={onClose}>{t('common.cancel', 'Cancel')}</button>
        <button className="wf-btn primary" disabled={!name.trim()} onClick={() => onSave({ channel, name: name.trim() })}>{t('common.save', 'Save')}</button></>}>
      <div className="wf-seg">{[['in_person', t('workflow.in_person', 'In person')], ['phone', t('workflow.by_phone', 'By phone')], ['written', t('workflow.in_writing', 'In writing')]].map(([k, l]) =>
        <button key={k} className={channel === k ? 'on' : ''} onClick={() => setChannel(k)}>{l}</button>)}</div>
      <label className="wf-label" style={{ marginTop: 12 }}>{t('workflow.approved_by', 'Approved by')}
        <input className="wf-input" value={name} onChange={e => setName(e.target.value)} />
      </label>
    </Modal>
  );
}

function Fact({ label, value }) {
  return <div className="wf-fact"><div className="wf-fact-label">{label}</div><div className="wf-fact-value">{value || '—'}</div></div>;
}
