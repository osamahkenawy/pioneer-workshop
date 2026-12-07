/**
 * InspectionTemplates — the digital inspection checklists (WS2 2A.4.1).
 * /inspection-templates. Everyone reads; managers edit.
 *
 * A published version never changes: "New version" copies it into a draft,
 * the draft is edited, and "Publish" makes it the one in use (the previous
 * version retires). Inspections already done keep the version they used.
 * Which template a job gets is chosen by the car's body type, powertrain and
 * the job's types; an empty choice means "any", and the most specific
 * template wins. Measurements are rated by their limits: with "higher is
 * better", green at or above the green limit, amber at or above amber, else red.
 *
 * Backend: routes/dvi.js /templates. Words: t('dvitpl.*', 'English default').
 */
import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import api from '../lib/api';
import { VEHICLE_TYPES, useJobTypes } from '../lib/intakeOptions';
import './DigitalInspection.css';

const POWERTRAINS = [['petrol', 'Petrol'], ['diesel', 'Diesel'], ['hybrid', 'Hybrid'], ['electric', 'Electric'], ['other', 'Other']];
const CHECKS = [['condition', 'Good / attention / urgent'], ['pass_fail', 'Pass / fail'], ['measurement', 'Measurement'], ['note', 'Note']];
const blankItem = () => ({ label: '', key: '', check_type: 'condition', mandatory: false });

export default function InspectionTemplates() {
  const { t } = useTranslation();
  const jobTypes = useJobTypes();
  const [rows, setRows] = useState([]);
  const [canEdit, setCanEdit] = useState(false);
  const [open, setOpen] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    const r = await api.get('/dvi/templates');
    if (r?.success) { setRows(r.data); setCanEdit(!!r.can_edit); } else setMsg({ kind: 'bad', text: r?.message });
  }, []);
  useEffect(() => { load(); }, [load]);

  const codes = [...new Set(rows.map(r => r.code))];
  const act = async (key, fn, ok) => {
    setBusy(key); setMsg(null);
    const r = await fn();
    setBusy('');
    if (!r?.success) { setMsg({ kind: 'bad', text: r?.message }); return null; }
    if (ok) setMsg({ kind: 'good', text: ok });
    await load();
    return r;
  };

  const newVersion = async (tpl) => {
    const r = await act(`nv${tpl.id}`, () => api.post(`/dvi/templates/${tpl.id}/new-version`));
    if (r?.data) setOpen(r.data);
  };
  const newTemplate = () => setOpen({ id: null, code: '', name: '', vehicle_types: [], powertrains: [], job_types: [], sections: [{ title: '', items: [blankItem()] }], status: 'draft' });

  return (
    <div className="dvi-page">
      <div className="dvi-top">
        <div className="dvi-title">
          <h1>{t('dvitpl.title', 'Inspection templates')}</h1>
          <div className="dvi-sub">{t('dvitpl.sub', 'The checklists of the vehicle health check. The right one is chosen for each car when the inspection starts.')}</div>
        </div>
      </div>
      {msg && <p className={`dvi-msg ${msg.kind}`}>{msg.text}</p>}

      {open ? (
        <Editor t={t} tpl={open} jobTypes={jobTypes} canEdit={canEdit && open.status === 'draft'} onClose={() => { setOpen(null); load(); }} setMsg={setMsg} />
      ) : (
        <>
          {canEdit && <div className="dvi-bar" style={{ position: 'static' }}><button type="button" className="dvi-btn primary" onClick={newTemplate}>{t('dvitpl.new', 'New template')}</button></div>}
          {codes.map(code => {
            const versions = rows.filter(r => r.code === code);
            const live = versions.find(v => v.status === 'active');
            const draft = versions.find(v => v.status === 'draft');
            const head = live || draft || versions[0];
            const scope = [
              head.vehicle_types.length ? head.vehicle_types.map(v => VEHICLE_TYPES.find(o => o.value === v)?.label || v).join(', ') : null,
              head.powertrains.length ? head.powertrains.join(', ') : null,
              head.job_types.length ? head.job_types.map(jobTypes.label).join(', ') : null,
            ].filter(Boolean).join(' · ') || t('dvitpl.any', 'Any vehicle, any job');
            return (
              <div key={code} className="dvi-card">
                <h2 className="dvi-h2">{head.name} <span className="dvi-note" dir="ltr">{code}</span>
                  {head.interim && <span className="dvi-tag warn">{t('dvitpl.interim', 'Interim: replace with the WS1 standard')}</span>}</h2>
                <p className="dvi-note">{t('dvitpl.applies', 'Applies to')}: {scope}</p>
                <table className="dvi-table">
                  <tbody>
                    {versions.map(v => (
                      <tr key={v.id}>
                        <td>v{v.version} <span className={`dvi-tag ${v.status === 'active' ? 'good' : v.status === 'draft' ? 'warn' : ''}`}>
                          {v.status === 'active' ? t('dvitpl.active', 'In use') : v.status === 'draft' ? t('dvitpl.draft', 'Draft') : t('dvitpl.retired', 'Retired')}</span>
                          <div className="dvi-note">{v.sections.reduce((n, s) => n + s.items.length, 0)} {t('dvitpl.items', 'items')} · {t('dvitpl.used', 'used by {{n}} inspection(s)', { n: v.inspections })}{v.change_note ? ` · ${v.change_note}` : ''}</div></td>
                        <td style={{ textAlign: 'end', whiteSpace: 'nowrap' }}>
                          <button type="button" className="dvi-btn ghost sm" onClick={() => setOpen(v)}>{v.status === 'draft' && canEdit ? t('dvitpl.edit', 'Edit') : t('dvitpl.view', 'View')}</button>{' '}
                          {canEdit && v.status === 'draft' && <button type="button" className="dvi-btn primary sm" disabled={!!busy}
                            onClick={() => window.confirm(t('dvitpl.confirm_publish', 'Publish v{{v}}? New inspections will use it from now on.', { v: v.version })) && act(`p${v.id}`, () => api.post(`/dvi/templates/${v.id}/publish`), t('dvitpl.published', 'Published.'))}>{t('dvitpl.publish', 'Publish')}</button>}{' '}
                          {canEdit && v.status === 'active' && !draft && <button type="button" className="dvi-btn ghost sm" disabled={!!busy} onClick={() => newVersion(v)}>{t('dvitpl.new_version', 'New version')}</button>}{' '}
                          {canEdit && v.status !== 'retired' && <button type="button" className="dvi-btn ghost sm" disabled={!!busy}
                            onClick={() => window.confirm(v.status === 'draft' ? t('dvitpl.confirm_delete', 'Delete this draft?') : t('dvitpl.confirm_retire', 'Stop using this template?')) && act(`r${v.id}`, () => api.post(`/dvi/templates/${v.id}/retire`))}>
                            {v.status === 'draft' ? t('dvitpl.delete', 'Delete') : t('dvitpl.retire', 'Retire')}</button>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

function Checks({ options, value, onChange, disabled }) {
  return (
    <div className="dvi-row-btns">
      {options.map(([v, label]) => (
        <label key={v} className="dvi-note" style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
          <input type="checkbox" disabled={disabled} checked={value.includes(v)} onChange={e => onChange(e.target.checked ? [...value, v] : value.filter(x => x !== v))} /> {label}
        </label>
      ))}
    </div>
  );
}

function Editor({ t, tpl, jobTypes, canEdit, onClose, setMsg }) {
  const [f, setF] = useState(() => JSON.parse(JSON.stringify(tpl)));
  const [busy, setBusy] = useState(false);
  const set = patch => setF(prev => ({ ...prev, ...patch }));
  const setSection = (si, patch) => setF(prev => ({ ...prev, sections: prev.sections.map((s, i) => (i === si ? { ...s, ...patch } : s)) }));
  const setItem = (si, ii, patch) => setSection(si, { items: f.sections[si].items.map((it, i) => (i === ii ? { ...it, ...patch } : it)) });
  const move = (arr, i, d) => { const a = [...arr]; const j = i + d; if (j < 0 || j >= a.length) return a; [a[i], a[j]] = [a[j], a[i]]; return a; };

  const save = async () => {
    setBusy(true);
    const body = { ...f, sections: f.sections.map(s => ({ ...s, items: s.items.map(it => ({ ...it, positions: typeof it.positions === 'string' ? it.positions.split(',').map(x => x.trim()).filter(Boolean) : it.positions })) })) };
    const r = f.id ? await api.put(`/dvi/templates/${f.id}`, body) : await api.post('/dvi/templates', body);
    setBusy(false);
    if (!r?.success) { setMsg({ kind: 'bad', text: r?.message }); return; }
    setMsg({ kind: 'good', text: t('dvitpl.saved', 'Saved. Publish it to start using it.') });
    setF(r.data);
  };
  const dis = !canEdit;
  return (
    <div>
      <div className="dvi-card">
        <h2 className="dvi-h2">{f.id ? `${f.name} · v${f.version}` : t('dvitpl.new', 'New template')}
          {!canEdit && <span className="dvi-tag">{t('dvitpl.read_only', 'Read only: make a new version to change it')}</span>}</h2>
        <div className="dvi-extra">
          {!f.id && <label>{t('dvitpl.code', 'Code (stays the same across versions)')}<input dir="ltr" value={f.code} onChange={e => set({ code: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} /></label>}
          <label>{t('dvitpl.name', 'Name')}<input value={f.name} disabled={dis} onChange={e => set({ name: e.target.value })} /></label>
          <label>{t('dvitpl.change_note', 'What changed in this version')}<input value={f.change_note || ''} disabled={dis} onChange={e => set({ change_note: e.target.value })} /></label>
          <div className="dvi-note"><b>{t('dvitpl.vehicle_types', 'Body types')}</b> ({t('dvitpl.none_any', 'none ticked = any')})<Checks options={VEHICLE_TYPES.map(o => [o.value, o.label])} value={f.vehicle_types} onChange={v => set({ vehicle_types: v })} disabled={dis} /></div>
          <div className="dvi-note"><b>{t('dvitpl.powertrains', 'Powertrains')}</b><Checks options={POWERTRAINS} value={f.powertrains} onChange={v => set({ powertrains: v })} disabled={dis} /></div>
          <div className="dvi-note"><b>{t('dvitpl.job_types', 'Job types')}</b><Checks options={jobTypes.active.map(o => [o.value, o.label])} value={f.job_types} onChange={v => set({ job_types: v })} disabled={dis} /></div>
        </div>
      </div>

      {f.sections.map((s, si) => (
        <div key={si} className="dvi-card">
          <div className="dvi-row-btns" style={{ alignItems: 'center' }}>
            <input className="dvi-measure" style={{ flex: 1, minHeight: 40, fontWeight: 700, padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 8 }}
              placeholder={t('dvitpl.section_title', 'Section title')} value={s.title} disabled={dis} onChange={e => setSection(si, { title: e.target.value })} />
            {!dis && <>
              <button type="button" className="dvi-btn ghost sm" onClick={() => set({ sections: move(f.sections, si, -1) })}>↑</button>
              <button type="button" className="dvi-btn ghost sm" onClick={() => set({ sections: move(f.sections, si, 1) })}>↓</button>
              <button type="button" className="dvi-btn ghost sm" onClick={() => set({ sections: f.sections.filter((_, i) => i !== si) })}>{t('dvitpl.remove', 'Remove')}</button>
            </>}
          </div>
          {s.items.map((it, ii) => (
            <div key={ii} className="dvi-row">
              <div className="dvi-extra" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
                <label>{t('dvitpl.item', 'Item')}<input value={it.label} disabled={dis} onChange={e => setItem(si, ii, { label: e.target.value })} /></label>
                <label>{t('dvitpl.key', 'Key')}<input dir="ltr" value={it.key || ''} disabled={dis} placeholder={t('dvitpl.key_auto', 'made from the name')} onChange={e => setItem(si, ii, { key: e.target.value })} /></label>
                <label>{t('dvitpl.check', 'Check')}
                  <select value={it.check_type} disabled={dis} onChange={e => setItem(si, ii, { check_type: e.target.value })}>{CHECKS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
                <label style={{ alignSelf: 'end' }}><span><input type="checkbox" checked={!!it.mandatory} disabled={dis} onChange={e => setItem(si, ii, { mandatory: e.target.checked })} /> {t('dvitpl.mandatory', 'Mandatory')}</span></label>
                {it.check_type === 'measurement' && <>
                  <label>{t('dvitpl.unit', 'Unit')}<input value={it.unit || ''} disabled={dis} onChange={e => setItem(si, ii, { unit: e.target.value })} /></label>
                  <label>{t('dvitpl.direction', 'Better is')}
                    <select value={it.direction || 'higher'} disabled={dis} onChange={e => setItem(si, ii, { direction: e.target.value })}>
                      <option value="higher">{t('dvitpl.higher', 'Higher (pads, tread, battery)')}</option>
                      <option value="lower">{t('dvitpl.lower', 'Lower (runout, vent temperature)')}</option>
                    </select></label>
                  <label>{t('dvitpl.green', 'Green limit')}<input type="number" step="any" dir="ltr" value={it.green ?? ''} disabled={dis} onChange={e => setItem(si, ii, { green: e.target.value })} /></label>
                  <label>{t('dvitpl.amber', 'Amber limit')}<input type="number" step="any" dir="ltr" value={it.amber ?? ''} disabled={dis} onChange={e => setItem(si, ii, { amber: e.target.value })} /></label>
                </>}
                <label>{t('dvitpl.positions', 'Positions (e.g. FL, FR, RL, RR)')}<input dir="ltr" value={Array.isArray(it.positions) ? it.positions.join(', ') : (it.positions || '')} disabled={dis} onChange={e => setItem(si, ii, { positions: e.target.value })} /></label>
                {it.check_type !== 'note' && <>
                  <label>{t('dvitpl.recommendation', 'Default recommendation')}<input value={it.recommendation || ''} disabled={dis} onChange={e => setItem(si, ii, { recommendation: e.target.value })} /></label>
                  <label>{t('dvitpl.service_type', 'Job type when approved')}
                    <select value={it.service_type || ''} disabled={dis} onChange={e => setItem(si, ii, { service_type: e.target.value })}>
                      <option value="">—</option>{jobTypes.active.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
                  <label>{t('dvitpl.remind', 'Remind after (days) if declined')}<input type="number" min="1" max="730" value={it.remind_after_days ?? ''} disabled={dis} onChange={e => setItem(si, ii, { remind_after_days: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
                </>}
                <label>{t('dvitpl.hint', 'Hint for the technician')}<input value={it.hint || ''} disabled={dis} onChange={e => setItem(si, ii, { hint: e.target.value })} /></label>
              </div>
              {it.by_vehicle && <p className="dvi-note">{t('dvitpl.by_vehicle', 'Own limits for')}: {Object.entries(it.by_vehicle).map(([k, v]) => `${k} ${v.green}/${v.amber}`).join(', ')}</p>}
              {!dis && <div className="dvi-row-btns" style={{ marginTop: 6 }}>
                <button type="button" className="dvi-btn ghost sm" onClick={() => setSection(si, { items: move(s.items, ii, -1) })}>↑</button>
                <button type="button" className="dvi-btn ghost sm" onClick={() => setSection(si, { items: move(s.items, ii, 1) })}>↓</button>
                <button type="button" className="dvi-btn ghost sm" onClick={() => setSection(si, { items: s.items.filter((_, i) => i !== ii) })}>{t('dvitpl.remove', 'Remove')}</button>
              </div>}
            </div>
          ))}
          {!dis && <button type="button" className="dvi-btn ghost sm" onClick={() => setSection(si, { items: [...s.items, blankItem()] })}>+ {t('dvitpl.add_item', 'Add item')}</button>}
        </div>
      ))}
      <div className="dvi-bar">
        {!dis && <button type="button" className="dvi-btn ghost" onClick={() => set({ sections: [...f.sections, { title: '', items: [blankItem()] }] })}>+ {t('dvitpl.add_section', 'Add section')}</button>}
        {!dis && <button type="button" className="dvi-btn primary" disabled={busy} onClick={save}>{t('dvitpl.save', 'Save draft')}</button>}
        <button type="button" className="dvi-btn ghost" onClick={onClose}>{t('dvitpl.back', 'Back to the list')}</button>
      </div>
    </div>
  );
}
