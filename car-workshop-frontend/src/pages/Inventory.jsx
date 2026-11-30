import { useState, useEffect, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Archive, Search, Plus, MapPin, Package, WarningTriangle, Xmark,
  ShieldCheck, ArrowRight, CheckCircle, Building,
} from 'iconoir-react';
import api from '../lib/api';

/**
 * Inventory.jsx — multi-location stock (SOW B6 req 88) + supplier warranty
 * terms (req 89). Backend also exposes requisitions/issues/returns/
 * reservations, but those key off `job_card_id`, and nothing in this app
 * creates a job_cards row yet (see routes/job-cards.js — no caller). That
 * slice is deliberately left out until a Job Cards module exists; wiring
 * a form to an id that can never be selected would just be a dead end.
 */

const NAVY = '#152748';
const ORANGE = '#CF3F26';

const LOCATION_TYPE_LABEL = {
  main_store: 'Main Store',
  workshop_sub: 'Workshop Sub-Store',
  external: 'External',
};

const fmt = (n) => (Number(n) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* Number card (page kit): label with a coloured dot, the number, one line under it; filters the list when clicked */
function KPICard({ label, value, sub, color, on = false, onClick }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag type={onClick ? 'button' : undefined} className={`pk-num${on ? ' is-on' : ''}`} onClick={onClick} aria-pressed={onClick ? on : undefined}>
      <span className="pk-num-label"><span className="pk-dot" style={{ background: color }} />{label}</span>
      <span className="pk-num-value">{value}</span>
      {sub && <span className="pk-num-sub">{sub}</span>}
    </Tag>
  );
}

/* Stock status: status pills (never coral) */
const stockState = (s) => {
  const qty = parseFloat(s.quantity_on_hand) || 0;
  const reorder = parseFloat(s.reorder_level) || 0;
  if (qty <= 0) return 'out';
  if (reorder > 0 && qty <= reorder) return 'low';
  return 'ok';
};
const STATE_TONE = {
  ok: { bg: 'var(--green-100)', color: 'var(--green-700)', dot: 'var(--green-600)' },
  low: { bg: 'var(--amber-100)', color: 'var(--amber-700)', dot: 'var(--amber-600)' },
  out: { bg: 'var(--rose-100)', color: 'var(--rose-700)', dot: 'var(--rose-600)' },
};

function Field({ label, children }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      <span style={{ fontSize: 12, fontWeight: 700, color: '#475569' }}>{label}</span>
      {children}
    </label>
  );
}

const TABS = [
  { key: 'stock', i18n: 'ui.wh.tab_stock', label: 'Stock' },
  { key: 'locations', i18n: 'ui.wh.tab_locations', label: 'Locations' },
  { key: 'warranty', i18n: 'ui.wh.tab_warranty', label: 'Supplier warranty' },
];

export default function Inventory() {
  const { t } = useTranslation();
  const [tab, setTab] = useState('stock');
  const [stateFilter, setStateFilter] = useState('');
  const [locations, setLocations] = useState([]);
  const [stock, setStock] = useState([]);
  const [terms, setTerms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [search, setSearch] = useState('');
  const [locationFilter, setLocationFilter] = useState('');

  const [showAddLocation, setShowAddLocation] = useState(false);
  const [showReceive, setShowReceive] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);
  const [showAddWarranty, setShowAddWarranty] = useState(false);
  const [showCheckWarranty, setShowCheckWarranty] = useState(false);

  const fetchLocations = useCallback(async () => {
    try {
      const res = await api.get('/inventory/locations');
      if (res.success) setLocations(res.locations || []);
    } catch { /* handled by fetchAll error */ }
  }, []);

  const fetchStock = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (locationFilter) params.set('location_id', locationFilter);
      if (search.trim()) params.set('search', search.trim());
      const qs = params.toString();
      const res = await api.get(`/inventory/stock${qs ? `?${qs}` : ''}`);
      if (res.success) setStock(res.stock || []);
      else setError(res.message || 'Failed to load stock');
    } catch { setError('Network error loading stock'); }
  }, [locationFilter, search]);

  const fetchTerms = useCallback(async () => {
    try {
      const res = await api.get('/inventory/warranty-terms');
      if (res.success) setTerms(res.terms || []);
    } catch { /* handled by fetchAll error */ }
  }, []);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    setError('');
    await Promise.all([fetchLocations(), fetchStock(), fetchTerms()]);
    setLoading(false);
  }, [fetchLocations, fetchStock, fetchTerms]);

  useEffect(() => { fetchAll(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { fetchStock(); }, [fetchStock]);

  const stats = useMemo(() => {
    const skus = new Set(stock.map(s => s.part_number));
    const totalUnits = stock.reduce((sum, s) => sum + (parseFloat(s.quantity_on_hand) || 0), 0);
    const lowStock = stock.filter(s => parseFloat(s.reorder_level) > 0 && parseFloat(s.quantity_on_hand) <= parseFloat(s.reorder_level)).length;
    const totalValue = stock.reduce((sum, s) => sum + (parseFloat(s.quantity_on_hand) || 0) * (parseFloat(s.avg_cost) || 0), 0);
    const counts = { ok: 0, low: 0, out: 0 };
    stock.forEach(r => { counts[stockState(r)] += 1; });
    return { locations: locations.length, skus: skus.size, totalUnits, lowStock, totalValue, counts };
  }, [stock, locations]);
  const shownStock = stateFilter ? stock.filter(r => stockState(r) === stateFilter) : stock;
  const stateLabel = {
    ok: t('ui.wh.in_stock', 'In stock'),
    low: t('ui.wh.below_reorder', 'Below reorder'),
    out: t('ui.wh.out_of_stock', 'Out of stock'),
  };
  const tabCount = { stock: stock.length, locations: locations.length, warranty: terms.length };

  return (
    <div className="pk-page">
      <div className="pk-head">
        <div>
          <h1 className="pk-title">{t('ui.wh.title', 'Warehouse')}</h1>
          <p className="pk-sub">
            {t('ui.wh.summary', '{{skus}} parts · {{value}} stock value · {{low}} below reorder point', {
              skus: stats.skus.toLocaleString(), value: `AED ${fmt(stats.totalValue)}`, low: stats.counts.low + stats.counts.out,
            })}
          </p>
        </div>
        <div className="pk-actions">
          {tab === 'stock' && (
            <>
              <button className="pk-btn" onClick={() => setShowTransfer(true)}>
                <ArrowRight width={16} height={16} /> {t('ui.wh.transfer', 'Transfer stock')}
              </button>
              <button className="pk-btn pk-btn--primary" onClick={() => setShowReceive(true)}>
                <Plus width={16} height={16} /> {t('ui.wh.receive', 'Receive stock')}
              </button>
            </>
          )}
          {tab === 'locations' && (
            <button className="pk-btn pk-btn--primary" onClick={() => setShowAddLocation(true)}>
              <Plus width={16} height={16} /> {t('ui.wh.add_location', 'Add location')}
            </button>
          )}
          {tab === 'warranty' && (
            <>
              <button className="pk-btn" onClick={() => setShowCheckWarranty(true)}>
                <ShieldCheck width={16} height={16} /> {t('ui.wh.check', 'Check eligibility')}
              </button>
              <button className="pk-btn pk-btn--primary" onClick={() => setShowAddWarranty(true)}>
                <Plus width={16} height={16} /> {t('ui.wh.add_term', 'Add warranty term')}
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div style={st.errorBar}>
          <WarningTriangle width={16} height={16} /> {error}
          <button onClick={() => setError('')} style={{ marginInlineStart: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ad-danger-fg)' }}
            aria-label={t('common.close', 'Close')}>
            <Xmark width={14} height={14} />
          </button>
        </div>
      )}

      <div className="pk-scope">
        <div className="pk-scope-tabs" role="tablist">
          {TABS.map(tb => (
            <button key={tb.key} type="button" role="tab" aria-selected={tab === tb.key}
              className={`pk-scope-tab${tab === tb.key ? ' is-on' : ''}`} onClick={() => setTab(tb.key)}>
              {t(tb.i18n, tb.label)} <span className="pk-count">{tabCount[tb.key]}</span>
            </button>
          ))}
        </div>
      </div>

      {tab === 'stock' && (
        <>
          <div className="pk-numbers">
            <KPICard label={stateLabel.ok} value={stats.counts.ok} color={STATE_TONE.ok.dot}
              sub={t('ui.wh.units', '{{count}} units on hand', { count: stats.totalUnits.toLocaleString() })}
              on={stateFilter === 'ok'} onClick={() => setStateFilter(f => (f === 'ok' ? '' : 'ok'))} />
            <KPICard label={stateLabel.low} value={stats.counts.low} color={STATE_TONE.low.dot}
              sub={t('ui.wh.low_sub', 'at or under the reorder level')}
              on={stateFilter === 'low'} onClick={() => setStateFilter(f => (f === 'low' ? '' : 'low'))} />
            <KPICard label={stateLabel.out} value={stats.counts.out} color={STATE_TONE.out.dot}
              sub={t('ui.wh.out_sub', 'nothing left to issue')}
              on={stateFilter === 'out'} onClick={() => setStateFilter(f => (f === 'out' ? '' : 'out'))} />
            <KPICard label={t('ui.wh.value', 'Stock value')} value={`AED ${fmt(stats.totalValue)}`} color="var(--neutral-900)"
              sub={t('ui.wh.value_sub', 'at average cost · {{count}} locations', { count: stats.locations })} />
          </div>

          <div className="pk-filters">
            <div className="pk-search">
              <Search width={16} height={16} />
              <input className="pk-input" placeholder={t('ui.wh.search', 'Search part number or description…')} value={search} onChange={e => setSearch(e.target.value)} />
            </div>
            <select className="pk-input pk-input--auto" value={locationFilter} onChange={e => setLocationFilter(e.target.value)} style={{ minWidth: 180 }}>
              <option value="">{t('ui.wh.all_locations', 'All locations')}</option>
              {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </div>

          <div className="pk-card">
            <div style={{ overflowX: 'auto' }}>
              <table className="pk-table">
                <thead>
                  <tr>
                    <th>{t('ui.wh.col_part', 'Part')}</th>
                    <th>{t('ui.wh.col_location', 'Location')}</th>
                    <th style={{ textAlign: 'end' }}>{t('ui.wh.col_on_hand', 'On hand')}</th>
                    <th style={{ textAlign: 'end' }}>{t('ui.wh.col_reserved', 'Reserved')}</th>
                    <th style={{ textAlign: 'end' }}>{t('ui.wh.col_reorder', 'Reorder at')}</th>
                    <th style={{ textAlign: 'end' }}>{t('ui.wh.col_cost', 'Avg cost')}</th>
                    <th>{t('ui.wh.col_status', 'Status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {!loading && shownStock.map(s => {
                    const state = stockState(s);
                    const tone = STATE_TONE[state];
                    return (
                      <tr key={s.id} style={{ cursor: 'default' }}>
                        <td>
                          <div className="pk-cell-main" style={{ fontWeight: 600 }}>{s.description || s.part_number}</div>
                          <div className="pk-cell-sub">{s.part_number}</div>
                        </td>
                        <td>
                          <div className="pk-cell-main">{s.location_name}</div>
                          <div className="pk-cell-sub">{LOCATION_TYPE_LABEL[s.location_type] || s.location_type}</div>
                        </td>
                        <td style={{ textAlign: 'end' }}><span className="pk-cell-main" style={{ fontWeight: 600, color: state === 'ok' ? undefined : tone.color }}>{fmt(s.quantity_on_hand)}</span></td>
                        <td style={{ textAlign: 'end' }}><span className="pk-cell-main">{fmt(s.quantity_reserved)}</span></td>
                        <td style={{ textAlign: 'end' }}><span className="pk-cell-main">{fmt(s.reorder_level)}</span></td>
                        <td style={{ textAlign: 'end' }}><span className="pk-cell-main">{fmt(s.avg_cost)}</span></td>
                        <td><span className="pk-chip" style={{ background: tone.bg, color: tone.color }}>{stateLabel[state]}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {loading && <div className="pk-empty"><p>{t('ui.wh.loading', 'Loading stock…')}</p></div>}
            {!loading && shownStock.length === 0 && (
              <div className="pk-empty">
                <span className="pk-empty-icon"><Archive width={24} height={24} /></span>
                <h3>{stock.length ? t('ui.wh.none_match', 'No parts match') : t('ui.wh.none', 'No stock yet')}</h3>
                <p>{stock.length ? t('ui.wh.none_match_sub', 'Try another filter or search.') : t('ui.wh.none_sub', 'Receive stock into a location to get started.')}</p>
              </div>
            )}
            {!loading && shownStock.length > 0 && (
              <div className="pk-foot"><span>{t('ui.wh.total', 'Total: {{count}} lines', { count: shownStock.length })}</span></div>
            )}
          </div>
        </>
      )}

      {tab === 'locations' && (
        <div className="pk-card">
          <table className="pk-table">
            <thead>
              <tr>
                <th>{t('ui.wh.col_name', 'Name')}</th>
                <th>{t('ui.wh.col_type', 'Type')}</th>
                <th>{t('ui.wh.col_status', 'Status')}</th>
              </tr>
            </thead>
            <tbody>
              {!loading && locations.map(l => (
                <tr key={l.id} style={{ cursor: 'default' }}>
                  <td><span className="pk-cell-main" style={{ fontWeight: 600 }}><MapPin width={14} height={14} style={{ marginInlineEnd: 6, verticalAlign: 'middle', color: 'var(--ad-icon-secondary)' }} />{l.name}</span></td>
                  <td><span className="pk-cell-main">{LOCATION_TYPE_LABEL[l.location_type] || l.location_type}</span></td>
                  <td>
                    <span className="pk-chip" style={l.is_active ? { background: 'var(--green-100)', color: 'var(--green-700)' } : { background: 'var(--slate-100)', color: 'var(--slate-600)' }}>
                      {l.is_active ? t('ui.wh.active', 'Active') : t('ui.wh.inactive', 'Inactive')}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && locations.length === 0 && (
            <div className="pk-empty">
              <span className="pk-empty-icon"><Building width={24} height={24} /></span>
              <h3>{t('ui.wh.no_locations', 'No storage locations yet')}</h3>
              <p>{t('ui.wh.no_locations_sub', 'Add one to start receiving stock.')}</p>
            </div>
          )}
        </div>
      )}

      {tab === 'warranty' && (
        <div className="pk-card">
          <table className="pk-table">
            <thead>
              <tr>
                <th>{t('ui.wh.col_part', 'Part')}</th>
                <th>{t('ui.wh.col_supplier', 'Supplier')}</th>
                <th style={{ textAlign: 'end' }}>{t('ui.wh.col_months', 'Months')}</th>
                <th style={{ textAlign: 'end' }}>{t('ui.wh.col_km', 'Kilometres')}</th>
              </tr>
            </thead>
            <tbody>
              {!loading && terms.map(term => (
                <tr key={term.id} style={{ cursor: 'default' }}>
                  <td>
                    <div className="pk-cell-main" style={{ fontWeight: 600 }}>{term.part_name || term.part_number}</div>
                    <div className="pk-cell-sub">#{term.part_number}</div>
                  </td>
                  <td><span className="pk-cell-main">{term.supplier_name || '—'}</span></td>
                  <td style={{ textAlign: 'end' }}><span className="pk-cell-main">{term.warranty_months || '—'}</span></td>
                  <td style={{ textAlign: 'end' }}><span className="pk-cell-main">{term.warranty_km ? Number(term.warranty_km).toLocaleString() : '—'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && terms.length === 0 && (
            <div className="pk-empty">
              <span className="pk-empty-icon"><ShieldCheck width={24} height={24} /></span>
              <h3>{t('ui.wh.no_terms', 'No supplier warranty terms yet')}</h3>
              <p>{t('ui.wh.no_terms_sub', 'Add the months or kilometres each supplier covers.')}</p>
            </div>
          )}
        </div>
      )}

      {showAddLocation && (
        <AddLocationModal onClose={() => setShowAddLocation(false)} onSaved={() => { setShowAddLocation(false); fetchLocations(); }} />
      )}
      {showReceive && (
        <ReceiveStockModal locations={locations} onClose={() => setShowReceive(false)} onSaved={() => { setShowReceive(false); fetchStock(); }} />
      )}
      {showTransfer && (
        <TransferStockModal locations={locations} onClose={() => setShowTransfer(false)} onSaved={() => { setShowTransfer(false); fetchStock(); }} />
      )}
      {showAddWarranty && (
        <AddWarrantyModal onClose={() => setShowAddWarranty(false)} onSaved={() => { setShowAddWarranty(false); fetchTerms(); }} />
      )}
      {showCheckWarranty && (
        <CheckWarrantyModal onClose={() => setShowCheckWarranty(false)} />
      )}
    </div>
  );
}

/* ── Add Location modal ── */
function AddLocationModal({ onClose, onSaved }) {
  const [name, setName] = useState('');
  const [locationType, setLocationType] = useState('main_store');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    if (!name.trim()) { setError('Location name is required.'); return; }
    setSaving(true); setError('');
    try {
      const res = await api.post('/inventory/locations', { name: name.trim(), location_type: locationType });
      if (res.success) onSaved();
      else setError(res.message || 'Could not save location.');
    } catch { setError('Network error saving location.'); }
    finally { setSaving(false); }
  };

  return (
    <div style={st.overlay} onClick={onClose}>
      <div style={st.modal} onClick={e => e.stopPropagation()}>
        <div style={st.modalHeader}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: NAVY }}>Add Location</h2>
          <button onClick={onClose} style={st.closeBtn}><Xmark width={18} height={18} /></button>
        </div>
        <div style={{ padding: '4px 24px 8px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && <div style={st.errorBar}>{error}</div>}
          <Field label="Name *"><input style={st.input} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Main Store" /></Field>
          <Field label="Type">
            <select style={st.input} value={locationType} onChange={e => setLocationType(e.target.value)}>
              <option value="main_store">Main Store</option>
              <option value="workshop_sub">Workshop Sub-Store</option>
              <option value="external">External</option>
            </select>
          </Field>
        </div>
        <div style={st.footer}>
          <button onClick={onClose} style={st.ghostBtn}>Cancel</button>
          <button onClick={submit} disabled={saving} style={{ ...st.primaryBtn, opacity: saving ? 0.7 : 1 }}>{saving ? 'Saving…' : 'Add Location'}</button>
        </div>
      </div>
    </div>
  );
}

/* ── Receive Stock modal ── */
function ReceiveStockModal({ locations, onClose, onSaved }) {
  const [locationId, setLocationId] = useState(locations[0]?.id || '');
  const [partNumber, setPartNumber] = useState('');
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [purchaseCost, setPurchaseCost] = useState('');
  const [reference, setReference] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    if (!locationId) { setError('Select a location.'); return; }
    if (!partNumber.trim()) { setError('Part number is required.'); return; }
    if (!quantity || Number(quantity) <= 0) { setError('Quantity must be greater than 0.'); return; }
    if (!purchaseCost || Number(purchaseCost) <= 0) { setError('Purchase cost is required.'); return; }
    setSaving(true); setError('');
    try {
      const res = await api.post('/inventory/stock/receive', {
        location_id: Number(locationId),
        reference: reference || null,
        items: [{ part_number: partNumber.trim(), description: description || null, quantity: Number(quantity), purchase_cost: Number(purchaseCost) }],
      });
      if (res.success) onSaved();
      else setError(res.message || 'Could not receive stock.');
    } catch { setError('Network error receiving stock.'); }
    finally { setSaving(false); }
  };

  return (
    <div style={st.overlay} onClick={onClose}>
      <div style={st.modal} onClick={e => e.stopPropagation()}>
        <div style={st.modalHeader}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: NAVY }}>Receive Stock</h2>
          <button onClick={onClose} style={st.closeBtn}><Xmark width={18} height={18} /></button>
        </div>
        <div style={{ padding: '4px 24px 8px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && <div style={st.errorBar}>{error}</div>}
          {locations.length === 0 && (
            <div style={st.errorBar}>No locations yet — add a location first.</div>
          )}
          <Field label="Location *">
            <select style={st.input} value={locationId} onChange={e => setLocationId(e.target.value)}>
              <option value="">Select location…</option>
              {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </Field>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Field label="Part number *"><input style={st.input} value={partNumber} onChange={e => setPartNumber(e.target.value)} placeholder="e.g. BP-4521" /></Field>
            <Field label="Description"><input style={st.input} value={description} onChange={e => setDescription(e.target.value)} placeholder="Front brake pads" /></Field>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Field label="Quantity *"><input style={st.input} type="number" min="0" value={quantity} onChange={e => setQuantity(e.target.value)} /></Field>
            <Field label="Purchase cost (unit) *"><input style={st.input} type="number" min="0" step="0.01" placeholder="0.00" value={purchaseCost} onChange={e => setPurchaseCost(e.target.value)} /></Field>
          </div>
          <Field label="Reference (PO / invoice #)"><input style={st.input} value={reference} onChange={e => setReference(e.target.value)} placeholder="Optional" /></Field>
          <div style={st.totalPreview}>This will update the average cost (AVCO) for this part at this location.</div>
        </div>
        <div style={st.footer}>
          <button onClick={onClose} style={st.ghostBtn}>Cancel</button>
          <button onClick={submit} disabled={saving} style={{ ...st.primaryBtn, opacity: saving ? 0.7 : 1 }}>{saving ? 'Saving…' : 'Receive Stock'}</button>
        </div>
      </div>
    </div>
  );
}

/* ── Transfer Stock modal ── */
function TransferStockModal({ locations, onClose, onSaved }) {
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [partNumber, setPartNumber] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    if (!fromId || !toId) { setError('Select both source and destination locations.'); return; }
    if (fromId === toId) { setError('Source and destination must be different.'); return; }
    if (!partNumber.trim()) { setError('Part number is required.'); return; }
    if (!quantity || Number(quantity) <= 0) { setError('Quantity must be greater than 0.'); return; }
    setSaving(true); setError('');
    try {
      const res = await api.post('/inventory/stock/transfer', {
        from_location_id: Number(fromId), to_location_id: Number(toId),
        part_number: partNumber.trim(), quantity: Number(quantity), notes: notes || null,
      });
      if (res.success) onSaved();
      else setError(res.message || 'Could not transfer stock.');
    } catch { setError('Network error transferring stock.'); }
    finally { setSaving(false); }
  };

  return (
    <div style={st.overlay} onClick={onClose}>
      <div style={st.modal} onClick={e => e.stopPropagation()}>
        <div style={st.modalHeader}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: NAVY }}>Transfer Stock</h2>
          <button onClick={onClose} style={st.closeBtn}><Xmark width={18} height={18} /></button>
        </div>
        <div style={{ padding: '4px 24px 8px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && <div style={st.errorBar}>{error}</div>}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Field label="From location *">
              <select style={st.input} value={fromId} onChange={e => setFromId(e.target.value)}>
                <option value="">Select…</option>
                {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </Field>
            <Field label="To location *">
              <select style={st.input} value={toId} onChange={e => setToId(e.target.value)}>
                <option value="">Select…</option>
                {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </Field>
          </div>
          <Field label="Part number *"><input style={st.input} value={partNumber} onChange={e => setPartNumber(e.target.value)} placeholder="e.g. BP-4521" /></Field>
          <Field label="Quantity *"><input style={st.input} type="number" min="0" value={quantity} onChange={e => setQuantity(e.target.value)} /></Field>
          <Field label="Notes"><input style={st.input} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional" /></Field>
        </div>
        <div style={st.footer}>
          <button onClick={onClose} style={st.ghostBtn}>Cancel</button>
          <button onClick={submit} disabled={saving} style={{ ...st.primaryBtn, opacity: saving ? 0.7 : 1 }}>{saving ? 'Transferring…' : 'Transfer Stock'}</button>
        </div>
      </div>
    </div>
  );
}

/* ── Add Warranty Term modal ── */
function AddWarrantyModal({ onClose, onSaved }) {
  const [partNumber, setPartNumber] = useState('');
  const [partName, setPartName] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [months, setMonths] = useState('');
  const [km, setKm] = useState('');
  const [conditions, setConditions] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    if (!partNumber.trim()) { setError('Part number is required.'); return; }
    setSaving(true); setError('');
    try {
      const res = await api.post('/inventory/warranty-terms', {
        part_number: partNumber.trim(), part_name: partName || null, supplier_name: supplierName || null,
        warranty_months: months ? Number(months) : null, warranty_km: km ? Number(km) : null,
        warranty_conditions: conditions || null,
      });
      if (res.success) onSaved();
      else setError(res.message || 'Could not save warranty term.');
    } catch { setError('Network error saving warranty term.'); }
    finally { setSaving(false); }
  };

  return (
    <div style={st.overlay} onClick={onClose}>
      <div style={st.modal} onClick={e => e.stopPropagation()}>
        <div style={st.modalHeader}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: NAVY }}>Add Warranty Term</h2>
          <button onClick={onClose} style={st.closeBtn}><Xmark width={18} height={18} /></button>
        </div>
        <div style={{ padding: '4px 24px 8px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && <div style={st.errorBar}>{error}</div>}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Field label="Part number *"><input style={st.input} value={partNumber} onChange={e => setPartNumber(e.target.value)} placeholder="e.g. BP-4521" /></Field>
            <Field label="Part name"><input style={st.input} value={partName} onChange={e => setPartName(e.target.value)} placeholder="Front brake pads" /></Field>
          </div>
          <Field label="Supplier name"><input style={st.input} value={supplierName} onChange={e => setSupplierName(e.target.value)} placeholder="Optional" /></Field>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Field label="Warranty (months)"><input style={st.input} type="number" min="0" value={months} onChange={e => setMonths(e.target.value)} placeholder="e.g. 12" /></Field>
            <Field label="Warranty (km)"><input style={st.input} type="number" min="0" value={km} onChange={e => setKm(e.target.value)} placeholder="e.g. 20000" /></Field>
          </div>
          <Field label="Conditions"><input style={st.input} value={conditions} onChange={e => setConditions(e.target.value)} placeholder="Optional terms/conditions" /></Field>
        </div>
        <div style={st.footer}>
          <button onClick={onClose} style={st.ghostBtn}>Cancel</button>
          <button onClick={submit} disabled={saving} style={{ ...st.primaryBtn, opacity: saving ? 0.7 : 1 }}>{saving ? 'Saving…' : 'Add Warranty Term'}</button>
        </div>
      </div>
    </div>
  );
}

/* ── Check Warranty Eligibility modal ── */
function CheckWarrantyModal({ onClose }) {
  const [partNumber, setPartNumber] = useState('');
  const [workOrderId, setWorkOrderId] = useState('');
  const [odometer, setOdometer] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const submit = async () => {
    if (!partNumber.trim() || !workOrderId.trim()) { setError('Part number and original work order # are required.'); return; }
    setChecking(true); setError(''); setResult(null);
    try {
      const res = await api.post('/inventory/warranty-terms/check', {
        part_number: partNumber.trim(),
        original_work_order_id: Number(workOrderId),
        current_odometer: odometer ? Number(odometer) : undefined,
      });
      if (res.success) setResult(res);
      else setError(res.message || 'Could not check warranty eligibility.');
    } catch { setError('Network error checking warranty eligibility.'); }
    finally { setChecking(false); }
  };

  return (
    <div style={st.overlay} onClick={onClose}>
      <div style={st.modal} onClick={e => e.stopPropagation()}>
        <div style={st.modalHeader}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: NAVY }}>Check Warranty Eligibility</h2>
          <button onClick={onClose} style={st.closeBtn}><Xmark width={18} height={18} /></button>
        </div>
        <div style={{ padding: '4px 24px 8px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && <div style={st.errorBar}>{error}</div>}
          <Field label="Part number *"><input style={st.input} value={partNumber} onChange={e => setPartNumber(e.target.value)} placeholder="e.g. BP-4521" /></Field>
          <Field label="Original work order ID *">
            <input style={st.input} value={workOrderId} onChange={e => setWorkOrderId(e.target.value)} placeholder="Internal work order id where the part was installed" />
          </Field>
          <Field label="Current odometer (km)"><input style={st.input} type="number" min="0" value={odometer} onChange={e => setOdometer(e.target.value)} placeholder="Optional — required for km-based terms" /></Field>

          {result && (
            <div style={{
              ...st.totalPreview,
              background: result.eligible ? '#f0fdf4' : '#fef2f2',
              color: result.eligible ? '#16a34a' : '#dc2626',
              display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700,
            }}>
              {result.eligible ? <CheckCircle width={18} height={18} /> : <WarningTriangle width={18} height={18} />}
              {result.eligible ? 'Eligible for warranty' : 'Not eligible'} — {result.reason}
            </div>
          )}
        </div>
        <div style={st.footer}>
          <button onClick={onClose} style={st.ghostBtn}>Close</button>
          <button onClick={submit} disabled={checking} style={{ ...st.primaryBtn, opacity: checking ? 0.7 : 1 }}>{checking ? 'Checking…' : 'Check Eligibility'}</button>
        </div>
      </div>
    </div>
  );
}

const st = {
  primaryBtn: { display: 'flex', alignItems: 'center', gap: 6, padding: '10px 18px', borderRadius: 10, border: 'none',
    background: `linear-gradient(135deg,${ORANGE},#B9381F)`, color: '#fff', cursor: 'pointer', fontSize: 14, fontWeight: 700,
    boxShadow: '0 4px 14px rgba(207, 63, 38,0.3)' },
  ghostBtn: { display: 'flex', alignItems: 'center', gap: 6, padding: '10px 18px', borderRadius: 10, border: '1.5px solid #E2E8F0', background: '#fff', color: '#475569', cursor: 'pointer', fontSize: 14, fontWeight: 600 },
  errorBar: { display: 'flex', alignItems: 'center', gap: 8, background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c',
    padding: '10px 14px', borderRadius: 10, fontSize: 13, marginBottom: 14, fontWeight: 500 },
  searchWrap: { display: 'flex', alignItems: 'center', gap: 8, border: '1.5px solid #E2E8F0', borderRadius: 10, padding: '0 12px', background: '#fff', flex: 1, minWidth: 260 },
  searchInput: { border: 'none', outline: 'none', padding: '10px 0', fontSize: 14, width: '100%', background: 'transparent' },
  filterSelect: { border: '1.5px solid #E2E8F0', borderRadius: 10, padding: '10px 14px', fontSize: 13.5, background: '#fff', color: '#334155', cursor: 'pointer' },
  th: { textAlign: 'left', padding: '12px 16px', fontSize: 11, fontWeight: 800, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.04em' },
  td: { padding: '12px 16px', fontSize: 13.5, color: '#334155', verticalAlign: 'middle' },
  emptyCell: { textAlign: 'center', padding: '48px 16px', color: '#94A3B8', fontSize: 13.5 },
  pill: { display: 'inline-flex', alignItems: 'center', padding: '4px 12px', borderRadius: 20, fontSize: 12, fontWeight: 700 },
  // z-index must clear the sidebar (1065) and topbar (1060) in Layout.css.
  overlay: { position: 'fixed', inset: 0, background: 'rgba(21, 39, 72,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 16 },
  modal: { background: '#fff', borderRadius: 20, width: '100%', maxWidth: 560, maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 24px 70px rgba(0,0,0,0.28)' },
  modalHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '20px 24px 14px' },
  closeBtn: { background: '#F1F5F9', border: 'none', borderRadius: 10, width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#475569' },
  input: { border: '1.5px solid #E2E8F0', borderRadius: 10, padding: '10px 12px', fontSize: 14, outline: 'none', color: '#1E293B', background: '#fff', width: '100%', boxSizing: 'border-box', fontFamily: 'inherit' },
  totalPreview: { background: '#F7F9FC', borderRadius: 10, padding: '10px 14px', fontSize: 13.5, color: '#475569' },
  footer: { display: 'flex', justifyContent: 'flex-end', gap: 10, padding: '16px 24px', borderTop: '1px solid #F1F5F9' },
};
