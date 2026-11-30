/**
 * IntegrationsHub — external connections, message log, monitoring and administration
 * (WS2 "Technology & Digital Platform" demo, 23 Nov 2026). Route /integrations-hub.
 *
 *   GET  /api/integrations-hub/connectors        Overview (cards by category)
 *   GET  /api/integrations-hub/connectors/:key   connector drawer (settings, exchanges, recent messages)
 *   PUT  /api/integrations-hub/connectors/:key   managers: mode, enabled, settings, secrets (write-only)
 *   POST /api/integrations-hub/connectors/:key/test
 *   GET  /api/integrations-hub/messages[/:id]    Message log, payload / response viewer
 *   POST /api/integrations-hub/messages/:id/retry
 *   GET  /api/integrations-hub/monitoring        7-day volume, latency, failure queue, alerts
 *   GET  /api/integrations-hub/admin             master data, workflow switches, API keys / webhooks
 *   POST /api/integrations-hub/simulate          managers: generate sandbox traffic (demo)
 *
 * Every connector except the built-in website connection runs in Sandbox: the traffic is
 * simulated and nothing leaves the system. The screens carry a "Sandbox" badge wherever
 * simulated data shows; live credentials plug in per connector without changing them.
 * Managers configure; staff whose role has the 'integrations' module view.
 *
 * Query string: ?tab=overview|log|monitoring|admin, ?connector=<key> (opens its drawer,
 * or filters the log), ?status=failed.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Database, Truck, ShieldCheck, Whatsapp, Instagram, Facebook, Globe, Package, CreditCard, Mail,
  Refresh, Flash, Xmark, Search, ArrowDownLeft, ArrowUpRight, WarningTriangle, CheckCircle, XmarkCircle,
  InfoCircle, Clock, Lock, Key, Network, NavArrowLeft, NavArrowRight, Activity, DataTransferBoth, Settings,
  OpenNewWindow,
} from 'iconoir-react';
import api from '../lib/api';
import Toast, { useToast } from '../components/Toast';
import './IntegrationsHub.css';

const BASE = '/integrations-hub';
const ICONS = {
  adnoc_erp: Database, adnoc_fleet: Truck, tamm: ShieldCheck, meta_whatsapp: Whatsapp, meta_instagram: Instagram,
  meta_facebook: Facebook, website: Globe, parts_vendor: Package, payments: CreditCard, sms_email: Mail,
};
const TABS = [
  { id: 'overview', icon: Network, label: 'Overview' },
  { id: 'log', icon: DataTransferBoth, label: 'Message log' },
  { id: 'monitoring', icon: Activity, label: 'Monitoring' },
  { id: 'admin', icon: Settings, label: 'Administration' },
];

/* DATETIME / TIMESTAMP come back as 'YYYY-MM-DD HH:MM:SS' (the server's clock). */
const toDate = s => { if (!s) return null; const d = new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T')); return Number.isNaN(d.getTime()) ? null : d; };
const fmtTime = (s, lang) => { const d = toDate(s); return d ? d.toLocaleString(lang || undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'; };
const fmtNum = n => (n == null ? '—' : Number(n).toLocaleString());
const fmtMs = n => (n == null ? '—' : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);
const fmtRate = r => (r == null ? '—' : `${Number(r).toFixed(r >= 99.95 || r < 10 ? 0 : 1)}%`);
function useAgo() {
  const { t } = useTranslation();
  return useCallback(s => {
    const d = toDate(s);
    if (!d) return t('ihub.never', 'No activity yet');
    const m = Math.round((Date.now() - d.getTime()) / 60000);
    if (m < 1) return t('ihub.just_now', 'Just now');
    if (m < 60) return t('ihub.min_ago', '{{n}} min ago', { n: m });
    const h = Math.round(m / 60);
    if (h < 24) return t('ihub.h_ago', '{{n}} h ago', { n: h });
    return t('ihub.d_ago', '{{n}} d ago', { n: Math.round(h / 24) });
  }, [t]);
}

/* ── Small pieces ─────────────────────────────────────────────────────── */
function ModeBadge({ mode, enabled = true }) {
  const { t } = useTranslation();
  if (!enabled && mode !== 'not_connected') return <span className="ih-badge mode-paused">{t('ihub.mode_paused', 'Paused')}</span>;
  const label = { sandbox: t('ihub.mode_sandbox', 'Sandbox'), live: t('ihub.mode_live', 'Live'), not_connected: t('ihub.mode_not_connected', 'Not connected') }[mode] || mode;
  return <span className={`ih-badge mode-${mode}`}>{mode === 'live' && <i className="ih-dot" />}{label}</span>;
}
const SandboxTag = () => { const { t } = useTranslation(); return <span className="ih-sbx">{t('ihub.mode_sandbox', 'Sandbox')}</span>; };
function StatusBadge({ status }) {
  const { t } = useTranslation();
  const label = { success: t('ihub.st_success', 'Delivered'), failed: t('ihub.st_failed', 'Failed'), pending: t('ihub.st_pending', 'Pending'), retrying: t('ihub.st_retrying', 'Retrying') }[status] || status;
  return <span className={`ih-status st-${status}`}>{label}</span>;
}
function Dir({ d }) {
  const { t } = useTranslation();
  return d === 'in'
    ? <span className="ih-dir in" title={t('ihub.dir_in', 'Inbound')}><ArrowDownLeft width={12} height={12} />{t('ihub.in', 'In')}</span>
    : <span className="ih-dir out" title={t('ihub.dir_out', 'Outbound')}><ArrowUpRight width={12} height={12} />{t('ihub.out', 'Out')}</span>;
}
function ConnIcon({ k, category, size = 34 }) {
  const I = ICONS[k] || Network;
  return <span className={`ih-cicon cat-${category}`} style={{ width: size, height: size }}><I width={size * 0.5} height={size * 0.5} /></span>;
}
function Empty({ children }) { return <div className="ih-empty">{children}</div>; }

/* ── Message viewer ───────────────────────────────────────────────────── */
function MessageModal({ id, names, canManage, onClose, onChanged, showToast }) {
  const { t, i18n } = useTranslation();
  const [m, setM] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [pane, setPane] = useState('payload');
  const load = useCallback(() => {
    api.get(`${BASE}/messages/${id}`).then(r => (r.success ? setM(r.data) : setErr(r.message || 'Not found'))).catch(() => setErr(t('ihub.network', 'Network error')));
  }, [id, t]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { const k = e => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  const retry = async () => {
    setBusy(true);
    const r = await api.post(`${BASE}/messages/${id}/retry`).catch(() => null);
    setBusy(false);
    if (r?.success) { setM(r.data); showToast(r.message, r.data.status === 'success' ? 'success' : 'warning'); onChanged?.(); }
    else showToast(r?.message || t('ihub.retry_failed', 'Retry failed'), 'error');
  };
  const json = v => (v == null ? t('ihub.none', '(none)') : JSON.stringify(v, null, 2));
  return (
    <div className="ih-overlay ih-overlay-top" onClick={onClose}>
      <div className="ih-modal" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
        <header className="ih-modal-head">
          <div>
            <h3>{m ? <><code>{m.event}</code> · {names[m.connector] || m.connector}</> : t('ihub.message', 'Message')}</h3>
            {m && <div className="ih-modal-tags"><Dir d={m.direction} /><StatusBadge status={m.status} />{m.sandbox ? <SandboxTag /> : <span className="ih-badge mode-live">{t('ihub.mode_live', 'Live')}</span>}
              {m.demo_seed && <span className="ih-muted">{t('ihub.demo_seed', 'Demo data')}</span>}</div>}
          </div>
          <button type="button" className="ih-icon-btn" onClick={onClose} aria-label={t('ihub.close', 'Close')}><Xmark width={16} height={16} /></button>
        </header>
        {err && <div className="ih-error">{err}</div>}
        {!m && !err && <div className="ih-loading">{t('ihub.loading', 'Loading…')}</div>}
        {m && <>
          <dl className="ih-meta">
            <div><dt>{t('ihub.reference', 'Reference')}</dt><dd>{m.reference || '—'}</dd></div>
            <div><dt>{t('ihub.when', 'When')}</dt><dd>{fmtTime(m.created_at, i18n.language)}</dd></div>
            <div><dt>{t('ihub.attempts', 'Attempts')}</dt><dd>{m.attempts}{m.attempts > 1 && m.updated_at ? ` · ${t('ihub.last', 'last')} ${fmtTime(m.updated_at, i18n.language)}` : ''}</dd></div>
            <div><dt>{t('ihub.latency', 'Latency')}</dt><dd>{fmtMs(m.latency_ms)}</dd></div>
            <div><dt>{t('ihub.message_id', 'Log ID')}</dt><dd>#{m.id}</dd></div>
          </dl>
          {m.error && <div className="ih-error"><WarningTriangle width={14} height={14} /> {m.error}</div>}
          <div className="ih-seg ih-seg-sm">
            <button type="button" className={pane === 'payload' ? 'on' : ''} onClick={() => setPane('payload')}>
              {m.direction === 'in' ? t('ihub.payload_in', 'Received payload') : t('ihub.payload_out', 'Sent payload')}</button>
            <button type="button" className={pane === 'response' ? 'on' : ''} onClick={() => setPane('response')}>
              {m.direction === 'in' ? t('ihub.our_answer', 'Our answer') : t('ihub.their_answer', 'Response')}</button>
          </div>
          <pre className="ih-json">{json(pane === 'payload' ? m.payload : m.response)}</pre>
          <footer className="ih-modal-foot">
            <span className="ih-muted">{m.sandbox ? t('ihub.sandbox_note', 'Simulated in Sandbox — nothing was sent outside the system.') : ''}</span>
            {m.status === 'failed' && canManage && (
              <button type="button" className="ih-btn primary" disabled={busy} onClick={retry}>
                <Refresh width={14} height={14} /> {busy ? t('ihub.retrying', 'Retrying…') : t('ihub.retry', 'Retry')}</button>
            )}
          </footer>
        </>}
      </div>
    </div>
  );
}

/* ── Connector drawer ─────────────────────────────────────────────────── */
function ConnectorDrawer({ k, onClose, onChanged, openMessage, showToast, version }) {
  const { t, i18n } = useTranslation();
  const ago = useAgo();
  const [c, setC] = useState(null);
  const [form, setForm] = useState({ config: {}, secrets: {} });
  const [busy, setBusy] = useState('');
  const [test, setTest] = useState(null);
  const load = useCallback(() => api.get(`${BASE}/connectors/${k}`).then(r => {
    if (r.success) { setC(r.data); setForm({ config: { ...r.data.state.config }, secrets: {} }); }
  }), [k]);
  useEffect(() => { setC(null); setTest(null); }, [k]);
  useEffect(() => { load(); }, [load, version]);
  useEffect(() => { const h = e => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);

  const can = !!c?.can_manage && !c?.builtin;
  const save = async (body, okMsg) => {
    setBusy('save');
    const r = await api.put(`${BASE}/connectors/${k}`, body).catch(() => null);
    setBusy('');
    if (r?.success) { showToast(okMsg || t('ihub.saved', 'Saved'), 'success'); await load(); onChanged(); }
    else showToast(r?.message || t('ihub.save_failed', 'Could not save'), 'error');
  };
  const runTest = async () => {
    setBusy('test'); setTest(null);
    const r = await api.post(`${BASE}/connectors/${k}/test`).catch(() => null);
    setBusy('');
    if (r?.success) { setTest(r.data); load(); onChanged(); } else showToast(r?.message || t('ihub.test_failed', 'Test failed'), 'error');
  };
  const secrets = Object.fromEntries(Object.entries(form.secrets).filter(([, v]) => v && v.trim()));
  const dirty = c && (JSON.stringify(form.config) !== JSON.stringify(c.state.config) || Object.keys(secrets).length > 0);
  const missing = c ? c.config.filter(f => f.required && (f.type === 'secret' ? !c.state.secrets_set[f.key] : !c.state.config[f.key])) : [];

  return (
    <div className="ih-overlay" onClick={onClose}>
      <aside className="ih-drawer" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
        {!c ? <div className="ih-loading">{t('ihub.loading', 'Loading…')}</div> : <>
          <header className="ih-drawer-head">
            <ConnIcon k={c.key} category={c.category} size={40} />
            <div className="ih-drawer-title">
              <h2>{c.name}</h2>
              <p>{c.system}</p>
            </div>
            <ModeBadge mode={c.state.mode} enabled={c.state.enabled} />
            <button type="button" className="ih-icon-btn" onClick={onClose} aria-label={t('ihub.close', 'Close')}><Xmark width={16} height={16} /></button>
          </header>

          <div className="ih-drawer-body">
            <p className="ih-desc">{c.description}</p>
            <div className="ih-kv-row">
              <div><span>{t('ihub.last_activity', 'Last activity')}</span><b>{ago(c.stats.last_at)}</b></div>
              <div><span>{t('ihub.vol_24h', '24 h volume')}</span><b>{fmtNum(c.stats.vol_24h)}</b></div>
              <div><span>{t('ihub.success_rate', 'Success rate')}</span><b>{fmtRate(c.stats.vol_24h ? c.stats.success_rate_24h : c.stats.success_rate_7d)}</b></div>
              <div><span>{t('ihub.avg_latency', 'Avg latency')}</span><b>{fmtMs(c.stats.latency_24h ?? c.stats.latency_7d)}</b></div>
            </div>

            {/* Connection */}
            <section className="ih-section">
              <h3>{t('ihub.connection', 'Connection')}</h3>
              {c.builtin ? (
                <div className="ih-note ok">
                  <CheckCircle width={15} height={15} />
                  <div>
                    {t('ihub.builtin_note', 'Built in and live — the website and app call the Pioneer public API with an API key; job events go out as webhooks.')}
                    {c.stats.api && <div className="ih-muted">{t('ihub.api_stats', '{{k}} active API key(s) · {{r}} requests · {{w}} active webhook endpoint(s)', { k: c.stats.api.active_keys, r: fmtNum(c.stats.api.requests), w: c.stats.api.webhooks_active })}</div>}
                    <div className="ih-links">{c.links.map(l => <Link key={l.label} to={l.to} className="ih-link">{l.label} <NavArrowRight width={12} height={12} /></Link>)}</div>
                  </div>
                </div>
              ) : <>
                <div className="ih-mode-row">
                  <div className="ih-seg" role="radiogroup" aria-label={t('ihub.mode', 'Mode')}>
                    {['not_connected', 'sandbox'].map(mo => (
                      <button key={mo} type="button" role="radio" aria-checked={c.state.mode === mo} className={c.state.mode === mo ? 'on' : ''}
                        disabled={!can || busy === 'save'} onClick={() => c.state.mode !== mo && save({ mode: mo }, mo === 'sandbox' ? t('ihub.now_sandbox', 'Connector switched to Sandbox') : t('ihub.now_off', 'Connector disconnected'))}>
                        {mo === 'sandbox' ? t('ihub.mode_sandbox', 'Sandbox') : t('ihub.mode_not_connected', 'Not connected')}
                      </button>
                    ))}
                    <button type="button" disabled title={t('ihub.live_hint', 'Live needs the production credentials and this system\'s live adapter')}>
                      <Lock width={11} height={11} /> {t('ihub.mode_live', 'Live')}
                    </button>
                  </div>
                  {c.state.mode !== 'not_connected' && (
                    <label className="ih-switch">
                      <input type="checkbox" checked={c.state.enabled} disabled={!can || busy === 'save'} onChange={e => save({ enabled: e.target.checked }, e.target.checked ? t('ihub.resumed', 'Connector resumed') : t('ihub.paused', 'Connector paused'))} />
                      <span>{t('ihub.enabled', 'Enabled')}</span>
                    </label>
                  )}
                </div>
                {c.state.mode === 'sandbox' && <p className="ih-hint"><InfoCircle width={13} height={13} /> {t('ihub.sandbox_explain', 'Sandbox: answers are simulated here (realistic latency, occasional failures). No call leaves the system.')}</p>}

                <form className="ih-form" onSubmit={e => { e.preventDefault(); save({ config: form.config, secrets }, t('ihub.settings_saved', 'Settings saved')); }}>
                  {c.config.map(f => (
                    <label key={f.key} className="ih-field">
                      <span>{f.label}{f.required && <i className="ih-req" title={t('ihub.required_live', 'Needed before Live')}>•</i>}
                        {f.type === 'secret' && <em className="ih-wo"><Key width={11} height={11} /> {t('ihub.write_only', 'write-only')}</em>}</span>
                      {f.type === 'select' ? (
                        <select value={form.config[f.key] || ''} disabled={!can} onChange={e => setForm(s => ({ ...s, config: { ...s.config, [f.key]: e.target.value } }))}>
                          <option value="">—</option>
                          {f.options.map(o => <option key={o} value={o}>{o}</option>)}
                        </select>
                      ) : f.type === 'secret' ? (
                        <input type="password" autoComplete="new-password" disabled={!can} value={form.secrets[f.key] || ''}
                          placeholder={c.state.secrets_set[f.key] ? '•••••••••••• ' + t('ihub.saved_replace', '(saved — type to replace)') : t('ihub.not_set', 'Not set')}
                          onChange={e => setForm(s => ({ ...s, secrets: { ...s.secrets, [f.key]: e.target.value } }))} />
                      ) : (
                        <input type={f.type === 'url' ? 'url' : 'text'} disabled={!can} value={form.config[f.key] || ''} placeholder={f.placeholder || ''}
                          onChange={e => setForm(s => ({ ...s, config: { ...s.config, [f.key]: e.target.value } }))} />
                      )}
                    </label>
                  ))}
                  {missing.length > 0 && (
                    <p className="ih-hint warn"><Lock width={13} height={13} /> {t('ihub.missing_for_live', 'Still needed before Live: {{list}}', { list: missing.map(f => f.label).join(', ') })}</p>
                  )}
                  {can && (
                    <div className="ih-form-actions">
                      <button type="button" className="ih-btn" disabled={!!busy} onClick={runTest}><Flash width={14} height={14} /> {busy === 'test' ? t('ihub.testing', 'Testing…') : t('ihub.test', 'Test connection')}</button>
                      <button type="submit" className="ih-btn primary" disabled={!dirty || !!busy}>{busy === 'save' ? t('ihub.saving', 'Saving…') : t('ihub.save', 'Save settings')}</button>
                    </div>
                  )}
                  {!can && !c.builtin && <p className="ih-hint">{t('ihub.view_only', 'View only — a manager configures connectors.')}</p>}
                </form>
                {(test || c.state.last_test) && (
                  <div className={`ih-note ${(test ? test.ok : c.state.last_test.status === 'success') ? 'ok' : 'bad'}`}>
                    {(test ? test.ok : c.state.last_test.status === 'success') ? <CheckCircle width={15} height={15} /> : <XmarkCircle width={15} height={15} />}
                    <div>
                      <b>{test ? t('ihub.test_result', 'Test connection') : t('ihub.last_test', 'Last test')}</b>
                      {' · '}{test ? fmtMs(test.latency_ms) : `${fmtTime(c.state.last_test.at, i18n.language)} · ${fmtMs(c.state.last_test.latency_ms)}`}
                      <div>{test ? test.message : c.state.last_test.message}</div>
                    </div>
                  </div>
                )}
              </>}
            </section>

            {/* What it exchanges */}
            <section className="ih-section">
              <h3>{t('ihub.exchanges', 'What it exchanges')}</h3>
              <div className="ih-exchanges">
                {c.exchanges.map(x => (
                  <details key={x.event + x.direction} className="ih-x">
                    <summary>
                      <Dir d={x.direction} /><b>{x.label}</b><code>{x.event}</code>
                    </summary>
                    <p className="ih-muted">{x.trigger}</p>
                    <table className="ih-map">
                      <thead><tr><th>{x.direction === 'out' ? t('ihub.pioneer', 'Pioneer') : c.short}</th><th />
                        <th>{x.direction === 'out' ? c.short : t('ihub.pioneer', 'Pioneer')}</th></tr></thead>
                      <tbody>{x.mapping.map(([a, b]) => <tr key={a + b}><td><code>{a}</code></td><td className="ih-arrow">→</td><td><code>{b}</code></td></tr>)}</tbody>
                    </table>
                  </details>
                ))}
              </div>
              <p className="ih-muted ih-small">{c.protocol}</p>
            </section>

            {/* Recent messages */}
            <section className="ih-section">
              <div className="ih-section-head">
                <h3>{t('ihub.recent', 'Recent messages')}</h3>
                <Link className="ih-link" to={`/integrations-hub?tab=log&connector=${c.key}`} onClick={onClose}>{t('ihub.open_log', 'Open in the log')} <NavArrowRight width={12} height={12} /></Link>
              </div>
              {c.recent.length === 0 ? <Empty>{t('ihub.no_messages', 'No messages yet.')}</Empty> : (
                <ul className="ih-recent">
                  {c.recent.map(m => (
                    <li key={m.id}>
                      <button type="button" onClick={() => openMessage(m.id)}>
                        <Dir d={m.direction} />
                        <span className="ih-recent-main"><code>{m.event}</code><span>{m.reference || '—'}</span></span>
                        <StatusBadge status={m.status} />
                        <span className="ih-recent-time">{ago(m.created_at)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </>}
      </aside>
    </div>
  );
}

/* ── Overview ─────────────────────────────────────────────────────────── */
function Overview({ data, openConnector }) {
  const { t } = useTranslation();
  const ago = useAgo();
  const { connectors, categories, summary } = data;
  const connected = summary.sandbox + summary.live;
  return (
    <>
      <div className="ih-kpis">
        <div className="ih-kpi"><span>{t('ihub.kpi_connected', 'Connected')}</span><b>{connected}<small>/{connectors.length}</small></b>
          <em>{t('ihub.kpi_connected_sub', '{{s}} in Sandbox · {{l}} live', { s: summary.sandbox, l: summary.live })}</em></div>
        <div className="ih-kpi"><span>{t('ihub.kpi_volume', 'Messages, 24 h')}</span><b>{fmtNum(summary.vol_24h)}</b><em>{t('ihub.kpi_volume_sub', 'in and out, all connectors')}</em></div>
        <div className="ih-kpi"><span>{t('ihub.kpi_rate', 'Success rate, 24 h')}</span><b className={summary.success_rate_24h != null && summary.success_rate_24h < 95 ? 'warn' : ''}>{fmtRate(summary.success_rate_24h)}</b>
          <em>{t('ihub.kpi_rate_sub', '{{f}} failed in 24 h', { f: summary.failed_24h })}</em></div>
        <Link to={`${BASE}?tab=log&status=failed`} className="ih-kpi ih-kpi-link"><span>{t('ihub.kpi_queue', 'Waiting for retry')}</span><b className={summary.open_failures ? 'bad' : ''}>{fmtNum(summary.open_failures)}</b>
          <em>{t('ihub.kpi_queue_sub', 'failed messages — open the queue')}</em></Link>
      </div>

      {categories.map(cat => {
        const list = connectors.filter(c => c.category === cat.key);
        if (!list.length) return null;
        return (
          <section key={cat.key} className="ih-group">
            <h2 className="ih-group-title">{t(`ihub.cat_${cat.key}`, cat.label)}</h2>
            <div className="ih-cards">
              {list.map(c => {
                const s = c.stats;
                const rate24 = s.vol_24h ? s.success_rate_24h : null;
                return (
                  <button key={c.key} type="button" className={`ih-card${c.state.mode === 'not_connected' ? ' is-off' : ''}`} onClick={() => openConnector(c.key)}>
                    <div className="ih-card-top">
                      <ConnIcon k={c.key} category={c.category} />
                      <div className="ih-card-name"><b>{c.name}</b><span>{c.system}</span></div>
                      <ModeBadge mode={c.state.mode} enabled={c.state.enabled} />
                    </div>
                    <div className="ih-card-stats">
                      <div><span>{t('ihub.last_activity', 'Last activity')}</span><b>{ago(s.last_at)}</b></div>
                      <div><span>{t('ihub.vol_24h', '24 h volume')}</span><b>{fmtNum(s.vol_24h)}</b></div>
                      <div><span>{t('ihub.success_rate', 'Success rate')}</span>
                        <b className={rate24 != null && rate24 < 95 ? 'warn' : ''}>{fmtRate(rate24 ?? (s.vol_7d ? s.success_rate_7d : null))}{rate24 == null && s.vol_7d ? <small> 7 d</small> : null}</b></div>
                    </div>
                    {(rate24 ?? s.success_rate_7d) != null && <div className="ih-meter"><i style={{ width: `${rate24 ?? s.success_rate_7d}%` }} /></div>}
                    {s.open_failures > 0 && <div className="ih-card-alert"><WarningTriangle width={12} height={12} /> {t('ihub.n_failed', '{{n}} failed — waiting for retry', { n: s.open_failures })}</div>}
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </>
  );
}

/* ── Message log ──────────────────────────────────────────────────────── */
function MessageLog({ connectors, openMessage, version, initial }) {
  const { t, i18n } = useTranslation();
  const names = useMemo(() => Object.fromEntries(connectors.map(c => [c.key, c.short])), [connectors]);
  const [f, setF] = useState({ connector: initial.connector || '', status: initial.status || '', direction: '', event: '', from: '', to: '', q: '' });
  const [qInput, setQInput] = useState('');
  const [page, setPage] = useState(1);
  const [res, setRes] = useState(null);
  const LIMIT = 25;
  useEffect(() => { const id = setTimeout(() => { setF(s => ({ ...s, q: qInput })); setPage(1); }, 300); return () => clearTimeout(id); }, [qInput]);
  useEffect(() => {
    const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    p.set('page', page); p.set('limit', LIMIT);
    api.get(`${BASE}/messages?${p}`).then(r => r.success && setRes(r));
  }, [f, page, version]);
  const set = (k, v) => { setF(s => ({ ...s, [k]: v, ...(k === 'connector' ? { event: '' } : {}) })); setPage(1); };
  const events = (res?.events || []).filter(e => !f.connector || e.connector === f.connector).map(e => e.event);
  const pages = res ? Math.max(1, Math.ceil(res.total / LIMIT)) : 1;
  const anyFilter = Object.values(f).some(Boolean);
  return (
    <section className="ih-panel">
      <div className="ih-filters">
        <select value={f.connector} onChange={e => set('connector', e.target.value)} aria-label={t('ihub.connector', 'Connector')}>
          <option value="">{t('ihub.all_connectors', 'All connectors')}</option>
          {connectors.map(c => <option key={c.key} value={c.key}>{c.short}</option>)}
        </select>
        <select value={f.event} onChange={e => set('event', e.target.value)} aria-label={t('ihub.event', 'Event')}>
          <option value="">{t('ihub.all_events', 'All events')}</option>
          {[...new Set(events)].map(ev => <option key={ev} value={ev}>{ev}</option>)}
        </select>
        <select value={f.status} onChange={e => set('status', e.target.value)} aria-label={t('ihub.status', 'Status')}>
          <option value="">{t('ihub.all_statuses', 'All statuses')}</option>
          <option value="success">{t('ihub.st_success', 'Delivered')}</option>
          <option value="failed">{t('ihub.st_failed', 'Failed')}</option>
          <option value="pending">{t('ihub.st_pending', 'Pending')}</option>
          <option value="retrying">{t('ihub.st_retrying', 'Retrying')}</option>
        </select>
        <select value={f.direction} onChange={e => set('direction', e.target.value)} aria-label={t('ihub.direction', 'Direction')}>
          <option value="">{t('ihub.in_and_out', 'In & out')}</option>
          <option value="in">{t('ihub.dir_in', 'Inbound')}</option>
          <option value="out">{t('ihub.dir_out', 'Outbound')}</option>
        </select>
        <label className="ih-date"><span>{t('ihub.from', 'From')}</span><input type="date" value={f.from} onChange={e => set('from', e.target.value)} /></label>
        <label className="ih-date"><span>{t('ihub.to', 'To')}</span><input type="date" value={f.to} onChange={e => set('to', e.target.value)} /></label>
        <div className="ih-search">
          <Search width={14} height={14} />
          <input value={qInput} onChange={e => setQInput(e.target.value)} placeholder={t('ihub.search_ref', 'Search reference — INV-…, WO-…, a plate')} />
        </div>
        {anyFilter && <button type="button" className="ih-btn ghost" onClick={() => { setF({ connector: '', status: '', direction: '', event: '', from: '', to: '', q: '' }); setQInput(''); setPage(1); }}>{t('ihub.clear', 'Clear')}</button>}
      </div>
      <div className="ih-table-wrap">
        <table className="ih-table">
          <thead><tr>
            <th>{t('ihub.when', 'When')}</th><th>{t('ihub.connector', 'Connector')}</th><th>{t('ihub.direction_short', 'Dir.')}</th><th>{t('ihub.event', 'Event')}</th>
            <th>{t('ihub.reference', 'Reference')}</th><th>{t('ihub.status', 'Status')}</th><th className="num">{t('ihub.attempts_short', 'Tries')}</th><th className="num">{t('ihub.latency', 'Latency')}</th><th />
          </tr></thead>
          <tbody>
            {!res && <tr><td colSpan={9} className="ih-td-empty">{t('ihub.loading', 'Loading…')}</td></tr>}
            {res && res.data.length === 0 && <tr><td colSpan={9} className="ih-td-empty">{t('ihub.no_match', 'No messages match these filters.')}</td></tr>}
            {res?.data.map(m => (
              <tr key={m.id} onClick={() => openMessage(m.id)} className={m.status === 'failed' ? 'is-failed' : ''}>
                <td className="nowrap">{fmtTime(m.created_at, i18n.language)}</td>
                <td className="nowrap"><span className="ih-conn"><ConnIcon k={m.connector} category={connectors.find(c => c.key === m.connector)?.category} size={20} />{names[m.connector] || m.connector}</span></td>
                <td><Dir d={m.direction} /></td>
                <td><code>{m.event}</code></td>
                <td className="ih-ref" title={m.reference || ''}>{m.reference || '—'}{m.error && <span className="ih-err-line">{m.error}</span>}</td>
                <td><StatusBadge status={m.status} /></td>
                <td className="num">{m.attempts}</td>
                <td className="num">{fmtMs(m.latency_ms)}</td>
                <td>{m.sandbox ? <SandboxTag /> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {res && res.total > 0 && (
        <div className="ih-pager">
          <span className="ih-muted">{t('ihub.showing', '{{a}}–{{b}} of {{n}}', { a: (page - 1) * LIMIT + 1, b: Math.min(res.total, page * LIMIT), n: fmtNum(res.total) })}</span>
          <button type="button" className="ih-icon-btn" disabled={page <= 1} onClick={() => setPage(p => p - 1)} aria-label={t('ihub.prev', 'Previous')}><NavArrowLeft width={14} height={14} /></button>
          <span>{page} / {pages}</span>
          <button type="button" className="ih-icon-btn" disabled={page >= pages} onClick={() => setPage(p => p + 1)} aria-label={t('ihub.next', 'Next')}><NavArrowRight width={14} height={14} /></button>
        </div>
      )}
    </section>
  );
}

/* ── Monitoring ───────────────────────────────────────────────────────── */
function Bars({ series, max, height = 120, labels = false, lang }) {
  return (
    <div className="ih-bars" style={{ height }}>
      {series.map(d => {
        const tot = d.ok + d.failed + (d.pending || 0);
        return (
          <div key={d.day} className="ih-bar-col" title={`${d.day}: ${d.ok} delivered, ${d.failed} failed`}>
            {labels && <span className="ih-bar-val">{tot || ''}</span>}
            <div className="ih-bar" style={{ height: `${max ? (tot / max) * 100 : 0}%` }}>
              {d.failed > 0 && <i className="f" style={{ flexGrow: d.failed }} />}
              {d.pending > 0 && <i className="p" style={{ flexGrow: d.pending }} />}
              {d.ok > 0 && <i className="ok" style={{ flexGrow: d.ok }} />}
            </div>
            {labels && <span className="ih-bar-lbl">{new Date(`${d.day}T12:00:00`).toLocaleDateString(lang || undefined, { weekday: 'short', day: 'numeric' })}</span>}
          </div>
        );
      })}
    </div>
  );
}

function Monitoring({ openMessage, openConnector, version, canManage, onChanged, showToast }) {
  const { t, i18n } = useTranslation();
  const ago = useAgo();
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(null);
  useEffect(() => { api.get(`${BASE}/monitoring`).then(r => r.success && setD(r.data)); }, [version]);
  if (!d) return <div className="ih-loading">{t('ihub.loading', 'Loading…')}</div>;
  const maxTotal = Math.max(1, ...d.totals.map(x => x.ok + x.failed + x.pending));
  const week = d.totals.reduce((s, x) => ({ ok: s.ok + x.ok, failed: s.failed + x.failed }), { ok: 0, failed: 0 });
  const active = d.connectors.filter(c => c.total > 0 || c.mode !== 'not_connected');
  const retry = async id => {
    setBusy(id);
    const r = await api.post(`${BASE}/messages/${id}/retry`).catch(() => null);
    setBusy(null);
    if (r?.success) { showToast(r.message, r.data.status === 'success' ? 'success' : 'warning'); onChanged(); }
    else showToast(r?.message || t('ihub.retry_failed', 'Retry failed'), 'error');
  };
  const names = Object.fromEntries(d.connectors.map(c => [c.key, c.name]));
  return (
    <div className="ih-mon">
      <section className="ih-panel">
        <div className="ih-panel-head"><h2><WarningTriangle width={15} height={15} /> {t('ihub.alerts', 'Alerts')}</h2><span className="ih-muted">{d.alerts.length}</span></div>
        {d.alerts.length === 0 ? <Empty><CheckCircle width={18} height={18} /> {t('ihub.no_alerts', 'All connections healthy.')}</Empty> : (
          <ul className="ih-alerts">
            {d.alerts.map((a, i) => (
              <li key={i} className={`lv-${a.level}`}>
                {a.level === 'critical' ? <XmarkCircle width={15} height={15} /> : a.level === 'warning' ? <WarningTriangle width={15} height={15} /> : <InfoCircle width={15} height={15} />}
                <span>{a.text}</span>
                <button type="button" className="ih-link" onClick={() => openConnector(a.connector)}>{t('ihub.open', 'Open')}</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="ih-panel">
        <div className="ih-panel-head">
          <h2><Activity width={15} height={15} /> {t('ihub.volume_7d', 'Volume, last 7 days')}</h2>
          <div className="ih-legend"><span><i className="ok" />{t('ihub.st_success', 'Delivered')} {fmtNum(week.ok)}</span><span><i className="f" />{t('ihub.st_failed', 'Failed')} {fmtNum(week.failed)}</span></div>
        </div>
        <Bars series={d.totals} max={maxTotal} height={190} labels lang={i18n.language} />
      </section>

      <section className="ih-panel">
        <div className="ih-panel-head"><h2><Network width={15} height={15} /> {t('ihub.per_connector', 'By connector')}</h2><span className="ih-muted">{t('ihub.seven_days', '7 days')}</span></div>
        <div className="ih-table-wrap">
          <table className="ih-table ih-mon-table">
            <thead><tr><th>{t('ihub.connector', 'Connector')}</th><th>{t('ihub.daily', 'Daily')}</th><th className="num">{t('ihub.messages', 'Messages')}</th>
              <th className="num">{t('ihub.st_failed', 'Failed')}</th><th className="num">{t('ihub.success_rate', 'Success rate')}</th><th className="num">{t('ihub.avg_latency', 'Avg latency')}</th><th className="num">p95</th></tr></thead>
            <tbody>
              {active.map(c => {
                const cmax = Math.max(1, ...c.series.map(x => x.ok + x.failed + x.pending));
                return (
                  <tr key={c.key} onClick={() => openConnector(c.key)}>
                    <td className="nowrap"><span className="ih-conn"><ConnIcon k={c.key} category={c.category} size={22} /><b>{c.name}</b> <ModeBadge mode={c.mode} enabled={c.enabled} /></span></td>
                    <td><Bars series={c.series} max={cmax} height={26} /></td>
                    <td className="num">{fmtNum(c.total)}</td>
                    <td className={`num${c.failed ? ' bad' : ''}`}>{fmtNum(c.failed)}</td>
                    <td className={`num${c.success_rate != null && c.success_rate < 95 ? ' warn' : ''}`}>{fmtRate(c.success_rate)}</td>
                    <td className="num">{fmtMs(c.avg_latency)}</td>
                    <td className="num">{fmtMs(c.p95_latency)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="ih-panel">
        <div className="ih-panel-head"><h2><XmarkCircle width={15} height={15} /> {t('ihub.failure_queue', 'Failure queue')}</h2>
          <Link className="ih-link" to={`${BASE}?tab=log&status=failed`}>{t('ihub.open_log', 'Open in the log')} <NavArrowRight width={12} height={12} /></Link></div>
        {d.failure_queue.length === 0 ? <Empty><CheckCircle width={18} height={18} /> {t('ihub.queue_empty', 'Nothing waiting — every message went through.')}</Empty> : (
          <ul className="ih-queue">
            {d.failure_queue.map(m => (
              <li key={m.id}>
                <button type="button" className="ih-queue-main" onClick={() => openMessage(m.id)}>
                  <span className="ih-queue-top"><b>{names[m.connector] || m.connector}</b><code>{m.event}</code><span className="ih-muted">{m.reference}</span></span>
                  <span className="ih-err-line">{m.error}</span>
                </button>
                <span className="ih-muted nowrap"><Clock width={12} height={12} /> {ago(m.created_at)} · {t('ihub.tries', '{{n}} tries', { n: m.attempts })}</span>
                {m.sandbox ? <SandboxTag /> : null}
                {canManage && <button type="button" className="ih-btn sm" disabled={busy === m.id} onClick={() => retry(m.id)}><Refresh width={13} height={13} /> {busy === m.id ? t('ihub.retrying', 'Retrying…') : t('ihub.retry', 'Retry')}</button>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ── Administration ───────────────────────────────────────────────────── */
function Administration({ version, connectors }) {
  const { t } = useTranslation();
  const [d, setD] = useState(null);
  useEffect(() => { api.get(`${BASE}/admin`).then(r => r.success && setD(r.data)); }, [version]);
  if (!d) return <div className="ih-loading">{t('ihub.loading', 'Loading…')}</div>;
  const modeOf = k => connectors.find(c => c.key === k)?.state.mode;
  return (
    <div className="ih-admin">
      <section className="ih-panel">
        <div className="ih-panel-head"><h2><Database width={15} height={15} /> {t('ihub.master_data', 'Master data')}</h2>
          <span className="ih-muted">{t('ihub.master_sub', 'The reference sets every site shares — kept in Pioneer, synced with ADNOC systems where a connector says so')}</span></div>
        <div className="ih-master">
          {d.master.map(m => (
            <div key={m.key} className="ih-mcard">
              <div className="ih-mcard-top"><span>{m.label}</span>{m.syncs && <ModeBadge mode={modeOf(m.syncs) || 'not_connected'} />}</div>
              <b>{fmtNum(m.count)}</b>
              <p>{m.sub}</p>
              <p className="ih-muted ih-small">{m.source}</p>
              <div className="ih-links">
                <Link className="ih-link" to={m.link}>{t('ihub.open', 'Open')} <NavArrowRight width={12} height={12} /></Link>
                {m.link2 && <Link className="ih-link" to={m.link2.to}>{m.link2.label} <NavArrowRight width={12} height={12} /></Link>}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="ih-panel">
        <div className="ih-panel-head"><h2><Settings width={15} height={15} /> {t('ihub.workflow_config', 'Workflow configuration')}</h2>
          <span className="ih-muted">{t('ihub.workflow_sub', 'The switches that change the Steps 1–7 workflow today, and where each one lives')}</span></div>
        <div className="ih-table-wrap">
          <table className="ih-table ih-wf">
            <thead><tr><th>{t('ihub.switch', 'Switch')}</th><th>{t('ihub.current', 'Now')}</th><th>{t('ihub.where', 'Where it is set')}</th></tr></thead>
            <tbody>
              {d.workflow.map(w => (
                <tr key={w.key} className="no-click">
                  <td>{w.label}</td>
                  <td className="nowrap"><span className={`ih-val ${/^(On|Always on)/.test(w.value) ? 'on' : /^Off|Not set/.test(w.value) ? 'off' : ''}`}>{w.value}</span></td>
                  <td><span className={`ih-kind k-${w.kind}`}>{{ env: t('ihub.kind_env', 'Server .env'), setting: t('ihub.kind_setting', 'Settings'), rule: t('ihub.kind_rule', 'Built-in rule') }[w.kind]}</span>{' '}
                    {w.link ? <Link className="ih-link" to={w.link}>{w.where}</Link> : <span className="ih-muted">{w.where}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="ih-panel">
        <div className="ih-panel-head"><h2><Key width={15} height={15} /> {t('ihub.api_access', 'API keys & webhooks')}</h2></div>
        <div className="ih-api">
          <div><span>{t('ihub.api_keys_active', 'Active API keys')}</span><b>{fmtNum(d.api.api_keys_active)}</b></div>
          <div><span>{t('ihub.webhooks_active', 'Active webhook endpoints')}</span><b>{fmtNum(d.api.webhooks_active)}</b></div>
          <div><span>{t('ihub.webhook_failed', 'Webhook failures, 24 h')}</span><b className={d.api.webhook_failed_24h ? 'bad' : ''}>{fmtNum(d.api.webhook_failed_24h)}</b></div>
          <Link to={d.api.link} className="ih-btn"><OpenNewWindow width={14} height={14} /> {t('ihub.manage_api', 'Manage API keys, webhooks and their delivery log')}</Link>
        </div>
      </section>
    </div>
  );
}

/* ── Page ─────────────────────────────────────────────────────────────── */
export default function IntegrationsHub() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const tab = TABS.some(x => x.id === params.get('tab')) ? params.get('tab') : 'overview';
  const drawerKey = tab === 'overview' || tab === 'monitoring' || tab === 'admin' ? params.get('connector') : null;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [messageId, setMessageId] = useState(null);
  const [simBusy, setSimBusy] = useState(false);
  const { toasts, showToast } = useToast();
  // The log opens with ?connector= / ?status= from a link (KPI, drawer, failure queue).
  const logInit = { connector: params.get('connector') || '', status: params.get('status') || '' };

  const load = useCallback(() => api.get(`${BASE}/connectors`).then(r => {
    if (r.success) { setData(r.data); setError(''); } else setError(r.message || t('ihub.load_failed', 'Could not load the Integrations hub.'));
  }).catch(() => setError(t('ihub.network', 'Network error'))), [t]);
  useEffect(() => { load(); }, [load, version]);
  const refresh = () => setVersion(v => v + 1);

  const go = (next, extra = {}) => {
    const p = new URLSearchParams();
    if (next !== 'overview') p.set('tab', next);
    for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
    setParams(p);
  };
  const openConnector = k => { const p = new URLSearchParams(params); p.set('connector', k); if (tab === 'log') p.delete('tab'); setParams(p); };
  const closeConnector = useCallback(() => { const p = new URLSearchParams(params); p.delete('connector'); setParams(p); }, [params, setParams]);

  const simulate = async () => {
    setSimBusy(true);
    const r = await api.post(`${BASE}/simulate`, { count: 30 }).catch(() => null);
    setSimBusy(false);
    if (r?.success) { showToast(t('ihub.simulated', '{{n}} sandbox messages generated ({{f}} failed)', { n: r.data.created, f: r.data.failed }), 'success'); refresh(); }
    else showToast(r?.message || t('ihub.sim_failed', 'Could not generate traffic'), 'error');
  };

  const names = useMemo(() => Object.fromEntries((data?.connectors || []).map(c => [c.key, c.name])), [data]);
  const canManage = !!data?.can_manage;
  const anySandbox = data && data.summary.sandbox > 0;

  return (
    <div className="ih">
      <Toast toasts={toasts} />
      <header className="ih-head">
        <div>
          <h1>{t('ihub.title', 'Integrations hub')}</h1>
          <p>{t('ihub.subtitle', 'External connections, message log, monitoring and administration — ADNOC systems, government services, channels and suppliers.')}</p>
        </div>
        <div className="ih-head-actions">
          <button type="button" className="ih-icon-btn lg" onClick={refresh} title={t('ihub.refresh', 'Refresh')} aria-label={t('ihub.refresh', 'Refresh')}><Refresh width={16} height={16} /></button>
          {canManage && (
            <button type="button" className="ih-btn primary" disabled={simBusy} onClick={simulate}>
              <Flash width={14} height={14} /> {simBusy ? t('ihub.generating', 'Generating…') : t('ihub.generate', 'Generate sandbox traffic')}
            </button>
          )}
        </div>
      </header>

      {anySandbox && (
        <div className="ih-banner">
          <span className="ih-sbx lg">{t('ihub.mode_sandbox', 'Sandbox')}</span>
          <span>{t('ihub.banner', 'External systems are simulated: realistic answers, latency and occasional failures, and nothing leaves Pioneer. Each connector goes Live when its production credentials and adapter are in — these screens stay the same.')}</span>
        </div>
      )}

      <nav className="ih-tabs" role="tablist">
        {TABS.map(x => (
          <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} className={tab === x.id ? 'on' : ''} onClick={() => go(x.id)}>
            <x.icon width={15} height={15} /> {t(`ihub.tab_${x.id}`, x.label)}
            {x.id === 'monitoring' && data?.summary.open_failures > 0 && <span className="ih-tab-count">{data.summary.open_failures}</span>}
          </button>
        ))}
      </nav>

      {error && <div className="ih-error">{error} <button type="button" className="ih-link" onClick={refresh}>{t('ihub.retry', 'Retry')}</button></div>}
      {!data && !error && <div className="ih-loading">{t('ihub.loading', 'Loading…')}</div>}
      {data && <>
        {tab === 'overview' && <Overview data={data} openConnector={openConnector} />}
        {tab === 'log' && <MessageLog key={`${logInit.connector}|${logInit.status}`} connectors={data.connectors} openMessage={setMessageId} version={version} initial={logInit} />}
        {tab === 'monitoring' && <Monitoring openMessage={setMessageId} openConnector={openConnector} version={version} canManage={canManage} onChanged={refresh} showToast={showToast} />}
        {tab === 'admin' && <Administration version={version} connectors={data.connectors} />}
      </>}

      {drawerKey && data && <ConnectorDrawer k={drawerKey} version={version} onClose={closeConnector} onChanged={refresh} openMessage={setMessageId} showToast={showToast} />}
      {messageId && <MessageModal id={messageId} names={names} canManage={canManage} onClose={() => setMessageId(null)} onChanged={refresh} showToast={showToast} />}
    </div>
  );
}
