/*
 * Service Bays: the bay board. Page pattern: Figma "Traseallo
 * Admin Dashboard — Redesign" (header, scope tabs with counts, number cards);
 * content: the bay board design (each bay occupied, available or closed,
 * with the job, vehicle and technician on it). Traseallo admin look.
 *
 * Replaces Pioneer's leftover delivery-zones screen (map, radius, fee per km),
 * whose fields the service_bays table never had. Placing a job on a bay by
 * drag and drop comes with Phase 3; today a job's bay is set on the job.
 * Data: GET /service-bays (each bay with its open_work_orders).
 */
import { useState, useEffect, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Plus, EditPencil, Trash, Refresh, Garage, Xmark } from 'iconoir-react';
import api from '../lib/api';
import Toast, { useToast } from '../components/Toast';
import { woLabel, woTone } from '../lib/statusLabels';
import './ServiceBays.css';

const BAY_TYPES = ['general', 'quick_service', 'diagnostic', 'bodywork', 'tire', 'alignment'];
const BAY_TYPE_DEFAULTS = {
  general: 'General', quick_service: 'Quick service', diagnostic: 'Diagnostics',
  bodywork: 'Bodywork', tire: 'Tyres', alignment: 'Alignment',
};
const EMPTY = { name: '', bay_number: '', bay_type: 'general', capacity: 1, notes: '', is_active: true };

const STATE_TONE = {
  occupied: { bg: 'var(--blue-100)', color: 'var(--blue-700)', dot: 'var(--blue-600)' },
  available: { bg: 'var(--green-100)', color: 'var(--green-700)', dot: 'var(--green-600)' },
  closed: { bg: 'var(--slate-100)', color: 'var(--slate-600)', dot: 'var(--neutral-400)' },
};

const bayState = (bay) => (!Number(bay.is_active) ? 'closed' : (bay.open_work_orders || []).length ? 'occupied' : 'available');

function BayForm({ bay, onClose, onSaved }) {
  const { t } = useTranslation();
  const [form, setForm] = useState(bay ? {
    name: bay.name || '', bay_number: bay.bay_number || '', bay_type: bay.bay_type || 'general',
    capacity: bay.capacity || 1, notes: bay.notes || '', is_active: !!Number(bay.is_active),
  } : EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const save = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) { setError(t('ui.bays.name_needed', 'Give the bay a name.')); return; }
    setSaving(true); setError('');
    try {
      const body = { ...form, name: form.name.trim(), capacity: Number(form.capacity) || 1 };
      const res = bay ? await api.put(`/service-bays/${bay.id}`, body) : await api.post('/service-bays', body);
      if (res?.success) onSaved(); else setError(res?.message || t('ui.bays.save_failed', 'The bay could not be saved.'));
    } catch { setError(t('ui.bays.save_failed', 'The bay could not be saved.')); }
    finally { setSaving(false); }
  };
  return (
    <div className="bb-modal-scrim" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="bb-modal" role="dialog" aria-modal="true" onSubmit={save}>
        <div className="bb-modal-head">
          <h2>{bay ? t('ui.bays.edit', 'Edit bay') : t('ui.bays.add', 'Add bay')}</h2>
          <button type="button" className="pk-iconbtn" onClick={onClose} aria-label={t('common.close', 'Close')}><Xmark width={16} height={16} /></button>
        </div>
        <div className="bb-modal-body">
          {error && <div className="bb-error">{error}</div>}
          <div className="bb-row2">
            <label className="bb-field"><span>{t('ui.bays.name', 'Name')}</span>
              <input className="pk-input" value={form.name} onChange={e => set('name', e.target.value)} placeholder={t('ui.bays.name_ph', 'Bay 1')} autoFocus /></label>
            <label className="bb-field"><span>{t('ui.bays.number', 'Number')}</span>
              <input className="pk-input" value={form.bay_number} onChange={e => set('bay_number', e.target.value)} placeholder="1" /></label>
          </div>
          <div className="bb-row2">
            <label className="bb-field"><span>{t('ui.bays.type', 'Type')}</span>
              <select className="pk-input" value={form.bay_type} onChange={e => set('bay_type', e.target.value)}>
                {BAY_TYPES.map(k => <option key={k} value={k}>{t(`ui.bays.types.${k}`, BAY_TYPE_DEFAULTS[k])}</option>)}
              </select></label>
            <label className="bb-field"><span>{t('ui.bays.capacity', 'Vehicles at once')}</span>
              <input className="pk-input" type="number" min="1" value={form.capacity} onChange={e => set('capacity', e.target.value)} /></label>
          </div>
          <label className="bb-field"><span>{t('ui.bays.notes', 'Notes')}</span>
            <input className="pk-input" value={form.notes} onChange={e => set('notes', e.target.value)} placeholder={t('ui.bays.notes_ph', 'e.g. closed for cleaning until Thursday')} /></label>
          <label className="bb-check">
            <input type="checkbox" className="pk-check" checked={form.is_active} onChange={e => set('is_active', e.target.checked)} />
            {t('ui.bays.open', 'Open for work')}
          </label>
        </div>
        <div className="bb-modal-foot">
          <button type="button" className="pk-btn" onClick={onClose}>{t('common.cancel', 'Cancel')}</button>
          <button type="submit" className="pk-btn pk-btn--primary" disabled={saving}>{saving ? t('common.saving', 'Saving…') : t('common.save', 'Save')}</button>
        </div>
      </form>
    </div>
  );
}

export default function ServiceBays() {
  const { t } = useTranslation();
  const [bays, setBays] = useState([]);
  const [loading, setLoading] = useState(true);
  const [scope, setScope] = useState('');
  const [editing, setEditing] = useState(null); // null · 'new' · bay
  const { toasts, showToast } = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/service-bays');
      if (res?.success) setBays(res.data || []);
    } catch { showToast(t('ui.bays.load_failed', 'The bays could not be loaded.'), 'error'); }
    finally { setLoading(false); }
  }, [showToast, t]);
  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => {
    const c = { occupied: 0, available: 0, closed: 0 };
    bays.forEach(b => { c[bayState(b)] += 1; });
    return c;
  }, [bays]);
  const shown = scope ? bays.filter(b => bayState(b) === scope) : bays;
  const stateLabel = {
    occupied: t('ui.bays.occupied', 'Occupied'),
    available: t('ui.bays.available', 'Available'),
    closed: t('ui.bays.closed', 'Closed'),
  };

  const remove = async (bay) => {
    if (!window.confirm(t('ui.bays.confirm_delete', 'Delete {{name}}? Jobs keep their history.', { name: bay.name }))) return;
    try {
      const res = await api.delete(`/service-bays/${bay.id}`);
      if (res?.success) { showToast(t('ui.bays.deleted', 'Bay deleted.'), 'success'); load(); }
      else showToast(res?.message || t('ui.bays.delete_failed', 'The bay could not be deleted.'), 'error');
    } catch { showToast(t('ui.bays.delete_failed', 'The bay could not be deleted.'), 'error'); }
  };

  return (
    <div className="pk-page">
      <div className="pk-head">
        <div>
          <h1 className="pk-title">{t('common.service_bays', 'Service Bays')}</h1>
          <p className="pk-sub">{t('ui.bays.summary', '{{total}} bays · {{occupied}} occupied · {{available}} available · {{closed}} closed', { total: bays.length, ...counts })}</p>
        </div>
        <div className="pk-actions">
          <button className="pk-btn" onClick={load}><Refresh width={16} height={16} /> {t('ui.bays.refresh', 'Refresh')}</button>
          <button className="pk-btn pk-btn--primary" onClick={() => setEditing('new')}><Plus width={16} height={16} /> {t('ui.bays.add', 'Add bay')}</button>
        </div>
      </div>

      <div className="pk-scope">
        <div className="pk-scope-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={!scope} className={`pk-scope-tab${!scope ? ' is-on' : ''}`} onClick={() => setScope('')}>
            {t('common.all', 'All')} <span className="pk-count">{bays.length}</span>
          </button>
          {['occupied', 'available', 'closed'].map(k => (
            <button key={k} type="button" role="tab" aria-selected={scope === k} className={`pk-scope-tab${scope === k ? ' is-on' : ''}`}
              onClick={() => setScope(s => (s === k ? '' : k))}>
              {stateLabel[k]} <span className="pk-count">{counts[k]}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="pk-numbers">
        {['occupied', 'available', 'closed'].map(k => (
          <button key={k} type="button" className={`pk-num${scope === k ? ' is-on' : ''}`} aria-pressed={scope === k}
            onClick={() => setScope(s => (s === k ? '' : k))}>
            <span className="pk-num-label"><span className="pk-dot" style={{ background: STATE_TONE[k].dot }} />{stateLabel[k]}</span>
            <span className="pk-num-value">{counts[k]}</span>
          </button>
        ))}
        <div className="pk-num">
          <span className="pk-num-label"><span className="pk-dot" style={{ background: 'var(--neutral-900)' }} />{t('ui.bays.jobs_on_bays', 'Jobs on bays')}</span>
          <span className="pk-num-value">{bays.reduce((n, b) => n + (b.open_work_orders || []).length, 0)}</span>
        </div>
      </div>

      {loading && !bays.length ? (
        <div className="pk-card"><div className="pk-empty"><p>{t('ui.bays.loading', 'Loading bays…')}</p></div></div>
      ) : shown.length === 0 ? (
        <div className="pk-card">
          <div className="pk-empty">
            <span className="pk-empty-icon"><Garage width={24} height={24} /></span>
            <h3>{bays.length ? t('ui.bays.none_here', 'No bays here') : t('ui.bays.none', 'No bays yet')}</h3>
            <p>{bays.length ? t('ui.bays.none_here_sub', 'Pick another tab.') : t('ui.bays.none_sub', 'Add the workshop bays so jobs can be placed on them.')}</p>
            {!bays.length && <button className="pk-btn pk-btn--primary" onClick={() => setEditing('new')}><Plus width={16} height={16} /> {t('ui.bays.add', 'Add bay')}</button>}
          </div>
        </div>
      ) : (
        <div className="bb-grid">
          {shown.map(bay => {
            const state = bayState(bay);
            const tone = STATE_TONE[state];
            const jobs = bay.open_work_orders || [];
            const job = jobs[0];
            return (
              <article key={bay.id} className={`bb-card${state === 'closed' ? ' is-closed' : ''}`}>
                <div className="bb-top">
                  <span className="bb-icon"><Garage width={18} height={18} /></span>
                  <span className="bb-name">
                    <strong>{bay.name}</strong>
                    <span>{t(`ui.bays.types.${bay.bay_type}`, BAY_TYPE_DEFAULTS[bay.bay_type] || bay.bay_type)}</span>
                  </span>
                  <span className="pk-chip" style={{ background: tone.bg, color: tone.color }}>{stateLabel[state]}</span>
                </div>

                {job ? (
                  <Link to={`/work-orders/${job.id}`} className="bb-job">
                    <span className="bb-veh">
                      {job.vehicle_plate_number && <span className="bb-plate">{job.vehicle_plate_number}</span>}
                      <span className="bb-veh-name">{[job.vehicle_make, job.vehicle_model].filter(Boolean).join(' ')}</span>
                    </span>
                    <span className="bb-line">
                      <span>
                        <span className="bb-wo">{job.work_order_number}</span>
                        <span className="bb-tech"> · {job.mechanic_name || t('ui.home.unassigned', 'Unassigned')}</span>
                      </span>
                      <span className="pk-chip" style={{ background: woTone(job).bg, color: woTone(job).color }}>{woLabel(t, job, 'short')}</span>
                    </span>
                    {jobs.length > 1 && <span className="bb-more">{t('ui.bays.more_jobs', '+{{count}} more on this bay', { count: jobs.length - 1 })}</span>}
                  </Link>
                ) : (
                  <div className="bb-empty">
                    {state === 'closed'
                      ? <><strong>{t('ui.bays.closed_now', 'Bay closed')}</strong>{bay.notes && <span>{bay.notes}</span>}</>
                      : <><strong>{t('ui.bays.no_vehicle', 'No vehicle on this bay')}</strong><span>{t('ui.bays.no_vehicle_sub', 'Set the bay on a work order to place it here')}</span></>}
                  </div>
                )}

                <div className="bb-line">
                  <span className="bb-tech">{t('ui.bays.techs_n', '{{count}} technicians based here', { count: Number(bay.mechanic_count || 0) })}</span>
                  <span className="bb-actions">
                    <button className="pk-iconbtn" onClick={() => setEditing(bay)} aria-label={t('ui.bays.edit', 'Edit bay')} title={t('ui.bays.edit', 'Edit bay')}><EditPencil width={14} height={14} /></button>
                    <button className="pk-iconbtn pk-iconbtn--danger" onClick={() => remove(bay)} aria-label={t('ui.bays.delete', 'Delete bay')} title={t('ui.bays.delete', 'Delete bay')}><Trash width={14} height={14} /></button>
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {editing && (
        <BayForm bay={editing === 'new' ? null : editing} onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); showToast(t('ui.bays.saved', 'Bay saved.'), 'success'); load(); }} />
      )}
      <Toast toasts={toasts} />
    </div>
  );
}
