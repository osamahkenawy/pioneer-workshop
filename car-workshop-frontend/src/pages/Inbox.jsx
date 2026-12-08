/**
 * Inbox — the customer channels inbox (WS2 demo, 23 Nov 2026).
 *
 * WhatsApp, Instagram, Facebook Messenger, the website, phone calls and
 * e-mail in one place (backend routes/inbox.js, lib/channel-inbox.js).
 *
 *   left   — conversations: channel, status, unread and "mine" filters, search
 *   middle — the thread: bubbles with delivery ticks, quick templates,
 *            internal notes, assign, open / pending / closed
 *   right  — the customer it is matched to (or link / create one), their
 *            cars and open jobs (send the status, the estimate link, "ready
 *            for collection"), the booking, the enquiry and the complaint
 *
 * An enquiry is made with the Customers module's API (POST /enquiries: the
 * customer and the work order come with it), a booking with the Bookings
 * dialog (available slots), a complaint with POST /disputes; the inbox only
 * links the conversation to what was made.
 *
 * Connectors run in sandbox: replies are simulated (sent → delivered → read)
 * and every screen says so. A manager can "Simulate incoming message" for
 * the demo; it goes through the same code as Meta's webhook.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Whatsapp, Instagram, Facebook, Globe, Phone, Mail, Search, Send, Check, DoubleCheck, WarningCircle, Xmark,
  User, UserPlus, Calendar, Car, Tools, Notes, Flash, Refresh, NavArrowLeft, Page, Megaphone, ChatLines,
  WarningTriangle, Clock, Plus, Link as LinkIcon, Antenna, SidebarExpand,
} from 'iconoir-react';
import api from '../lib/api';
import { AuthContext } from '../context/AuthContext';
import { isManager } from '../lib/modules';
import { getSocket } from '../lib/socketClient';
import CustomerPicker from '../components/CustomerPicker';
import BookAppointmentModal from '../components/BookAppointmentModal';
import { MakeSelect, ModelSelect } from '../components/MakeModelSelect';
import { PART_CATEGORIES, prefList } from '../lib/intakeOptions';
import './Inbox.css';
import { serverTime } from '../lib/serverTime';

/* ── Channels ─────────────────────────────────────────────────────── */
export const CHANNEL_META = {
  whatsapp:  { label: 'WhatsApp',  Icon: Whatsapp,  color: '#128c4a', bg: '#e7f8ee' },
  instagram: { label: 'Instagram', Icon: Instagram, color: '#c1358a', bg: '#fcebf5' },
  facebook:  { label: 'Facebook',  Icon: Facebook,  color: '#1877f2', bg: '#e8f0fe' },
  website:   { label: 'Website',   Icon: Globe,     color: '#0e7490', bg: '#e4f5f8' },
  phone:     { label: 'Phone',     Icon: Phone,     color: '#6d28d9', bg: '#f1ebff' },
  email:     { label: 'E-mail',    Icon: Mail,      color: '#b45309', bg: '#fdf2e2' },
};
const CHANNEL_KEYS = Object.keys(CHANNEL_META);
const STATUS_META = {
  open:    { label: 'Open',    tone: 'blue' },
  pending: { label: 'Pending', tone: 'amber' },
  closed:  { label: 'Closed',  tone: 'slate' },
};
const EMIRATES = ['Abu Dhabi', 'Dubai', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah'];
const SOURCE_CHANNELS = {
  owned_repeat: 'Owned & repeat', search_discovery: 'Search & discovery',
  passing_local: 'Passing & local', partner_referred: 'Partner & referred',
};
const PAYERS = { self_pay: 'Self-pay', insurance: 'Insurance', corporate: 'Corporate', fleet: 'Fleet' };
const COMPLAINT_CHANNEL = { whatsapp: 'whatsapp', email: 'email', phone: 'phone', website: 'portal', instagram: 'portal', facebook: 'portal' };

/* ── Small helpers ────────────────────────────────────────────────── */
const toDate = s => (s ? serverTime(s) : null);
const sameDay = (a, b) => a && b && a.toDateString() === b.toDateString();
function listTime(s) {
  const d = toDate(s); if (!d || Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (sameDay(d, now)) return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return 'Yesterday';
  if (now - d < 6 * 86400000) return d.toLocaleDateString('en-GB', { weekday: 'short' });
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
const clock = s => { const d = toDate(s); return d ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : ''; };
function dayLabel(s) {
  const d = toDate(s); if (!d) return '';
  const now = new Date(); const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return 'Today';
  if (sameDay(d, y)) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
}
const initials = s => String(s || '?').replace(/^@/, '').split(/[\s._-]+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
const contactName = c => c.customer_name || c.contact_name || c.contact_handle || c.contact_phone || c.contact_email || 'Unknown';
const apptWhen = a => (a ? `${dayLabel(String(a.appointment_date).slice(0, 10))} · ${String(a.appointment_time || '').slice(0, 5)}` : '');
const money = v => (v == null ? '' : `AED ${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

export function ChannelBadge({ channel, size = 'sm' }) {
  const m = CHANNEL_META[channel] || CHANNEL_META.website;
  const { Icon } = m;
  return (
    <span className={`ibx-ch ibx-ch-${channel} ibx-ch-${size}`} title={m.label}>
      <Icon width={size === 'lg' ? 16 : 12} height={size === 'lg' ? 16 : 12} strokeWidth={2} />
      {size !== 'dot' && <span>{m.label}</span>}
    </span>
  );
}

function Avatar({ conv, size = 38 }) {
  const m = CHANNEL_META[conv.channel] || CHANNEL_META.website;
  const { Icon } = m;
  return (
    <span className="ibx-avatar" style={{ width: size, height: size }}>
      <span className="ibx-avatar-txt">{initials(contactName(conv))}</span>
      <span className={`ibx-avatar-ch ibx-ch-${conv.channel}`}><Icon width={10} height={10} strokeWidth={2.2} /></span>
    </span>
  );
}

function SandboxBadge({ title }) {
  const { t } = useTranslation();
  return (
    <span className="ibx-sandbox" title={title || t('inbox.sandbox_hint', 'Simulated connector — no message leaves the system. Real credentials plug in without changing this screen.')}>
      <Antenna width={12} height={12} strokeWidth={2} /> {t('inbox.sandbox', 'Sandbox')}
    </span>
  );
}

function Ticks({ m }) {
  const { t } = useTranslation();
  if (m.direction !== 'out') return null;
  const s = m.delivery_status;
  if (s === 'failed') return <span className="ibx-tick failed" title={m.error || ''}><WarningCircle width={13} height={13} /> {t('inbox.failed', 'Failed')}</span>;
  if (s === 'read') return <span className="ibx-tick read" title={t('inbox.read', 'Read')}><DoubleCheck width={15} height={15} strokeWidth={2} /></span>;
  if (s === 'delivered') return <span className="ibx-tick" title={t('inbox.delivered', 'Delivered')}><DoubleCheck width={15} height={15} strokeWidth={2} /></span>;
  return <span className="ibx-tick" title={t('inbox.sent', 'Sent')}><Check width={14} height={14} strokeWidth={2} /></span>;
}

function Modal({ title, icon, onClose, children, footer, wide }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="ibx-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className={`ibx-modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        <div className="ibx-modal-head">
          <h2>{icon}{title}</h2>
          <button type="button" className="ibx-icon-btn" onClick={onClose} aria-label="Close"><Xmark width={16} height={16} /></button>
        </div>
        <div className="ibx-modal-body">{children}</div>
        {footer && <div className="ibx-modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

const Field = ({ label, children, hint, span }) => (
  <label className={`ibx-field ${span ? 'span' : ''}`}>
    <span className="ibx-field-label">{label}</span>
    {children}
    {hint && <span className="ibx-field-hint">{hint}</span>}
  </label>
);

/* ══════════════════════════════════════════════════════════════════ */
export default function Inbox() {
  const { t } = useTranslation();
  const { user } = useContext(AuthContext);
  const manager = isManager(user);

  const [filters, setFilters] = useState({ channel: '', status: 'active', unread: false, mine: false, search: '' });
  const [searchText, setSearchText] = useState('');
  const [list, setList] = useState([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [counts, setCounts] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [staff, setStaff] = useState([]);
  const [toast, setToast] = useState(null);
  const [dialog, setDialog] = useState(null); // 'simulate' | 'call' | 'enquiry' | 'customer' | 'complaint' | 'book'
  const [panelOpen, setPanelOpen] = useState(false); // the side panel on tablets
  const [draft, setDraft] = useState({ text: '', templateKey: null, note: false });
  const [sending, setSending] = useState(false);
  const toastTimer = useRef(null);
  const listReq = useRef(0);
  const detailReq = useRef(0);

  const flash = useCallback((message, tone = 'ok') => {
    setToast({ message, tone });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4200);
  }, []);

  // Search: typed text applies after a pause.
  useEffect(() => {
    const id = setTimeout(() => setFilters(f => (f.search === searchText.trim() ? f : { ...f, search: searchText.trim() })), 300);
    return () => clearTimeout(id);
  }, [searchText]);

  const loadList = useCallback(async () => {
    const req = ++listReq.current;
    const qs = new URLSearchParams({ status: filters.status, limit: '200' });
    if (filters.channel) qs.set('channel', filters.channel);
    if (filters.unread) qs.set('unread', '1');
    if (filters.mine) qs.set('assigned', 'me');
    if (filters.search) qs.set('search', filters.search);
    try {
      const [r, c] = await Promise.all([api.get(`/inbox/conversations?${qs}`), api.get('/inbox/counts')]);
      if (req !== listReq.current) return;
      if (r?.success) { setList(r.data || []); setListError(''); } else setListError(r?.message || t('inbox.load_failed', 'Could not load the inbox.'));
      if (c?.success) setCounts(c.data);
    } catch {
      if (req === listReq.current) setListError(t('inbox.network', 'Network error — retrying.'));
    } finally {
      if (req === listReq.current) setListLoading(false);
    }
  }, [filters, t]);

  const loadDetail = useCallback(async (id = selectedId, { quiet = false } = {}) => {
    if (!id) { setDetail(null); return; }
    const req = ++detailReq.current;
    if (!quiet) setDetailLoading(true);
    try {
      const r = await api.get(`/inbox/conversations/${id}`);
      if (req !== detailReq.current) return;
      if (r?.success) setDetail(r.data);
      else if (!quiet) flash(r?.message || t('inbox.open_failed', 'Could not open the conversation.'), 'error');
    } catch { /* the next poll tries again */ } finally {
      if (req === detailReq.current) setDetailLoading(false);
    }
  }, [selectedId, flash, t]);

  useEffect(() => { setListLoading(true); loadList(); }, [loadList]);
  useEffect(() => { api.get('/inbox/staff').then(r => r?.success && setStaff(r.data || [])).catch(() => {}); }, []);

  // Open a conversation: load it, mark it read.
  const select = useCallback(async (id) => {
    setSelectedId(id);
    setDraft({ text: '', templateKey: null, note: false });
    setDetail(null);
    await loadDetail(id);
    const row = list.find(c => c.id === id);
    if (!row || row.unread_count > 0) {
      api.post(`/inbox/conversations/${id}/read`).then(() => {
        setList(l => l.map(c => (c.id === id ? { ...c, unread_count: 0 } : c)));
        api.get('/inbox/counts').then(c => c?.success && setCounts(c.data)).catch(() => {});
      }).catch(() => {});
    }
  }, [list, loadDetail]);

  // Live: the socket says something changed; polling covers a dropped socket.
  const refreshTimer = useRef(null);
  const refreshSoon = useCallback((convId) => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => {
      loadList();
      if (selectedId && (!convId || convId === selectedId)) loadDetail(selectedId, { quiet: true });
    }, 250);
  }, [loadList, loadDetail, selectedId]);
  useEffect(() => {
    let socket;
    try { socket = getSocket(); } catch { return undefined; }
    const on = payload => refreshSoon(payload?.conversation_id);
    socket.on('inbox:update', on);
    return () => socket.off('inbox:update', on);
  }, [refreshSoon]);
  const pendingTicks = !!detail?.messages?.some(m => m.direction === 'out' && ['sent', 'delivered'].includes(m.delivery_status)
    && Date.now() - (toDate(m.created_at)?.getTime() || 0) < 60000);
  useEffect(() => {
    const id = setInterval(() => {
      loadList();
      if (selectedId) loadDetail(selectedId, { quiet: true });
    }, pendingTicks ? 3000 : 12000);
    return () => clearInterval(id);
  }, [loadList, loadDetail, selectedId, pendingTicks]);

  // Mark read while the conversation is open and a new message arrives.
  const conv = detail?.conversation;
  useEffect(() => {
    if (conv?.id && conv.unread_count > 0 && conv.id === selectedId) {
      api.post(`/inbox/conversations/${conv.id}/read`).then(() => loadList()).catch(() => {});
    }
  }, [conv?.id, conv?.unread_count, selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  const patchConv = useCallback(async (body, okMsg) => {
    if (!selectedId) return null;
    const r = await api.patch(`/inbox/conversations/${selectedId}`, body).catch(() => null);
    if (!r?.success) { flash(r?.message || t('inbox.save_failed', 'Could not save.'), 'error'); return null; }
    if (okMsg) flash(okMsg);
    await Promise.all([loadDetail(selectedId, { quiet: true }), loadList()]);
    return r.data;
  }, [selectedId, flash, loadDetail, loadList, t]);

  const send = async () => {
    const text = draft.text.trim();
    if (!text || !selectedId || sending) return;
    setSending(true);
    try {
      const r = await api.post(`/inbox/conversations/${selectedId}/messages`, { body: text, template_key: draft.templateKey, note: draft.note });
      if (r?.data) setDraft(d => ({ text: '', templateKey: null, note: d.note }));
      if (!r?.success) flash(r?.message || t('inbox.send_failed', 'The message could not be sent.'), 'error');
      await Promise.all([loadDetail(selectedId, { quiet: true }), loadList()]);
    } catch { flash(t('inbox.network_send', 'Network error — the message was not sent.'), 'error'); } finally { setSending(false); }
  };

  const jobMessage = async (job, kind) => {
    const r = await api.post(`/inbox/conversations/${selectedId}/job-message`, { work_order_id: job.id, kind }).catch(() => null);
    if (!r?.success) flash(r?.message || t('inbox.send_failed', 'The message could not be sent.'), 'error');
    else flash(kind === 'ready' ? t('inbox.sent_ready', '"Ready for collection" sent for {{wo}}', { wo: job.work_order_number })
      : kind === 'estimate' ? t('inbox.sent_estimate', 'Estimate link sent') : t('inbox.sent_status', 'Status sent for {{wo}}', { wo: job.work_order_number }));
    await Promise.all([loadDetail(selectedId, { quiet: true }), loadList()]);
  };

  const retry = async (m) => {
    const r = await api.post(`/inbox/messages/${m.id}/retry`).catch(() => null);
    if (!r?.success) flash(r?.message || t('inbox.retry_failed', 'Still cannot send it.'), 'error');
    await loadDetail(selectedId, { quiet: true });
  };

  const applyTemplate = tpl => {
    setDraft(d => ({ ...d, text: tpl.text, templateKey: tpl.key, note: false }));
    if (!tpl.ready && tpl.hint) flash(tpl.hint, 'info');
  };

  const chips = useMemo(() => [{ key: '', label: t('inbox.all', 'All') }, ...CHANNEL_KEYS.map(k => ({ key: k, label: CHANNEL_META[k].label }))], [t]);
  const unreadOf = k => (k ? counts?.by_channel?.[k]?.unread : counts?.unread_conversations) || 0;

  return (
    <div className="ibx">
      {/* ── Header ── */}
      <div className="ibx-head">
        <div className="ibx-head-text">
          <h1>{t('inbox.title', 'Customer inbox')} <SandboxBadge /></h1>
          <p>{t('inbox.subtitle', 'WhatsApp, Instagram, Facebook, website, phone and e-mail — one place to answer, book and follow up.')}</p>
        </div>
        <div className="ibx-head-actions">
          <button type="button" className="ibx-btn" onClick={() => setDialog('call')}><Phone width={15} height={15} /> {t('inbox.log_call', 'Log a call')}</button>
          {manager && (
            <button type="button" className="ibx-btn primary" onClick={() => setDialog('simulate')}>
              <Flash width={15} height={15} /> {t('inbox.simulate', 'Simulate incoming message')}
            </button>
          )}
        </div>
      </div>

      <div className={`ibx-grid ${selectedId ? 'has-thread' : ''} ${panelOpen ? 'panel-open' : ''}`}>
        {/* ── Conversation list ── */}
        <section className="ibx-list" aria-label={t('inbox.conversations', 'Conversations')}>
          <div className="ibx-list-tools">
            <div className="ibx-search">
              <Search width={15} height={15} />
              <input value={searchText} onChange={e => setSearchText(e.target.value)} placeholder={t('inbox.search', 'Search name, phone, message…')} />
              {searchText && <button type="button" onClick={() => setSearchText('')} aria-label="Clear"><Xmark width={14} height={14} /></button>}
            </div>
            <div className="ibx-chips" role="tablist">
              {chips.map(c => {
                const on = filters.channel === c.key;
                const n = unreadOf(c.key);
                const Icon = c.key ? CHANNEL_META[c.key].Icon : ChatLines;
                return (
                  <button key={c.key || 'all'} type="button" role="tab" aria-selected={on}
                    className={`ibx-chip ${on ? 'on' : ''} ${c.key ? `ibx-chip-${c.key}` : ''}`}
                    onClick={() => setFilters(f => ({ ...f, channel: c.key }))} title={c.label}>
                    <Icon width={14} height={14} strokeWidth={2} />
                    <span className="ibx-chip-label">{c.label}</span>
                    {n > 0 && <span className="ibx-chip-n">{n}</span>}
                  </button>
                );
              })}
            </div>
            <div className="ibx-list-filters">
              <div className="ibx-seg">
                {[['active', t('inbox.active', 'Active')], ['open', t('inbox.open', 'Open')], ['pending', t('inbox.pending', 'Pending')], ['closed', t('inbox.closed', 'Closed')]].map(([k, l]) => (
                  <button key={k} type="button" className={filters.status === k ? 'on' : ''} onClick={() => setFilters(f => ({ ...f, status: k }))}>{l}</button>
                ))}
              </div>
              <button type="button" className={`ibx-toggle ${filters.unread ? 'on' : ''}`} onClick={() => setFilters(f => ({ ...f, unread: !f.unread }))}>
                {t('inbox.unread', 'Unread')}
              </button>
              <button type="button" className={`ibx-toggle ${filters.mine ? 'on' : ''}`} onClick={() => setFilters(f => ({ ...f, mine: !f.mine }))}>
                {t('inbox.mine', 'Mine')}
              </button>
            </div>
          </div>
          <div className="ibx-list-body">
            {listError && <div className="ibx-alert">{listError}</div>}
            {listLoading && !list.length && <div className="ibx-empty">{t('inbox.loading', 'Loading…')}</div>}
            {!listLoading && !list.length && !listError && (
              <div className="ibx-empty">
                <ChatLines width={26} height={26} />
                <b>{t('inbox.none', 'No conversations here')}</b>
                <span>{filters.channel || filters.unread || filters.mine || filters.search || filters.status !== 'active'
                  ? t('inbox.none_filtered', 'Try another filter.') : t('inbox.none_hint', 'Messages from WhatsApp, Instagram, Facebook and the website land here.')}</span>
              </div>
            )}
            {list.map(c => (
              <button key={c.id} type="button" className={`ibx-item ${c.id === selectedId ? 'on' : ''} ${c.unread_count > 0 ? 'unread' : ''}`}
                onClick={() => select(c.id)}>
                <Avatar conv={c} />
                <span className="ibx-item-main">
                  <span className="ibx-item-top">
                    <span className="ibx-item-name">{contactName(c)}</span>
                    <span className="ibx-item-time">{listTime(c.last_message_at || c.created_at)}</span>
                  </span>
                  <span className="ibx-item-preview">
                    {c.last_direction === 'out' && <span className="ibx-you">{t('inbox.you', 'You')}: </span>}
                    {c.last_message_preview || c.subject || '—'}
                  </span>
                  <span className="ibx-item-meta">
                    <span className={`ibx-pill ${STATUS_META[c.status]?.tone}`}>{t(`inbox.status_${c.status}`, STATUS_META[c.status]?.label)}</span>
                    {c.enquiry_number && <span className="ibx-ref" title={t('inbox.enquiry', 'Enquiry')}><Megaphone width={11} height={11} />{c.enquiry_number}</span>}
                    {c.appointment_date && <span className="ibx-ref" title={t('inbox.booking', 'Booking')}><Calendar width={11} height={11} />{String(c.appointment_date).slice(5, 10)}</span>}
                    {c.dispute_case_number && <span className="ibx-ref warn" title={t('inbox.complaint', 'Complaint')}><WarningTriangle width={11} height={11} />{c.dispute_case_number}</span>}
                    {c.assigned_name && <span className="ibx-ref muted" title={t('inbox.assigned', 'Assigned')}><User width={11} height={11} />{String(c.assigned_name).split(' ')[0]}</span>}
                    {c.unread_count > 0 && <span className="ibx-unread">{c.unread_count}</span>}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>

        {/* ── Thread ── */}
        <section className="ibx-thread" aria-label={t('inbox.thread', 'Conversation')}>
          {!selectedId && (
            <div className="ibx-empty big">
              <ChatLines width={34} height={34} />
              <b>{t('inbox.pick', 'Pick a conversation')}</b>
              <span>{t('inbox.pick_hint', 'Answer, match the customer, then create the enquiry or book them in — from one screen.')}</span>
            </div>
          )}
          {selectedId && !detail && <div className="ibx-empty big">{detailLoading ? t('inbox.loading', 'Loading…') : ''}</div>}
          {detail && conv && (
            <Thread
              detail={detail} staff={staff} draft={draft} setDraft={setDraft} sending={sending}
              onBack={() => { setSelectedId(null); setDetail(null); }}
              onSend={send} onRetry={retry} onTemplate={applyTemplate} onPatch={patchConv}
              onPanel={() => setPanelOpen(p => !p)}
            />
          )}
        </section>

        {/* ── Side panel ── */}
        <aside className="ibx-side" aria-label={t('inbox.customer', 'Customer')}>
          {detail && conv && (
            <SidePanel
              detail={detail} onPatch={patchConv} onJob={jobMessage} onDialog={setDialog} onClose={() => setPanelOpen(false)}
              onTemplate={applyTemplate}
            />
          )}
        </aside>
      </div>

      {toast && <div className={`ibx-toast ${toast.tone}`} role="status">{toast.message}</div>}

      {dialog === 'simulate' && (
        <SimulateDialog onClose={() => setDialog(null)} onDone={async (c) => {
          setDialog(null);
          flash(t('inbox.simulated', 'Message received (sandbox)'));
          setFilters(f => ({ ...f, status: 'active', unread: false, mine: false, channel: '' }));
          await loadList();
          if (c?.id) select(c.id);
        }} />
      )}
      {dialog === 'call' && (
        <LogCallDialog onClose={() => setDialog(null)} onDone={async (c) => {
          setDialog(null); flash(t('inbox.call_logged', 'Call logged'));
          await loadList(); if (c?.id) select(c.id);
        }} />
      )}
      {dialog === 'enquiry' && detail && (
        <EnquiryDialog detail={detail} onClose={() => setDialog(null)} onDone={async (enq, wo) => {
          setDialog(null);
          await patchConv({ enquiry_id: enq.id, ...(enq.customer_id ? { customer_id: enq.customer_id } : {}), ...(wo?.id ? { work_order_id: wo.id } : {}) });
          flash(wo?.work_order_number
            ? t('inbox.enquiry_made_wo', 'Enquiry {{enq}} created — work order {{wo}} opened', { enq: enq.enquiry_number, wo: wo.work_order_number })
            : t('inbox.enquiry_made', 'Enquiry {{enq}} created', { enq: enq.enquiry_number }));
        }} />
      )}
      {dialog === 'customer' && detail && (
        <NewCustomerDialog detail={detail} onClose={() => setDialog(null)} onDone={async (c, existing) => {
          setDialog(null);
          await patchConv({ customer_id: c.id }, existing ? t('inbox.linked', 'Linked to {{name}}', { name: c.full_name })
            : t('inbox.customer_made', 'Customer {{name}} created and linked', { name: c.full_name }));
        }} />
      )}
      {dialog === 'complaint' && detail && (
        <ComplaintDialog detail={detail} onClose={() => setDialog(null)} onDone={async (d) => {
          setDialog(null);
          await patchConv({ dispute_id: d.id }, t('inbox.complaint_made', 'Complaint {{no}} logged', { no: d.case_number }));
        }} />
      )}
      {detail && (
        <BookAppointmentModal
          open={dialog === 'book'}
          onClose={() => setDialog(null)}
          preset={bookingPreset(detail)}
          onBooked={async (appt) => {
            setDialog(null);
            const id = appt?.id || appt?.appointment_id;
            if (id) await patchConv({ appointment_id: id }, t('inbox.booked', 'Booked — the confirmation is ready to send'));
            const r = await api.get(`/inbox/conversations/${selectedId}`).catch(() => null);
            const tpl = r?.data?.templates?.find(x => x.key === 'booking_confirmation');
            if (tpl?.ready) setDraft({ text: tpl.text, templateKey: tpl.key, note: false });
          }}
        />
      )}
    </div>
  );
}

/** The booking dialog's starting values, from the conversation. */
function bookingPreset(detail) {
  const c = detail.conversation; const cust = detail.customer;
  const lastIn = [...(detail.messages || [])].reverse().find(m => m.direction === 'in');
  const enquiryOpen = detail.enquiry && !['converted', 'lost'].includes(detail.enquiry.status) ? detail.enquiry : null;
  return {
    customer_id: cust?.id || undefined,
    customer_name: cust?.full_name || c.contact_name || '',
    customer_phone: cust?.phone || c.contact_phone || '',
    vehicle_id: detail.vehicles?.length === 1 ? detail.vehicles[0].id : undefined,
    plate_number: detail.vehicles?.length === 1 ? detail.vehicles[0].plate_number || undefined : undefined,
    enquiry_id: enquiryOpen?.id || undefined,
    enquiry_number: enquiryOpen?.enquiry_number || undefined,
    notes: `${CHANNEL_META[c.channel]?.label || 'Inbox'}${lastIn ? `: "${String(lastIn.body).slice(0, 180)}"` : ''}`,
  };
}

/* ── Thread ───────────────────────────────────────────────────────── */
function Thread({ detail, staff, draft, setDraft, sending, onBack, onSend, onRetry, onTemplate, onPatch, onPanel }) {
  const { t } = useTranslation();
  const conv = detail.conversation;
  const endRef = useRef(null);
  const boxRef = useRef(null);
  const lastId = detail.messages?.[detail.messages.length - 1]?.id;
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [conv.id, lastId]);
  useEffect(() => {
    const el = boxRef.current; if (!el) return;
    el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [draft.text]);

  const sub = [conv.contact_handle, conv.contact_phone, conv.contact_email].filter(Boolean).join(' · ');
  let lastDay = '';
  return (
    <>
      <div className="ibx-thread-head">
        <button type="button" className="ibx-icon-btn ibx-back" onClick={onBack} aria-label={t('inbox.back', 'Back')}><NavArrowLeft width={16} height={16} /></button>
        <Avatar conv={conv} size={36} />
        <div className="ibx-thread-who">
          <div className="ibx-thread-name">
            {contactName(conv)}
            <ChannelBadge channel={conv.channel} />
            {detail.sandbox && <SandboxBadge />}
          </div>
          <div className="ibx-thread-sub">{sub || t('inbox.no_contact', 'No contact details')}{conv.subject ? ` · ${conv.subject}` : ''}</div>
        </div>
        <div className="ibx-thread-actions">
          <select className="ibx-select" value={conv.assigned_to || ''} aria-label={t('inbox.assign', 'Assign')}
            onChange={e => onPatch({ assigned_to: e.target.value ? Number(e.target.value) : null },
              e.target.value ? t('inbox.assigned_to', 'Assigned') : t('inbox.unassigned_now', 'Unassigned'))}>
            <option value="">{t('inbox.unassigned', 'Unassigned')}</option>
            {staff.map(s => <option key={s.id} value={s.id}>{s.full_name || s.username}{s.role_name ? ` · ${s.role_name}` : ''}</option>)}
          </select>
          <div className="ibx-seg small">
            {['open', 'pending', 'closed'].map(s => (
              <button key={s} type="button" className={conv.status === s ? `on ${s}` : ''}
                onClick={() => conv.status !== s && onPatch({ status: s }, s === 'closed' ? t('inbox.closed_msg', 'Conversation closed') : s === 'open' && conv.status === 'closed' ? t('inbox.reopened', 'Reopened') : null)}>
                {t(`inbox.status_${s}`, STATUS_META[s].label)}
              </button>
            ))}
          </div>
          <button type="button" className="ibx-icon-btn ibx-panel-btn" onClick={onPanel} aria-label={t('inbox.details', 'Customer details')}>
            <SidebarExpand width={16} height={16} />
          </button>
        </div>
      </div>

      <div className="ibx-msgs">
        {detail.messages.map(m => {
          const day = dayLabel(m.created_at);
          const sep = day !== lastDay ? (lastDay = day) : null;
          return (
            <div key={m.id} className="ibx-msg-wrap">
              {sep && <div className="ibx-day"><span>{sep}</span></div>}
              <div className={`ibx-msg ${m.direction} ${m.delivery_status === 'failed' ? 'failed' : ''}`}>
                {m.direction === 'note' && <div className="ibx-note-label"><Notes width={12} height={12} /> {t('inbox.internal_note', 'Internal note')}{m.sent_by_name ? ` · ${m.sent_by_name}` : ''}</div>}
                <div className="ibx-msg-body">{m.body}</div>
                <div className="ibx-msg-meta">
                  {m.template_key && <span className="ibx-tpl-tag">{t(`inbox.tpl_${m.template_key}`, m.template_key.replace(/_/g, ' '))}</span>}
                  {m.direction === 'out' && m.sent_by_name && <span>{m.sent_by_name.split(' ')[0]}</span>}
                  <span>{clock(m.created_at)}</span>
                  <Ticks m={m} />
                </div>
                {m.delivery_status === 'failed' && (
                  <div className="ibx-msg-fail">
                    {m.error}
                    <button type="button" onClick={() => onRetry(m)}><Refresh width={12} height={12} /> {t('inbox.retry', 'Retry')}</button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>

      <div className={`ibx-compose ${draft.note ? 'note' : ''}`}>
        <div className="ibx-templates">
          {detail.templates.map(tpl => (
            <button key={tpl.key} type="button" className={`ibx-tpl ${tpl.ready ? '' : 'todo'} ${draft.templateKey === tpl.key ? 'on' : ''}`}
              onClick={() => onTemplate(tpl)} title={tpl.ready ? tpl.text : tpl.hint}>
              <Page width={12} height={12} /> {t(`inbox.tpl_${tpl.key}`, tpl.label)}
            </button>
          ))}
        </div>
        <div className="ibx-compose-row">
          <textarea ref={boxRef} rows={2} value={draft.text}
            onChange={e => setDraft(d => ({ ...d, text: e.target.value, templateKey: e.target.value ? d.templateKey : null }))}
            onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onSend(); } }}
            placeholder={draft.note ? t('inbox.note_placeholder', 'Internal note — only staff see this') : t('inbox.reply_placeholder', 'Reply on {{ch}}…', { ch: CHANNEL_META[conv.channel]?.label })} />
          <button type="button" className="ibx-send" onClick={onSend} disabled={sending || !draft.text.trim()} aria-label={t('inbox.send', 'Send')}>
            {draft.note ? <Notes width={17} height={17} /> : <Send width={17} height={17} />}
          </button>
        </div>
        <div className="ibx-compose-foot">
          <label className="ibx-note-toggle">
            <input type="checkbox" checked={draft.note} onChange={e => setDraft(d => ({ ...d, note: e.target.checked }))} />
            {t('inbox.note_toggle', 'Internal note')}
          </label>
          <span>{draft.note ? t('inbox.note_hint', 'Not sent to the customer') : t('inbox.send_hint', 'Ctrl + Enter to send · sandbox delivery')}</span>
        </div>
      </div>
    </>
  );
}

/* ── Side panel ───────────────────────────────────────────────────── */
function SidePanel({ detail, onPatch, onJob, onDialog, onClose, onTemplate }) {
  const { t } = useTranslation();
  const conv = detail.conversation; const cust = detail.customer;
  const [linking, setLinking] = useState(false);
  const [editContact, setEditContact] = useState(false);
  const [contact, setContact] = useState({ phone: conv.contact_phone || '', email: conv.contact_email || '' });
  useEffect(() => { setLinking(false); setEditContact(false); setContact({ phone: conv.contact_phone || '', email: conv.contact_email || '' }); }, [conv.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const enquiryDone = detail.enquiry;
  const booking = detail.appointment;

  return (
    <div className="ibx-side-inner">
      <div className="ibx-side-head">
        <b>{t('inbox.details', 'Customer details')}</b>
        <button type="button" className="ibx-icon-btn" onClick={onClose} aria-label="Close"><Xmark width={15} height={15} /></button>
      </div>

      {/* Customer */}
      <div className="ibx-card">
        <div className="ibx-card-title"><User width={14} height={14} /> {t('inbox.customer', 'Customer')}</div>
        {cust ? (
          <>
            <Link className="ibx-cust-name" to={`/customers?highlight=${cust.id}`}>{cust.full_name}</Link>
            <div className="ibx-kv">
              {cust.code && <span>{cust.code}</span>}
              {cust.phone && <span>{cust.phone}</span>}
              {cust.email && <span>{cust.email}</span>}
              {cust.customer_class && <span className="ibx-pill slate">{[cust.customer_class, cust.customer_subcategory].filter(Boolean).join(' · ')}</span>}
            </div>
            <div className="ibx-matched"><Check width={12} height={12} /> {conv.contact_phone && cust.phone ? t('inbox.matched_phone', 'Matched by phone') : t('inbox.matched', 'Linked')}
              <button type="button" className="ibx-link-btn" onClick={() => onPatch({ customer_id: null }, t('inbox.unlinked', 'Customer unlinked'))}>{t('inbox.unlink', 'Unlink')}</button>
            </div>
          </>
        ) : (
          <>
            <p className="ibx-muted">{t('inbox.not_matched', 'Not matched to a customer yet.')}</p>
            {detail.suggestions?.length > 0 && (
              <div className="ibx-suggest">
                <span className="ibx-field-hint">{t('inbox.same_name', 'Same name on file:')}</span>
                {detail.suggestions.map(s => (
                  <button key={s.id} type="button" className="ibx-suggest-item" onClick={() => onPatch({ customer_id: s.id }, t('inbox.linked', 'Linked to {{name}}', { name: s.full_name }))}>
                    <b>{s.full_name}</b><span>{s.phone || s.email || s.code}</span><LinkIcon width={13} height={13} />
                  </button>
                ))}
              </div>
            )}
            {linking ? (
              <CustomerPicker value={null} autoFocus onChange={c => { if (c) onPatch({ customer_id: c.id }, t('inbox.linked', 'Linked to {{name}}', { name: c.full_name })); setLinking(false); }} />
            ) : (
              <div className="ibx-actions">
                <button type="button" className="ibx-btn sm" onClick={() => setLinking(true)}><LinkIcon width={13} height={13} /> {t('inbox.link_customer', 'Link to customer')}</button>
                <button type="button" className="ibx-btn sm" onClick={() => onDialog('customer')}><UserPlus width={13} height={13} /> {t('inbox.new_customer', 'New customer')}</button>
              </div>
            )}
          </>
        )}
        {/* Contact details on the conversation (a reply needs them) */}
        {editContact ? (
          <div className="ibx-contact-edit">
            <input className="ibx-input" value={contact.phone} onChange={e => setContact(c => ({ ...c, phone: e.target.value }))} placeholder="+971 50 000 0000" />
            <input className="ibx-input" value={contact.email} onChange={e => setContact(c => ({ ...c, email: e.target.value }))} placeholder="name@example.com" />
            <div className="ibx-actions">
              <button type="button" className="ibx-btn sm primary" onClick={async () => {
                const body = {};
                if (contact.phone !== (conv.contact_phone || '')) body.contact_phone = contact.phone;
                if (contact.email !== (conv.contact_email || '')) body.contact_email = contact.email;
                if (Object.keys(body).length) await onPatch(body, t('inbox.contact_saved', 'Contact details saved'));
                setEditContact(false);
              }}>{t('inbox.save', 'Save')}</button>
              <button type="button" className="ibx-btn sm" onClick={() => setEditContact(false)}>{t('inbox.cancel', 'Cancel')}</button>
            </div>
          </div>
        ) : (
          <button type="button" className="ibx-link-btn" onClick={() => setEditContact(true)}>
            {conv.contact_phone || conv.contact_email ? t('inbox.edit_contact', 'Edit contact details') : t('inbox.add_contact', 'Add phone / e-mail')}
          </button>
        )}
      </div>

      {/* Vehicles */}
      {cust && (
        <div className="ibx-card">
          <div className="ibx-card-title"><Car width={14} height={14} /> {t('inbox.vehicles', 'Vehicles')} <span className="ibx-count">{detail.vehicles.length}</span></div>
          {detail.vehicles.length ? detail.vehicles.map(v => (
            <div key={v.id} className="ibx-row">
              <span className="ibx-plate">{v.plate_number || '—'}</span>
              <span className="ibx-muted">{[v.make, v.model, v.year].filter(Boolean).join(' ')}</span>
            </div>
          )) : <p className="ibx-muted">{t('inbox.no_vehicles', 'No vehicle on file.')}</p>}
        </div>
      )}

      {/* Open jobs */}
      {(cust || detail.jobs.length > 0) && (
        <div className="ibx-card">
          <div className="ibx-card-title"><Tools width={14} height={14} /> {t('inbox.open_jobs', 'Open jobs')} <span className="ibx-count">{detail.jobs.length}</span></div>
          {detail.jobs.length ? detail.jobs.map(j => (
            <div key={j.id} className={`ibx-job ${Number(conv.work_order_id) === Number(j.id) ? 'linked' : ''}`}>
              <div className="ibx-job-top">
                <Link to={`/work-orders/${j.id}`}>{j.work_order_number}</Link>
                {j.plate_number && <span className="ibx-plate">{j.plate_number}</span>}
                <span className={`ibx-pill ${j.ready ? 'green' : 'blue'}`}>{j.staff_stage}</span>
              </div>
              {j.vehicle && <div className="ibx-muted small">{j.vehicle}{j.job_card_number ? ` · ${j.job_card_number}` : ''}</div>}
              {j.estimate && <div className="ibx-muted small">{t('inbox.estimate', 'Estimate')} {j.estimate.estimate_number} · {String(j.estimate.status).replace(/_/g, ' ')}{j.estimate.total_amount ? ` · ${money(j.estimate.total_amount)}` : ''}</div>}
              <div className="ibx-actions">
                <button type="button" className="ibx-btn xs" onClick={() => onJob(j, 'status')} title={t('inbox.send_status_hint', 'Send the stage and the live status link')}>
                  <Clock width={12} height={12} /> {t('inbox.send_status', 'Send status')}
                </button>
                <button type="button" className="ibx-btn xs" disabled={!j.estimate?.approval_url} onClick={() => onJob(j, 'estimate')}
                  title={j.estimate?.approval_url ? t('inbox.estimate_link_hint', 'Send the approval link') : t('inbox.estimate_not_sent', 'Send the estimate from the job first')}>
                  <Page width={12} height={12} /> {t('inbox.estimate_link', 'Estimate link')}
                </button>
                <button type="button" className={`ibx-btn xs ${j.ready ? 'green' : ''}`} disabled={!j.ready} onClick={() => onJob(j, 'ready')}
                  title={j.ready ? t('inbox.ready_hint', 'Tell the customer the car is ready') : t('inbox.not_ready', 'Not ready for collection yet')}>
                  <Check width={12} height={12} /> {t('inbox.ready', 'Ready for collection')}
                </button>
              </div>
            </div>
          )) : <p className="ibx-muted">{t('inbox.no_jobs', 'No open job.')}</p>}
        </div>
      )}

      {/* Booking */}
      <div className="ibx-card">
        <div className="ibx-card-title"><Calendar width={14} height={14} /> {t('inbox.booking', 'Booking')}</div>
        {booking ? (
          <>
            <div className="ibx-row">
              <Link to={`/appointments?date=${String(booking.appointment_date).slice(0, 10)}`}><b>{apptWhen(booking)}</b></Link>
              <span className="ibx-pill slate">{booking.status}</span>
            </div>
            {!detail.appointment_linked && <p className="ibx-muted small">{t('inbox.next_booking', "The customer's next booking")}</p>}
            <div className="ibx-actions">
              <button type="button" className="ibx-btn xs" onClick={() => onTemplate(detail.templates.find(x => x.key === 'booking_confirmation'))}>
                <Send width={12} height={12} /> {t('inbox.send_confirmation', 'Send confirmation')}
              </button>
              {!detail.appointment_linked && (
                <button type="button" className="ibx-btn xs" onClick={() => onPatch({ appointment_id: booking.id }, t('inbox.booking_linked', 'Booking linked'))}>
                  <LinkIcon width={12} height={12} /> {t('inbox.link', 'Link')}
                </button>
              )}
            </div>
          </>
        ) : <p className="ibx-muted">{t('inbox.no_booking', 'No booking yet.')}</p>}
        <button type="button" className="ibx-btn sm primary full" onClick={() => onDialog('book')}>
          <Calendar width={14} height={14} /> {t('inbox.book', 'Book an appointment')}
        </button>
      </div>

      {/* Enquiry */}
      <div className="ibx-card">
        <div className="ibx-card-title"><Megaphone width={14} height={14} /> {t('inbox.enquiry', 'Enquiry')}</div>
        {enquiryDone ? (
          <div className="ibx-row">
            <Link to={`/customers?enquiry=${enquiryDone.id}`}><b>{enquiryDone.enquiry_number}</b></Link>
            <span className="ibx-pill blue">{enquiryDone.status}</span>
          </div>
        ) : (
          <>
            {detail.open_enquiries?.map(e => (
              <div key={e.id} className="ibx-row">
                <Link to={`/customers?enquiry=${e.id}`}>{e.enquiry_number}</Link>
                <span className="ibx-pill slate">{e.status}</span>
                <button type="button" className="ibx-link-btn" onClick={() => onPatch({ enquiry_id: e.id }, t('inbox.enquiry_linked', 'Enquiry linked'))}>{t('inbox.link', 'Link')}</button>
              </div>
            ))}
            <button type="button" className="ibx-btn sm full" onClick={() => onDialog('enquiry')}>
              <Plus width={14} height={14} /> {t('inbox.create_enquiry', 'Create enquiry')}
            </button>
            <p className="ibx-muted small">{t('inbox.enquiry_hint', 'Goes to the Customers module with its work order, as any enquiry.')}</p>
          </>
        )}
      </div>

      {/* Complaint */}
      <div className="ibx-card">
        <div className="ibx-card-title"><WarningTriangle width={14} height={14} /> {t('inbox.complaint', 'Complaint')}</div>
        {detail.dispute ? (
          <div className="ibx-row">
            <Link to="/complaints"><b>{detail.dispute.case_number}</b></Link>
            <span className="ibx-pill amber">{detail.dispute.severity} · {detail.dispute.status}</span>
          </div>
        ) : (
          <button type="button" className="ibx-btn sm full" onClick={() => onDialog('complaint')}>
            <WarningTriangle width={14} height={14} /> {t('inbox.log_complaint', 'Log a complaint')}
          </button>
        )}
      </div>
    </div>
  );
}

/* ── Dialogs ──────────────────────────────────────────────────────── */
const SIM_PRESETS = {
  whatsapp: { name: 'Hamad Al Ketbi', phone: '+971 50 412 7789', text: 'Hi, can I book my Patrol for a 40,000 km service this Thursday morning?' },
  instagram: { name: 'Layla K.', handle: '@layla.k.cars', text: 'Hi! How much is window tinting for a Range Rover Velar? Saw your reel 😍' },
  facebook: { name: 'Omar Haddad', text: 'I collected my car yesterday and the AC is blowing warm again. This is the second time.' },
  website: { name: 'Rahul Menon', phone: '+971 55 230 1144', email: 'rahul.menon@example.com', text: 'Do you replace timing belts on a 2017 Mitsubishi Pajero? What would it cost?' },
  phone: { name: 'Ahmed Saeed', phone: '+971 52 778 9012', text: 'Missed call — please call me back about my car, it is making a noise.' },
  email: { name: 'Fleet desk — Aman Taxi', email: 'fleet@example.com', text: 'Please quote for brake service on 4 Camry taxis next week.' },
};

function SimulateDialog({ onClose, onDone }) {
  const { t } = useTranslation();
  const [f, setF] = useState({ channel: 'whatsapp', ...SIM_PRESETS.whatsapp, email: '' });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const pick = ch => setF({ channel: ch, name: '', phone: '', handle: '', email: '', ...SIM_PRESETS[ch] });
  const needsPhone = ['whatsapp', 'phone', 'website'].includes(f.channel);
  const needsHandle = ['instagram', 'facebook'].includes(f.channel);
  const needsEmail = ['email', 'website'].includes(f.channel);
  const submit = async () => {
    setBusy(true); setErr('');
    const r = await api.post('/inbox/simulate', {
      channel: f.channel, contact_name: f.name, contact_phone: f.phone, contact_handle: f.handle, contact_email: f.email, text: f.text,
    }).catch(() => null);
    setBusy(false);
    if (r?.success) onDone(r.data); else setErr(r?.message || t('inbox.sim_failed', 'Could not simulate the message.'));
  };
  return (
    <Modal title={t('inbox.simulate', 'Simulate incoming message')} icon={<Flash width={16} height={16} />} onClose={onClose}
      footer={<>
        <span className="ibx-foot-note"><Antenna width={12} height={12} /> {t('inbox.sim_note', 'Sandbox: goes through the same webhook code as Meta — logged in Integrations.')}</span>
        <button type="button" className="ibx-btn" onClick={onClose}>{t('inbox.cancel', 'Cancel')}</button>
        <button type="button" className="ibx-btn primary" onClick={submit} disabled={busy || !f.text.trim()}>{busy ? t('inbox.sending', 'Sending…') : t('inbox.receive', 'Receive message')}</button>
      </>}>
      {err && <div className="ibx-alert">{err}</div>}
      <div className="ibx-ch-pick">
        {CHANNEL_KEYS.map(k => {
          const { Icon, label } = CHANNEL_META[k];
          return (
            <button key={k} type="button" className={`ibx-ch-opt ibx-chip-${k} ${f.channel === k ? 'on' : ''}`} onClick={() => pick(k)}>
              <Icon width={18} height={18} strokeWidth={1.9} /><span>{label}</span>
            </button>
          );
        })}
      </div>
      <div className="ibx-form-grid">
        <Field label={t('inbox.f_name', 'Name')}><input className="ibx-input" value={f.name || ''} onChange={e => setF(p => ({ ...p, name: e.target.value }))} /></Field>
        {needsHandle && <Field label={t('inbox.f_handle', 'Handle')}><input className="ibx-input" value={f.handle || ''} onChange={e => setF(p => ({ ...p, handle: e.target.value }))} placeholder="@handle" /></Field>}
        {needsPhone && <Field label={t('inbox.f_phone', 'Phone')}><input className="ibx-input" value={f.phone || ''} onChange={e => setF(p => ({ ...p, phone: e.target.value }))} placeholder="+971 50 000 0000" /></Field>}
        {needsEmail && <Field label={t('inbox.f_email', 'E-mail')}><input className="ibx-input" value={f.email || ''} onChange={e => setF(p => ({ ...p, email: e.target.value }))} /></Field>}
        <Field label={t('inbox.f_message', 'Message')} span>
          <textarea className="ibx-input" rows={3} value={f.text || ''} onChange={e => setF(p => ({ ...p, text: e.target.value }))} />
        </Field>
      </div>
    </Modal>
  );
}

function LogCallDialog({ onClose, onDone }) {
  const { t } = useTranslation();
  const [f, setF] = useState({ name: '', phone: '', note: '' });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setErr('');
    const r = await api.post('/inbox/conversations', { channel: 'phone', contact_name: f.name, contact_phone: f.phone, note: f.note }).catch(() => null);
    setBusy(false);
    if (r?.success) onDone(r.data); else setErr(r?.message || t('inbox.call_failed', 'Could not log the call.'));
  };
  return (
    <Modal title={t('inbox.log_call', 'Log a call')} icon={<Phone width={16} height={16} />} onClose={onClose}
      footer={<>
        <button type="button" className="ibx-btn" onClick={onClose}>{t('inbox.cancel', 'Cancel')}</button>
        <button type="button" className="ibx-btn primary" onClick={submit} disabled={busy}>{t('inbox.save', 'Save')}</button>
      </>}>
      {err && <div className="ibx-alert">{err}</div>}
      <div className="ibx-form-grid">
        <Field label={t('inbox.f_caller', 'Caller')}><input className="ibx-input" value={f.name} onChange={e => setF(p => ({ ...p, name: e.target.value }))} /></Field>
        <Field label={t('inbox.f_phone', 'Phone')}><input className="ibx-input" value={f.phone} onChange={e => setF(p => ({ ...p, phone: e.target.value }))} placeholder="+971 50 000 0000" /></Field>
        <Field label={t('inbox.f_call_note', 'What was the call about?')} span>
          <textarea className="ibx-input" rows={3} value={f.note} onChange={e => setF(p => ({ ...p, note: e.target.value }))} />
        </Field>
      </div>
      <p className="ibx-muted small">{t('inbox.call_hint', 'Kept as an internal note; the customer is matched by phone. Replies go out by SMS.')}</p>
    </Modal>
  );
}

/** Create enquiry — POST /api/enquiries (the Customers module), prefilled from the conversation. */
function EnquiryDialog({ detail, onClose, onDone }) {
  const { t } = useTranslation();
  const conv = detail.conversation; const cust = detail.customer; const d = detail.enquiry_defaults || {};
  const [f, setF] = useState({
    contact_name: cust?.full_name || conv.contact_name || '', contact_phone: cust?.phone || conv.contact_phone || '',
    contact_email: cust?.email || conv.contact_email || '', emirate: cust?.emirate || '',
    vehicle_make: '', vehicle_model: '', vehicle_year: '', description: d.description || '',
    parts_preference: [], source_channel: d.source_channel || 'search_discovery', source_detail: d.source_detail || '',
    payer_type: 'self_pay',
  });
  const set = (k, v) => setF(p => ({ ...p, [k]: v }));
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const togglePart = c => setF(p => ({ ...p, parts_preference: prefList(p.parts_preference.includes(c) ? p.parts_preference.filter(x => x !== c) : [...p.parts_preference, c]) }));

  const submit = async () => {
    if (!f.contact_name.trim()) return setErr(t('inbox.e_name', 'Contact name is required.'));
    if (!f.contact_phone.trim() && !f.contact_email.trim()) return setErr(t('inbox.e_contact', 'A phone number or an e-mail is required.'));
    if (!f.emirate) return setErr(t('inbox.e_emirate', 'Select the emirate the customer is in — it decides which team the enquiry goes to.'));
    if (!f.parts_preference.length) return setErr(t('inbox.e_parts', 'Tick the parts the customer accepts (ask them).'));
    setBusy(true); setErr('');
    const r = await api.post('/enquiries', {
      contact_name: f.contact_name.trim(), contact_phone: f.contact_phone.trim(), contact_email: f.contact_email.trim() || null,
      emirate: f.emirate, vehicle_make: f.vehicle_make.trim() || null, vehicle_model: f.vehicle_model.trim() || null,
      vehicle_year: f.vehicle_year ? Number(f.vehicle_year) : null, description: f.description.trim(),
      parts_preference: f.parts_preference, source_channel: f.source_channel, source_detail: f.source_detail || null,
      contact_method: d.contact_method || 'phone', payer_type: f.payer_type, ...(cust?.id ? { customer_id: cust.id } : {}),
    }).catch(() => null);
    setBusy(false);
    if (!r?.success) return setErr(r?.message || t('inbox.e_failed', 'Could not create the enquiry.'));
    onDone(r.data, r.work_order);
  };

  return (
    <Modal wide title={t('inbox.create_enquiry', 'Create enquiry')} icon={<Megaphone width={16} height={16} />} onClose={onClose}
      footer={<>
        <span className="ibx-foot-note">{t('inbox.enquiry_foot', 'Saved in Customers with its work order, like any enquiry.')}</span>
        <button type="button" className="ibx-btn" onClick={onClose}>{t('inbox.cancel', 'Cancel')}</button>
        <button type="button" className="ibx-btn primary" onClick={submit} disabled={busy}>{busy ? t('inbox.saving', 'Saving…') : t('inbox.create_enquiry', 'Create enquiry')}</button>
      </>}>
      {err && <div className="ibx-alert">{err}</div>}
      <div className="ibx-arrived">
        <ChannelBadge channel={conv.channel} /> {t('inbox.arrived_via', 'Arrived via')} <b>{d.source_detail}</b>
        {cust && <> · {t('inbox.existing_customer', 'existing customer')} <b>{cust.full_name}</b></>}
      </div>
      <div className="ibx-form-grid three">
        <Field label={`${t('inbox.f_name', 'Name')} *`}><input className="ibx-input" value={f.contact_name} onChange={e => set('contact_name', e.target.value)} /></Field>
        <Field label={t('inbox.f_phone', 'Phone')}><input className="ibx-input" value={f.contact_phone} onChange={e => set('contact_phone', e.target.value)} placeholder="+971 50 000 0000" /></Field>
        <Field label={t('inbox.f_email', 'E-mail')}><input className="ibx-input" value={f.contact_email} onChange={e => set('contact_email', e.target.value)} /></Field>
        <Field label={`${t('inbox.f_emirate', 'Emirate')} *`}>
          <select className="ibx-input" value={f.emirate} onChange={e => set('emirate', e.target.value)}>
            <option value="">{t('inbox.select', 'Select…')}</option>
            {EMIRATES.map(x => <option key={x} value={x}>{x}</option>)}
          </select>
        </Field>
        <Field label={t('inbox.f_source', 'How they reached us')}>
          <select className="ibx-input" value={f.source_channel} onChange={e => set('source_channel', e.target.value)}>
            {Object.entries(SOURCE_CHANNELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <Field label={t('inbox.f_payer', 'Payer')}>
          <select className="ibx-input" value={f.payer_type} onChange={e => set('payer_type', e.target.value)}>
            {Object.entries(PAYERS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <Field label={t('inbox.f_make', 'Make')}><MakeSelect value={f.vehicle_make} className="ibx-input" onChange={(make, picked) => setF(p => ({ ...p, vehicle_make: make, ...(picked ? { vehicle_model: '' } : {}) }))} /></Field>
        <Field label={t('inbox.f_model', 'Model')}><ModelSelect make={f.vehicle_make} value={f.vehicle_model} className="ibx-input" onChange={m => set('vehicle_model', m)} /></Field>
        <Field label={t('inbox.f_year', 'Year')}><input className="ibx-input" inputMode="numeric" maxLength={4} value={f.vehicle_year} onChange={e => set('vehicle_year', e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="2022" /></Field>
        <Field label={t('inbox.f_complaint', 'Customer complaint')} span>
          <textarea className="ibx-input" rows={3} value={f.description} onChange={e => set('description', e.target.value)} />
        </Field>
        <div className="ibx-field span">
          <span className="ibx-field-label">{t('inbox.f_parts', 'Parts the customer accepts')} *</span>
          <div className="ibx-actions">
            {PART_CATEGORIES.map(c => (
              <label key={c.value} className={`ibx-check ${f.parts_preference.includes(c.value) ? 'on' : ''}`}>
                <input type="checkbox" checked={f.parts_preference.includes(c.value)} onChange={() => togglePart(c.value)} />
                {t(`estimates.cat_${c.value}`, c.label)}
              </label>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}

/** New customer — POST /api/customers (External · Walk-in), then linked. */
function NewCustomerDialog({ detail, onClose, onDone }) {
  const { t } = useTranslation();
  const conv = detail.conversation;
  const [f, setF] = useState({ full_name: conv.contact_name || '', phone: conv.contact_phone || '', email: conv.contact_email || '', emirate: '' });
  const [err, setErr] = useState(''); const [dup, setDup] = useState(null); const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setErr(''); setDup(null);
    const r = await api.post('/customers', {
      full_name: f.full_name.trim(), phone: f.phone.trim(), email: f.email.trim() || undefined, emirate: f.emirate || undefined,
      customer_class: 'external', customer_subcategory: 'walkin',
      notes: `From the ${CHANNEL_META[conv.channel]?.label || ''} inbox${conv.contact_handle ? ` (${conv.contact_handle})` : ''}`,
    }).catch(() => null);
    setBusy(false);
    if (r?.success) return onDone(r.data, false);
    if (r?.code === 'DUPLICATE_PHONE' && r.existing) setDup(r.existing);
    setErr(r?.message || t('inbox.c_failed', 'Could not create the customer.'));
  };
  return (
    <Modal title={t('inbox.new_customer', 'New customer')} icon={<UserPlus width={16} height={16} />} onClose={onClose}
      footer={<>
        <button type="button" className="ibx-btn" onClick={onClose}>{t('inbox.cancel', 'Cancel')}</button>
        {dup && <button type="button" className="ibx-btn" onClick={() => onDone(dup, true)}><LinkIcon width={13} height={13} /> {t('inbox.use_existing', 'Link {{name}}', { name: dup.full_name })}</button>}
        <button type="button" className="ibx-btn primary" onClick={submit} disabled={busy}>{t('inbox.create', 'Create')}</button>
      </>}>
      {err && <div className="ibx-alert">{err}</div>}
      <div className="ibx-form-grid">
        <Field label={`${t('inbox.f_name', 'Name')} *`}><input className="ibx-input" value={f.full_name} onChange={e => setF(p => ({ ...p, full_name: e.target.value }))} /></Field>
        <Field label={`${t('inbox.f_phone', 'Phone')} *`}><input className="ibx-input" value={f.phone} onChange={e => setF(p => ({ ...p, phone: e.target.value }))} placeholder="+971 50 000 0000" /></Field>
        <Field label={t('inbox.f_email', 'E-mail')}><input className="ibx-input" value={f.email} onChange={e => setF(p => ({ ...p, email: e.target.value }))} /></Field>
        <Field label={t('inbox.f_emirate', 'Emirate')}>
          <select className="ibx-input" value={f.emirate} onChange={e => setF(p => ({ ...p, emirate: e.target.value }))}>
            <option value="">{t('inbox.select', 'Select…')}</option>
            {EMIRATES.map(x => <option key={x} value={x}>{x}</option>)}
          </select>
        </Field>
      </div>
      <p className="ibx-muted small">{t('inbox.c_hint', 'Created as External · Walk-in; the class can be changed in Customers.')}</p>
    </Modal>
  );
}

/** Log a complaint — POST /api/disputes, then linked. */
function ComplaintDialog({ detail, onClose, onDone }) {
  const { t } = useTranslation();
  const conv = detail.conversation;
  const lastIn = (detail.messages || []).filter(m => m.direction === 'in').slice(-3).map(m => m.body).join('\n');
  const [f, setF] = useState({
    reason: `[${CHANNEL_META[conv.channel]?.label}] ${lastIn}`.slice(0, 2000), severity: 'S2',
    work_order_id: conv.work_order_id || detail.jobs?.[0]?.id || '',
  });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!f.reason.trim()) return setErr(t('inbox.d_reason', 'Describe what the complaint is about.'));
    setBusy(true); setErr('');
    const r = await api.post('/disputes', {
      reason: f.reason.trim(), severity: f.severity, customer_id: detail.customer?.id || undefined,
      work_order_id: f.work_order_id || undefined, intake_channel: COMPLAINT_CHANNEL[conv.channel] || 'phone',
    }).catch(() => null);
    setBusy(false);
    if (r?.success) onDone(r.data); else setErr(r?.message || t('inbox.d_failed', 'Could not log the complaint.'));
  };
  return (
    <Modal title={t('inbox.log_complaint', 'Log a complaint')} icon={<WarningTriangle width={16} height={16} />} onClose={onClose}
      footer={<>
        <button type="button" className="ibx-btn" onClick={onClose}>{t('inbox.cancel', 'Cancel')}</button>
        <button type="button" className="ibx-btn primary" onClick={submit} disabled={busy}>{t('inbox.log_complaint', 'Log a complaint')}</button>
      </>}>
      {err && <div className="ibx-alert">{err}</div>}
      {!detail.customer && <div className="ibx-alert info">{t('inbox.d_no_customer', 'Not matched to a customer — link one first to count repeat complaints.')}</div>}
      <div className="ibx-form-grid">
        <Field label={t('inbox.d_severity', 'Severity')}>
          <select className="ibx-input" value={f.severity} onChange={e => setF(p => ({ ...p, severity: e.target.value }))}>
            <option value="S1">S1 · {t('inbox.s1', 'Safety / repeat failure')}</option>
            <option value="S2">S2 · {t('inbox.s2', 'Workmanship / billing')}</option>
            <option value="S3">S3 · {t('inbox.s3', 'Conduct / information')}</option>
          </select>
        </Field>
        <Field label={t('inbox.d_job', 'Job')}>
          <select className="ibx-input" value={f.work_order_id} onChange={e => setF(p => ({ ...p, work_order_id: e.target.value }))}>
            <option value="">{t('inbox.none_job', 'None')}</option>
            {(detail.jobs || []).map(j => <option key={j.id} value={j.id}>{j.work_order_number}{j.plate_number ? ` · ${j.plate_number}` : ''}</option>)}
          </select>
        </Field>
        <Field label={t('inbox.d_what', 'What happened')} span>
          <textarea className="ibx-input" rows={4} value={f.reason} onChange={e => setF(p => ({ ...p, reason: e.target.value }))} />
        </Field>
      </div>
    </Modal>
  );
}
