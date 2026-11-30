/**
 * BoardFilters — the Vehicle Status Board's filter row, one line:
 *
 *   [search……………]  [Filters (2)]  [Late only 17]  External ×  Fleet ×  Clear filters
 *
 * "Filters" opens a small panel (a bottom sheet on a phone) with the customer
 * type and category, department, Team Leader (managers and Supervisors), the
 * step (computer only: the phone has its step chips) and "Show imported jobs
 * (n)". On a phone "Late only" sits in the sheet too. Each filter that is on
 * shows as a small chip that removes it.
 *
 * Imported jobs: open jobs brought over from the old system — no job card, and
 * opened before the workshop's first job card (backend lib/job-phase.js
 * isLegacyJob; data.process_live_since). The board hides them unless
 * include_legacy=1; counts.legacy_hidden says how many.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Search, Xmark, FilterList, WarningTriangle } from 'iconoir-react';
import { DEPARTMENTS, PHASES, SUBCATEGORIES, classLabel, deptLabel, fmtDay, phaseLabel, subLabel } from './board';

/** How many filters (besides the search) are on. */
export function activeFilterCount(f) {
  return ['cls', 'sub', 'department', 'team_leader_id'].filter(k => !!f[k]).length + (f.late ? 1 : 0) + (f.include_legacy ? 1 : 0);
}

/**
 * How many imported jobs the toggle is about: hidden ones while it is off,
 * the ones on the board while it is on. Reads the server's count under the
 * names it may use; with the toggle on and no count sent, the board's own
 * items marked `legacy`.
 */
export function importedCount(counts, includeLegacy, items = []) {
  const n = v => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
  const total = n(counts?.legacy_total) ?? n(counts?.legacy);
  if (!includeLegacy) return n(counts?.legacy_hidden) ?? n(counts?.hidden_legacy) ?? n(counts?.hidden) ?? total ?? 0;
  return total ?? n(counts?.legacy_shown) ?? items.filter(i => i.legacy && i.phase !== 'closed').length;
}

/** The filters that are on, as removable chips: [{ key, label, remove }]. */
function activeChips(t, { filters, setFilter, teamLeaders, phone, phase, setPhase }) {
  const chips = [];
  if (!phone && phase && phase !== 'all' && setPhase) chips.push({ key: 'phase', label: phaseLabel(t, phase), remove: () => setPhase('all') });
  if (filters.cls) chips.push({ key: 'cls', label: classLabel(t, filters.cls), remove: () => setFilter('cls', '') });
  if (filters.sub) chips.push({ key: 'sub', label: subLabel(t, filters.sub), remove: () => setFilter('sub', '') });
  if (filters.department) chips.push({ key: 'department', label: deptLabel(t, filters.department), remove: () => setFilter('department', '') });
  if (filters.team_leader_id) {
    const leader = (teamLeaders || []).find(l => String(l.id) === String(filters.team_leader_id));
    chips.push({ key: 'team', label: leader?.name || t('vehicleBoard.filter.team_leader', 'Team leader'), remove: () => setFilter('team_leader_id', '') });
  }
  if (phone && filters.late) chips.push({ key: 'late', label: t('vehicleBoard.filter.late_only', 'Late only'), remove: () => setFilter('late', false) });
  if (filters.include_legacy) chips.push({ key: 'legacy', label: t('vehicleBoard.filter.imported_shown', 'Imported jobs shown'), remove: () => setFilter('include_legacy', false) });
  return chips;
}

function Field({ label, children, wide = false }) {
  return (
    <div className={`vsb-field${wide ? ' is-wide' : ''}`}>
      <div className="vsb-field-label">{label}</div>
      {children}
    </div>
  );
}

function Controls({ filters, setFilter, counts, items, liveSince, teamLeaders, canFilterTeam, phone, phase, setPhase }) {
  const { t } = useTranslation();
  const imported = importedCount(counts, filters.include_legacy, items);
  const importedHint = liveSince
    ? t('vehicleBoard.imported_hint_since', 'Open jobs from before {{date}} with no job card, brought over from the old system.', { date: fmtDay(liveSince) })
    : t('vehicleBoard.imported_hint', 'Open jobs brought over from the old system, with no job card.');
  const showTeam = canFilterTeam && teamLeaders?.length > 0;
  const showStep = !phone && !!setPhase;
  // Two selects a row; an odd one out takes the whole row.
  const selects = 1 + (showTeam ? 1 : 0) + (showStep ? 1 : 0);

  return (
    <div className="vsb-controls">
      <Field label={t('vehicleBoard.filter.type', 'Customer type')} wide>
        <div className="vsb-seg is-fill" role="group" aria-label={t('vehicleBoard.filter.type', 'Customer type')}>
          {[['', t('vehicleBoard.filter.all_types', 'All')], ['internal', classLabel(t, 'internal')], ['external', classLabel(t, 'external')]].map(([k, label]) => (
            <button key={k || 'all'} type="button" className={filters.cls === k ? 'is-on' : ''} aria-pressed={filters.cls === k}
              onClick={() => setFilter('cls', k)}>{label}</button>
          ))}
        </div>
      </Field>

      <Field label={t('vehicleBoard.filter.category', 'Category')} wide>
        <div className="vsb-chips" role="group" aria-label={t('vehicleBoard.filter.category', 'Category')}>
          {SUBCATEGORIES.map(k => (
            <button key={k} type="button" className={`vsb-chip${filters.sub === k ? ' is-on' : ''}`} aria-pressed={filters.sub === k}
              onClick={() => setFilter('sub', filters.sub === k ? '' : k)}>{subLabel(t, k)}</button>
          ))}
        </div>
      </Field>

      <Field label={t('vehicleBoard.filter.department', 'Department')} wide={selects === 1}>
        <label className="vsb-select">
          <span className="vsb-sr">{t('vehicleBoard.filter.department', 'Department')}</span>
          <select value={filters.department} onChange={e => setFilter('department', e.target.value)}>
            <option value="">{t('vehicleBoard.filter.all_departments', 'All departments')}</option>
            {DEPARTMENTS.map(d => <option key={d} value={d}>{deptLabel(t, d)}</option>)}
          </select>
        </label>
      </Field>

      {showTeam && (
        <Field label={t('vehicleBoard.filter.team_leader', 'Team leader')}>
          <label className="vsb-select">
            <span className="vsb-sr">{t('vehicleBoard.filter.team_leader', 'Team leader')}</span>
            <select value={filters.team_leader_id} onChange={e => setFilter('team_leader_id', e.target.value)}>
              <option value="">{t('vehicleBoard.filter.all_teams', 'All teams')}</option>
              {teamLeaders.map(l => <option key={l.id} value={String(l.id)}>{l.name}</option>)}
            </select>
          </label>
        </Field>
      )}

      {showStep && (
        <Field label={t('vehicleBoard.filter.step', 'Step')} wide={selects === 3}>
          <label className="vsb-select">
            <span className="vsb-sr">{t('vehicleBoard.filter.step', 'Step')}</span>
            <select value={phase === 'all' ? '' : phase} onChange={e => setPhase(e.target.value || 'all')}>
              <option value="">{t('vehicleBoard.filter.all_steps', 'All steps')}</option>
              {PHASES.map(p => <option key={p} value={p}>{phaseLabel(t, p)}</option>)}
            </select>
          </label>
        </Field>
      )}

      {phone && (
        <label className="vsb-check is-late is-wide">
          <input type="checkbox" checked={!!filters.late} onChange={() => setFilter('late', !filters.late)} />
          <WarningTriangle width={15} height={15} aria-hidden="true" />
          <span>{t('vehicleBoard.filter.late_only', 'Late only')}</span>
          {counts?.late != null && <span className="vsb-chip-count">{counts.late}</span>}
        </label>
      )}

      {(imported > 0 || filters.include_legacy) && (
        <div className="vsb-field is-wide">
          <label className="vsb-check">
            <input type="checkbox" checked={!!filters.include_legacy} onChange={() => setFilter('include_legacy', !filters.include_legacy)} />
            <span>{t('vehicleBoard.show_imported', 'Show imported jobs')}</span>
            <span className="vsb-chip-count">{imported}</span>
          </label>
          <div className="vsb-field-hint">{importedHint}</div>
        </div>
      )}
    </div>
  );
}

export default function BoardFilters({
  filters, setFilter, clearFilters, counts, items, liveSince, teamLeaders, canFilterTeam, phone, phase = 'all', setPhase,
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // The panel opens toward the end of the row; near the window's edge (a
  // tablet) it opens toward the start instead.
  const [alignEnd, setAlignEnd] = useState(false);
  const wrapRef = useRef(null);
  const panelRef = useRef(null);
  const btnRef = useRef(null);

  const chips = activeChips(t, { filters, setFilter, teamLeaders, phone, phase, setPhase });
  // The Filters button counts what its panel holds: on a computer "Late only"
  // has its own toggle beside it.
  const panelCount = chips.length;
  const anyOn = chips.length > 0 || (!phone && filters.late);

  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) setTimeout(() => btnRef.current?.focus(), 0);
  }, []);

  useLayoutEffect(() => {
    if (!open) { setAlignEnd(false); return; }
    if (phone || !panelRef.current) return;
    const r = panelRef.current.getBoundingClientRect();
    if (r.right > window.innerWidth - 8 || r.left < 8) setAlignEnd(true);
  }, [open, phone]);

  useEffect(() => {
    if (!open) return undefined;
    panelRef.current?.querySelector('button, select, input')?.focus();
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    // A click outside the panel closes it (computer; the phone sheet has its own backdrop).
    const onDown = e => { if (!phone && wrapRef.current && !wrapRef.current.contains(e.target)) close(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open, phone, close]);

  const clearAll = () => {
    clearFilters();
    if (!phone && phase !== 'all' && setPhase) setPhase('all');
  };

  const props = { filters, setFilter, counts, items, liveSince, teamLeaders, canFilterTeam, phone, phase, setPhase };

  const search = (
    <div className="vsb-search">
      <Search width={16} height={16} className="vsb-search-icon" aria-hidden="true" />
      <input type="search" value={filters.q} onChange={e => setFilter('q', e.target.value)}
        placeholder={t('vehicleBoard.search_ph', 'Plate, WO, job card, customer, phone or VIN')}
        aria-label={t('vehicleBoard.search_ph', 'Plate, WO, job card, customer, phone or VIN')} />
      {filters.q && (
        <button type="button" className="vsb-search-clear" onClick={() => setFilter('q', '')} aria-label={t('vehicleBoard.filter.clear_search', 'Clear search')}>
          <Xmark width={14} height={14} />
        </button>
      )}
    </div>
  );

  const panelFoot = (
    <div className="vsb-pop-foot">
      <button type="button" className="vsb-tbtn" onClick={clearAll} disabled={!anyOn && !filters.q}>{t('vehicleBoard.filter.clear', 'Clear filters')}</button>
      <button type="button" className="vsb-tbtn is-primary" onClick={() => close()}>{t('vehicleBoard.filter.done', 'Show cars')}</button>
    </div>
  );

  return (
    <div className={`vsb-filters${phone ? ' is-phone' : ''}`}>
      {search}

      <div className="vsb-pop-wrap" ref={wrapRef}>
        <button ref={btnRef} type="button" className={`vsb-tbtn vsb-filter-btn${panelCount ? ' is-active' : ''}`}
          onClick={() => (open ? close(false) : setOpen(true))} aria-haspopup="dialog" aria-expanded={open}>
          <FilterList width={16} height={16} aria-hidden="true" />
          <span className="vsb-filter-btn-label">{t('vehicleBoard.filter.button', 'Filters')}</span>
          {panelCount > 0 && <span className="vsb-count-dot">{panelCount}</span>}
        </button>

        {open && !phone && (
          <div ref={panelRef} className={`vsb-pop${alignEnd ? ' is-end' : ''}`} role="dialog" aria-label={t('vehicleBoard.filter.button', 'Filters')}>
            <Controls {...props} />
            {panelFoot}
          </div>
        )}
      </div>

      {!phone && (
        <button type="button" className={`vsb-tbtn vsb-late-btn${filters.late ? ' is-on' : ''}`} aria-pressed={!!filters.late}
          onClick={() => setFilter('late', !filters.late)}>
          <WarningTriangle width={15} height={15} aria-hidden="true" />
          {t('vehicleBoard.filter.late_only', 'Late only')}
          {counts?.late != null && <span className="vsb-chip-count">{counts.late}</span>}
        </button>
      )}

      {chips.length > 0 && (
        <div className="vsb-fchips">
          {chips.map(c => (
            <button key={c.key} type="button" className="vsb-fchip" onClick={c.remove}
              aria-label={t('vehicleBoard.filter.remove', 'Remove filter: {{name}}', { name: c.label })}>
              <span className="vsb-fchip-label">{c.label}</span>
              <Xmark width={12} height={12} aria-hidden="true" />
            </button>
          ))}
          {!phone && (
            <button type="button" className="vsb-link-btn" onClick={clearAll}>{t('vehicleBoard.filter.clear', 'Clear filters')}</button>
          )}
        </div>
      )}

      {open && phone && (
        <>
          <div className="vsb-overlay" onClick={() => close(false)} aria-hidden="true" />
          <div ref={panelRef} className="vsb-sheet" role="dialog" aria-modal="true" aria-label={t('vehicleBoard.filter.button', 'Filters')}>
            <div className="vsb-sheet-head">
              <strong>{t('vehicleBoard.filter.button', 'Filters')}</strong>
              <button type="button" className="vsb-icon-btn" onClick={() => close()} aria-label={t('vehicleBoard.drawer.close', 'Close')}>
                <Xmark width={20} height={20} />
              </button>
            </div>
            <div className="vsb-sheet-body">
              <Controls {...props} />
            </div>
            {panelFoot}
          </div>
        </>
      )}
    </div>
  );
}
