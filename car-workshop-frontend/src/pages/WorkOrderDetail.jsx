import WorkOrderPartsPanel from '../components/workflow/WorkOrderPartsPanel';
import JobCardOverview from '../components/workflow/JobCardOverview';
import '../components/workflow/WorkOrderPartsPanel.css';
import { useState, useEffect, useContext } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, User, Phone, Clock, Check, Refresh, EditPencil, Hashtag,
  DollarCircle, Calendar, CreditCard, Box3dPoint, ArrowRight, Copy,
  WarningTriangle, Notes, Printer, Eye, OpenNewWindow, Wrench, ClipboardCheck,
  Group, Undo, Prohibition, Page,
} from 'iconoir-react';
import { AuthContext } from '../context/AuthContext';
import api from '../lib/api';
import { canDo } from '../lib/permissions';
import { shareViaWhatsApp, buildStatusMessage } from '../lib/whatsapp';
import { woLabel, woTone, jcLabel, jcTone } from '../lib/statusLabels';
import { customerStatusUrl } from '../lib/customerLink';
import { isTechnician, hasModule } from '../lib/modules';
import './CRMPages.css';
import './WorkOrderDetail.css';
import JobCardWorkflow from '../components/workflow/JobCardWorkflow';
import WorkOrderJobCards from '../components/workflow/WorkOrderJobCards';
// The physical inspection's photos on the work order (13 Dec 2026)
import InspectionPhotos from '../components/workflow/InspectionPhotos';
import OrbitsHistory from '../components/workflow/OrbitsHistory';
import { JobTabs, EstimatesPanel, TechnicalPanel, WarrantyPanel, FleetIntakePanel } from '../components/workflow/JobTabs';
import { jobTypeLabel, PART_CATEGORIES, prefList } from '../lib/intakeOptions';
import { useTranslation } from 'react-i18next';
import { fmtCurrency } from '../utils/currency';

/** work_orders.job_types as an array (JSON). */
const jobTypesOf = o => { try { const v = typeof o?.job_types === 'string' ? JSON.parse(o.job_types) : o?.job_types; return Array.isArray(v) ? v : []; } catch { return []; } };

/* ── WhatsApp SVG Icon ── */
const WhatsAppIcon = ({ width = 16, height = 16, color = 'currentColor' }) => (
  <svg width={width} height={height} viewBox="0 0 24 24" fill={color}>
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
  </svg>
);

/* ── Status changes by hand ───────────────────────────────── */
/* The Steps 1–7 workflow below moves the job card on (assigning, booking
   time, the quality check, the gate pass). By hand, staff only cancel a job
   or reopen a cancelled one; a manager can also override the status when the
   workflow is stuck — never to 'accepted', the courier "driver accepted"
   step. Same rules as the Work Orders list. */
const NEXT_STATUSES = {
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
// Mirrors lib/roles.js isManagerRole.
const MANAGER_ROLES = ['admin', 'super_admin', 'general_manager', 'workshop_manager'];
const isManager = u => !!u && (u.is_owner === true || Number(u.is_owner) === 1
  || MANAGER_ROLES.includes(u.role) || MANAGER_ROLES.includes(u.role_slug));

/* How the job is to be paid (work_orders.payment_method). Workshop words:
   'credit' is a customer on account; 'cod' (old imported rows) was cash. */
const PAYMENT_LABELS = {
  cash: 'Cash', card: 'Card', bank_transfer: 'Bank transfer', credit: 'On account',
  prepaid: 'Prepaid', wallet: 'Account balance',
};
const paymentLabel = (t, method) => {
  const key = method === 'cod' ? 'cash' : method;
  return PAYMENT_LABELS[key] ? t(`orderDetail.payment_method.${key}`, PAYMENT_LABELS[key]) : fmtType(method);
};

/* ── Helpers ────────────────────────────────────────────────── */
const fmtDatetime = d => d ? new Date(d).toLocaleString('en-AE', { day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit' }) : '—';

const fmtType = t => t ? t.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : '—';

/** A phone number as wa.me wants it: digits, UAE local numbers given 971. */
const waPhone = (phone) => {
  let digits = String(phone || '').replace(/[^0-9]/g, '');
  if (digits.startsWith('0')) digits = '971' + digits.slice(1);
  if (digits && digits.length <= 10 && !digits.startsWith('971')) digits = '971' + digits;
  return digits;
};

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

/* ── StatusBadge ────────────────────────────────────────────── */
/* The work order's status in the workshop's words (lib/statusLabels.js). */
/* The work order's own part (Steps 1–3) is done once its job card opens. It
   read "Completed", which looked like the whole job was finished while the
   work went on (owner, 30 Nov 2026): it reads "Intake done" now, and
   "Stopped at inspection" when the job ended there. */
const INTAKE_BADGES = {
  wo_intake_done: { key: 'orderDetail.intake_done', text: 'Intake done', bg: '#e0f2fe', color: '#0369a1' },
  wo_stopped: { key: 'orderDetail.stopped_at_inspection', text: 'Stopped at inspection', bg: '#fee2e2', color: '#b91c1c' },
};
const StatusBadge = ({ wo, size = 'md' }) => {
  const { t } = useTranslation();
  const intake = typeof wo === 'string' ? INTAKE_BADGES[wo] : null;
  if (intake) {
    return (
      <span className={`ord-status-badge ${size === 'lg' ? 'lg' : ''}`} style={{ background: intake.bg, color: intake.color }}
        title={wo === 'wo_intake_done' ? t('orderDetail.intake_done_hint', 'Steps 1 to 3 are done. The work carries on on the job cards below.') : undefined}>
        {wo === 'wo_stopped' ? <WarningTriangle width={size === 'lg' ? 14 : 12} height={size === 'lg' ? 14 : 12} /> : <Check width={size === 'lg' ? 14 : 12} height={size === 'lg' ? 14 : 12} />} {t(intake.key, intake.text)}
      </span>
    );
  }
  const tone = woTone(wo === 'wo_completed' ? 'completed' : wo);
  const Icon = tone.icon;
  if (wo === 'wo_completed') {
    return (
      <span className={`ord-status-badge ${size === 'lg' ? 'lg' : ''}`} style={{ background: tone.bg, color: tone.color }}>
        <Icon width={size === 'lg' ? 14 : 12} height={size === 'lg' ? 14 : 12} /> {t('orders.wo_completed', 'Completed')}
      </span>
    );
  }
  return (
    <span className={`ord-status-badge ${size === 'lg' ? 'lg' : ''}`} style={{ background: tone.bg, color: tone.color }}>
      <Icon width={size === 'lg' ? 14 : 12} height={size === 'lg' ? 14 : 12} /> {woLabel(t, wo)}
    </span>
  );
};

/* ── QuickStat ──────────────────────────────────────────────── */
const QuickStat = ({ icon: Icon, label, value, color, bg }) => (
  <div className="od-quick-stat" style={{ '--qs-color': color, '--qs-bg': bg }}>
    <div className="od-quick-stat-icon"><Icon width={18} height={18} /></div>
    <div className="od-quick-stat-body">
      <span className="od-quick-stat-value">{value}</span>
      <span className="od-quick-stat-label">{label}</span>
    </div>
  </div>
);

/* ── InfoRow ────────────────────────────────────────────────── */
const InfoRow = ({ icon: Icon, label, value, mono, accent }) => (
  <div className="od-info-row">
    <Icon width={15} height={15} className="od-info-icon" style={accent ? { color: accent } : undefined} />
    <span className="od-info-label">{label}</span>
    <span className={`od-info-value${mono ? ' mono' : ''}`}>{value || '—'}</span>
  </div>
);

/* ══════════════════════════════════════════════════════════════
   Main Component
   ══════════════════════════════════════════════════════════════ */
/*
 * mode — 'work-order' (/work-orders/:id) or 'job-card' (/job-cards/:id, the
 * Job Cards module). Two modules, one job (client meeting, 3 Nov 2026,
 * point 6): the work order is Steps 1–3 and reads "Completed" once its main
 * job card opens; the job carries on on the job card page, Steps 4–7. Both
 * are keyed by the work order's id. A job without a job card (older jobs)
 * shows all seven steps here.
 */
export default function WorkOrderDetail({ mode = 'work-order' }) {
  const { t } = useTranslation();
  const { id } = useParams();
  const jobCardMode = mode === 'job-card';
  const navigate = useNavigate();
  const { user, workshop } = useContext(AuthContext);
  // A technician works from My Jobs, which opens this job's card for them:
  // this staff page shows prices and makes staff calls they would be refused.
  const technician = isTechnician(user);

  const cur = workshop?.currency || 'AED';
  const fmtAED = (v) => fmtCurrency(v, cur);

  const [order, setOrder] = useState(null);
  const [mechanics, setMechanics] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusNote, setStatusNote] = useState('');
  const [newStatus, setNewStatus] = useState('');
  const [savingStatus, setSavingStatus] = useState(false);
  const [statusError, setStatusError] = useState('');
  const [approvalChannel, setApprovalChannel] = useState('in_person');
  const [approvalNote, setApprovalNote] = useState('');
  const [savingApproval, setSavingApproval] = useState(false);
  const [approvalError, setApprovalError] = useState('');
  const [showReassign, setShowReassign] = useState(false);
  const [reassignMechanic, setReassignMechanic] = useState('');
  const [reassigning, setReassigning] = useState(false);
  const [assignError, setAssignError] = useState('');
  const [copied, setCopied] = useState(false);
  const [activeTab, setActiveTab] = useState('overview');
  // What the workflow section loaded (job cards, estimate, who is next):
  // the Work Order page lists the job cards and the estimate from it.
  const [wf, setWf] = useState(null);
  // The job's own tabs (owner, 30 Nov 2026), in the address (?tab=) so Back and
  // a shared link keep them: Work order · Job cards · Estimates · Technical
  // report · Warranty claims (· Fleet intake). The first two are the two
  // pages of the job; the others show this job's records on either page.
  const [params, setParams] = useSearchParams();
  const mainTab = jobCardMode ? 'job-cards' : 'work-order';
  const asked = params.get('tab');
  // The Storekeeper opens a job on its Parts tab (9 Dec 2026).
  const isStore = ['part_advisor', 'storekeeper'].includes(user?.role) || ['part_advisor', 'storekeeper'].includes(user?.role_slug);
  const jobTab = ['work-order', 'job-cards', 'estimates', 'parts', 'technical', 'warranty', 'fleet', 'timeline', 'items'].includes(asked) ? asked
    : (isStore && !jobCardMode ? 'parts' : mainTab);
  const selectJobTab = (key) => {
    if (key === 'work-order' && jobCardMode) { navigate(`/work-orders/${id}`); return; }
    const next = new URLSearchParams(params);
    if (key === mainTab && !isStore) next.delete('tab'); else next.set('tab', key);
    setParams(next);
  };
  const [claims, setClaims] = useState(null);
  const [claimsError, setClaimsError] = useState('');

  // No job card before the customer approves (9 Dec 2026): a job card link
  // opened early shows the work order instead.
  useEffect(() => {
    if (!jobCardMode || !wf) return;
    if (!(wf.job_cards || []).some(c => !c.parent_job_card_id && c.converted_at)) navigate(`/work-orders/${id}`, { replace: true });
  }, [jobCardMode, wf, id, navigate]);

  /* ── Customer journey + follow-up call state ── */
  const [followUp, setFollowUp] = useState(null);

  // The courier packages / multi-stop tabs, their map and their API calls
  // are gone: those endpoints were removed with the delivery product.
  useEffect(() => {
    if (technician) { navigate(`/mechanic?wo=${encodeURIComponent(id)}`, { replace: true }); return; }
    setWf(null); fetchOrder(); fetchMechanics(); fetchFollowUp(); fetchClaims();
  }, [id, technician]); // eslint-disable-line react-hooks/exhaustive-deps

  // The job's warranty claims (the Warranty claims tab), for those who may see them.
  const fetchClaims = async () => {
    setClaims(null); setClaimsError('');
    if (!hasModule(user, 'warranty-claims')) { setClaims([]); return; }
    try {
      const r = await api.get(`/warranty-claims?work_order_id=${id}`);
      if (r.success) setClaims(r.warrantyClaims || []);
      else { setClaims([]); setClaimsError(r.message || ''); }
    } catch { setClaims([]); setClaimsError(t('jobTabs.claims_failed', 'Could not load the warranty claims.')); }
  };

  // A network error used to leave the skeleton up forever (setLoading(false)
  // never ran), and any failure other than 404 showed "not found".
  const [loadError, setLoadError] = useState('');
  // quiet: refresh in place (after a workflow action) instead of swapping
  // the whole page for the loading skeleton.
  const fetchOrder = async (quiet = false) => {
    if (quiet !== true) setLoading(true);
    setLoadError('');
    try {
      const r = await api.get(`/work-orders/${id}`);
      if (r.success) setOrder(r.data);
      else if (r.status !== 404) setLoadError(r.message || 'Could not load this job card.');
    } catch {
      setLoadError('Network error — check the connection and try again.');
    } finally {
      setLoading(false);
    }
  };
  const fetchMechanics = async () => { const r = await api.get('/mechanics?limit=500'); if (r.success) setMechanics((r.data || []).filter(d => d.is_active)); };

  const fetchFollowUp = async () => {
    try { const r = await api.get(`/customer-feedback?work_order_id=${id}`); if (r.success) setFollowUp(r.data?.[0] || null); } catch {}
  };
  const updateFollowUp = async (status) => {
    if (!followUp) return;
    try { const r = await api.patch(`/customer-feedback/${followUp.id}`, { status }); if (r.success) setFollowUp(r.data); } catch {}
  };

  const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';
  const openPdf = (url) => {
    const token = localStorage.getItem('auth_token');
    fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => { if (r.status === 401) { localStorage.removeItem('auth_token'); window.location.href = '/login'; throw new Error('Session expired'); } if (!r.ok) throw new Error('Failed'); return r.blob(); })
      .then(blob => { const u = URL.createObjectURL(blob); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000); })
      .catch(e => console.error('PDF error:', e));
  };
  // The printed job sheet (A6, with the customer's QR code).
  const printJobSheet = () => openPdf(`${API_BASE_URL}/work-orders/${id}/label`);

  const handleStatusUpdate = async () => {
    if (!newStatus) return;
    setSavingStatus(true); setStatusError('');
    try {
      const r = await api.patch(`/work-orders/${id}/status`, { status: newStatus, note: statusNote });
      if (r.success) { setNewStatus(''); setStatusNote(''); fetchOrder(); }
      else setStatusError(r.message || 'Could not update the status.');
    } catch { setStatusError('Could not update the status.'); }
    setSavingStatus(false);
  };
  // Process step 6: the customer's agreement, recorded before work starts.
  const handleRecordApproval = async () => {
    setSavingApproval(true); setApprovalError('');
    try {
      const r = await api.patch(`/work-orders/${id}/customer-approval`, { channel: approvalChannel, note: approvalNote.trim() || undefined });
      if (r.success) { setApprovalNote(''); setStatusError(''); fetchOrder(); }
      else setApprovalError(r.message || 'Could not record the approval.');
    } catch { setApprovalError('Could not record the approval.'); }
    setSavingApproval(false);
  };
  // Step 6: the Team Leader assigns the technician. Same guarded route as
  // the workflow panel (job.assign), not the unguarded /job-assignment one.
  const handleReassign = async () => {
    if (!reassignMechanic) return;
    const mechanic = mechanics.find(d => String(d.id) === String(reassignMechanic));
    if (mechanic && mechanic.status === 'busy' && !window.confirm(t('orderDetail.busy_mechanic_warning'))) return;
    setReassigning(true); setAssignError('');
    try {
      const r = await api.patch(`/work-orders/${id}/assign-mechanic`, { mechanic_id: Number(reassignMechanic) });
      if (r.success) { setShowReassign(false); setReassignMechanic(''); fetchOrder(); fetchMechanics(); }
      else setAssignError(r.message || t('orderDetail.assign_failed', 'Could not assign the technician.'));
    } catch { setAssignError(t('orderDetail.assign_failed', 'Could not assign the technician.')); }
    setReassigning(false);
  };

  // The customer's status page (/service-status/:token); none for older
  // imported jobs without a token.
  const statusLink = customerStatusUrl(order);
  const copyLink = () => { if (!statusLink) return; navigator.clipboard.writeText(statusLink); setCopied(true); setTimeout(() => setCopied(false), 1500); };
  const customerPhone = order?.customer_phone || order?.customer_phone_ref || '';
  // The stage in customer words, the car, the job card and the status link.
  const sendWhatsApp = () => shareViaWhatsApp(waPhone(customerPhone), buildStatusMessage({ t, wo: order, link: statusLink, workshopName: workshop?.name }));

  // Cancel / Reopen for the roles allowed to; a manager's Override status.
  const closed = ['completed', 'cancelled'].includes(order?.status);
  const mayCancel = !closed && canSetStatus(user, 'cancelled');
  const mayReopen = order?.status === 'cancelled' && canSetStatus(user, 'pending');
  const overrides = isManager(user)
    ? (NEXT_STATUSES[order?.status] || []).filter(s => s !== 'accepted' && s !== 'cancelled' && order?.status !== 'cancelled' && canSetStatus(user, s))
    : [];
  const actionLabel = s => s === 'cancelled' ? t('orders.actions.cancel_order')
    : (s === 'pending' && order?.status === 'cancelled') ? t('orders.reopen', 'Reopen')
    : t('orderDetail.mark_as', { status: woLabel(t, s) });

  if (technician) return null;

  /* ══ LOADING ══ */
  if (loading) return (
    <div className="page-container">
      <div className="od-loading">
        <div className="skeleton-pulse" style={{ height: 40, width: 200, borderRadius: 8 }} />
        <div className="skeleton-pulse" style={{ height: 300, borderRadius: 12, marginTop: 20 }} />
      </div>
    </div>
  );

  if (!order && loadError) return (
    <div className="page-container">
      <div className="ord-empty">
        <WarningTriangle width={48} height={48} />
        <h3>{loadError}</h3>
        <button className="module-btn module-btn-primary" onClick={fetchOrder}>{t('common.retry', 'Try again')}</button>
      </div>
    </div>
  );

  if (!order) return (
    <div className="page-container">
      <div className="ord-empty">
        <ClipboardCheck width={48} height={48} />
        <h3>{t("orderDetail.order_not_found")}</h3>
        <button className="module-btn module-btn-primary" onClick={() => navigate(jobCardMode ? '/job-cards' : '/work-orders')}><ArrowLeft width={15} height={15} /> {jobCardMode ? t('jobCards.back', 'Job cards') : t('orderDetail.back_to_orders')}</button>
      </div>
    </div>
  );

  const jcNumber = order.main_job_card_number || null;
  // The work order's part is done once the job card is open; the job itself
  // is still open until it is closed or cancelled.
  const intakeDone = !jobCardMode && !!jcNumber && !['cancelled', 'completed'].includes(order.status);
  const heroBadge = intakeDone ? (wf?.main_job_card?.stopped_at ? 'wo_stopped' : 'wo_intake_done') : order;
  const range = jobCardMode ? [4, 7] : jcNumber ? [1, 3] : [1, 7];
  // The Work Order page with a job card: the summary reads the estimate and
  // the job cards, not the work order's own total (AED 0.00 until invoiced).
  const woSummary = !!jcNumber;
  const est = wf?.estimate || null;
  const EST_WORDS = {
    draft: t('progress.est_draft', 'Being priced'), sent_to_customer: t('progress.est_sent', 'With customer'),
    partially_approved: t('progress.est_partial', 'Partly approved'), approved: t('progress.est_approved', 'Approved'),
    converted: t('progress.est_approved', 'Approved'), rejected: t('progress.est_rejected', 'Rejected'), expired: t('progress.est_expired', 'Expired'),
  };
  // A job card is shown from the customer's approval (9 Dec 2026).
  const cards = (wf?.job_cards || []).filter(c => c.parent_job_card_id || c.converted_at);
  // The job card page's badge is the job card's own status (it read the work
  // order's "Checked in" while the job waited on the customer).
  const mainCardRow = cards.find(c => !c.parent_job_card_id) || null;
  const jcBadge = jobCardMode && mainCardRow && !['completed', 'cancelled'].includes(order.status)
    ? (mainCardRow.stopped_at_inspection_at ? 'wo_stopped' : mainCardRow.status) : null;
  const cardsOpen = cards.filter(c => !['qc_passed', 'ready_for_billing', 'billed', 'cancelled'].includes(c.status) && !c.stopped_at_inspection_at).length;
  const amountShown = parseFloat(order.total_amount) > 0 ? order.total_amount : est ? est.total_amount : null;
  const customerLine = [order.entity_name, order.customer_name || order.customer_name_ref || order.company_name].filter(Boolean)
    .filter((v, i, a) => a.indexOf(v) === i).join(' · ');
  const vehicleLine = [order.vehicle_make, order.vehicle_model].filter(Boolean).join(' ');

  // The job card page: the Team Leader assigns the technicians right here
  // (owner, 30 Nov 2026: "can we have job assignment inside the job card?")
  // — the assignment panel is in Step 6 of the workflow below.
  const canAssignHere = jobCardMode && canDo(user, 'job.assign') && wf?.current_step === 6 && !closed;
  const goAssign = () => {
    const el = document.querySelector('.od-compact .jt') || document.querySelector('.od-compact .wf-assign') || document.querySelector('.od-compact .wf-panel');
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const notesParsed = parseSrcNotes(order.notes);
  const approvedVia = { estimate: t('orderDetail.via_link', 'through the estimate link'), in_person: t('orderDetail.via_person', 'in person'),
    phone: t('orderDetail.via_phone', 'by phone'), written: t('orderDetail.via_written', 'in writing') }[order.customer_approval_channel] || order.customer_approval_channel;
  const Fact = ({ label, children }) => (children === null || children === undefined || children === '' ? null : (
    <div className="odc-row"><span className="odc-k">{label}</span><span className="odc-v">{children}</span></div>
  ));

  return (
    <div className="page-container od-modern od-compact">

      <JobTabs label={t('jobTabs.label', { n: order.work_order_number, defaultValue: 'Job {{n}}' })} active={jobTab} onSelect={selectJobTab}
        tabs={[
          { key: 'work-order', label: t('jobTabs.work_order', 'Work order') },
          { key: 'job-cards', label: t('jobTabs.job_cards', 'Job cards'), n: cards.length },
          { key: 'estimates', label: t('jobTabs.estimates', 'Estimates'), n: (wf?.estimates || []).length },
          { key: 'parts', label: t('jobTabs.parts', 'Parts'), n: (wf?.parts_waiting || 0) + (wf?.estimate?.status === 'draft' ? (wf?.estimate?.pricing?.unpricedParts || 0) : 0) },
          { key: 'technical', label: t('jobTabs.technical', 'Technical report'), n: wf?.technical_inspection ? 1 : 0 },
          ...(hasModule(user, 'warranty-claims') ? [{ key: 'warranty', label: t('jobTabs.warranty', 'Warranty claims'), n: (claims || []).length }] : []),
          ...(wf?.work_order?.fleet_intake_id ? [{ key: 'fleet', label: t('jobTabs.fleet', 'Fleet intake'), n: 1 }] : []),
          { key: 'timeline', label: t('orderDetail.tab_timeline', 'Timeline'), n: order.status_logs?.length || 0 },
          { key: 'items', label: t('orderDetail.tab_items', 'Items'), n: order.items?.length || 0 },
        ]} />

      {/* ═══ One compact header: who, which car, where the job stands, the actions (owner, 30 Nov 2026: "everything in one screen") ═══ */}
      <header className="odc-head">
        <div className="odc-top">
          <button className="odc-back" onClick={() => navigate(jobCardMode ? '/job-cards' : '/work-orders')}
            aria-label={jobCardMode ? t('jobCards.back', 'Job cards') : t('orderDetail.orders_back')} title={jobCardMode ? t('jobCards.back', 'Job cards') : t('orderDetail.orders_back')}>
            <ArrowLeft width={17} height={17} />
          </button>
          <div className="odc-id">
            <div className="odc-title">
              <h1>{jobCardMode && jcNumber ? jcNumber : order.work_order_number}</h1>
              {jcBadge && jcBadge !== 'wo_stopped' ? (() => {
                const tone = jcTone(jcBadge); const Icon = tone.icon;
                return <span className="ord-status-badge" style={{ background: tone.bg, color: tone.color }}><Icon width={12} height={12} /> {jcLabel(t, jcBadge)}</span>;
              })() : <StatusBadge wo={jcBadge || heroBadge} />}
            </div>
            <div className="odc-sub">
              {jobCardMode ? (
                <>
                  {jcNumber && <strong>{order.main_job_card_converted_at ? t('workflow.main_card', 'Main job card') : t('workflow.inspection_card', 'Inspection job card')}</strong>}
                  {jcNumber && ' · '}
                  {t('jobCards.of_work_order', 'Work order')}{' '}
                  {hasModule(user, 'work-orders')
                    ? <button type="button" className="od-link-btn" onClick={() => navigate(`/work-orders/${id}`)}>{order.work_order_number}</button>
                    : <strong>{order.work_order_number}</strong>}
                  {(customerLine || order.vehicle_plate_number) && ' · '}
                </>
              ) : null}
              {customerLine}
              {(order.vehicle_plate_number || vehicleLine) && <>{customerLine ? ' · ' : ''}{order.vehicle_plate_number && <strong>{order.vehicle_plate_number}</strong>}{vehicleLine ? ` ${vehicleLine}` : ''}</>}
            </div>
          </div>
          <div className="odc-actions">
            {canAssignHere && (
              <button className="odc-primary" onClick={goAssign}><Group width={15} height={15} /> {t('orderDetail.assign_here', 'Assign technicians')}</button>
            )}
            <button className="od-icon-action" onClick={fetchOrder} title={t('orderDetail.refresh')} aria-label={t('orderDetail.refresh')}><Refresh width={15} height={15} /></button>
            {statusLink && <>
              <button className="od-icon-action" onClick={copyLink} title={t('orders.copy_customer_link', 'Copy customer link')} aria-label={t('orders.copy_customer_link', 'Copy customer link')}>
                <Copy width={15} height={15} />
                {copied && <span className="od-copied-toast">{t('orderDetail.copied')}</span>}
              </button>
              <a href={statusLink} target="_blank" rel="noreferrer" className="od-icon-action" title={t('orders.open_customer_page', 'Open the customer\'s status page')} aria-label={t('orders.open_customer_page', 'Open the customer\'s status page')}><OpenNewWindow width={15} height={15} /></a>
            </>}
            <button className="od-icon-action" onClick={printJobSheet} title={t('orders.print_job_sheet', 'Print job sheet')} aria-label={t('orders.print_job_sheet', 'Print job sheet')}><Printer width={15} height={15} /></button>
            {customerPhone && (
              <button className="od-icon-action wa" onClick={sendWhatsApp} title={t('orders.actions.share_whatsapp', 'Share via WhatsApp')} aria-label={t('orders.actions.share_whatsapp', 'Share via WhatsApp')}>
                <WhatsAppIcon width={15} height={15} color="#fff" />
              </button>
            )}
          </div>
        </div>
        <div className="odc-facts">
          {woSummary ? <>
            <span className="odc-fact is-money">
              <b>{amountShown != null ? fmtAED(amountShown) : '·'}</b>
              {parseFloat(order.total_amount) > 0 ? t('orderDetail.total_short', 'total')
                : est ? (EST_WORDS[est.status] || est.status) : t('orderDetail.estimate_none', 'No estimate yet')}
            </span>
            <span className="odc-fact"><b>{t('orderDetail.cards_n', { count: cards.length, defaultValue: cards.length === 1 ? '{{count}} job card' : '{{count}} job cards' })}</b>
              {cards.length ? (cardsOpen ? t('orderDetail.cards_open', { n: cardsOpen, defaultValue: '{{n}} still open' }) : t('orderDetail.cards_done', 'All done')) : null}</span>
          </> : (
            <span className="odc-fact is-money"><b>{fmtAED(order.billing_basis === 'itemised' ? order.total_amount : order.service_fee)}</b>{t('orderDetail.total_short', 'total')}</span>
          )}
          <span className="odc-fact"><CreditCard width={13} height={13} /> {paymentLabel(t, order.payment_method)}</span>
          <span className="odc-fact is-muted"><Clock width={13} height={13} /> {fmtDatetime(order.created_at)}</span>
          {order.completed_at && <span className="odc-fact is-muted"><Check width={13} height={13} /> {t('orders.drawer.closed', 'Closed:')} {fmtDatetime(order.completed_at)}</span>}
          {jobTypesOf(order).map(jt => <span key={jt} className="od-meta-chip type">{jobTypeLabel(jt)}</span>)}
          {order.service_bay_name && <span className="od-meta-chip bay">{order.service_bay_name}</span>}
        </div>
      </header>

      {/* This job's records, on their tabs */}
      {jobTab === 'job-cards' && !jobCardMode && <WorkOrderJobCards wf={wf} user={user} />}
      {jobTab === 'estimates' && <EstimatesPanel wf={wf} money={fmtAED} user={user} />}
      {jobTab === 'parts' && <WorkOrderPartsPanel wf={wf} user={user} onChanged={() => fetchOrder(true)} />}
      {jobTab === 'technical' && <TechnicalPanel wf={wf} user={user} />}
      {jobTab === 'warranty' && <WarrantyPanel claims={claims} user={user} error={claimsError} />}
      {jobTab === 'fleet' && <FleetIntakePanel wf={wf} user={user} />}
      {jobTab === 'timeline' && (
        <section className="wojc">
          {!order.status_logs?.length ? <p className="jt-empty">{t('orderDetail.no_history')}</p> : (
            <div className="od-timeline">
              {order.status_logs.map((log, i) => {
                const m = woTone(log.status); const Icon = m.icon; const isLast = i === order.status_logs.length - 1;
                return (
                  <div key={log.id} className={`od-tl-item ${isLast ? 'latest' : ''}`}>
                    <div className="od-tl-dot" style={{ background: m.color }}><Icon width={11} height={11} color="#fff" /></div>
                    {!isLast && <div className="od-tl-line" />}
                    <div className="od-tl-content">
                      <div className="od-tl-header"><span className="od-tl-status" style={{ color: m.color }}>{woLabel(t, log.status)}</span><span className="od-tl-time">{fmtDatetime(log.created_at)}</span></div>
                      {log.note && <p className="od-tl-note">{log.note}</p>}
                      {log.changed_by_name && <span className="od-tl-by">{t('orderDetail.by')} {log.changed_by_name}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
      {jobTab === 'items' && (
        <section className="wojc">
          {!order.items?.length ? <p className="jt-empty">{t('orderDetail.no_items')}</p> : (
            <table className="od-items-table">
              <thead><tr><th>{t('orderDetail.item')}</th><th>{t('orderDetail.qty')}</th><th>{t('orderDetail.unit_price')}</th><th>{t('orderDetail.notes')}</th></tr></thead>
              <tbody>{order.items.map(item => (<tr key={item.id}><td className="od-item-name">{item.name}</td><td>{Number(item.quantity)}</td><td>{fmtAED(item.unit_price)}</td><td className="od-item-notes">{item.notes || '·'}</td></tr>))}</tbody>
            </table>
          )}
        </section>
      )}

      {/* ═══ The job (left) and its facts (right). The workflow stays mounted on every tab: it feeds them. ═══ */}
      <div className="odc-layout" style={jobTab === mainTab ? undefined : { display: 'none' }}>
        <div className="odc-main">
          {!jobCardMode && <WorkOrderJobCards wf={wf} user={user} />}
          {/* The job at a glance: steps, who acts next, jobs & technicians, parts, time, QC (9 Dec 2026) */}
          {jobCardMode && <JobCardOverview wf={wf} canAssign={canDo(user, 'job.assign') && !closed && !!wf?.steps?.[5]?.checks?.[0]?.done}
            onAssign={goAssign} onOpenParts={() => selectJobTab('parts')} />}
          {/* The photos taken at the physical inspection (and at handover), near the top (13 Dec 2026) */}
          <InspectionPhotos workOrderId={id} />
          {/* The car's past job cards in Orbits, the old system, read live (13 Dec 2026) */}
          <OrbitsHistory vin={order.vehicle_vin} plate={order.vehicle_plate_number || order.vehicle_plate} />
          <JobCardWorkflow workOrderId={id} user={user} currency={cur} mechanics={mechanics} workshopName={workshop?.name} onChanged={() => fetchOrder(true)}
            version={`${order.status}|${order.mechanic_id}|${order.updated_at}|${order.customer_approved_at}`} range={range}
            onData={setWf} collapseWhenDone={!jobCardMode} />
          {/* Notes and the status actions sit under the job: the side column stays short. */}
          <div className="odc-pair">
          {(order.description || order.special_instructions || notesParsed.kind !== 'empty') && (
            <section className="odc-box">
              <h3 className="odc-h">{t('orderDetail.section.notes', 'Notes')}</h3>
              {order.description && <p className="odc-note">{order.description}</p>}
              {order.special_instructions && <p className="odc-note is-warn"><WarningTriangle width={13} height={13} /> {order.special_instructions}</p>}
              {notesParsed.kind === 'text' && notesParsed.text && <p className="odc-note">{notesParsed.text}</p>}
              {notesParsed.kind === 'json' && notesParsed.entries.length > 0 && (
                <details className="odc-details">
                  <summary>{t('orderDetail.fin.migration_source', { defaultValue: 'Migration Info' })}</summary>
                  {notesParsed.entries.map(([label, value]) => <Fact key={label} label={label}>{value}</Fact>)}
                </details>
              )}
            </section>
          )}
          {(mayCancel || mayReopen || overrides.length > 0) && (
            <section className="odc-box">
              <h3 className="odc-h">{t('orderDetail.update_status')}</h3>
              <div className="odc-status">
                {mayCancel && <button className={`odc-sbtn is-bad${newStatus === 'cancelled' ? ' is-on' : ''}`} onClick={() => { setStatusError(''); setNewStatus(ns => (ns === 'cancelled' ? '' : 'cancelled')); }}><Prohibition width={13} height={13} /> {t('orders.actions.cancel_order')}</button>}
                {mayReopen && <button className={`odc-sbtn${newStatus === 'pending' ? ' is-on' : ''}`} onClick={() => { setStatusError(''); setNewStatus(ns => (ns === 'pending' ? '' : 'pending')); }}><Undo width={13} height={13} /> {t('orders.reopen', 'Reopen')}</button>}
                {overrides.length > 0 && (
                  <select className="odc-select" value={overrides.includes(newStatus) ? newStatus : ''} onChange={e => { setStatusError(''); setNewStatus(e.target.value); }}
                    aria-label={t('orders.override_status', 'Override status')}>
                    <option value="">{t('orders.override_status', 'Override status')}…</option>
                    {overrides.map(s => <option key={s} value={s}>{woLabel(t, s)}</option>)}
                  </select>
                )}
              </div>
              {newStatus && (
                <div className="odc-status-confirm">
                  <input type="text" className="od-note-input" placeholder={t('orderDetail.add_note')} value={statusNote} onChange={e => setStatusNote(e.target.value)} />
                  <button className="module-btn module-btn-primary" onClick={handleStatusUpdate} disabled={savingStatus}>{savingStatus ? t('orderDetail.saving') : actionLabel(newStatus)}</button>
                </div>
              )}
              {statusError && <div className="od-approval-error">{statusError}</div>}
            </section>
          )}
          </div>
          {((order.photos && order.photos.length > 0) || order.completion_photo_url || order.signature_url) && (
            <section className="wojc">
              <h3 className="odc-h">{t('orderDetail.job_photos', 'Job photos')}</h3>
              <div className="od-photo-grid">
                {(order.photos?.length ? order.photos : order.completion_photo_url ? [{ id: 'c', photo_url: order.completion_photo_url }] : []).map(p => (
                  <figure key={p.id} className="od-photo">
                    <a href={p.photo_url} target="_blank" rel="noopener noreferrer"><img src={p.photo_url} alt={p.caption || t('orderDetail.job_photo', 'Job photo')} /></a>
                    {p.caption && <figcaption>{p.caption}</figcaption>}
                  </figure>
                ))}
              </div>
              {order.signature_url && (
                <a href={order.signature_url} target="_blank" rel="noopener noreferrer">
                  <img className="od-signature" src={order.signature_url} alt={t('orderDetail.handover_signature', 'Customer signature at handover')} />
                </a>
              )}
            </section>
          )}
        </div>

        <aside className="odc-side">
          <section className="odc-box">
            <h3 className="odc-h">{t('orderDetail.section.customer_vehicle', 'Customer & vehicle')}</h3>
            <Fact label={t('orderDetail.name')}>{order.customer_name || order.customer_name_ref || order.company_name}</Fact>
            {order.entity_name && <Fact label={t('orderDetail.entity', 'Entity')}>{order.entity_name}</Fact>}
            <Fact label={t('orderDetail.phone')}>{customerPhone ? (
              <span className="od-phone-row"><a className="mono" href={`tel:${customerPhone}`} dir="ltr">{customerPhone}</a>
                <button className="wa-share-inline sm" onClick={sendWhatsApp} aria-label={t('orders.actions.share_whatsapp', 'Share via WhatsApp')}><WhatsAppIcon width={13} height={13} color="#fff" /></button></span>
            ) : null}</Fact>
            <Fact label={t('orderDetail.email', 'Email')}>{order.customer_email && <span className="odc-trunc" title={order.customer_email}>{order.customer_email}</span>}</Fact>
            <div className="odc-sep" />
            {(order.vehicle_make || order.vehicle_model || order.vehicle_plate_number) ? <>
              <Fact label={t('orderDetail.plate', 'Plate')}>{order.vehicle_plate_number && <span className="mono" dir="ltr">{order.vehicle_plate_number}</span>}</Fact>
              <Fact label={t('orderDetail.vehicle_make_model', 'Make / Model')}>{[order.vehicle_make, order.vehicle_model, order.vehicle_year].filter(Boolean).join(' ')}</Fact>
              <Fact label="VIN">{order.vehicle_vin
                ? <span className="mono" dir="ltr">{order.vehicle_vin}</span>
                : <button type="button" className="od-missing" onClick={() => navigate(`/work-orders/${id}/inspection?type=intake`)}
                    title={t('orderDetail.vin_missing_hint', 'Type it on the physical inspection')}>
                    {t('orderDetail.vin_missing', 'Missing — add it on the inspection')}
                  </button>}</Fact>
              <Fact label={t('orderDetail.odometer', 'Odometer')}>{order.odometer_in != null
                ? <span className="mono" dir="ltr">{Number(order.odometer_in).toLocaleString()} km</span>
                : <button type="button" className="od-missing" onClick={() => navigate(`/work-orders/${id}/inspection?type=intake`)}>
                    {t('orderDetail.odo_missing', 'Missing — add it on the inspection')}
                  </button>}</Fact>
            </> : <p className="odc-muted">{t('orderDetail.no_vehicle', 'No vehicle on this work order yet — add it in Step 2.')}</p>}
            <div className="odc-links">
              {[['intake', 'intake_inspection_at', t('orderDetail.physical_inspection', 'Physical inspection')], ['joint', 'joint_inspection_at', t('orderDetail.joint_inspection_short', 'Handover inspection')]].map(([type, col, label]) => (
                <button key={type} className={`odc-link${order[col] ? ' is-done' : ''}`} onClick={() => navigate(`/work-orders/${id}/inspection?type=${type}`)}
                  title={order[col] ? fmtDatetime(order[col]) : undefined}>
                  {order[col] ? <Check width={12} height={12} /> : <Eye width={12} height={12} />} {label}
                </button>
              ))}
            </div>
          </section>

          <section className="odc-box">
            <h3 className="odc-h">{t('orderDetail.section.job', 'Job')}</h3>
            <Fact label={t('orderDetail.advisor', 'Service Advisor')}>{order.service_advisor_name}</Fact>
            <Fact label={t('orderDetail.technician', 'Technician')}>{order.mechanic_name || <span className="odc-muted">{t('workflow.unassigned', 'Not assigned')}</span>}</Fact>
            <Fact label={t('orderDetail.parts_accepted', 'Parts accepted')}>{PART_CATEGORIES.filter(c => prefList(order.parts_preference).includes(c.value)).map(c => c.label).join(' · ') || null}</Fact>
            {order.billing_basis === 'itemised' && (
              <Fact label={t('orderDetail.customer_approval', 'Customer approval')}>
                {order.customer_approved_at
                  ? <span className="odc-ok" title={`${approvedVia}, ${fmtDatetime(order.customer_approved_at)}`}>✓ {new Date(order.customer_approved_at).toLocaleDateString('en-AE', { day: '2-digit', month: 'short' })}</span>
                  : <span className="odc-warn">{t('orderDetail.approval_waiting', 'Waiting for the customer')}</span>}
              </Fact>
            )}
            {followUp && (
              <Fact label={t('orderDetail.follow_up', 'Follow-up call')}>
                {followUp.status === 'scheduled' ? fmtDatetime(followUp.scheduled_at) : followUp.status === 'completed' ? `✓ ${fmtDatetime(followUp.completed_at)}` : followUp.status}
                {['scheduled', 'attempted'].includes(followUp.status) && (
                  <span className="odc-mini">
                    <button onClick={() => updateFollowUp('completed')}>{t('orderDetail.fu_done', 'Done')}</button>
                    <button onClick={() => updateFollowUp('attempted')}>{t('orderDetail.fu_no_answer', 'No answer')}</button>
                    <button onClick={() => updateFollowUp('skipped')}>{t('orderDetail.fu_skip', 'Skip')}</button>
                  </span>
                )}
              </Fact>
            )}
          </section>

          <section className="odc-box">
            <h3 className="odc-h">{t('orderDetail.section.financial', 'Amounts')}</h3>
            {order.billing_basis === 'itemised' ? <>
              <Fact label={t('orderDetail.fin.items_total', { defaultValue: 'Parts & services' })}>{fmtAED(order.cash_amount)}</Fact>
              {parseFloat(order.service_fee) > 0 && <Fact label={t('orderDetail.fin.labour_fee', { defaultValue: 'Labour / service fee' })}>{fmtAED(order.service_fee)}</Fact>}
            </> : <Fact label={t('orderDetail.fin.subtotal')}>{fmtAED(order.service_fee)}</Fact>}
            {parseFloat(order.discount) > 0 && <Fact label={t('orderDetail.fin.discount')}>- {fmtAED(order.discount)}</Fact>}
            {parseFloat(order.vat_amount) > 0 && <Fact label={`${t('orderDetail.fin.vat')} (${order.vat_rate}%)`}>{fmtAED(order.vat_amount)}</Fact>}
            <div className="odc-row is-total"><span className="odc-k">{t('orderDetail.fin.total')}</span><span className="odc-v">{fmtAED(order.total_amount)}</span></div>
            {est && parseFloat(order.total_amount) <= 0 && (
              <div className="odc-row"><span className="odc-k">{t('orderDetail.estimate_label', 'Estimate')}</span><span className="odc-v">{fmtAED(est.total_amount)} · {EST_WORDS[est.status] || est.status}</span></div>
            )}
          </section>


        </aside>
      </div>
    </div>
  );
}
