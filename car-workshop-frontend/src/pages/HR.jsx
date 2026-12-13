/**
 * HR (owner, 30 Nov 2026): "No payroll, no recruitment. Only attendance and
 * transfer, and an org chart where they can add the technicians and the
 * staff." Three pages, one component:
 *
 *   /hr              the org chart: positions by who reports to whom, held by
 *                    a member of staff or a technician, or vacant; everyone not
 *                    on the chart in a list beside it, to place.
 *   /hr/attendance   the day's register: present, late, absent, leave, day
 *                    off, half day, with check-in / check-out (a technician
 *                    absent or on leave is counted out by the capacity planner).
 *   /hr/transfers    move someone to another position; the dated history.
 *
 * API: routes/hr.js (GET /hr/org, /hr/attendance, /hr/transfers …).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Group, Plus, Search, Xmark, EditPencil, Trash, NavArrowLeft, NavArrowRight, User, Wrench,
  ArrowRight, Check, Refresh, NavArrowDown, NavArrowUp,
} from 'iconoir-react';
import api from '../lib/api';
import './HR.css';

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const fmtDay = d => new Date(`${d}T00:00:00`).toLocaleDateString('en-AE', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
const initials = n => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();

/* ═══ Shared: the HR pages' header and section switch ═══ */
function HrHead({ t, view, children, sub }) {
  const navigate = useNavigate();
  const views = [['org', '/hr', t('hr.org_chart', 'Org chart')], ['attendance', '/hr/attendance', t('hr.attendance', 'Attendance')], ['transfers', '/hr/transfers', t('hr.transfers', 'Transfers')]];
  return (
    <header className="hr-head">
      <div className="hr-head-l">
        <span className="hr-ico" aria-hidden="true"><Group width={18} height={18} /></span>
        <div>
          <h1>{views.find(v => v[0] === view)?.[2]}</h1>
          {sub && <p>{sub}</p>}
        </div>
      </div>
      <nav className="hr-switch" aria-label={t('hr.title', 'HR')}>
        {views.map(([k, to, label]) => (
          <button key={k} type="button" className={view === k ? 'is-on' : ''} aria-current={view === k ? 'page' : undefined} onClick={() => navigate(to)}>{label}</button>
        ))}
      </nav>
      <div className="hr-head-r">{children}</div>
    </header>
  );
}

/* ═══ The org chart ═══ */
/** A small box for a person with nobody under them, in a stacked column. */
function LeafBox({ c, selected, onSelect, highlight, t }) {
  const hit = highlight && (String(c.person_name || '').toLowerCase().includes(highlight) || c.title.toLowerCase().includes(highlight));
  return (
    <div className={`hr-node is-small${!c.person_id ? ' is-vacant' : ''}${selected === c.id ? ' is-sel' : ''}${c.person_type === 'mechanic' ? ' is-tech' : ''}${hit ? ' is-hit' : ''}`}
      role="button" tabIndex={0} onClick={() => onSelect(c.id)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(c.id); } }}>
      <span className="hr-av" aria-hidden="true">{c.person_id ? initials(c.person_name) : '?'}</span>
      <span className="hr-node-txt"><b>{c.person_id ? c.person_name : t('hr.vacant', 'Vacant')}</b><span>{c.title}</span></span>
    </div>
  );
}

function OrgNode({ node, kids, selected, onSelect, highlight, collapsed, onToggle, t }) {
  const children = kids(node.id);
  // People with nobody under them stack in one column (a team's technicians,
  // the advisors under the manager): the chart stays narrow enough to read.
  const leaves = children.filter(c => !kids(c.id).length);
  const branches = children.filter(c => kids(c.id).length);
  const stack = leaves.length > 2;
  const isOpen = !collapsed.has(node.id);
  const vacant = !node.person_id;
  const hit = highlight && (String(node.person_name || '').toLowerCase().includes(highlight) || node.title.toLowerCase().includes(highlight));
  return (
    <li>
      <div className={`hr-node${vacant ? ' is-vacant' : ''}${selected === node.id ? ' is-sel' : ''}${hit ? ' is-hit' : ''}${node.person_type === 'mechanic' ? ' is-tech' : ''}`}
        role="button" tabIndex={0} onClick={() => onSelect(node.id)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(node.id); } }}>
        <span className="hr-av" aria-hidden="true">{vacant ? '?' : initials(node.person_name)}</span>
        <span className="hr-node-txt">
          <b>{vacant ? t('hr.vacant', 'Vacant') : node.person_name}</b>
          <span>{node.title}</span>
          {node.department && <em>{node.department}</em>}
        </span>
        {children.length > 0 && (
          <button type="button" className="hr-fold" onClick={e => { e.stopPropagation(); onToggle(node.id); }}
            aria-label={isOpen ? t('hr.collapse', 'Collapse') : t('hr.expand', 'Expand')} title={isOpen ? t('hr.collapse', 'Collapse') : t('hr.expand', 'Expand')}>
            {isOpen ? <NavArrowUp width={12} height={12} /> : <><NavArrowDown width={12} height={12} />{children.length}</>}
          </button>
        )}
      </div>
      {children.length > 0 && isOpen && (
        <ul>
          {stack && (
            <li className="hr-stack-li">
              <ul className="hr-stack">
                {leaves.map(c => <li key={c.id}><LeafBox c={c} selected={selected} onSelect={onSelect} highlight={highlight} t={t} /></li>)}
              </ul>
            </li>
          )}
          {(stack ? branches : children).map(c => <OrgNode key={c.id} node={c} kids={kids} selected={selected} onSelect={onSelect} highlight={highlight} collapsed={collapsed} onToggle={onToggle} t={t} />)}
        </ul>
      )}
    </li>
  );
}

function TransferForm({ t, org, person, onDone, compact = false }) {
  const [personKey, setPersonKey] = useState(person ? `${person.type}:${person.id}` : '');
  const [to, setTo] = useState('');
  const [newPos, setNewPos] = useState({ title: '', department: '', parent_id: '' });
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  useEffect(() => { if (person) setPersonKey(`${person.type}:${person.id}`); }, [person]);
  const who = org.people.find(p => p.key === personKey);
  const current = who?.position_id ? org.positions.find(p => p.id === who.position_id) : null;
  const vacant = org.positions.filter(p => !p.person_id);
  const submit = async () => {
    if (!who) { setMsg({ bad: true, text: t('hr.err_person', 'Choose who moves.') }); return; }
    if (!to) { setMsg({ bad: true, text: t('hr.err_to', 'Choose the position they move to.') }); return; }
    setBusy(true); setMsg(null);
    const body = { person_type: who.type, person_id: who.id, effective_date: date, reason: reason.trim() || undefined };
    if (to === 'new') body.new_position = { title: newPos.title, department: newPos.department || null, parent_id: newPos.parent_id ? Number(newPos.parent_id) : null };
    else body.to_position_id = Number(to);
    const r = await api.post('/hr/transfers', body).catch(() => null);
    setBusy(false);
    if (r?.success) { setMsg({ text: r.message }); setTo(''); setReason(''); setNewPos({ title: '', department: '', parent_id: '' }); onDone?.(); }
    else setMsg({ bad: true, text: r?.message || t('hr.err_save', 'That did not work.') });
  };
  const posLabel = p => `${p.title}${p.department ? ` · ${p.department}` : ''}`;
  return (
    <div className={`hr-form${compact ? ' is-compact' : ''}`}>
      {!person && (
        <label><span>{t('hr.who', 'Who')}</span>
          <select value={personKey} onChange={e => { setPersonKey(e.target.value); setMsg(null); }}>
            <option value="">{t('hr.choose_person', 'Choose a person…')}</option>
            <optgroup label={t('hr.staff', 'Staff')}>{org.people.filter(p => p.type === 'user').map(p => <option key={p.key} value={p.key}>{p.name} · {p.role}</option>)}</optgroup>
            <optgroup label={t('hr.technicians', 'Technicians')}>{org.people.filter(p => p.type === 'mechanic').map(p => <option key={p.key} value={p.key}>{p.name}{p.branch ? ` · ${p.branch}` : ''}</option>)}</optgroup>
            {/* Staff with no login: cashier, security, driver… (13 Dec 2026) */}
            {org.people.some(p => p.type === 'staff') && (
              <optgroup label={t('hr.no_login_staff', 'Staff without a login')}>{org.people.filter(p => p.type === 'staff').map(p => <option key={p.key} value={p.key}>{p.name} · {p.role}{p.branch ? ` · ${p.branch}` : ''}</option>)}</optgroup>
            )}
          </select>
        </label>
      )}
      {who && <p className="hr-now">{t('hr.now', 'Now')}: <b>{current ? posLabel(current) : t('hr.not_on_chart', 'Not on the chart')}</b></p>}
      <label><span>{t('hr.moves_to', 'Moves to')}</span>
        <select value={to} onChange={e => setTo(e.target.value)}>
          <option value="">{t('hr.choose_position', 'Choose a vacant position…')}</option>
          {vacant.map(p => <option key={p.id} value={p.id}>{posLabel(p)}</option>)}
          <option value="new">{t('hr.new_position_opt', '+ A new position…')}</option>
        </select>
      </label>
      {to === 'new' && (
        <div className="hr-row3">
          <input placeholder={t('hr.title_ph', 'Title, e.g. Team Leader')} value={newPos.title} onChange={e => setNewPos(n => ({ ...n, title: e.target.value }))} />
          <input list="hr-depts" placeholder={t('hr.department', 'Department')} value={newPos.department} onChange={e => setNewPos(n => ({ ...n, department: e.target.value }))} />
          <select value={newPos.parent_id} onChange={e => setNewPos(n => ({ ...n, parent_id: e.target.value }))} aria-label={t('hr.reports_to', 'Reports to')}>
            <option value="">{t('hr.reports_to_top', 'Reports to: nobody (top)')}</option>
            {org.positions.map(p => <option key={p.id} value={p.id}>{t('hr.reports_to', 'Reports to')}: {p.person_name || t('hr.vacant', 'Vacant')} · {p.title}</option>)}
          </select>
        </div>
      )}
      <div className="hr-row2">
        <label><span>{t('hr.effective', 'Effective date')}</span><input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        <label><span>{t('hr.reason', 'Reason')}</span><input value={reason} maxLength={500} placeholder={t('hr.reason_ph', 'Optional')} onChange={e => setReason(e.target.value)} /></label>
      </div>
      <div className="hr-actions">
        <button type="button" className="hr-btn primary" disabled={busy} onClick={submit}><ArrowRight width={15} height={15} /> {t('hr.transfer', 'Transfer')}</button>
        {msg && <span className={msg.bad ? 'hr-bad' : 'hr-good'}>{msg.text}</span>}
      </div>
    </div>
  );
}

function OrgChart({ t }) {
  const [org, setOrg] = useState(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [q, setQ] = useState('');
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [panel, setPanel] = useState(null); // 'add' | 'edit' | 'transfer' | null
  const [form, setForm] = useState({ title: '', department: '', parent_id: '', person: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  // Zoom: the whole chart fits the screen when it opens (owner: "everything in one screen"); − / + / Fit after.
  const canvasRef = useRef(null);
  const treeRef = useRef(null);
  const [zoom, setZoom] = useState(1);
  const [fitted, setFitted] = useState(false);
  const fit = useCallback(() => {
    const c = canvasRef.current; const tr = treeRef.current;
    if (!c || !tr) return;
    const natural = tr.scrollWidth / (zoom || 1);
    const z = Math.max(0.45, Math.min(1, (c.clientWidth - 40) / natural));
    setZoom(Math.round(z * 100) / 100);
  }, [zoom]);
  useLayoutEffect(() => {
    const c = canvasRef.current;
    if (c) c.scrollLeft = Math.max(0, (c.scrollWidth - c.clientWidth) / 2);
  }, [zoom, fitted]);

  const load = useCallback(async () => {
    const r = await api.get('/hr/org').catch(() => null);
    if (r?.success) { setOrg(r.data); setError(''); } else setError(r?.message || t('hr.err_load', 'Could not load the org chart.'));
  }, [t]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (org && !fitted && treeRef.current) { fit(); setFitted(true); } }, [org, fitted, fit]);

  const kids = useMemo(() => {
    const by = new Map();
    for (const p of org?.positions || []) { const k = p.parent_id || 0; if (!by.has(k)) by.set(k, []); by.get(k).push(p); }
    return id => by.get(id || 0) || [];
  }, [org]);
  const sel = org?.positions.find(p => p.id === selected) || null;
  const selPerson = sel?.person_id ? org.people.find(p => p.type === sel.person_type && p.id === sel.person_id) : null;
  const unplaced = (org?.people || []).filter(p => !p.position_id);
  const vacantCount = (org?.positions || []).filter(p => !p.person_id).length;
  const manage = !!org?.can_manage;

  const act = async (fn, okText) => {
    setBusy(true); setMsg(null);
    const r = await fn().catch(() => null);
    setBusy(false);
    if (r?.success) { setMsg({ text: r.message || okText }); setPanel(null); await load(); return r; }
    setMsg({ bad: true, text: r?.message || t('hr.err_save', 'That did not work.') });
    return null;
  };
  const openAdd = (parentId = sel?.id || '', person = '') => { setForm({ title: '', department: sel?.department || '', parent_id: parentId ? String(parentId) : '', person }); setPanel('add'); setMsg(null); };
  const openEdit = () => { setForm({ title: sel.title, department: sel.department || '', parent_id: sel.parent_id ? String(sel.parent_id) : '', person: '' }); setPanel('edit'); setMsg(null); };
  const saveAdd = () => {
    const [type, id] = form.person ? form.person.split(':') : [];
    const who = form.person ? org.people.find(p => p.key === form.person) : null;
    return act(() => api.post('/hr/positions', { title: form.title || who?.role || '', department: form.department || null, parent_id: form.parent_id ? Number(form.parent_id) : null,
      ...(type ? { person_type: type, person_id: Number(id) } : {}) }), t('hr.added', 'Position added'));
  };
  const saveEdit = () => act(() => api.patch(`/hr/positions/${sel.id}`, { title: form.title, department: form.department || null, parent_id: form.parent_id ? Number(form.parent_id) : null }), t('hr.saved', 'Saved'));
  const place = (positionId, person) => act(() => api.post(`/hr/positions/${positionId}/assign`, { person_type: person.type, person_id: person.id }));

  if (error) return <div className="hr-empty"><p>{error}</p><button className="hr-btn" onClick={load}><Refresh width={14} height={14} /> {t('common.retry', 'Try again')}</button></div>;
  if (!org) return <div className="hr-empty"><p>{t('hr.loading', 'Loading…')}</p></div>;
  const roots = kids(0);
  const highlight = q.trim().toLowerCase();

  return (
    <>
      <HrHead t={t} view="org" sub={t('hr.org_sub', { n: org.positions.length, v: vacantCount, u: unplaced.length, defaultValue: '{{n}} positions · {{v}} vacant · {{u}} not on the chart' })}>
        <label className="hr-search"><Search width={14} height={14} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={t('hr.find', 'Find a person or title')} />{q && <button type="button" onClick={() => setQ('')} aria-label={t('common.clear', 'Clear')}><Xmark width={12} height={12} /></button>}</label>
        {manage && <button type="button" className="hr-btn primary" onClick={() => openAdd('')}><Plus width={15} height={15} /> {t('hr.add_position', 'Add position')}</button>}
      </HrHead>
      <datalist id="hr-depts">{org.departments.map(d => <option key={d} value={d} />)}</datalist>

      <div className="hr-org">
        <div className="hr-canvas" ref={canvasRef}>
          {roots.length > 0 && (
            <div className="hr-zoom" role="group" aria-label={t('hr.zoom', 'Zoom')}>
              <button type="button" onClick={() => setZoom(z => Math.max(0.4, Math.round((z - 0.1) * 100) / 100))} aria-label={t('hr.zoom_out', 'Zoom out')}>−</button>
              <button type="button" onClick={fit}>{t('hr.fit', 'Fit')} · {Math.round(zoom * 100)}%</button>
              <button type="button" onClick={() => setZoom(z => Math.min(1.5, Math.round((z + 0.1) * 100) / 100))} aria-label={t('hr.zoom_in', 'Zoom in')}>+</button>
            </div>
          )}
          {roots.length === 0 ? (
            <div className="hr-start">
              <Group width={28} height={28} />
              <h3>{t('hr.empty_title', 'No org chart yet')}</h3>
              <p>{t('hr.empty_text', 'Start from the roles and teams already in the system: managers on top, each role beneath, technicians under their Team Leader. You can change everything after.')}</p>
              {manage && <button type="button" className="hr-btn primary" disabled={busy} onClick={() => act(() => api.post('/hr/org/starter'))}><Check width={15} height={15} /> {t('hr.start', 'Start from roles & teams')}</button>}
            </div>
          ) : (
            <ul className="hr-tree" ref={treeRef} style={{ zoom }}>
              {roots.map(r => <OrgNode key={r.id} node={r} kids={kids} selected={selected} onSelect={id => { setSelected(id); setPanel(null); setMsg(null); }}
                highlight={highlight} collapsed={collapsed} onToggle={id => setCollapsed(c => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; })} t={t} />)}
            </ul>
          )}
        </div>

        <aside className="hr-side">
          {sel ? (
            <section className="hr-card">
              <div className="hr-card-head">
                <span className="hr-av lg" aria-hidden="true">{sel.person_id ? initials(sel.person_name) : '?'}</span>
                <div>
                  <h3>{sel.person_id ? sel.person_name : t('hr.vacant', 'Vacant')}</h3>
                  <p>{sel.title}{sel.department ? ` · ${sel.department}` : ''}</p>
                  {selPerson && <p className="hr-muted">{selPerson.type === 'mechanic' ? <Wrench width={12} height={12} /> : <User width={12} height={12} />} {selPerson.role}{selPerson.branch ? ` · ${selPerson.branch}` : ''}{selPerson.phone ? ` · ${selPerson.phone}` : ''}{selPerson.no_login ? ` · ${t('hr.no_login', 'no login')}` : ''}</p>}
                </div>
                <button type="button" className="hr-x" onClick={() => setSelected(null)} aria-label={t('common.close', 'Close')}><Xmark width={14} height={14} /></button>
              </div>
              <p className="hr-muted">{t('hr.reports_to', 'Reports to')}: {(() => { const p = org.positions.find(x => x.id === sel.parent_id); return p ? `${p.person_name || t('hr.vacant', 'Vacant')} · ${p.title}` : t('hr.top', 'Top of the chart'); })()}
                {' · '}{t('hr.n_under', { count: kids(sel.id).length, defaultValue: '{{count}} under' })}</p>
              {manage && !panel && (
                <div className="hr-btns">
                  {sel.person_id && <button type="button" className="hr-btn" onClick={() => { setPanel('transfer'); setMsg(null); }}><ArrowRight width={14} height={14} /> {t('hr.transfer', 'Transfer')}</button>}
                  <button type="button" className="hr-btn" onClick={() => openAdd(sel.id)}><Plus width={14} height={14} /> {t('hr.add_below', 'Add below')}</button>
                  <button type="button" className="hr-btn" onClick={openEdit}><EditPencil width={14} height={14} /> {t('hr.edit', 'Edit')}</button>
                  {sel.person_id
                    ? <button type="button" className="hr-btn" disabled={busy} onClick={() => act(() => api.post(`/hr/positions/${sel.id}/vacate`))}>{t('hr.vacate', 'Take off the chart')}</button>
                    : <button type="button" className="hr-btn danger" disabled={busy} onClick={() => { if (window.confirm(t('hr.remove_confirm', 'Remove this position? The positions under it will report one level up.'))) act(() => api.delete(`/hr/positions/${sel.id}`)).then(r => r && setSelected(null)); }}><Trash width={14} height={14} /> {t('hr.remove', 'Remove')}</button>}
                </div>
              )}
              {manage && !sel.person_id && !panel && unplaced.length > 0 && (
                <label className="hr-place"><span>{t('hr.place_here', 'Place someone here')}</span>
                  <select value="" onChange={e => { const p = unplaced.find(x => x.key === e.target.value); if (p) place(sel.id, p); }}>
                    <option value="">{t('hr.choose_person', 'Choose a person…')}</option>
                    {unplaced.map(p => <option key={p.key} value={p.key}>{p.name} · {p.role}</option>)}
                  </select>
                </label>
              )}
              {panel === 'transfer' && <TransferForm t={t} org={org} person={selPerson} compact onDone={async () => { setPanel(null); await load(); }} />}
              {(panel === 'add' || panel === 'edit') && (
                <div className="hr-form is-compact">
                  <label><span>{t('hr.title_label', 'Title')}</span><input value={form.title} autoFocus placeholder={t('hr.title_ph', 'Title, e.g. Team Leader')} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} /></label>
                  <label><span>{t('hr.department', 'Department')}</span><input list="hr-depts" value={form.department} onChange={e => setForm(f => ({ ...f, department: e.target.value }))} /></label>
                  <label><span>{t('hr.reports_to', 'Reports to')}</span>
                    <select value={form.parent_id} onChange={e => setForm(f => ({ ...f, parent_id: e.target.value }))}>
                      <option value="">{t('hr.top', 'Top of the chart')}</option>
                      {org.positions.filter(p => panel !== 'edit' || p.id !== sel.id).map(p => <option key={p.id} value={p.id}>{p.person_name || t('hr.vacant', 'Vacant')} · {p.title}</option>)}
                    </select>
                  </label>
                  {panel === 'add' && (
                    <label><span>{t('hr.held_by', 'Held by')}</span>
                      <select value={form.person} onChange={e => setForm(f => ({ ...f, person: e.target.value }))}>
                        <option value="">{t('hr.leave_vacant', 'Nobody yet (vacant)')}</option>
                        {unplaced.map(p => <option key={p.key} value={p.key}>{p.name} · {p.role}</option>)}
                      </select>
                    </label>
                  )}
                  <div className="hr-actions">
                    <button type="button" className="hr-btn primary" disabled={busy} onClick={panel === 'add' ? saveAdd : saveEdit}><Check width={14} height={14} /> {t('hr.save', 'Save')}</button>
                    <button type="button" className="hr-btn" onClick={() => setPanel(null)}>{t('common.cancel', 'Cancel')}</button>
                  </div>
                </div>
              )}
              {msg && <p className={msg.bad ? 'hr-bad' : 'hr-good'}>{msg.text}</p>}
            </section>
          ) : panel === 'add' ? (
            <section className="hr-card">
              <h3 className="hr-card-title">{t('hr.add_position', 'Add position')}</h3>
              <div className="hr-form is-compact">
                <label><span>{t('hr.title_label', 'Title')}</span><input value={form.title} autoFocus placeholder={t('hr.title_ph', 'Title, e.g. Team Leader')} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} /></label>
                <label><span>{t('hr.department', 'Department')}</span><input list="hr-depts" value={form.department} onChange={e => setForm(f => ({ ...f, department: e.target.value }))} /></label>
                <label><span>{t('hr.reports_to', 'Reports to')}</span>
                  <select value={form.parent_id} onChange={e => setForm(f => ({ ...f, parent_id: e.target.value }))}>
                    <option value="">{t('hr.top', 'Top of the chart')}</option>
                    {org.positions.map(p => <option key={p.id} value={p.id}>{p.person_name || t('hr.vacant', 'Vacant')} · {p.title}</option>)}
                  </select>
                </label>
                <label><span>{t('hr.held_by', 'Held by')}</span>
                  <select value={form.person} onChange={e => setForm(f => ({ ...f, person: e.target.value }))}>
                    <option value="">{t('hr.leave_vacant', 'Nobody yet (vacant)')}</option>
                    {unplaced.map(p => <option key={p.key} value={p.key}>{p.name} · {p.role}</option>)}
                  </select>
                </label>
                <div className="hr-actions">
                  <button type="button" className="hr-btn primary" disabled={busy} onClick={saveAdd}><Check width={14} height={14} /> {t('hr.save', 'Save')}</button>
                  <button type="button" className="hr-btn" onClick={() => setPanel(null)}>{t('common.cancel', 'Cancel')}</button>
                </div>
                {msg && <p className={msg.bad ? 'hr-bad' : 'hr-good'}>{msg.text}</p>}
              </div>
            </section>
          ) : (
            <p className="hr-hint">{t('hr.click_hint', 'Click a box to see the person, move them, or add a position below.')}</p>
          )}

          <section className="hr-card">
            <h3 className="hr-card-title">{t('hr.not_on_chart', 'Not on the chart')} <span className="hr-count">{unplaced.length}</span></h3>
            {unplaced.length === 0 ? <p className="hr-muted">{t('hr.all_placed', 'Everyone has a position.')}</p> : (
              <ul className="hr-people">
                {unplaced.map(p => (
                  <li key={p.key}>
                    <span className="hr-av sm" aria-hidden="true">{initials(p.name)}</span>
                    <span className="hr-pname"><b>{p.name}</b><span>{p.role}</span></span>
                    {manage && <button type="button" className="hr-btn sm" onClick={() => { setSelected(null); openAdd(sel?.id || '', p.key); setForm(f => ({ ...f, title: p.role, person: p.key })); }}>{t('hr.place', 'Place')}</button>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}

/* ═══ Attendance ═══ */
const STATUS = [
  ['present', 'P', 'Present'], ['late', 'L', 'Late'], ['absent', 'A', 'Absent'],
  ['leave', 'LV', 'On leave'], ['off', 'O', 'Day off'], ['half_day', '½', 'Half day'],
];
function Attendance({ t }) {
  const [params, setParams] = useSearchParams();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(params.get('date') || '') ? params.get('date') : today();
  const setDate = d => { const n = new URLSearchParams(params); if (d === today()) n.delete('date'); else n.set('date', d); setParams(n, { replace: true }); };
  const [data, setData] = useState(null);
  const [edits, setEdits] = useState({});
  const [who, setWho] = useState('all');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [month, setMonth] = useState(null);

  const load = useCallback(async () => {
    setData(null); setEdits({}); setMsg(null);
    const r = await api.get(`/hr/attendance?date=${date}`).catch(() => null);
    if (r?.success) setData(r.data); else setMsg({ bad: true, text: r?.message || t('hr.err_load_att', 'Could not load the attendance.') });
  }, [date, t]);
  useEffect(() => { load(); }, [load]);
  const loadMonth = async () => {
    const r = await api.get(`/hr/attendance/month?month=${date.slice(0, 7)}`).catch(() => null);
    if (r?.success) setMonth(r.data);
  };

  const rowOf = p => ({ ...(p.record || {}), ...(edits[p.key] || {}) });
  const set = (p, patch) => setEdits(e => ({ ...e, [p.key]: { ...(e[p.key] || p.record || {}), ...patch } }));
  const list = (data?.people || []).filter(p => (who === 'all' || (who === 'staff' ? p.type !== 'mechanic' : p.type === 'mechanic'))
    && (!q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase())));
  const groups = useMemo(() => {
    const by = new Map();
    for (const p of list) { const d = p.department || 'Staff'; if (!by.has(d)) by.set(d, []); by.get(d).push(p); }
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [list]);
  const dirty = Object.keys(edits).length;
  const canEdit = !!data?.can_attend && date <= today();
  const counts = useMemo(() => {
    const c = Object.fromEntries(STATUS.map(([k]) => [k, 0])); let none = 0;
    for (const p of data?.people || []) { const s = rowOf(p).status; if (s) c[s]++; else none++; }
    return { ...c, none };
  }, [data, edits]); // eslint-disable-line react-hooks/exhaustive-deps

  const markRest = () => {
    const n = { ...edits };
    for (const p of list) if (!rowOf(p).status) n[p.key] = { ...(p.record || {}), ...(n[p.key] || {}), status: p.planned_leave ? 'leave' : 'present' };
    setEdits(n);
  };
  const save = async () => {
    setBusy(true); setMsg(null);
    const records = Object.entries(edits).map(([key, v]) => { const [type, id] = key.split(':'); return { person_type: type, person_id: Number(id), status: v.status || '', check_in: v.check_in || null, check_out: v.check_out || null, note: v.note || null }; });
    const r = await api.put('/hr/attendance', { date, records }).catch(() => null);
    setBusy(false);
    if (r?.success) { setMsg({ text: r.message }); await load(); setMsg({ text: r.message }); }
    else setMsg({ bad: true, text: r?.message || t('hr.err_save', 'That did not work.') });
  };

  return (
    <>
      <HrHead t={t} view="attendance" sub={fmtDay(date)}>
        <div className="hr-day">
          <button type="button" className="hr-btn icon" onClick={() => setDate(addDays(date, -1))} aria-label={t('hr.prev_day', 'Previous day')}><NavArrowLeft width={15} height={15} /></button>
          <input type="date" value={date} max={today()} onChange={e => e.target.value && setDate(e.target.value)} />
          <button type="button" className="hr-btn icon" disabled={date >= today()} onClick={() => setDate(addDays(date, 1))} aria-label={t('hr.next_day', 'Next day')}><NavArrowRight width={15} height={15} /></button>
          {date !== today() && <button type="button" className="hr-btn sm" onClick={() => setDate(today())}>{t('hr.today', 'Today')}</button>}
        </div>
        <button type="button" className="hr-btn" onClick={() => (month ? setMonth(null) : loadMonth())}>{month ? t('hr.day_view', 'Day register') : t('hr.month_view', 'Month summary')}</button>
      </HrHead>

      {month ? (
        <section className="hr-card hr-month">
          <h3 className="hr-card-title">{t('hr.month_title', { m: month.month, defaultValue: 'Days in {{m}}' })}</h3>
          <div className="hr-scroll">
            <table className="hr-table">
              <thead><tr><th>{t('hr.person', 'Person')}</th>{STATUS.map(([k, , label]) => <th key={k} className="num">{t(`hr.st.${k}`, label)}</th>)}</tr></thead>
              <tbody>{month.people.map(p => (
                <tr key={p.key}><td><b>{p.name}</b> <span className="hr-muted">{p.role}</span></td>{STATUS.map(([k]) => <td key={k} className={`num${p.days[k] ? '' : ' hr-muted'}`}>{p.days[k] || '·'}</td>)}</tr>
              ))}</tbody>
            </table>
          </div>
        </section>
      ) : (
        <>
          <div className="hr-bar">
            <div className="hr-seg" role="group">
              {[['all', t('hr.everyone', 'Everyone')], ['staff', t('hr.staff', 'Staff')], ['tech', t('hr.technicians', 'Technicians')]].map(([k, label]) => (
                <button key={k} type="button" className={who === k ? 'is-on' : ''} onClick={() => setWho(k)}>{label}</button>
              ))}
            </div>
            <label className="hr-search"><Search width={14} height={14} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={t('hr.find_person', 'Find a person')} /></label>
            <div className="hr-counts">
              {STATUS.map(([k, , label]) => counts[k] > 0 && <span key={k} className={`hr-chip st-${k}`}>{t(`hr.st.${k}`, label)} {counts[k]}</span>)}
              {counts.none > 0 && <span className="hr-chip">{t('hr.not_recorded', 'Not recorded')} {counts.none}</span>}
            </div>
            {canEdit && counts.none > 0 && <button type="button" className="hr-btn" onClick={markRest}><Check width={14} height={14} /> {t('hr.mark_rest', 'Mark the rest present')}</button>}
          </div>

          {!data ? <div className="hr-empty"><p>{msg?.text || t('hr.loading', 'Loading…')}</p></div> : (
            <div className="hr-card hr-att">
              {groups.map(([dept, ps]) => (
                <div key={dept} className="hr-att-group">
                  <h4>{dept} <span className="hr-muted">{ps.length}</span></h4>
                  {ps.map(p => {
                    const r = rowOf(p);
                    return (
                      <div key={p.key} className={`hr-att-row${edits[p.key] ? ' is-dirty' : ''}`}>
                        <span className="hr-av sm" aria-hidden="true">{initials(p.name)}</span>
                        <span className="hr-pname"><b>{p.name}</b><span>{p.title}{p.planned_leave ? ` · ${t('hr.planned_leave', 'leave booked')}` : ''}</span></span>
                        <div className="hr-st" role="radiogroup" aria-label={t('hr.status_of', { n: p.name, defaultValue: 'Status of {{n}}' })}>
                          {STATUS.map(([k, short, label]) => (
                            <button key={k} type="button" role="radio" aria-checked={r.status === k} title={t(`hr.st.${k}`, label)} disabled={!canEdit}
                              className={`st-${k}${r.status === k ? ' is-on' : ''}`} onClick={() => set(p, { status: r.status === k ? '' : k })}>{short}</button>
                          ))}
                        </div>
                        <input type="time" className="hr-time" value={r.check_in || ''} disabled={!canEdit || ['absent', 'leave', 'off'].includes(r.status)} aria-label={t('hr.in', 'In')} onChange={e => set(p, { check_in: e.target.value })} />
                        <input type="time" className="hr-time" value={r.check_out || ''} disabled={!canEdit || ['absent', 'leave', 'off'].includes(r.status)} aria-label={t('hr.out', 'Out')} onChange={e => set(p, { check_out: e.target.value })} />
                        <input className="hr-note" value={r.note || ''} maxLength={255} disabled={!canEdit} placeholder={t('hr.note', 'Note')} onChange={e => set(p, { note: e.target.value })} />
                      </div>
                    );
                  })}
                </div>
              ))}
              {groups.length === 0 && <p className="hr-muted">{t('hr.nobody', 'Nobody matches.')}</p>}
            </div>
          )}

          {(dirty > 0 || msg) && (
            <div className="hr-savebar">
              {msg && <span className={msg.bad ? 'hr-bad' : 'hr-good'}>{msg.text}</span>}
              {dirty > 0 && <>
                <span>{t('hr.unsaved', { count: dirty, defaultValue: '{{count}} change(s) not saved' })}</span>
                <button type="button" className="hr-btn" onClick={() => setEdits({})}>{t('hr.discard', 'Discard')}</button>
                <button type="button" className="hr-btn primary" disabled={busy} onClick={save}><Check width={14} height={14} /> {t('hr.save_att', 'Save attendance')}</button>
              </>}
            </div>
          )}
        </>
      )}
    </>
  );
}

/* ═══ Transfers ═══ */
function Transfers({ t }) {
  const [org, setOrg] = useState(null);
  const [list, setList] = useState(null);
  const load = useCallback(async () => {
    const [o, l] = await Promise.all([api.get('/hr/org').catch(() => null), api.get('/hr/transfers').catch(() => null)]);
    if (o?.success) setOrg(o.data);
    setList(l?.success ? l.data : []);
  }, []);
  useEffect(() => { load(); }, [load]);
  const where = (title, dept, rep) => (title ? <><b>{title}</b>{dept ? ` · ${dept}` : ''}{rep ? <span className="hr-muted"> · {t('hr.under', 'under')} {rep}</span> : null}</> : <span className="hr-muted">{t('hr.not_on_chart', 'Not on the chart')}</span>);
  return (
    <>
      <HrHead t={t} view="transfers" sub={t('hr.transfers_sub', 'Move someone to another position; every move is kept with its date and reason.')} />
      <div className="hr-two">
        {org?.can_manage && (
          <section className="hr-card">
            <h3 className="hr-card-title">{t('hr.new_transfer', 'New transfer')}</h3>
            <datalist id="hr-depts">{org.departments.map(d => <option key={d} value={d} />)}</datalist>
            <TransferForm t={t} org={org} onDone={load} />
          </section>
        )}
        <section className="hr-card">
          <h3 className="hr-card-title">{t('hr.history', 'History')} <span className="hr-count">{list?.length || 0}</span></h3>
          {!list ? <p className="hr-muted">{t('hr.loading', 'Loading…')}</p> : list.length === 0 ? <p className="hr-muted">{t('hr.no_transfers', 'No transfers yet.')}</p> : (
            <ul className="hr-hist">
              {list.map(x => (
                <li key={x.id}>
                  <div className="hr-hist-top"><b>{x.person_name}</b><span className="hr-muted">{fmtDay(String(x.effective_date).slice(0, 10))}</span></div>
                  <div className="hr-hist-move">{where(x.from_title, x.from_department, x.from_reports_to)} <ArrowRight width={13} height={13} /> {where(x.to_title, x.to_department, x.to_reports_to)}</div>
                  {(x.reason || x.created_by_name) && <div className="hr-muted sm">{x.reason}{x.reason && x.created_by_name ? ' · ' : ''}{x.created_by_name ? t('hr.by', { n: x.created_by_name, defaultValue: 'by {{n}}' }) : ''}</div>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}

export default function HR({ view = 'org' }) {
  const { t } = useTranslation();
  return (
    <div className="page-container hr-page">
      {view === 'attendance' ? <Attendance t={t} /> : view === 'transfers' ? <Transfers t={t} /> : <OrgChart t={t} />}
    </div>
  );
}
