/**
 * A description box that suggests from the client's lists (13 Dec 2026):
 *   kind="labour" — the labour codes for the car's model (GET /catalogue/labour):
 *                   picking one fills the description, hours and hourly rate.
 *   kind="parts"  — the item master (GET /catalogue/parts), by part number or
 *                   name: picking one fills the description and part number.
 * Typing freely still works: the suggestions are a help, not a must.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import api from '../lib/api';

const fmtMins = m => (m >= 60 ? `${Math.round((m / 60) * 100) / 100} h` : `${m} min`);

export default function CatalogueInput({ kind, value, onChange, onPick, car = {}, placeholder, style, picked = null }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [note, setNote] = useState('');
  const [hi, setHi] = useState(0);
  const [loading, setLoading] = useState(false);
  const boxRef = useRef(null);
  const reqRef = useRef(0);

  // Search as the user types (and, for labour, on focus with an empty box: the model's list).
  useEffect(() => {
    if (!open) return undefined;
    const q = String(value || '').trim();
    if (kind === 'parts' && q.length < 2) { setItems([]); setNote(''); return undefined; }
    const h = setTimeout(async () => {
      const req = ++reqRef.current;
      setLoading(true);
      try {
        const params = new URLSearchParams({ q, limit: kind === 'parts' ? '15' : '25' });
        if (car.make) params.set('make', car.make);
        if (car.model) params.set('model', car.model);
        const r = await api.get(`/catalogue/${kind}?${params}`);
        if (req !== reqRef.current) return;
        setItems(r?.success ? r.data || [] : []);
        setHi(0);
        setNote(kind === 'labour' && r?.success && r.matched_car === false && (car.make || car.model)
          ? t('catalogue.no_codes_for_car', 'No labour codes for {{car}}: showing every model.', { car: [car.make, car.model].filter(Boolean).join(' ') })
          : '');
      } catch { if (req === reqRef.current) setItems([]); } finally { if (req === reqRef.current) setLoading(false); }
    }, 220);
    return () => clearTimeout(h);
  }, [value, open, kind, car.make, car.model, t]);

  useEffect(() => {
    if (!open) return undefined;
    const close = e => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const choose = it => { onPick(it); setOpen(false); };
  const onKey = e => {
    if (!open || !items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi(i => Math.min(i + 1, items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(i => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(items[hi]); }
    else if (e.key === 'Escape') setOpen(false);
  };

  return (
    <div ref={boxRef} style={{ position: 'relative', ...(style?.flex ? { flex: style.flex } : {}), minWidth: 0 }}>
      <input style={{ ...style, flex: undefined, width: '100%', boxSizing: 'border-box' }} value={value} placeholder={placeholder}
        onChange={e => { onChange(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey}
        autoComplete="off" role="combobox" aria-expanded={open} aria-autocomplete="list" />
      {picked && <div style={S.picked}>{picked}</div>}
      {open && (items.length > 0 || note || loading) && (
        <div style={S.menu} role="listbox">
          {note && <div style={S.note}>{note}</div>}
          {loading && !items.length && <div style={S.note}>{t('catalogue.searching', 'Searching…')}</div>}
          {items.map((it, i) => (
            <button type="button" key={it.id} role="option" aria-selected={i === hi}
              style={{ ...S.item, ...(i === hi ? S.itemHi : null) }}
              onMouseEnter={() => setHi(i)} onMouseDown={e => { e.preventDefault(); choose(it); }}>
              {kind === 'labour' ? (
                <>
                  <span style={S.code}>{it.act_id}</span>
                  <span style={S.main}>{it.name}{it.needs_review && <em style={S.review}> · {t('catalogue.to_review', 'to review')}</em>}
                    <small style={S.sub}>{[it.model, it.vehicle_system !== 'Not Applicable' ? it.vehicle_system : null].filter(Boolean).join(' · ')}</small></span>
                  <span style={S.right}>{it.std_minutes ? fmtMins(it.std_minutes) : ''}{it.price_aed != null ? ` · AED ${Number(it.price_aed).toFixed(2)}` : ''}</span>
                </>
              ) : (
                <>
                  <span style={S.main}>{it.short_desc || it.long_desc}
                    <small style={S.sub}>{[it.vehicle_make, it.vehicle_model, it.model_from && it.model_to ? `${it.model_from}–${it.model_to}` : null, it.item_type].filter(Boolean).join(' · ')}</small></span>
                  <span style={{ ...S.right, fontFamily: 'ui-monospace, monospace', fontSize: 11 }}>{it.part_number}</span>
                </>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const S = {
  menu: { position: 'absolute', zIndex: 50, insetInlineStart: 0, top: 'calc(100% + 4px)', width: 'max(100%, 460px)', maxWidth: '86vw', maxHeight: 320, overflowY: 'auto', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, boxShadow: '0 12px 32px -12px rgba(15,23,42,.35)', padding: 4 },
  item: { display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'start', border: 0, background: 'transparent', padding: '7px 9px', borderRadius: 7, cursor: 'pointer', font: 'inherit', fontSize: 13, color: '#0f172a' },
  itemHi: { background: '#eef2f8' },
  code: { fontFamily: 'ui-monospace, monospace', fontSize: 11.5, color: '#244066', background: '#eef2f8', padding: '2px 6px', borderRadius: 5, flexShrink: 0 },
  main: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', fontWeight: 600 },
  sub: { fontWeight: 400, color: '#64748b', fontSize: 11.5 },
  right: { color: '#475569', fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 },
  review: { fontStyle: 'normal', color: '#b45309', fontWeight: 600 },
  note: { padding: '6px 9px', fontSize: 12, color: '#64748b' },
  picked: { marginTop: 3, fontSize: 11, color: '#64748b', fontFamily: 'ui-monospace, monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
};
