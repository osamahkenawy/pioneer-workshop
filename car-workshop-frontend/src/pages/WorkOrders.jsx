import { Fragment, useState, useEffect, useRef, useContext } from 'react';
import { createPortal } from 'react-dom';
import { canDo } from '../lib/permissions';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Plus, Search, EditPencil, Eye, Xmark, NavArrowRight, NavArrowLeft, Copy,
  Clock, MapPin, User, Phone, Building, Download, ArrowRight,
  WarningTriangle, CheckCircle, DollarCircle, Box3dPoint, Page,
  Prohibition, Group, OpenNewWindow, ShareAndroid, Printer, Wrench, SendMail,
  ClipboardCheck, ViewGrid, Undo, MoreHoriz,
} from 'iconoir-react';
import api from '../lib/api';
import { TableSkeleton } from '../components/Loader';
import usePlanUsage, { dispatchPlanUpdate } from '../hooks/usePlanUsage';
import UpgradeModal from '../components/dashboard/UpgradeModal';
import NewWorkOrderModal from '../components/NewWorkOrderModal';
import NewEstimateModal from '../components/NewEstimateModal';
import Toast, { useToast } from '../components/Toast';
import { AuthContext } from '../context/AuthContext';
import { fmtCurrency } from '../utils/currency';
import { toCsv } from '../utils/csv';
import { woLabel, woTone, woFilterLabel, WO_FILTERS, WO_STATUSES } from '../lib/statusLabels';
import { customerStatusUrl } from '../lib/customerLink';
import { hasModule, isTechnician as isTechnicianUser, MODULES } from '../lib/modules';
import { buildStatusMessage } from '../lib/whatsapp';
import { jobTypeLabel } from '../lib/intakeOptions';

/** The job types ticked at Step 4 (work_orders.job_types, JSON), as labels; '' when none. */
const jobTypesText = o => { try { const v = typeof o?.job_types === 'string' ? JSON.parse(o.job_types) : o?.job_types; return Array.isArray(v) ? v.map(jobTypeLabel).join(' · ') : ''; } catch { return ''; } };

/* ══════════════════════════════════════════════════════════════
   CONSTANTS
   ══════════════════════════════════════════════════════════════ */
// Valid status transitions — mirrors backend VALID_TRANSITIONS
const VALID_TRANSITIONS_FRONTEND = {
  estimate_approved: ['confirmed', 'cancelled'],
  pending:          ['confirmed', 'cancelled'],
  confirmed:        ['assigned', 'in_progress', 'cancelled'],
  assigned:         ['accepted', 'in_progress', 'cancelled', 'confirmed'],
  accepted:         ['in_progress', 'cancelled', 'assigned'],
  in_progress:      ['inspection', 'ready_for_pickup', 'cancelled'],
  inspection:       ['ready_for_pickup', 'in_progress', 'cancelled'],
  ready_for_pickup: ['completed', 'cancelled'],
  completed:        [],
  cancelled:        ['pending'],
};
// Who may move a job card to each status — mirrors the capability check on
// PATCH /work-orders/:id/status (backend lib/roles.js; managers hold all).
const STATUS_CAPS = {
  cancelled: ['job.open'], pending: ['job.open'], confirmed: ['job.open'],
  assigned: ['job.assign'], accepted: ['job.assign'],
  in_progress: ['time.book', 'job.assign'],
  inspection: ['qc.perform', 'job.assign'], ready_for_pickup: ['qc.perform', 'job.assign'],
  completed: ['delivery.handover'],
};
const canSetStatus = (user, status) => (STATUS_CAPS[status] || []).some(c => canDo(user, c));
// Completed and cancelled job cards are closed: no edit, no cancel (the server refuses with 409).
const isClosedStatus = (status) => ['completed', 'cancelled'].includes(status);

/* The status is moved by the workflow (Steps 1–7): the Team Leader assigns,
   booking time starts the work, the quality check and the gate pass finish
   it. By hand, staff only cancel a job or reopen a cancelled one. A manager
   can also override the status when the workflow is stuck — never to
   'accepted', the courier "driver accepted" step. Mirrors lib/roles.js
   isManagerRole. */
const MANAGER_ROLES = ['admin', 'super_admin', 'general_manager', 'workshop_manager'];
const isManager = u => !!u && (u.is_owner === true || Number(u.is_owner) === 1
  || MANAGER_ROLES.includes(u.role) || MANAGER_ROLES.includes(u.role_slug));
/** Where a manager may override a job's status to (Cancel and Reopen have their own buttons). */
const overrideTargets = (user, status) => (isManager(user)
  ? (VALID_TRANSITIONS_FRONTEND[status] || []).filter(s => s !== 'accepted' && s !== 'cancelled' && status !== 'cancelled' && canSetStatus(user, s))
  : []);
/** A cancelled job goes back to the start (job.open). */
const mayReopen = (user, status) => status === 'cancelled' && canSetStatus(user, 'pending');

/** The stored statuses a list filter stands for: a WO_FILTERS key
 *  ('waiting'), or one or more statuses from a link ('pending',
 *  'estimate_approved,auto_assign'). Sent to the API as a comma list. */
function filterStatuses(value) {
  const f = WO_FILTERS.find(x => x.key === value);
  if (f) return [...f.statuses];
  return String(value || '').split(',').map(s => s.trim()).filter(s => WO_STATUSES.includes(s));
}
/** A link's ?status= as the chip it is ('in_progress' → 'in_work'), or the statuses it names. */
function normaliseStatusFilter(value) {
  const list = filterStatuses(value);
  if (!list.length) return '';
  const f = WO_FILTERS.find(x => x.statuses.length === list.length && x.statuses.every(s => list.includes(s)));
  return f ? f.key : list.join(',');
}

const INPUT  = { width:'100%', padding:'10px 13px', borderRadius:9, border:'1px solid #E2E8F0', fontSize:14, boxSizing:'border-box', outline:'none' };
const LIMIT  = 10;
/* /job-cards?stage=inspection (the menu's "Inspection job cards"): the jobs
   whose main job card is still the Inspection job card (not converted). The
   API has no such filter, so the newest INSPECTION_SCAN job cards are loaded
   and filtered here. */
const INSPECTION_SCAN = 500;
// Open jobs only: a closed or cancelled job is no longer at the inspection.
const isInspectionCard = (o) => !!o.main_job_card_number && !o.main_job_card_converted_at && !['completed', 'cancelled'].includes(o.status);

/* ══════════════════════════════════════════════════════════════
   HELPERS
   ══════════════════════════════════════════════════════════════ */
const fmtDate = (d, language = 'en') => d ? new Date(d).toLocaleDateString(language === 'ar' ? 'ar-AE' : 'en-AE',{day:'2-digit',month:'short',year:'numeric'}) : '—';
const fmtTime = (d, language = 'en') => d ? new Date(d).toLocaleTimeString(language === 'ar' ? 'ar-AE' : 'en-AE',{hour:'2-digit',minute:'2-digit'}) : '';
const fmtType = t => t ? t.replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase()) : '—';

/* Parse a notes column that may hold either freeform text or the JSON payload
   the Oracle migration stamps on every work order. Internal keys hidden. */
const NOTES_HIDDEN_KEYS = new Set(['src', 'src_id', 'batch']);
const NOTES_LABEL_OVERRIDES = {
  loc:        'Location',
  job_type:   'Job Type',
  svc_type:   'Service Type',
  operator:   'Operator',
  salesman:   'Salesman',
  inv:        'Invoice #',
  party_code: 'Account Code',
  opening_km: 'Opening KM',
  kind:       'Kind',
};
function parseSrcNotes(raw) {
  if (raw === null || raw === undefined || raw === '') return { kind: 'empty' };
  if (typeof raw !== 'string') return { kind: 'text', text: String(raw) };
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return { kind: 'text', text: raw };
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { kind: 'text', text: raw };
    const entries = Object.entries(parsed)
      .filter(([k, v]) => !NOTES_HIDDEN_KEYS.has(k) && v !== null && v !== undefined && v !== '')
      .map(([k, v]) => [NOTES_LABEL_OVERRIDES[k] || k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()), typeof v === 'object' ? JSON.stringify(v) : String(v)]);
    return { kind: 'json', entries, source: parsed.src || null };
  } catch {
    return { kind: 'text', text: raw };
  }
}

/* ── WhatsApp helpers ── */
const WhatsAppIcon = ({ size = 14, color = '#25D366' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={color} style={{ flexShrink:0 }}>
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
  </svg>
);

const formatPhoneForWA = (phone) => {
  if (!phone) return '';
  let digits = phone.replace(/[^0-9]/g, '');
  // UAE: if starts with 0, replace with 971
  if (digits.startsWith('0')) digits = '971' + digits.slice(1);
  // If no country code prefix, assume UAE (971)
  if (digits.length <= 10 && !digits.startsWith('971')) digits = '971' + digits;
  return digits;
};

const openWhatsApp = (phone, message) => {
  const waPhone = formatPhoneForWA(phone);
  const url = `https://wa.me/${waPhone}?text=${encodeURIComponent(message)}`;
  window.open(url, '_blank');
};

/* The customer's status update: their name, the car, the job card, the stage
   in customer words and the /service-status link (lib/whatsapp.js). It used
   to be a courier-style card with the drop-off address and "Cash to collect". */
const WhatsAppButton = ({ phone, order, style = {}, size = 'normal', workshopName }) => {
  const { t } = useTranslation();
  if (!phone) return null;
  const msg = buildStatusMessage({ t, wo: order || {}, link: customerStatusUrl(order), workshopName });
  const isSmall = size === 'small';
  return (
    <button
      onClick={(e) => { e.stopPropagation(); openWhatsApp(phone, msg); }}
      title={t('orders.actions.share_whatsapp', 'Share via WhatsApp')}
      style={{
        padding: isSmall ? '3px 6px' : '5px 9px',
        borderRadius: 8,
        border: '1px solid #25D366',
        background: '#f0fdf4',
        color: '#25D366',
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        fontSize: isSmall ? 10 : 11,
        fontWeight: 700,
        transition: 'all 0.15s',
        ...style,
      }}
      onMouseOver={e => { e.currentTarget.style.background = '#25D366'; e.currentTarget.style.color = '#fff'; }}
      onMouseOut={e => { e.currentTarget.style.background = '#f0fdf4'; e.currentTarget.style.color = '#25D366'; }}
    >
      <WhatsAppIcon size={isSmall ? 12 : 14} color="currentColor" />
      {!isSmall && <span>WhatsApp</span>}
    </button>
  );
};

/* The row's "…" menu (Traseallo Orders: one menu per row, not a strip of
   buttons). Fixed to the viewport through a portal, so the table's scroll box
   never clips it; opens upwards near the bottom of the screen. */
function RowMenu({ items, label }) {
  const [pos, setPos] = useState(null);
  const btnRef = useRef(null);
  const menuRef = useRef(null);
  useEffect(() => {
    if (!pos) return undefined;
    const onDown = (e) => {
      if (menuRef.current?.contains(e.target) || btnRef.current?.contains(e.target)) return;
      setPos(null);
    };
    const onKey = (e) => { if (e.key === 'Escape') setPos(null); };
    const onScroll = () => setPos(null);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [pos]);
  const shown = items.filter(Boolean);
  if (!shown.length) return null;
  const toggle = (e) => {
    e.stopPropagation();
    if (pos) { setPos(null); return; }
    const r = btnRef.current.getBoundingClientRect();
    const rtl = document.documentElement.dir === 'rtl';
    const up = r.bottom > window.innerHeight - 320;
    setPos({
      ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
      ...(rtl ? { left: r.left } : { right: window.innerWidth - r.right }),
    });
  };
  return (
    <>
      <button ref={btnRef} type="button" className="pk-iconbtn" onClick={toggle}
        aria-haspopup="menu" aria-expanded={!!pos} aria-label={label} title={label}>
        <MoreHoriz width={16} height={16} />
      </button>
      {pos && createPortal(
        <div ref={menuRef} className="sh-menu" role="menu" style={{ position: 'fixed', zIndex: 1200, ...pos }}
          onClick={e => e.stopPropagation()}>
          {shown.map(item => (
            <button key={item.key} type="button" role="menuitem"
              className={`sh-menu-item${item.danger ? ' sh-menu-item--danger' : ''}`}
              onClick={() => { setPos(null); item.onClick(); }}>
              {item.icon}{item.label}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

/* ══════════════════════════════════════════════════════════════
   SUB-COMPONENTS
   ══════════════════════════════════════════════════════════════ */
function Avatar({ name, size = 44 }) {
  const initials = name?.split(' ').slice(0,2).map(w=>w[0]?.toUpperCase()).join('') || '?';
  const hue = (name?.charCodeAt(0)||0) % 360;
  return (
    <div style={{ width:size, height:size, borderRadius:'50%',
      background:`hsl(${hue},55%,46%)`, color:'#fff', fontWeight:700,
      fontSize:size*0.36, flexShrink:0,
      display:'flex', alignItems:'center', justifyContent:'center' }}>
      {initials}
    </div>
  );
}

/* A number card (Traseallo "Dispatch/KpiFilter"): label with a
   coloured dot, the number, one line under it. With onClick it filters the list. */
function KPICard({ label, value, sub, color, on = false, onClick }) {
  const Tag = onClick ? 'button' : 'div';
  const shown = value !== '' && value != null && Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-AE') : value;
  return (
    <Tag type={onClick ? 'button' : undefined} className={`pk-num${on ? ' is-on' : ''}`} onClick={onClick} aria-pressed={onClick ? on : undefined}>
      <span className="pk-num-label"><span className="pk-dot" style={{ background: color }} />{label}</span>
      <span className="pk-num-value">{shown}</span>
      {sub && <span className="pk-num-sub">{sub}</span>}
    </Tag>
  );
}

/* The work order's status in the workshop's words (lib/statusLabels.js).
   Pass the work order, not just its status: a job the customer has approved
   reads "Approved — to assign" while it is still pending or confirmed. */
/* Two modules, one job (client meeting, 3 Nov 2026, point 6): on the Work
 * Orders side a job whose main job card is open reads "Completed" — the work
 * goes on in Job Cards. The work order row itself is unchanged. */
const woSideCompleted = o => !!o?.main_job_card_number && o.status !== 'cancelled';

/* Client feedback (27 Nov 2026), point 16: the estimate, the job card and
 * the vehicle, each with where it stands, on every row. */
const MINI = {
  slate: { background: 'var(--slate-100)', color: 'var(--slate-600)' },
  blue: { background: 'var(--blue-100)', color: 'var(--blue-700)' },
  amber: { background: 'var(--amber-100)', color: 'var(--amber-700)' },
  green: { background: 'var(--green-100)', color: 'var(--green-700)' },
  rose: { background: 'var(--rose-100)', color: 'var(--rose-700)' },
};
export function progressOf(t, o) {
  const est = {
    draft: [t('progress.est_draft', 'Being priced'), 'amber'], sent_to_customer: [t('progress.est_sent', 'With customer'), 'blue'],
    partially_approved: [t('progress.est_partial', 'Partly approved'), 'green'], approved: [t('progress.est_approved', 'Approved'), 'green'],
    converted: [t('progress.est_approved', 'Approved'), 'green'], rejected: [t('progress.est_rejected', 'Rejected'), 'rose'],
    expired: [t('progress.est_expired', 'Expired'), 'slate'],
  }[o.estimate_status] || [t('progress.est_none', 'None'), 'slate'];
  const jc = !o.main_job_card_number ? [t('progress.jc_none', 'Not open'), 'slate']
    : o.main_job_card_stopped_at ? [t('progress.jc_stopped', 'Stopped at inspection'), 'rose']
    : !o.main_job_card_converted_at ? [t('progress.jc_inspection', 'Inspection'), 'blue']
    : ({ qc_pending: [t('progress.jc_qc', 'Quality check'), 'amber'], qc_failed: [t('progress.jc_rework', 'Rework'), 'rose'],
         qc_passed: [t('progress.jc_passed', 'QC passed'), 'green'], ready_for_billing: [t('progress.jc_passed', 'QC passed'), 'green'],
         billed: [t('progress.jc_closed', 'Closed'), 'green'], in_progress: [t('progress.jc_work', 'In work'), 'blue'] }[o.main_job_card_status]
       || [t('progress.jc_main', 'Main job card'), 'blue']);
  const veh = o.gate_pass_status === 'released' ? [t('progress.veh_released', 'Released'), 'green']
    : o.gate_pass_status === 'pending' ? [t('progress.veh_gate', 'At the gate'), 'amber']
    : o.vehicle_received_at || o.main_job_card_number ? [t('progress.veh_in', 'In workshop'), 'blue']
    : o.status === 'cancelled' ? [t('progress.veh_none', '—'), 'slate']
    : [t('progress.veh_not_received', 'Not received'), 'amber'];
  return [
    [t('progress.estimate_short', 'Est.'), ...est],
    [t('progress.job_card_short', 'Card'), ...jc],
    [t('progress.vehicle_short', 'Car'), ...veh],
  ];
}
function ProgressChips({ o }) {
  const { t } = useTranslation();
  return (
    <div className="pk-stack">
      {progressOf(t, o).map(([what, label, tone]) => (
        <span key={what} className="pk-mini" style={MINI[tone]}><b>{what}</b>{label}</span>
      ))}
    </div>
  );
}

function StatusPill({ wo, woSide = false }) {
  const { t } = useTranslation();
  const done = woSide && woSideCompleted(wo);
  const tone = woTone(done ? 'completed' : wo);
  const Icon = tone.icon;
  return (
    <span className="pk-chip" style={{ background:tone.bg, color:tone.color }}>
      <Icon width={12} height={12} />{done ? t('orders.wo_completed', 'Completed') : woLabel(t, wo)}
    </span>
  );
}

/* ── WorkOrder Number Tooltip ── */
function OrderNumCell({ orderNumber }) {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const [show, setShow] = useState(false);
  // The whole number: it is what staff read out and search by. It used to be
  // cut to its first five characters ("WO-20…"), identical on every row.
  const displayNum = orderNumber || '—';
  const [justCopied, setJustCopied] = useState(false);

  const handleCopy = (e) => {
    e.stopPropagation();
    navigator.clipboard.writeText(orderNumber).then(() => {
      setJustCopied(true);
      setTimeout(() => setJustCopied(false), 1500);
    });
  };

  // The raw status token used to be shown here too; it meant nothing to staff.
  // The row's "Copy customer link" button gives the customer's page instead.
  return (
    <div style={{ position: 'relative', display: 'inline-block' }}
      onMouseEnter={() => setShow(true)}
      onMouseLeave={() => setShow(false)}>
      <div style={{ fontWeight: 700, color: '#1E293B', fontSize: 13, cursor: 'default', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
        {displayNum}
      </div>
      {show && (
        <div style={{
          position: 'absolute', [isRTL?'right':'left']: 0, top: '110%', zIndex: 9999,
          background: '#1E293B', color: '#fff', borderRadius: 10,
          padding: '10px 14px', minWidth: 230, boxShadow: '0 8px 24px rgba(0,0,0,.22)',
          pointerEvents: 'all',
        }}
          onMouseEnter={() => setShow(true)}
          onMouseLeave={() => setShow(false)}>
          {/* Arrow */}
          <div style={{ position: 'absolute', top: -7, [isRTL?'right':'left']: 14, width: 14, height: 14, background: '#1E293B', transform: 'rotate(45deg)', borderRadius: 2 }} />
          <div style={{ fontSize: 11, color: '#94A3B8', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 5 }}>{t('orders.tooltip.work_order_number')}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{
              fontFamily: 'monospace', fontSize: 14, fontWeight: 700, letterSpacing: '.03em',
              color: '#CF3F26', userSelect: 'all', cursor: 'text',
            }}>{orderNumber}</span>
            <button
              onClick={handleCopy}
              title={t('orders.copy_number', 'Copy the number')}
              style={{
                background: justCopied ? '#22c55e' : 'rgba(255,255,255,0.15)',
                border: 'none', borderRadius: 6, cursor: 'pointer',
                padding: '3px 8px', color: '#fff', fontSize: 11, fontWeight: 600,
                transition: 'background .2s', flexShrink: 0,
              }}>
              {justCopied ? t('orders.tooltip.copied') : <Copy width={12} height={12} />}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* Cancel / Reopen for everyone allowed to, plus a manager's "Override
   status". Used in the job card drawer; the job card page has the same rules. */
function StatusMenu({ wo, user, onChange, dark = false }) {
  const { t } = useTranslation();
  const status = wo?.status;
  const targets = overrideTargets(user, status);
  const reopen = mayReopen(user, status);
  if (!targets.length && !reopen) return null;
  const btn = {
    display:'inline-flex', alignItems:'center', gap:5, minHeight:32, padding:'5px 12px', borderRadius:8,
    fontSize:12, fontWeight:700, cursor:'pointer',
    border: dark ? '1px solid rgba(255,255,255,0.2)' : '1px solid #E2E8F0',
    background: dark ? 'rgba(255,255,255,0.08)' : '#fff', color: dark ? '#E2E8F0' : '#334155',
  };
  return (
    <span style={{ display:'inline-flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
      {reopen && (
        <button type="button" style={btn} onClick={() => onChange('pending')}>
          <Undo width={13} height={13} /> {t('orders.reopen', 'Reopen')}
        </button>
      )}
      {targets.length > 0 && (
        <select value="" aria-label={t('orders.override_status', 'Override status')}
          onChange={e => { if (e.target.value) onChange(e.target.value); }}
          style={{ ...btn, appearance:'auto', paddingInlineEnd:8 }}>
          <option value="" disabled>{t('orders.override_status', 'Override status')}…</option>
          {targets.map(s => <option key={s} value={s} style={{ color:'#1E293B' }}>{woLabel(t, s)}</option>)}
        </select>
      )}
    </span>
  );
}

/* ══════════════════════════════════════════════════════════════
   MAIN COMPONENT
   ══════════════════════════════════════════════════════════════ */
/*
 * mode — 'work-orders' (Steps 1–3: open until the physical inspection opens
 * the job card, then completed) or 'job-cards' (the Job Cards module: the
 * jobs whose job card is open, by workshop status). Same list, same rows.
 */
export default function WorkOrders({ mode = 'work-orders' }) {
  const { t, i18n } = useTranslation();
  const jobCardMode = mode === 'job-cards';
  const base = jobCardMode ? '/job-cards' : '/work-orders';
  const isRTL = i18n.language === 'ar';
  const { user, workshop } = useContext(AuthContext);
  const cur = workshop?.currency || 'AED';
  const fmtAED = (v) => fmtCurrency(v, cur);
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const inspectionOnly = jobCardMode && searchParams.get('stage') === 'inspection';
  const clearInspection = () => {
    const next = new URLSearchParams(searchParams); next.delete('stage');
    setSearchParams(next, { replace: true });
  };

  /* ── Responsive breakpoint: listen for resize ── */
  const [windowW, setWindowW] = useState(window.innerWidth);
  useEffect(() => {
    const onResize = () => setWindowW(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const _mob = windowW <= 768;

  /* state */
  const [orders,     setWorkOrders]     = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [stats,      setStats]      = useState({});
  const [page,       setPage]       = useState(1);
  const [total,      setTotal]      = useState(0);
  // Back to page 1 when the menu switches the Inspection job cards view on or off
  const [inspectionWas, setInspectionWas] = useState(inspectionOnly);
  if (inspectionWas !== inspectionOnly) { setInspectionWas(inspectionOnly); setPage(1); }
  /* Seeded from ?status=&date_from=&date_to= so a deep link (the Dashboard's
     status-breakdown chart drills through with one) opens already filtered.
     This has to be the INITIAL state rather than an effect: the list schedules
     a debounced fetch on mount, and a filter applied afterwards would be
     overwritten when that stale request lands. `status` is a WO_FILTERS key
     ('waiting', 'in_work', …) or, from a link, a comma list of statuses. */
  const [filters,    setFilters]    = useState(() => ({
    status:          normaliseStatusFilter(searchParams.get('status')),
    stage:           '',   // Work Orders: 'open' | 'completed' (backend WO_STAGE_SQL)
    search:          '',
    date_from:       searchParams.get('date_from') || '',
    date_to:         searchParams.get('date_to')   || '',
    work_order_type: '',
    customer_id:     '',
  }));
  const [sortBy,     setSortBy]     = useState('');     // '' | 'date' | 'status' | 'work_order_number' | 'total_amount' | 'completed_at'
  const [sortDir,    setSortDir]    = useState('desc'); // 'asc' | 'desc'
  const [drawer,     setDrawer]     = useState(null);
  const [drawerFull, setDrawerFull] = useState(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [customers,    setCustomers]    = useState([]);
  const [mechanics,    setMechanics]    = useState([]);
  const { toasts, showToast } = useToast();
  const [copied,     setCopied]     = useState('');
  const [cancelConfirm, setCancelConfirm] = useState(null);
  const [mechanicPicker, setMechanicPicker] = useState(null); // { workOrderId } when open
  const [mechanicSearch, setMechanicSearch] = useState('');
  const [assigningMechanic, setAssigningMechanic] = useState(null); // mechanic.id being assigned
  const [labelSelected, setLabelSelected] = useState(new Set()); // job sheets to print together
  const debounceRef = useRef(null);
  const didAutoOpen = useRef(false);

  /* Plan usage for order limit warnings */
  const { usage, isAtOrderLimit } = usePlanUsage();
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);
  const [showNewWO, setShowNewWO] = useState(false);
  const [showNewEstimate, setShowNewEstimate] = useState(false);
  const [newWOPresetCustomerId, setNewWOPresetCustomerId] = useState(null);
  const [newWOPresetVehicleId, setNewWOPresetVehicleId] = useState(null);
  // A fresh wizard on every open: nothing typed or chosen for the previous
  // job card (customer approval, technician…) can carry over to the next.
  const [wizardSeq, setWizardSeq] = useState(0);
  const [editWorkOrder, setEditWorkOrder] = useState(null);
  // Prompt shown right after a job card is created, offering to jump straight
  // into the physical inspection (Step 3) — for an external customer the job
  // card opens once they have acknowledged it.
  const [inspectionPrompt, setInspectionPrompt] = useState(null);

  /* A technician works from My Jobs (/mechanic); the workshop's whole book is
     not theirs to browse, and the staff calls below would only be refused. */
  const isTechnician = isTechnicianUser(user);
  useEffect(() => {
    if (isTechnician) navigate('/mechanic', { replace: true });
  }, [isTechnician]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ?new=1 opens the job card wizard straight away — the dashboard's
     "New Work Order" button used to land on the plain list. */
  useEffect(() => {
    if (searchParams.get('new') !== '1') return;
    openNew();
    const next = new URLSearchParams(searchParams); next.delete('new');
    setSearchParams(next, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* ?customer_id=[&vehicle_id=] (the Customers and Vehicles drawers' "New
     job card") opens the wizard with that customer — any customer, internal
     or external. The wizard loads the customer by id itself, so this must not
     depend on the dropdown list above (it only holds the first 500 names). */
  useEffect(() => {
    if (didAutoOpen.current) return;
    const cid = searchParams.get('customer_id');
    if (!cid || !/^\d+$/.test(cid)) return;
    didAutoOpen.current = true;
    const vid = searchParams.get('vehicle_id');
    openNew({ id: Number(cid) }, vid && /^\d+$/.test(vid) ? Number(vid) : null);
    const next = new URLSearchParams(searchParams); next.delete('customer_id'); next.delete('vehicle_id');
    setSearchParams(next, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* ?edit=<id> opens the Edit wizard for that job card (the job card
     screen's workflow panel links here to complete missing intake data). */
  useEffect(() => {
    const eid = searchParams.get('edit');
    if (!eid || !/^\d+$/.test(eid)) return;
    const next = new URLSearchParams(searchParams); next.delete('edit');
    setSearchParams(next, { replace: true });
    (async () => {
      try {
        const res = await api.get(`/work-orders/${eid}`);
        if (res.success && res.data) openEdit(res.data);
        else showToast(res.message || t('orders.toast.not_found', 'Job card not found.'), 'error');
      } catch { showToast(t('orders.toast.status_network_error'), 'error'); }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* data fetching */
  useEffect(() => { fetchWorkOrders(); }, [page, filters.status, filters.stage, filters.date_from, filters.date_to, filters.work_order_type, filters.customer_id, sortBy, sortDir, inspectionOnly]);
  useEffect(() => { fetchDropdowns(); fetchStats(); }, []);
  useEffect(() => {
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => fetchWorkOrders(), 350);
    return () => clearTimeout(debounceRef.current);
  }, [filters.search]);

  /** The list's query: the filters, as GET /work-orders reads them. */
  const listParams = (extra) => {
    const p = new URLSearchParams(extra);
    const statuses = filterStatuses(filters.status);
    if (statuses.length)    p.append('status', statuses.join(','));
    if (jobCardMode)        p.append('job_card', '1');
    else if (filters.stage) p.append('stage', filters.stage);
    if (filters.search)     p.append('search', filters.search);
    if (filters.date_from)  p.append('date_from', filters.date_from);
    if (filters.date_to)    p.append('date_to', filters.date_to);
    if (filters.work_order_type) p.append('work_order_type', filters.work_order_type);
    if (filters.customer_id)  p.append('customer_id', filters.customer_id);
    return p;
  };

  const fetchWorkOrders = async () => {
    if (isTechnician) return;
    setLoading(true);
    try {
      const p = listParams(inspectionOnly ? { page: 1, limit: INSPECTION_SCAN } : { page, limit: LIMIT });
      if (sortBy)             p.append('sort_by', sortBy);
      if (sortBy)             p.append('sort_dir', sortDir);
      const res = await api.get(`/work-orders?${p}`);
      if (res.success && inspectionOnly) {
        const rows = (res.data || []).filter(isInspectionCard);
        setWorkOrders(rows.slice((page - 1) * LIMIT, page * LIMIT));
        setTotal(rows.length);
      } else if (res.success) {
        setWorkOrders(res.data || []);
        setTotal(res.pagination?.total || 0);
      }
    } catch (e) { console.error(e); }
    finally { setLoading(false); }
  };

  const fetchStats = async () => {
    if (isTechnician) return;
    try {
      const res = await api.get(`/work-orders/stats${jobCardMode ? '?job_card=1' : ''}`);
      if (res.success) setStats(res.data || {});
    } catch {}
  };

  const fetchDropdowns = async () => {
    if (isTechnician) return;
    try {
      const [cRes, dRes] = await Promise.all([
        api.get('/customers?limit=500'), api.get('/mechanics?limit=500'),
      ]);
      if (cRes.success)   setCustomers(cRes.data || []);
      if (dRes.success)   setMechanics(dRes.data || []);
    } catch (e) { console.error(e); }
  };

  const fetchWorkOrderDetail = async (workOrderId) => {
    setDrawerLoading(true);
    try {
      const res = await api.get(`/work-orders/${workOrderId}`);
      if (res.success) setDrawerFull(res.data);
    } catch {}
    finally { setDrawerLoading(false); }
  };

  // Opening and editing job cards is the Service Advisor's / Supervisor's /
  // a manager's job (job.open). Every way in goes through these two, so a
  // ?new=1 or ?customer_id= link does nothing for other roles instead of
  // opening a five-page wizard that can only fail at the last click.
  const mayOpenJob = canDo(user, 'job.open');
  const openNew = (presetCustomer, presetVehicleId = null) => {
    if (!mayOpenJob) {
      showToast(t('orders.toast.job_open_only', 'Only a Service Advisor, Supervisor or manager can open a job card.'), 'error');
      return;
    }
    if (isAtOrderLimit) {
      setShowUpgradeModal(true);
      return;
    }
    // Car-workshop job-card flow (customer → vehicle → services → parts → assign).
    setNewWOPresetCustomerId(presetCustomer?.id || null);
    setNewWOPresetVehicleId(presetCustomer?.id ? presetVehicleId : null);
    setWizardSeq(n => n + 1);
    setShowNewWO(true);
  };

  const openEdit = (order) => {
    if (!mayOpenJob) {
      showToast(t('orders.toast.job_edit_only', 'Only a Service Advisor, Supervisor or manager can edit a job card.'), 'error');
      return;
    }
    if (isClosedStatus(order?.status)) {
      showToast(t('orders.toast.closed_no_edit', 'This job card is closed and can no longer be edited.'), 'error');
      return;
    }
    // Use the new car-workshop job-card modal for editing
    setEditWorkOrder(order);
    setWizardSeq(n => n + 1);
    setShowNewWO(true);
  };

  const handleStatusChange = async (workOrderId, newStatus, note = '') => {
    // If changing to "assigned", show mechanic picker instead of direct status change
    if (newStatus === 'assigned') {
      const order = drawerFull || drawer;
      if (!order?.mechanic_id) {
        setMechanicPicker({ workOrderId });
        setMechanicSearch('');
        return;
      }
    }
    try {
      const res = await api.patch(`/work-orders/${workOrderId}/status`, { status: newStatus, note });
      if (res.success) {
        fetchWorkOrders(); fetchStats();
        showToast(t('orders.toast.status_updated', { status: woLabel(t, newStatus) }));
        if (drawerFull && drawerFull.id === workOrderId) {
          setDrawerFull(prev => ({ ...prev, status: newStatus }));
        }
      } else {
        showToast(res.message || t('orders.toast.status_failed'), 'error');
      }
    } catch { showToast(t('orders.toast.status_network_error'), 'error'); }
  };

  const handleAssignMechanic = async (mechanicId) => {
    if (!mechanicPicker) return;
    const mechanic = mechanics.find(d => d.id === mechanicId);
    if (mechanic && mechanic.status === 'busy' && !window.confirm(t('orderDetail.busy_mechanic_warning', 'This mechanic is currently busy. Are you sure you want to assign them?'))) return;
    setAssigningMechanic(mechanicId);
    try {
      const res = await api.patch(`/work-orders/${mechanicPicker.workOrderId}/assign-mechanic`, { mechanic_id: mechanicId });
      if (res.success) {
        fetchWorkOrders(); fetchStats();
        const mechanic = mechanics.find(d => d.id === mechanicId);
        showToast(t('orders.toast.mechanic_assigned', { name: mechanic?.full_name || '' }));
        if (drawerFull && drawerFull.id === mechanicPicker.workOrderId) {
          setDrawerFull(prev => ({ ...prev, status: 'assigned', mechanic_id: mechanicId, mechanic_name: mechanic?.full_name }));
        }
        setMechanicPicker(null);
      } else {
        showToast(res.message || t('orders.toast.assign_failed'), 'error');
      }
    } catch { showToast(t('orders.toast.status_network_error'), 'error'); }
    finally { setAssigningMechanic(null); }
  };

  const handleCancel = async () => {
    if (!cancelConfirm) return;
    const { id } = cancelConfirm;
    setCancelConfirm(null);
    await handleStatusChange(id, 'cancelled', 'Cancelled by admin');
  };

  /* The customer's status page (/service-status/:token). Older imported jobs
     have no token: their copy / open / WhatsApp-link buttons are hidden. */
  const copyCustomerLink = (wo) => {
    const link = customerStatusUrl(wo);
    if (!link) return;
    navigator.clipboard.writeText(link).then(() => {
      setCopied(link); setTimeout(() => setCopied(''), 1500);
      showToast(t('orders.toast.link_copied', 'Customer link copied'));
    });
  };
  const openCustomerPage = (wo) => {
    const link = customerStatusUrl(wo);
    if (link) window.open(link, '_blank', 'noopener');
  };

  // A click on a row opens the job's page (owner, 30 Nov 2026: "once I click on the row it should
  // open the details page, no need for the drawer"). Ctrl / Cmd-click opens it in a new tab;
  // the drawer stays under ⋯ → Quick view.
  const openDetail = (order, e) => {
    const to = `${base}/${order.id}`;
    if (e?.metaKey || e?.ctrlKey) { window.open(to, '_blank', 'noopener'); return; }
    navigate(to);
  };
  const openDrawer = (order) => {
    setDrawer(order);
    setDrawerFull(null);
    fetchWorkOrderDetail(order.id);
  };

  /* CSV export — fetches ALL orders with current filters. One row per job
     card in workshop terms; the courier columns (recipient, emirate, cash on
     delivery, delivery fee) are gone. Status in English staff words, like the
     headers. Labour = the labour / service fee; Parts = the parts & services
     lines (cash_amount on itemised jobs). */
  const [exporting, setExporting] = useState(false);
  const exportCSV = async () => {
    setExporting(true);
    try {
      const res = await api.get(`/work-orders?${listParams({ page: 1, limit: 10000 })}`);
      const allWorkOrders = res.success ? (res.data || []) : [];
      if (!allWorkOrders.length) { setExporting(false); return; }
      const classOf = o => [
        o.intake_customer_class ? fmtType(o.intake_customer_class) : '',
        o.intake_customer_subcategory ? (o.intake_customer_subcategory === 'walkin' ? 'Walk-in' : fmtType(o.intake_customer_subcategory)) : '',
      ].filter(Boolean).join(' · ');
      const money = v => Number(v || 0).toFixed(2);
      const headers = ['WO No.','JC No.','Status','Customer','Classification','Plate','Vehicle','Technician','Labour','Parts','VAT','Total','Opened','Closed'];
      const rows = allWorkOrders.map(o => [
        o.work_order_number, o.main_job_card_number || '', woLabel(null, o), o.customer_name || 'Walk-in', classOf(o),
        o.vehicle_plate_number || '', [o.vehicle_make, o.vehicle_model].filter(Boolean).join(' '), o.mechanic_name || '',
        money(o.service_fee), money(o.cash_amount), money(o.vat_amount), money(o.total_amount),
        fmtDate(o.created_at), o.completed_at ? fmtDate(o.completed_at) : '',
      ]);
      // SR-15 — quoting was correct but a leading = + @ was still a formula.
      const csv = toCsv(headers, rows);
      const blob = new Blob([csv], { type:'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `orders-${new Date().toISOString().slice(0,10)}.csv`; a.click();
      URL.revokeObjectURL(url);
    } catch (e) { console.error(e); }
    setExporting(false);
  };

  const clearFilters = () => setFilters({ status:'', search:'', date_from:'', date_to:'', work_order_type:'', customer_id:'' });
  const hasFilters = filters.status || filters.stage || filters.search || filters.date_from || filters.date_to || filters.work_order_type || filters.customer_id;
  const totalPages = Math.ceil(total / LIMIT);

  /* ── Job sheets: the printed A6 job card with its QR (GET /:id/label, POST /labels) ── */
  const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';
  const getAuthToken = () => localStorage.getItem('auth_token');

  const printSingleLabel = (workOrderId) => {
    const token = getAuthToken();
    const url = `${API_BASE_URL}/work-orders/${workOrderId}/label`;
    fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => {
        if (r.status === 401) { localStorage.removeItem('auth_token'); window.location.href = '/login'; throw new Error('Session expired'); }
        if (!r.ok) throw new Error('Label generation failed');
        return r.blob();
      })
      .then(blob => {
        const pdfUrl = URL.createObjectURL(blob);
        window.open(pdfUrl, '_blank');
        setTimeout(() => URL.revokeObjectURL(pdfUrl), 60000);
      })
      .catch(e => { console.error(e); showToast(t('orders.toast.job_sheet_failed', 'Could not print the job sheet.'), 'error'); });
  };

  const printBatchLabels = () => {
    if (labelSelected.size === 0) return;
    const token = getAuthToken();
    const url = `${API_BASE_URL}/work-orders/labels`;
    fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ work_order_ids: [...labelSelected] }),
    })
      .then(r => {
        if (r.status === 401) { localStorage.removeItem('auth_token'); window.location.href = '/login'; throw new Error('Session expired'); }
        if (!r.ok) throw new Error('Batch label generation failed');
        return r.blob();
      })
      .then(blob => {
        const pdfUrl = URL.createObjectURL(blob);
        window.open(pdfUrl, '_blank');
        setTimeout(() => URL.revokeObjectURL(pdfUrl), 60000);
        setLabelSelected(new Set());
      })
      .catch(e => { console.error(e); showToast(t('orders.toast.job_sheet_failed', 'Could not print the job sheet.'), 'error'); });
  };

  const toggleLabelSelect = (id, e) => {
    e?.stopPropagation();
    setLabelSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const toggleAllLabelSelect = () => {
    if (labelSelected.size === orders.length) setLabelSelected(new Set());
    else setLabelSelected(new Set(orders.map(o => o.id)));
  };

  /* ═══════════════════════════════════════════════════════════
     RENDER
     ═══════════════════════════════════════════════════════════ */
  return (
    <div className="pk-page">

      {/* Header */}
      <div className="pk-head">
        <div>
          <h2 className="pk-title">{jobCardMode ? t('jobCards.title', 'Job Cards') : t('orders.title')}</h2>
          <p className="pk-sub">
            {jobCardMode
              ? t('jobCards.subtitle', '{{count}} job cards — the jobs past the physical inspection: technical inspection, estimate, work, quality check and handover.', { count: total })
              : total > 0 ? t('orders.subtitle_count', { count: total }) : t('orders.subtitle_empty')}
          </p>
        </div>
        <div className="pk-actions">
          {/* Where every car is, by process step. Only for roles that hold the
              board's module (the Storekeeper does not). */}
          {hasModule(user, MODULES.vehicleBoard) && (
            <button className="pk-btn" onClick={() => navigate('/vehicle-board')} title={t('orders.vehicle_board', 'Vehicle board')}>
              <ViewGrid width={15} height={15} /> {t('orders.vehicle_board', 'Vehicle board')}
            </button>
          )}
          {hasModule(user, 'job-assignment') && (
            <button className="pk-btn" onClick={() => navigate('/job-assignment')} title={t('orders.actions.job-assignment')}>
              <Group width={15} height={15} /> {t('orders.actions.job-assignment')}
            </button>
          )}
          <button className="pk-btn" onClick={exportCSV} disabled={exporting} title={t('orders.actions.export')}>
            <Download width={15} height={15} /> {exporting ? t('orders.actions.exporting') : t('orders.actions.export')}
          </button>
          {labelSelected.size > 0 && (
            <button className="pk-btn" onClick={printBatchLabels} title={t('orders.print_job_sheets', 'Print job sheets ({{count}})', { count: labelSelected.size })}>
              <Printer width={15} height={15} /> {t('orders.print_job_sheets', 'Print job sheets ({{count}})', { count: labelSelected.size })}
            </button>
          )}
          {/* Estimate-first path: build labour/parts lines, the customer
              approves or rejects each from their phone, and the job card is
              created automatically the moment every line is decided. Sits
              alongside New Job Card rather than replacing it — a walk-in
              whose car is already on the ramp cannot wait on an email
              round-trip, so immediate creation stays available too. */}
          {jobCardMode && canDo(user, 'estimate.raise') && <button className="pk-btn pk-btn--primary" onClick={() => setShowNewEstimate(true)}>
            <SendMail width={16} height={16} /> {t('dashboard.new_estimate', 'New Estimate')}
          </button>}
          {!jobCardMode && canDo(user, 'job.open') && <button className="pk-btn pk-btn--primary" onClick={() => openNew()} style={isAtOrderLimit ? { opacity: 0.6 } : undefined}
            title={isAtOrderLimit ? `WorkOrder limit reached (${usage?.orders_this_month || '?'}/${usage?.orders_limit || '?'})` : ''}>
            <Plus width={16} height={16} /> {t('orders.new_order')}
          </button>}
        </div>
      </div>

      {/* WorkOrder limit warning banner */}
      {isAtOrderLimit && (
        <div style={{ background:'#fef2f2', border:'1px solid #fecaca', borderRadius:10, padding:'12px 18px',
          marginBottom:16, display:'flex', alignItems:'center', gap:10, justifyContent:'space-between' }}>
          <div style={{ display:'flex', alignItems:'center', gap:8 }}>
            <WarningTriangle width={18} height={18} style={{ color:'#dc2626' }} />
            <span style={{ color:'#991b1b', fontWeight:600, fontSize:14 }}>
              WorkOrder limit reached ({usage?.orders_this_month || 0}/{usage?.orders_limit || 0}).
              Upgrade your plan to create more orders.
            </span>
          </div>
          <button onClick={() => setShowUpgradeModal(true)}
            style={{ padding:'8px 18px', borderRadius:8, border:'none', background:'#dc2626', color:'#fff',
              cursor:'pointer', fontWeight:700, fontSize:13, whiteSpace:'nowrap' }}>
            Upgrade
          </button>
        </div>
      )}

      {/* KPI Cards — Waiting covers Steps 1–6 up to the Team Leader's
          assignment (checked in, inspected, approved); "approved, to assign"
          is the part the Team Leader can act on now. */}
      {!jobCardMode && (
        // The Work Orders side: open until the job card opens, then completed.
        <div className="pk-numbers">
          <KPICard icon={ClipboardCheck} label={t('orders.stats.total_orders')} value={stats.total || 0} sub={t('orders.stats.today_count', { count: stats.today||0 })} color="#152748" />
          <KPICard icon={Clock} label={t('orders.stage_open', 'Open')} value={Number(stats.wo_open || 0)} sub={t('orders.stage_open_sub', 'Before the job card opens')} color="#4338ca" />
          <KPICard icon={CheckCircle} label={t('orders.wo_completed', 'Completed')} value={Number(stats.wo_completed || 0)} sub={t('orders.stage_completed_sub', 'Job card open, or closed')} color="#15803d" />
          <KPICard icon={Xmark} label={woLabel(t, 'cancelled')} value={Number(stats.cancelled || 0)} sub="" color="#64748B" />
        </div>
      )}
      {jobCardMode && (() => {
        const n = k => Number(stats[k] || 0);
        const count = key => (WO_FILTERS.find(f => f.key === key)?.statuses || []).reduce((sum, s) => sum + n(s), 0);
        return (
          <div className="pk-numbers">
            <KPICard icon={ClipboardCheck} label={t('jobCards.total', 'Total job cards')} value={stats.total || 0} sub={t('orders.stats.today_count', { count: stats.today||0 })} color="#152748" />
            <KPICard icon={Clock} label={woFilterLabel(t, 'waiting')} value={count('waiting')}
              sub={t('orders.stats.approved_waiting', '{{n}} approved, to assign', { n: stats.to_assign ?? (n('approved_waiting') + n('estimate_approved') + n('auto_assign')) })} color="#4338ca" />
            <KPICard icon={Wrench} label={woLabel(t, 'in_progress', 'short')} value={count('in_work')}
              sub={t('orders.stats.ready_collection', '{{n}} ready for collection', { n: count('ready') })} color="#0e7490" />
            <KPICard icon={CheckCircle} label={woFilterLabel(t, 'closed')} value={count('closed')} sub={fmtAED(stats.total_revenue)} color="#15803d" />
          </div>
        );
      })()}

      {/* Scope tabs with counts (Traseallo Orders: Current, Scheduled, Completed…) */}
      <div className="pk-scope">
        <div className="pk-scope-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={!filters.status && !filters.stage && !inspectionOnly}
            className={`pk-scope-tab${!filters.status && !filters.stage && !inspectionOnly ? ' is-on' : ''}`}
            onClick={() => { setPage(1); setFilters(f=>({...f, status:'', stage:''})); if (inspectionOnly) clearInspection(); }}>
            {t('common.all', 'All')} <span className="pk-count">{Number(stats.total || 0)}</span>
          </button>
          {/* The menu's Inspection job cards view: tap to show every job card */}
          {inspectionOnly && (
            <button type="button" role="tab" aria-selected className="pk-scope-tab is-on" onClick={clearInspection}>
              {t('shell.nav.inspection_job_cards', 'Inspection job cards')} <span className="pk-count">{total}</span> <Xmark width={12} height={12} />
            </button>
          )}
          {/* A link from the Dashboard can name statuses no tab stands for
              (e.g. only "Checked in"): show it as its own tab, tap to clear. */}
          {filters.status && !WO_FILTERS.some(f => f.key === filters.status) && (() => {
            const list = filterStatuses(filters.status);
            return (
              <button type="button" role="tab" aria-selected className="pk-scope-tab is-on"
                onClick={() => { setPage(1); setFilters(f=>({...f, status:''})); }}>
                {[...new Set(list.map(s => woLabel(t, s)))].join(' / ')} <Xmark width={12} height={12} />
              </button>
            );
          })()}
          {!jobCardMode && [['open', t('orders.stage_open', 'Open'), stats.wo_open],
            ['completed', t('orders.wo_completed', 'Completed'), stats.wo_completed],
            ['cancelled', woLabel(t, 'cancelled'), stats.cancelled]].map(([key, label, n]) => {
            const on = filters.stage === key;
            return (
              <button key={key} type="button" role="tab" aria-selected={on} className={`pk-scope-tab${on ? ' is-on' : ''}`}
                onClick={() => { setPage(1); setFilters(x=>({...x, status:'', stage: x.stage===key ? '' : key})); }}>
                {label} <span className="pk-count">{Number(n || 0)}</span>
              </button>
            );
          })}
          {jobCardMode && WO_FILTERS.map(f => {
            const on = filters.status === f.key;
            const count = f.statuses.reduce((sum, s) => sum + Number(stats[s] || 0), 0);
            return (
              <button key={f.key} type="button" role="tab" aria-selected={on} className={`pk-scope-tab${on ? ' is-on' : ''}`}
                onClick={() => { setPage(1); setFilters(x=>({...x, status: x.status===f.key ? '' : f.key})); }}>
                {woFilterLabel(t, f.key)} <span className="pk-count">{count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Filter bar */}
      <div className="pk-filters">
        <div className="pk-search">
          <Search width={16} height={16} />
          <input type="text" className="pk-input" placeholder={t('orders.filters.search_placeholder')}
            value={filters.search} onChange={e => setFilters(f=>({...f, search:e.target.value}))} />
        </div>
        <select className="pk-input pk-input--auto" value={filters.customer_id} onChange={e=>setFilters(f=>({...f, customer_id:e.target.value}))}
          style={{ minWidth:180 }}>
          <option value="">{t('orders.filters.all_customers')}</option>
          {customers.map(c => <option key={c.id} value={c.id}>{c.full_name}{c.company_name ? ` (${c.company_name})` : ''}</option>)}
        </select>
        <input type="date" className="pk-input pk-input--auto" value={filters.date_from} onChange={e=>setFilters(f=>({...f, date_from:e.target.value}))} />
        <span className="pk-filter-sep">{t('orders.filters.to')}</span>
        <input type="date" className="pk-input pk-input--auto" value={filters.date_to} onChange={e=>setFilters(f=>({...f, date_to:e.target.value}))} />
        {hasFilters && (
          <button className="pk-btn" onClick={clearFilters}>
            <Xmark width={14} height={14} /> {t('common.clear')}
          </button>
        )}
      </div>

      {/* ══════════════════════════════════════════════════════
         ORDERS TABLE
         ══════════════════════════════════════════════════════ */}
      <div className="pk-card">
        {loading ? (
          <TableSkeleton rows={8} cols={7} />
        ) : orders.length === 0 ? (
          <div className="pk-empty">
            <span className="pk-empty-icon"><ClipboardCheck width={24} height={24} /></span>
            <h3>{t('orders.empty.title')}</h3>
            <p>
              {hasFilters ? t('orders.empty.subtitle_filter') : t('orders.empty.subtitle_new')}
            </p>
            {!hasFilters && mayOpenJob && (
              <button className="pk-btn pk-btn--primary" onClick={() => openNew()}>
                <Plus width={16} height={16} /> {t('orders.new_order')}
              </button>
            )}
          </div>
        ) : (
          <>
            {_mob ? (
              /* ── Mobile card view ── */
              <div style={{ padding:'8px' }}>
                {orders.map(o => {
                  const woDone = !jobCardMode && woSideCompleted(o);
                  const tone = woTone(woDone ? 'completed' : o);
                  const StIcon = tone.icon;
                  return (
                    <div key={o.id} onClick={e => openDetail(o, e)}
                      style={{ padding:'14px', marginBottom:8, borderRadius:12, border:'1px solid #F1F5F9',
                        background: labelSelected.has(o.id) ? '#FEF4F1' : '#fff', cursor:'pointer', transition:'background 0.15s' }}>
                      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:8 }}>
                        <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                          <input type="checkbox" checked={labelSelected.has(o.id)} readOnly
                            onClick={e => toggleLabelSelect(o.id, e)}
                            style={{ cursor:'pointer', width:15, height:15, accentColor:'#CF3F26' }} />
                          <div>
                            <div style={{ fontWeight:700, color:'#1E293B', fontSize:13 }}>{jobCardMode ? (o.main_job_card_number || o.work_order_number) : o.work_order_number}</div>
                            {(jobCardMode ? o.main_job_card_number : woSideCompleted(o)) && (
                              <div style={{ fontSize:11, color:'#64748B' }}>{jobCardMode ? `${o.main_job_card_converted_at ? t('workflow.main_card', 'Main job card') : t('workflow.inspection_card', 'Inspection job card')} · ${o.work_order_number}` : o.main_job_card_number}</div>
                            )}
                            <div style={{ fontSize:11, color:'#94A3B8' }}>{fmtDate(o.created_at)} · {fmtTime(o.created_at)}</div>
                          </div>
                        </div>
                        <span style={{ display:'inline-flex', alignItems:'center', gap:4, padding:'3px 10px', whiteSpace:'nowrap',
                          borderRadius:20, fontSize:11, fontWeight:700, background:tone.bg, color:tone.color }}>
                          <StIcon width={12} height={12} /> {woDone ? t('orders.wo_completed', 'Completed') : woLabel(t, o, 'short')}
                        </span>
                      </div>
                      <div style={{ display:'flex', gap:12, fontSize:12, color:'#475569', marginBottom:6 }}>
                        <div style={{ flex:1, minWidth:0 }}>
                          <div style={{ fontSize:10, color:'#94A3B8', fontWeight:600, textTransform:'uppercase', marginBottom:2 }}>{t('common.customer')}</div>
                          <div style={{ fontWeight:600, overflowWrap:'anywhere' }}>{o.customer_name || t('orders.walk_in')}</div>
                          {o.customer_phone && (
                            <div style={{ display:'flex', alignItems:'center', gap:3, fontSize:11, color:'#94A3B8' }} dir="ltr">
                              <Phone width={10} height={10} /> {o.customer_phone}
                            </div>
                          )}
                        </div>
                        <div style={{ flex:1, minWidth:0 }}>
                          <div style={{ fontSize:10, color:'#94A3B8', fontWeight:600, textTransform:'uppercase', marginBottom:2 }}>{t('orders.drawer.vehicle', 'Vehicle')}</div>
                          <div style={{ fontWeight:600 }}>{[o.vehicle_make, o.vehicle_model].filter(Boolean).join(' ') || '\u2014'}</div>
                          {o.vehicle_plate_number && <div style={{ fontSize:11, color:'#94A3B8' }}>{o.vehicle_plate_number}</div>}
                        </div>
                      </div>
                      <div style={{ marginBottom:8 }}><ProgressChips o={o} /></div>
                      <div style={{ display:'flex', gap:8, alignItems:'center', flexWrap:'wrap' }}>
                        {o.service_bay_name && (
                          <span style={{ display:'flex', alignItems:'center', gap:3, fontSize:11, color:'#475569' }}>
                            <MapPin width={11} height={11} color="#94A3B8" /> {o.service_bay_name}
                          </span>
                        )}
                        {jobTypesText(o) && (
                          <span style={{ padding:'2px 8px', borderRadius:12, fontSize:10, fontWeight:600,
                            background:'#F1F5F9', color:'#475569' }}>
                            {jobTypesText(o)}
                          </span>
                        )}
                        {o.mechanic_name && (
                          <span style={{ display:'inline-flex', alignItems:'center', gap:3, fontSize:11, color:'#475569' }}>
                            <Wrench width={11} height={11} color="#94A3B8" /> {o.mechanic_name}
                          </span>
                        )}
                        <Link to={`${base}/${o.id}`} onClick={e => e.stopPropagation()}
                          title={t('orders.open_job_card', 'Open the job card')}
                          style={{ marginInlineStart:'auto', minHeight:36, padding:'0 12px', borderRadius:8, background:'#152748', color:'#fff',
                            textDecoration:'none', fontSize:12.5, fontWeight:700, display:'inline-flex', alignItems:'center', gap:4 }}>
                          {t('orders.actions.details', 'Details')} <NavArrowRight width={13} height={13} />
                        </Link>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
            /* ── Desktop table view ── */
            <div style={{ overflowX:'auto' }}>
              <table className="pk-table">
                <thead>
                  <tr>
                    <th style={{ width:36, paddingInlineEnd:4 }} onClick={e => { e.stopPropagation(); toggleAllLabelSelect(); }}>
                      <input type="checkbox" checked={orders.length > 0 && labelSelected.size === orders.length} readOnly
                        className="pk-check" title={t('orders.select_all_job_sheets', 'Select all to print their job sheets')} />
                    </th>
                    {[
                      { label: t('orders.table.order_num'), key: 'work_order_number' },
                      { label: t('orders.table.status'), key: 'status' },
                      { label: t('orders.table.customer'), key: '' },
                      { label: t('orders.table.vehicle', 'Vehicle'), key: '' },
                      { label: t('orders.table.total_cost', 'Total Cost'), key: 'total_amount' },
                      { label: t('orders.table.progress', 'Progress'), key: '' },
                      { label: '', key: '' },
                    ].map((h, i) => (
                      <th key={i} className={h.key && sortBy === h.key ? 'is-sorted' : undefined}
                        style={{ cursor: h.key ? 'pointer' : 'default' }}
                        onClick={h.key ? () => { if (sortBy === h.key) { setSortDir(d => d === 'asc' ? 'desc' : 'asc'); } else { setSortBy(h.key); setSortDir('asc'); } } : undefined}
                      >
                        {h.label}
                        {h.key && sortBy === h.key && <span style={{ marginLeft:4 }}>{sortDir === 'asc' ? '↑' : '↓'}</span>}
                        {h.key && sortBy !== h.key && <span style={{ marginLeft:4, opacity:0.3 }}>↕</span>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {orders.map(o => (
                    <tr key={o.id} onClick={e => openDetail(o, e)} className={labelSelected.has(o.id) ? 'is-picked' : undefined}>
                      <td style={{ width:36, paddingInlineEnd:4 }} onClick={e => toggleLabelSelect(o.id, e)}>
                        <input type="checkbox" checked={labelSelected.has(o.id)} readOnly className="pk-check" />
                      </td>
                      <td>
                        <OrderNumCell orderNumber={jobCardMode ? (o.main_job_card_number || o.work_order_number) : o.work_order_number} />
                        {jobCardMode && o.main_job_card_number && (
                          <div className="pk-cell-sub">{o.main_job_card_converted_at ? t('workflow.main_card', 'Main job card') : t('workflow.inspection_card', 'Inspection job card')}</div>
                        )}
                        {(jobCardMode ? o.main_job_card_number : woSideCompleted(o)) && (
                          <div className="pk-cell-sub">{jobCardMode ? o.work_order_number : o.main_job_card_number}</div>
                        )}
                        <div className="pk-cell-sub" title={o.completed_at ? `${t('orders.table.closed_at', 'Closed')} ${fmtDate(o.completed_at)}` : undefined}>
                          {fmtDate(o.created_at)} · {fmtTime(o.created_at)}
                        </div>
                      </td>
                      <td>
                        <StatusPill wo={o} woSide={!jobCardMode} />
                        {jobTypesText(o) && <div className="pk-cell-sub" style={{ marginTop:4 }}>{jobTypesText(o)}</div>}
                      </td>
                      <td>
                        <div className="pk-cell-main" style={{ whiteSpace:'normal', maxWidth:220 }}>{o.customer_name || t('orders.walk_in')}</div>
                        {o.entity_name
                          ? <div className="pk-cell-sub">{o.entity_name}</div>
                          : o.customer_phone && <div className="pk-cell-sub" style={{ whiteSpace:'nowrap' }} dir="ltr">{o.customer_phone}</div>}
                        {o.service_advisor_name && <div className="pk-cell-sub" style={{ whiteSpace:'normal', maxWidth:200 }}>{t('orders.sa_short', 'SA')}: {o.service_advisor_name}</div>}
                      </td>
                      <td>
                        {/* Vehicle — replaces the old delivery "Recipient" and
                            "Packages" columns, whose fields no longer exist on
                            a work order (they rendered a bare phone and a dash) */}
                        {(o.vehicle_make || o.vehicle_model || o.vehicle_plate_number) ? (
                          <>
                            <div className="pk-cell-main">{[o.vehicle_make, o.vehicle_model].filter(Boolean).join(' ')}</div>
                            {o.vehicle_plate_number && <div className="pk-cell-sub">{o.vehicle_plate_number}</div>}
                            {Number(o.vehicle_visits) > 0 && <div className="pk-cell-sub">{t('orders.visits_n', '{{n}} earlier visit(s)', { n: Number(o.vehicle_visits) })}</div>}
                          </>
                        ) : (
                          <span className="pk-nil">—</span>
                        )}
                      </td>
                      <td>
                        {(() => {
                          const amt = parseFloat(o.total_amount || o.service_fee || 0);
                          return amt > 0 ? (
                            <div className="pk-cell-main" style={{ whiteSpace:'nowrap', fontWeight:600 }}>
                              {fmtAED(amt)}
                            </div>
                          ) : (
                            <span className="pk-nil">{'\u2014'}</span>
                          );
                        })()}
                      </td>
                      <td><ProgressChips o={o} /></td>
                      <td onClick={e => e.stopPropagation()}>
                        <div className="pk-row-actions">
                          {/* The job card page (Steps 1–7). A link, so Ctrl/Cmd-click opens a new tab. */}
                          <Link to={`${base}/${o.id}`} title={t('orders.open_job_card', 'Open the job card')} className="pk-btn pk-btn--sm pk-btn--dark">
                            {t('orders.actions.details', 'Details')}
                          </Link>
                          <RowMenu label={t('orders.more_actions', 'More actions')} items={[
                            { key: 'view', icon: <Eye width={16} height={16} />, label: t('orders.quick_view', 'Quick view'), onClick: () => openDrawer(o) },
                            { key: 'print', icon: <Printer width={16} height={16} />, label: t('orders.print_job_sheet', 'Print job sheet'), onClick: () => printSingleLabel(o.id) },
                            mayOpenJob && !isClosedStatus(o.status) && { key: 'edit', icon: <EditPencil width={16} height={16} />, label: t('orders.actions.edit'), onClick: () => openEdit(o) },
                            o.customer_phone && { key: 'wa', icon: <WhatsAppIcon size={16} color="currentColor" />, label: t('orders.actions.share_whatsapp', 'Share via WhatsApp'),
                              onClick: () => openWhatsApp(o.customer_phone, buildStatusMessage({ t, wo: o, link: customerStatusUrl(o), workshopName: workshop?.name })) },
                            customerStatusUrl(o) && o.status !== 'cancelled' && { key: 'copy', icon: <ShareAndroid width={16} height={16} />, label: t('orders.copy_customer_link', 'Copy customer link'), onClick: () => copyCustomerLink(o) },
                            customerStatusUrl(o) && o.status !== 'cancelled' && { key: 'page', icon: <OpenNewWindow width={16} height={16} />, label: t('orders.open_customer_page', 'Open the customer\'s status page'), onClick: () => openCustomerPage(o) },
                            canSetStatus(user, 'cancelled') && !isClosedStatus(o.status) && { key: 'cancel', danger: true, icon: <Xmark width={16} height={16} />, label: t('orders.actions.cancel_order'), onClick: () => setCancelConfirm(o) },
                          ]} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}

            {/* Pagination */}
            {totalPages > 1 && (() => {
              /* build visible page numbers: always show first, last, current ±2, with ellipsis */
              const delta = 2;
              const range = [];
              for (let i = Math.max(2, page - delta); i <= Math.min(totalPages - 1, page + delta); i++) range.push(i);
              const pages = [1, ...range, totalPages].filter((v,i,a) => a.indexOf(v) === i).sort((a,b)=>a-b);
              const btnBase = { padding:'7px 11px', borderRadius:8, border:'1px solid #E2E8F0',
                fontSize:13, fontWeight:600, cursor:'pointer', minWidth:36, textAlign:'center' };
              return (
                <div className="pk-foot">
                  <span>
                    {t('common.showing')} {(page-1)*LIMIT+1}–{Math.min(page*LIMIT,total)} {t('common.of')} <strong>{total}</strong> {t('common.orders')}
                  </span>
                  <div style={{ display:'flex', gap:6, alignItems:'center', flexWrap:'wrap' }}>
                    <button disabled={page===1} onClick={() => setPage(p=>p-1)}
                      style={{ ...btnBase, background:page===1?'#F7F9FC':'#fff', cursor:page===1?'not-allowed':'pointer',
                        display:'flex', alignItems:'center', gap:4, opacity:page===1?0.5:1 }}>
                      {isRTL ? <NavArrowRight width={14} height={14} /> : <NavArrowLeft width={14} height={14} />} {t('orders.pagination.prev')}
                    </button>
                    {pages.map((p2, i) => {
                      const prev = pages[i - 1];
                      return (
                        <Fragment key={p2}>
                          {prev && p2 - prev > 1 && (
                            <span style={{ padding:'7px 4px', fontSize:13, color:'#94A3B8' }}>…</span>
                          )}
                          <button onClick={() => setPage(p2)}
                            style={{ ...btnBase,
                              background: p2 === page ? 'var(--ad-action-primary)' : '#fff',
                              color: p2 === page ? '#fff' : '#334155',
                              border: p2 === page ? '1px solid #152748' : '1px solid #E2E8F0',
                              fontWeight: p2 === page ? 800 : 600 }}>
                            {p2}
                          </button>
                        </Fragment>
                      );
                    })}
                    <button disabled={page>=totalPages} onClick={() => setPage(p=>p+1)}
                      style={{ ...btnBase, background:page>=totalPages?'#F7F9FC':'#fff', cursor:page>=totalPages?'not-allowed':'pointer',
                        display:'flex', alignItems:'center', gap:4, opacity:page>=totalPages?0.5:1 }}>
                      {t('orders.pagination.next')} {isRTL ? <NavArrowLeft width={14} height={14} /> : <NavArrowRight width={14} height={14} />}
                    </button>
                  </div>
                </div>
              );
            })()}
          </>
        )}
      </div>

      {/* ══════════════════════════════════════════════════════
         ORDER DETAIL DRAWER
         ══════════════════════════════════════════════════════ */}
      {drawer && (
        <>
          <div onClick={() => { setDrawer(null); setDrawerFull(null); }}
            style={{ position:'fixed', inset:0, background:'rgba(21, 39, 72,0.5)', zIndex:9990, backdropFilter:'blur(4px)' }} />
          <div style={{ position:'fixed', top:0, [isRTL?'left':'right']:0, bottom:0, width:560, maxWidth:'96vw',
            background:'#ffffff', zIndex:9991, overflowY:'auto',
            boxShadow: isRTL ? '8px 0 50px rgba(0,0,0,0.18)' : '-8px 0 50px rgba(0,0,0,0.18)', display:'flex', flexDirection:'column' }}>

            {/* ── Drawer Header ── */}
            <div style={{ background:'linear-gradient(135deg,#152748,#244066)', padding:'22px 24px 20px', position:'relative' }}>
              <button onClick={() => { setDrawer(null); setDrawerFull(null); }}
                style={{ position:'absolute', top:16, [isRTL?'left':'right']:16, background:'rgba(255,255,255,0.12)',
                  border:'none', color:'#fff', width:32, height:32, borderRadius:10,
                  cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center',
                  transition:'background 0.2s' }}
                onMouseOver={e => e.currentTarget.style.background='rgba(255,255,255,0.2)'}
                onMouseOut={e => e.currentTarget.style.background='rgba(255,255,255,0.12)'}>
                <Xmark width={16} height={16} />
              </button>

              {/* WorkOrder number + customer link */}
              <div style={{ display:'flex', alignItems:'center', gap:14, marginBottom:14 }}>
                <div style={{ width:44, height:44, borderRadius:12,
                  background:'linear-gradient(135deg,#3b82f6,#2563eb)',
                  display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0,
                  boxShadow:'0 4px 12px rgba(59,130,246,0.3)' }}>
                  <ClipboardCheck width={22} height={22} color="#fff" />
                </div>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ color:'#fff', fontWeight:800, fontSize:18, letterSpacing:'-0.3px' }}>{drawer.work_order_number}</div>
                  <div style={{ display:'flex', alignItems:'center', gap:6, marginTop:3 }}>
                    {/* Showed the raw 32-character status token, which means nothing
                        to staff; the button now copies the customer's status link. */}
                    <span style={{ color:'#94A3B8', fontSize:12, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                      {[drawer.vehicle_plate_number, [drawer.vehicle_make, drawer.vehicle_model].filter(Boolean).join(' ')].filter(Boolean).join(' · ')}
                    </span>
                    {customerStatusUrl(drawer) && <button onClick={() => copyCustomerLink(drawer)} title={t('orders.copy_customer_link', 'Copy customer link')} style={{
                      background:'rgba(255,255,255,0.1)', border:'none', borderRadius:4,
                      padding:'2px 6px', cursor:'pointer', color:'#94A3B8', fontSize:10, fontWeight:600,
                      display:'flex', alignItems:'center', gap:3, flexShrink:0,
                    }}>
                      <Copy width={10} height={10} /> {copied === customerStatusUrl(drawer) ? t('orders.drawer.copied') : t('orders.copy_customer_link', 'Copy customer link')}
                    </button>}
                  </div>
                </div>
              </div>

              {/* Status, plus Reopen / a manager's Override status. Cancel is
                  in the action row below. */}
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:14, flexWrap:'wrap' }}>
                <StatusPill wo={drawerFull || drawer} />
                <StatusMenu wo={drawerFull || drawer} user={user} dark onChange={s => handleStatusChange(drawer.id, s)} />
              </div>

              {/* Action buttons + WhatsApp - single icon row */}
              <div style={{ display:'flex', gap:8, alignItems:'center', flexWrap:'wrap' }}>
                {[
                  ...(mayOpenJob && !isClosedStatus(drawerFull?.status || drawer.status) ? [{ label: t('orders.actions.edit'), icon: EditPencil, bg:'#3b82f6', onClick:() => { setDrawer(null); setDrawerFull(null); openEdit(drawerFull || drawer); }}] : []),
                  { label: t('orders.print_job_sheet', 'Print job sheet'), icon: Printer, bg:'#8b5cf6', onClick:() => printSingleLabel(drawer.id) },
                  ...(customerStatusUrl(drawer) && (drawerFull?.status || drawer.status) !== 'cancelled' ? [{ label: t('orders.open_customer_page', 'Open the customer\'s status page'), icon: OpenNewWindow, bg:'#0369a1', onClick:() => openCustomerPage(drawer) }] : []),
                  ...(drawerFull ? [{ label: t('orders.drawer.details'), icon: ArrowRight, bg:'#152748', onClick:() => { setDrawer(null); setDrawerFull(null); navigate(`${base}/${drawerFull.id}`); }}] : []),
                  ...(canSetStatus(user, 'cancelled') && !isClosedStatus(drawerFull?.status || drawer.status) ? [{ label: t('orders.actions.cancel_order'), icon: Prohibition, bg:'transparent', border:true, onClick:() => { setDrawer(null); setCancelConfirm(drawer); }}] : []),
                  // WhatsApp to the customer: the stage and their status link
                  ...(() => {
                    const o = drawerFull || drawer;
                    if (!o?.customer_phone) return [];
                    const msg = () => buildStatusMessage({ t, wo: o, link: customerStatusUrl(o), workshopName: workshop?.name });
                    return [{ label: t('orders.actions.share_whatsapp', 'Share via WhatsApp'), icon: null, waIcon: true, bg:'#25D366', onClick:() => openWhatsApp(o.customer_phone, msg()) }];
                  })(),
                ].map((btn, i) => (
                  <div key={i} style={{ position:'relative', flexShrink:0 }}
                    onMouseOver={e => {
                      const tip = e.currentTarget.querySelector('.drawer-tip');
                      if (tip) tip.style.opacity='1';
                      const b = e.currentTarget.querySelector('button');
                      if (b) { b.style.opacity='0.85'; b.style.transform='scale(1.1)'; }
                    }}
                    onMouseOut={e => {
                      const tip = e.currentTarget.querySelector('.drawer-tip');
                      if (tip) tip.style.opacity='0';
                      const b = e.currentTarget.querySelector('button');
                      if (b) { b.style.opacity='1'; b.style.transform='scale(1)'; }
                    }}>
                    <button onClick={btn.onClick} aria-label={btn.label} style={{
                      width:44, height:44, borderRadius:12,
                      border: btn.border ? '1.5px solid rgba(255,255,255,0.25)' : 'none',
                      background: btn.border ? 'rgba(255,255,255,0.08)' : btn.bg, color:'#fff',
                      cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center',
                      transition:'all 0.2s',
                    }}>
                      {btn.waIcon ? <WhatsAppIcon size={17} color="#fff" /> : <btn.icon width={17} height={17} />}
                    </button>
                    <span className="drawer-tip" style={{
                      position:'absolute', left:'50%', top:'100%', transform:'translateX(-50%)',
                      marginTop:6, background:'#152748', color:'#fff', fontSize:10, fontWeight:600,
                      padding:'4px 10px', borderRadius:6, whiteSpace:'nowrap', pointerEvents:'none',
                      opacity:0, transition:'opacity 0.15s', zIndex:10,
                      boxShadow:'0 4px 12px rgba(0,0,0,0.25)',
                    }}>{btn.label}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* ── Drawer Body ── */}
            <div style={{ padding:'18px 20px', flex:1 }}>
              {drawerLoading ? (
                <div style={{ textAlign:'center', padding:60, color:'#94A3B8' }}>
                  <div style={{ width:32, height:32, border:'3px solid #E2E8F0', borderTopColor:'#3b82f6',
                    borderRadius:'50%', margin:'0 auto 12px', animation:'spin 0.8s linear infinite' }} />
                  {t('orders.drawer.loading')}
                </div>
              ) : drawerFull ? (
                <>
                  {/* ── Quick Stats Grid ── */}
                  {/* Weight + COD tiles were carry-overs from the delivery UI and
                      always read "0" / "\u2014" for a workshop job card. The cost
                      tile (labelled "Total Cost") showed only the service fee, so
                      a job card with parts read AED 80 instead of its real total. */}
                  <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10, marginBottom:18 }}>
                    {[
                      { label:t('orders.drawer.service_fee'), value:fmtAED(drawerFull.total_amount ?? drawerFull.service_fee), color:'#16a34a', bg:'#f0fdf4', Icon:DollarCircle },
                      { label:t('orders.drawer.job_type', 'Job type'), value:jobTypesText(drawerFull) || '—',  color:'#7c3aed', bg:'#faf5ff', Icon:Page },
                    ].map(s => (
                      <div key={s.label} style={{
                        background:s.bg, borderRadius:14, padding:'14px 14px',
                        border:`1px solid ${s.color}20`, borderLeft:`3px solid ${s.color}`,
                        transition:'transform 0.15s', cursor:'default',
                      }}
                        onMouseOver={e => e.currentTarget.style.transform='translateY(-1px)'}
                        onMouseOut={e => e.currentTarget.style.transform='translateY(0)'}>
                        <div style={{ display:'flex', alignItems:'center', gap:10 }}>
                          <div style={{ width:36, height:36, borderRadius:10, background:`${s.color}15`,
                            display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                            <s.Icon width={18} height={18} color={s.color} />
                          </div>
                          <div>
                            <div style={{ fontWeight:800, fontSize:16, color:'#152748', lineHeight:1.1 }}>{s.value}</div>
                            <div style={{ fontSize:9, color:'#64748B', fontWeight:700, marginTop:3, textTransform:'uppercase', letterSpacing:'0.05em' }}>{s.label}</div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* ── Customer ── (the sender / recipient blocks of the courier
                      product are gone; a job card has one customer) */}
                  <div style={{ background:'#fff', borderRadius:12, padding:'12px 14px', border:'1px solid #E2E8F0', marginBottom:14 }}>
                    <div style={{ fontWeight:700, fontSize:10, marginBottom:8, color:'#64748B',
                      display:'flex', alignItems:'center', gap:5, textTransform:'uppercase', letterSpacing:'0.06em' }}>
                      <Building width={12} height={12} color="#3b82f6" /> {t('common.customer')}
                    </div>
                    <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                      <Avatar name={drawerFull.customer_name || drawerFull.customer_name_ref || t('orders.walk_in')} size={32} />
                      <div style={{ minWidth:0 }}>
                        <div style={{ fontWeight:700, fontSize:13, color:'#152748', overflowWrap:'anywhere' }}>{drawerFull.customer_name || drawerFull.customer_name_ref || t('orders.walk_in')}</div>
                        {drawerFull.company_name && <div style={{ fontSize:10, color:'#64748B' }}>{drawerFull.company_name}</div>}
                        {(drawerFull.customer_phone || drawerFull.customer_phone_ref) && (
                          <a href={`tel:${drawerFull.customer_phone || drawerFull.customer_phone_ref}`} dir="ltr"
                            style={{ display:'inline-flex', alignItems:'center', gap:4, fontSize:11, color:'#2563eb', textDecoration:'none', fontWeight:600 }}>
                            <Phone width={10} height={10} /> {drawerFull.customer_phone || drawerFull.customer_phone_ref}
                          </a>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* ── Job Details ── */}
                  <div style={{ background:'#fff', borderRadius:12, padding:'12px 14px', border:'1px solid #E2E8F0', marginBottom:14 }}>
                    <div style={{ fontWeight:700, fontSize:10, marginBottom:8, color:'#64748B',
                      display:'flex', alignItems:'center', gap:5, textTransform:'uppercase', letterSpacing:'0.06em' }}>
                      <Wrench width={12} height={12} color="#8b5cf6" /> {t('orders.drawer.job_details', 'Job Details')}
                    </div>
                    <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'6px 16px' }}>
                      {[
                        { label:t('orders.drawer.technician', 'Technician'), value: drawerFull.mechanic_name ? `${drawerFull.mechanic_name}${drawerFull.mechanic_specialty ? ` · ${fmtType(drawerFull.mechanic_specialty)}` : ''}` : null,
                          // Step 6: the Team Leader assigns (job.assign); closed jobs are not reassigned.
                          assignable: !drawerFull.mechanic_name && canDo(user, 'job.assign') && !isClosedStatus(drawerFull.status) },
                        { label:t('orders.drawer.service_category', 'Category'), value: drawerFull.service_category ? fmtType(drawerFull.service_category) : null },
                        { label:t('orders.drawer.vehicle', 'Vehicle'), value: [drawerFull.vehicle_make, drawerFull.vehicle_model, drawerFull.vehicle_year].filter(Boolean).join(' ') || null },
                        { label:t('orders.drawer.plate', 'Plate'), value: drawerFull.vehicle_plate_number },
                        { label:t('orders.drawer.bay', 'Service Bay'), value: drawerFull.service_bay_name },
                        { label:t('orders.drawer.scheduled', 'Scheduled'), value: drawerFull.scheduled_at ? `${fmtDate(drawerFull.scheduled_at)} ${fmtTime(drawerFull.scheduled_at)}` : null },
                      ].filter(r=>r.value || r.assignable).map(row => (
                        <div key={row.label} style={{ padding:'4px 0' }}>
                          <div style={{ fontSize:9, fontWeight:700, color:'#94A3B8', textTransform:'uppercase', letterSpacing:'0.04em', marginBottom:2 }}>{row.label}</div>
                          {row.assignable ? (
                            <button onClick={() => { setMechanicPicker({ workOrderId: drawerFull.id }); setMechanicSearch(''); }}
                              style={{ background:'#eef2ff', color:'#6366f1', border:'none', borderRadius:6,
                                padding:'3px 8px', fontSize:11, fontWeight:700, cursor:'pointer',
                                display:'flex', alignItems:'center', gap:3 }}>
                              <Plus width={10} height={10} /> {t('orders.drawer.assign', 'Assign')}
                            </button>
                          ) : (
                            <div style={{ fontSize:12, fontWeight:600, color:'#1E293B' }}>{row.value || '\u2014'}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* ── Notes ── */}
                  {(drawerFull.description || drawerFull.special_instructions || drawerFull.notes) && (
                    <div style={{ background:'#fffbeb', borderRadius:12, padding:'12px 14px', border:'1px solid #fef3c7', marginBottom:14 }}>
                      <div style={{ fontWeight:700, fontSize:10, marginBottom:6, color:'#92400e',
                        display:'flex', alignItems:'center', gap:5, textTransform:'uppercase', letterSpacing:'0.06em' }}>
                        <Eye width={12} height={12} color="#d97706" /> {t('orders.drawer.notes_instructions')}
                      </div>
                      {[
                        { label:t('orders.drawer.description'), text: drawerFull.description },
                        { label:t('orders.drawer.special_instructions'), text: drawerFull.special_instructions },
                      ].filter(n=>n.text).map(n => (
                        <div key={n.label} style={{ marginBottom:4 }}>
                          <div style={{ fontSize:9, fontWeight:700, color:'#b45309', textTransform:'uppercase', marginBottom:1 }}>{n.label}</div>
                          <div style={{ fontSize:12, color:'#78350f', whiteSpace:'pre-wrap', lineHeight:'1.4' }}>{n.text}</div>
                        </div>
                      ))}
                      {(() => {
                        const parsed = parseSrcNotes(drawerFull.notes);
                        if (parsed.kind === 'empty') return null;
                        if (parsed.kind === 'json' && parsed.entries.length > 0) {
                          return (
                            <div style={{ marginTop: 6 }}>
                              <div style={{ fontSize:9, fontWeight:700, color:'#b45309', textTransform:'uppercase', marginBottom:4, display:'flex', alignItems:'center', gap:6 }}>
                                {t('orders.drawer.internal_notes')}
                                {parsed.source && (
                                  <span style={{ fontSize:8, fontWeight:700, color:'#78350f', background:'#fde68a', padding:'1px 5px', borderRadius:4, letterSpacing:'0.03em' }}>
                                    {parsed.source}
                                  </span>
                                )}
                              </div>
                              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'4px 12px' }}>
                                {parsed.entries.map(([label, value]) => (
                                  <div key={label} style={{ fontSize:11, color:'#78350f' }}>
                                    <span style={{ fontWeight:700, marginRight:4 }}>{label}:</span>
                                    <span>{value}</span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          );
                        }
                        return (
                          <div style={{ marginBottom:4 }}>
                            <div style={{ fontSize:9, fontWeight:700, color:'#b45309', textTransform:'uppercase', marginBottom:1 }}>{t('orders.drawer.internal_notes')}</div>
                            <div style={{ fontSize:12, color:'#78350f', whiteSpace:'pre-wrap', lineHeight:'1.4' }}>{parsed.text}</div>
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {/* ── Status Timeline ── */}
                  {drawerFull.status_logs && drawerFull.status_logs.length > 0 && (
                    <details style={{ background:'#fff', borderRadius:12, marginBottom:14, border:'1px solid #E2E8F0', overflow:'hidden' }}>
                      <summary style={{
                        padding:'12px 14px', cursor:'pointer', userSelect:'none',
                        display:'flex', alignItems:'center', justifyContent:'space-between',
                        listStyle:'none', fontSize:12, fontWeight:700, color:'#152748',
                      }}>
                        <span style={{ display:'flex', alignItems:'center', gap:6, textTransform:'uppercase', letterSpacing:'0.04em' }}>
                          <Clock width={14} height={14} color="#64748B" /> {t('orders.drawer.status_timeline')}
                        </span>
                        <span style={{ fontSize:10, color:'#94A3B8', fontWeight:600 }}>{drawerFull.status_logs.length} events</span>
                      </summary>
                      <div style={{ padding:'0 14px 12px' }}>
                        {drawerFull.status_logs.map((log, i) => {
                          const m = woTone(log.status);
                          return (
                            <div key={i} style={{ display:'flex', gap:10, position:'relative',
                              paddingBottom: i < drawerFull.status_logs.length-1 ? 12 : 0 }}>
                              {i < drawerFull.status_logs.length - 1 && (
                                <div style={{ position:'absolute', [isRTL?'right':'left']:9, top:20, bottom:0, width:2, background:'#E2E8F0' }} />
                              )}
                              <div style={{ width:20, height:20, borderRadius:'50%', background:m.bg, flexShrink:0,
                                display:'flex', alignItems:'center', justifyContent:'center', zIndex:1 }}>
                                <m.icon width={10} height={10} style={{ color:m.color }} />
                              </div>
                              <div style={{ flex:1 }}>
                                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                                  <span style={{ fontWeight:700, fontSize:11, color:m.color }}>{woLabel(t, log.status)}</span>
                                  <span style={{ fontSize:9, color:'#94A3B8' }}>{fmtDate(log.created_at)} {fmtTime(log.created_at)}</span>
                                </div>
                                {log.note && <div style={{ fontSize:10, color:'#64748B', marginTop:1 }}>{log.note}</div>}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </details>
                  )}

                  {/* ── Items ── */}
                  {drawerFull.items && drawerFull.items.length > 0 && (
                    <div style={{ background:'#fff', borderRadius:12, padding:'12px 14px', border:'1px solid #E2E8F0', marginBottom:14 }}>
                      <div style={{ fontWeight:700, fontSize:10, marginBottom:8, color:'#64748B',
                        display:'flex', alignItems:'center', gap:5, textTransform:'uppercase', letterSpacing:'0.06em' }}>
                        <Box3dPoint width={12} height={12} color="#64748B" /> {t('orders.drawer.items')} ({drawerFull.items.length})
                      </div>
                      {drawerFull.items.map((item, i) => (
                        <div key={i} style={{ display:'flex', justifyContent:'space-between', alignItems:'center',
                          padding:'5px 0', borderBottom: i < drawerFull.items.length-1 ? '1px solid #F7F9FC' : 'none', fontSize:12 }}>
                          <div>
                            <div style={{ fontWeight:600, color:'#1E293B' }}>{item.name}</div>
                            <div style={{ fontSize:10, color:'#94A3B8' }}>{t('orders.drawer.qty')} {Number(item.quantity)}</div>
                          </div>
                          {item.unit_price > 0 && (
                            <span style={{ fontWeight:700, color:'#16a34a', fontSize:11 }}>{cur} {parseFloat(item.unit_price).toFixed(2)}</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* ── Meta timestamps ── */}
                  <div style={{ fontSize:10, color:'#94A3B8', display:'flex', flexWrap:'wrap', gap:'4px 12px' }}>
                    <span>{t('orders.drawer.created')} {fmtDate(drawerFull.created_at)} {fmtTime(drawerFull.created_at)}</span>
                    {drawerFull.started_at && <span>{t('orders.drawer.work_started', 'Work started:')} {fmtDate(drawerFull.started_at)} {fmtTime(drawerFull.started_at)}</span>}
                    {drawerFull.completed_at && <span>{t('orders.drawer.closed', 'Closed:')} {fmtDate(drawerFull.completed_at)} {fmtTime(drawerFull.completed_at)}</span>}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </>
      )}

      {/* Cancel Confirm */}
      {cancelConfirm && (
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.45)', zIndex:1100,
          display:'flex', alignItems:'center', justifyContent:'center', padding:20 }}>
          <div style={{ background:'#fff', borderRadius:20, padding:34, width:390, textAlign:'center',
            boxShadow:'0 24px 70px rgba(0,0,0,0.2)' }}>
            <div style={{ width:60, height:60, borderRadius:'50%', background:'#fee2e2',
              display:'flex', alignItems:'center', justifyContent:'center', margin:'0 auto 16px' }}>
              <WarningTriangle width={28} height={28} color="#dc2626" />
            </div>
            <h3 style={{ margin:'0 0 10px', fontSize:19, fontWeight:800 }}>{t('orders.cancel.title')}</h3>
            <p style={{ color:'#64748B', marginBottom:26, lineHeight:1.6 }}>
              <strong>{cancelConfirm.work_order_number}</strong> {t('orders.cancel.message')}
            </p>
            <div style={{ display:'flex', gap:10 }}>
              <button onClick={() => setCancelConfirm(null)}
                style={{ flex:1, padding:12, borderRadius:10, border:'1px solid #E2E8F0',
                  background:'#fff', cursor:'pointer', fontWeight:600, fontSize:14 }}>
                {t('orders.cancel.keep')}
              </button>
              <button onClick={handleCancel}
                style={{ flex:1, padding:12, borderRadius:10, border:'none',
                  background:'#dc2626', color:'#fff', cursor:'pointer', fontWeight:700, fontSize:14 }}>
                {t('orders.cancel.confirm')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Mechanic Picker Modal ── */}
      {mechanicPicker && (
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.5)', zIndex:10000,
          display:'flex', alignItems:'center', justifyContent:'center', padding:20 }}
          onClick={() => setMechanicPicker(null)}>
          <div onClick={e => e.stopPropagation()} style={{ background:'#fff', borderRadius:20, width:440, maxWidth:'96vw',
            maxHeight:'80vh', display:'flex', flexDirection:'column', boxShadow:'0 24px 70px rgba(0,0,0,0.22)',
            overflow:'hidden', animation:'fadeInUp 0.25s ease' }}>
            {/* Header */}
            <div style={{ padding:'22px 24px 16px', borderBottom:'1px solid #F1F5F9' }}>
              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:14 }}>
                <div style={{ display:'flex', alignItems:'center', gap:10 }}>
                  <div style={{ width:40, height:40, borderRadius:10, background:'#ede9fe',
                    display:'flex', alignItems:'center', justifyContent:'center' }}>
                    <User width={20} height={20} color="#7c3aed" />
                  </div>
                  <div>
                    <h3 style={{ margin:0, fontSize:17, fontWeight:800, color:'#1E293B' }}>{t('orders.mechanic_picker.title')}</h3>
                    <p style={{ margin:0, fontSize:12, color:'#94A3B8' }}>{t('orders.mechanic_picker.subtitle')}</p>
                  </div>
                </div>
                <button onClick={() => setMechanicPicker(null)}
                  style={{ width:32, height:32, borderRadius:'50%', border:'none', background:'#F1F5F9',
                    cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center' }}>
                  <Xmark width={14} height={14} color="#64748B" />
                </button>
              </div>
              {/* Search */}
              <div style={{ position:'relative' }}>
                <Search width={14} height={14} style={{ position:'absolute', [isRTL?'right':'left']:11, top:'50%', transform:'translateY(-50%)', color:'#94A3B8' }} />
                <input value={mechanicSearch} onChange={e => setMechanicSearch(e.target.value)}
                  placeholder={t('orders.mechanic_picker.search_placeholder')}
                  style={{ width:'100%', padding:'9px 12px', [isRTL?'paddingRight':'paddingLeft']:34, borderRadius:10,
                    border:'1px solid #E2E8F0', fontSize:13, outline:'none', boxSizing:'border-box' }}
                  autoFocus />
              </div>
            </div>
            {/* Mechanic List */}
            <div style={{ overflowY:'auto', padding:'8px 12px', flex:1 }}>
              {mechanics
                .filter(d => d.is_active)
                .filter(d => {
                  if (!mechanicSearch) return true;
                  const q = mechanicSearch.toLowerCase();
                  return (d.full_name||'').toLowerCase().includes(q) || (d.phone||'').includes(q) || (d.zone_name||'').toLowerCase().includes(q);
                })
                .map(d => {
                  const statusColor = d.status === 'available' ? '#16a34a' : d.status === 'busy' ? '#f59e0b' : '#94A3B8';
                  const statusBg    = d.status === 'available' ? '#dcfce7' : d.status === 'busy' ? '#fef3c7' : '#F1F5F9';
                  const isAssigning = assigningMechanic === d.id;
                  return (
                    <button key={d.id} onClick={() => handleAssignMechanic(d.id)} disabled={isAssigning}
                      style={{ width:'100%', display:'flex', alignItems:'center', gap:12, padding:'12px 14px',
                        borderRadius:12, border:'1px solid #F1F5F9', background: isAssigning ? '#F7F9FC' : '#fff',
                        cursor: isAssigning ? 'wait' : 'pointer', marginBottom:6, textAlign: isRTL ? 'right' : 'left',
                        transition:'all 0.15s', opacity: isAssigning ? 0.7 : 1 }}
                      onMouseOver={e => { if (!isAssigning) e.currentTarget.style.background='#F7F9FC'; e.currentTarget.style.borderColor='#E2E8F0'; }}
                      onMouseOut={e => { if (!isAssigning) e.currentTarget.style.background='#fff'; e.currentTarget.style.borderColor='#F1F5F9'; }}>
                      {/* Avatar */}
                      <div style={{ width:42, height:42, borderRadius:12, background:'linear-gradient(135deg,#152748,#244066)',
                        display:'flex', alignItems:'center', justifyContent:'center', color:'#fff',
                        fontWeight:800, fontSize:14, flexShrink:0 }}>
                        {(d.full_name || '?')[0].toUpperCase()}
                      </div>
                      {/* Info */}
                      <div style={{ flex:1, minWidth:0 }}>
                        <div style={{ fontWeight:700, fontSize:14, color:'#1E293B', marginBottom:2 }}>{d.full_name}</div>
                        <div style={{ display:'flex', alignItems:'center', gap:8, fontSize:11, color:'#94A3B8', flexWrap:'wrap' }}>
                          <span>{d.phone}</span>
                          {d.specialty && <span style={{ background:'#F1F5F9', padding:'1px 6px', borderRadius:4 }}>{fmtType(d.specialty)}</span>}
                          {d.zone_name && <span>{d.zone_name}</span>}
                        </div>
                      </div>
                      {/* Status + WorkOrders */}
                      <div style={{ display:'flex', flexDirection:'column', alignItems:'flex-end', gap:4, flexShrink:0 }}>
                        <span style={{ fontSize:10, fontWeight:700, padding:'2px 8px', borderRadius:20,
                          background: statusBg, color: statusColor, textTransform:'capitalize' }}>
                          {t(`orders.mechanic_picker.status_${d.status}`) || d.status}
                        </span>
                        {d.orders_today > 0 && (
                          <span style={{ fontSize:10, color:'#94A3B8' }}>{d.orders_today} {t('orders.mechanic_picker.today')}</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              {mechanics.filter(d => d.is_active).length === 0 && (
                <div style={{ textAlign:'center', padding:'30px 0', color:'#94A3B8' }}>
                  <User width={36} height={36} style={{ marginBottom:8, opacity:0.4 }} />
                  <p style={{ fontSize:14, fontWeight:600 }}>{t('orders.mechanic_picker.no_mechanics')}</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <Toast toasts={toasts} />
      {showUpgradeModal && <UpgradeModal onClose={() => setShowUpgradeModal(false)} triggerReason="WorkOrder limit reached. Upgrade your plan to create more orders." />}
      <NewWorkOrderModal
        key={wizardSeq}
        open={showNewWO}
        presetCustomerId={newWOPresetCustomerId}
        presetVehicleId={newWOPresetVehicleId}
        editOrder={editWorkOrder}
        currency={cur}
        onClose={() => { setShowNewWO(false); setEditWorkOrder(null); setNewWOPresetCustomerId(null); setNewWOPresetVehicleId(null); }}
        onCreated={(created) => {
          setShowNewWO(false);
          setEditWorkOrder(null);
          setNewWOPresetCustomerId(null);
          setNewWOPresetVehicleId(null);
          fetchWorkOrders();
          fetchStats();
          dispatchPlanUpdate();
          showToast(`Work order created${created?.work_order_number ? ` — ${created.work_order_number}` : ''} ✓`, 'success');
          if (created?.id) setInspectionPrompt(created);
        }}
        onUpdated={(updated) => {
          setShowNewWO(false);
          setEditWorkOrder(null);
          fetchWorkOrders();
          fetchStats();
          if (drawerFull && drawerFull.id === updated?.id) setDrawerFull(prev => ({ ...prev, ...updated }));
          showToast(`Work order updated${updated?.work_order_number ? ` — ${updated.work_order_number}` : ''} ✓`, 'success');
        }}
      />

      <NewEstimateModal
        open={showNewEstimate}
        onClose={() => setShowNewEstimate(false)}
        onSent={() => {
          // No job card exists yet at this point — one appears only once the
          // customer has decided every line — so there is nothing to refresh
          // in the work orders list. The confirmation lives inside the modal
          // itself (estimate number, who it was sent to).
          showToast('Estimate sent for approval ✓', 'success');
        }}
      />

      {/* Post-creation prompt — jump straight into the physical inspection */}
      {inspectionPrompt && (
        <div
          onClick={() => setInspectionPrompt(null)}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)',
            backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center',
            justifyContent: 'center', zIndex: 1100, padding: 20,
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: '#fff', borderRadius: 16, padding: '28px 24px',
              maxWidth: 400, width: '100%', boxShadow: '0 24px 80px rgba(0,0,0,0.18)',
              textAlign: 'center',
            }}
          >
            <div style={{
              width: 52, height: 52, borderRadius: 14, background: '#eff6ff',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              margin: '0 auto 16px',
            }}>
              <Eye width={24} height={24} color="#1d4ed8" />
            </div>
            <h3 style={{ margin: '0 0 6px', fontSize: 17, fontWeight: 700, color: '#1E293B' }}>
              {t('workOrders.physical_prompt_title', 'Start the physical inspection?')}
            </h3>
            <p style={{ margin: '0 0 24px', fontSize: 14, color: '#64748B', lineHeight: 1.5 }}>
              {inspectionPrompt.intake_customer_class === 'internal'
                ? t('workOrders.physical_prompt_internal', '{{n}} was created and its job card is open. For an internal customer the walk-around is optional — do it now if you want the vehicle\'s condition on record.', { n: inspectionPrompt.work_order_number || t('workOrders.this_job_card', 'This job card') })
                : t('workOrders.physical_prompt_body', '{{n}} was created. Walk round the vehicle with the customer now — its condition, any damage, photos — and ask them to sign. The job card opens once they have acknowledged it.', { n: inspectionPrompt.work_order_number || t('workOrders.this_job_card', 'This job card') })}
            </p>
            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={() => setInspectionPrompt(null)} style={{
                flex: 1, padding: '11px 18px', borderRadius: 10,
                border: '1px solid #E2E8F0', background: '#fff',
                color: '#64748B', fontSize: 14, fontWeight: 600, cursor: 'pointer',
              }}>
                {t('workOrders.later', 'Later')}
              </button>
              <button
                onClick={() => { const id = inspectionPrompt.id; setInspectionPrompt(null); navigate(`/work-orders/${id}/inspection?type=intake`); }}
                style={{
                  flex: 1, padding: '11px 18px', borderRadius: 10, border: 'none',
                  background: '#1d4ed8', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer',
                }}
              >
                {t('workOrders.start_inspection', 'Start the inspection')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
