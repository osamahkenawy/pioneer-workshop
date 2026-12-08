import React, { useState, useEffect, useCallback, useRef, useContext } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Group, User, Search, EditPencil, Trash, Plus,
  Mail, Phone, Building, MapPin, Download, NavArrowRight, NavArrowLeft,
  WarningTriangle, Xmark, CheckCircle, Package, Car, PasteClipboard,
  StatsUpSquare, Filter, Clock, Megaphone, MoreHoriz, OpenNewWindow, Prohibition,
} from 'iconoir-react';
import api from '../lib/api';
import { MakeSelect, ModelSelect } from '../components/MakeModelSelect';
import { TableSkeleton } from '../components/Loader';
import Toast, { useToast } from '../components/Toast';
import PhoneInputShared from '../components/PhoneInput';
import { useTranslation } from 'react-i18next';
import { AuthContext } from '../context/AuthContext';
import { canDo } from '../lib/permissions';
import { hasModule } from '../lib/modules';
import { EnquiryModal, ConvertModal, EnquiryInsights, EnquiryStatusPill, EnquiryDetails, enquiryForm, enquiryProblem, enquiryPayload, enquiryChannelLabel } from './Enquiries';
import { downloadCsv, toCsv, csvCell } from '../utils/csv';
import { woLabel, woTone } from '../lib/statusLabels';
import { VEHICLE_TYPES } from '../lib/intakeOptions';
import EntitiesPanel from '../components/EntitiesPanel';
import { serverTime } from '../lib/serverTime';

const EMIRATES = ['Abu Dhabi', 'Dubai', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah'];

/* ── WhatsApp SVG Icon ── */
const WhatsAppIcon = ({ width = 16, height = 16, color = 'currentColor' }) => (
  <svg width={width} height={height} viewBox="0 0 24 24" fill={color}>
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
  </svg>
);

const TYPE_META = {
  individual: { bg: '#fef3c7', color: '#d97706', label: 'Retail / Individual', desc: 'Walk-in cash or card payment' },
  corporate:  { bg: '#ede9fe', color: '#7c3aed', label: 'Corporate / Credit',  desc: 'B2B with credit facility & trade licence' },
  insurance:  { bg: '#dbeafe', color: '#1d4ed8', label: 'Insurance',           desc: 'Insurer as primary payer' },
  fleet:      { bg: '#dcfce7', color: '#16a34a', label: 'Fleet / Internal',    desc: 'Group fleet via coordinator' },
  other:      { bg: '#f1f5f9', color: '#475569', label: 'Other',               desc: 'Other customer arrangement' },
};

// Step 1 of the workshop workflow classifies every customer: Internal
// (Fleet / Insurance / Asset / Staff) or External (Fleet / Insurance / Walk-in).
// Asset and Staff are internal-only and Walk-in external-only — the server
// refuses the other combinations with a 400, so the form never offers them.
const CLASS_META = {
  internal: { bg: '#e0e7ff', color: '#3730a3' },
  external: { bg: '#f1f5f9', color: '#334155' },
};
const SUB_META = {
  fleet:     { bg: '#dcfce7', color: '#15803d' },
  insurance: { bg: '#dbeafe', color: '#1d4ed8' },
  asset:     { bg: '#fae8ff', color: '#a21caf' },
  staff:     { bg: '#ccfbf1', color: '#0f766e' },
  walkin:    { bg: '#fde6e0', color: '#a3311b' },
};
const SUBS_BY_CLASS = {
  internal: ['fleet', 'insurance', 'asset', 'staff'],
  external: ['fleet', 'insurance', 'walkin'],
};
const ALL_SUBS = ['fleet', 'insurance', 'asset', 'staff', 'walkin'];

// "Include the entity names under Customer Type" (client point 12, again in
// the feedback of 16 Nov 2026): an internal account belongs to one of the
// group's entities (Aman Taxi, Aman Public Transport, … — GET
// /customers/entities), chosen under Customer Type, and its customer type
// reads as that entity. Older internal rows not linked yet show their name.
const entityOf = c => (c?.customer_class === 'internal'
  ? (c.entity_name || String(c.company_name || c.full_name || '').trim() || null) : null);

// The customer's enquiries in the drawer (GET /customers/:id → enquiries).
const ENQUIRY_STATUS = {
  new:       { label: 'New',       color: '#2563eb', bg: '#eff6ff' },
  quoted:    { label: 'Quoted',    color: '#B77900', bg: '#FDF2D6' },
  converted: { label: 'Converted', color: '#16a34a', bg: '#f0fdf4' },
  nurture:   { label: 'Nurture',   color: '#7c3aed', bg: '#ede9fe' },
  lost:      { label: 'Lost',      color: '#dc2626', bg: '#fef2f2' },
};

const CATEGORIES = ['mechanical','body_paint','electrical','tyres','ac_service','inspection','other'];
const INPUT = { width:'100%', padding:'10px 13px', borderRadius:9, border:'1px solid #e2e8f0', fontSize:14, boxSizing:'border-box', outline:'none' };
const LABEL = { display:'block', fontSize:12, fontWeight:700, color:'#374151', marginBottom:6, textTransform:'uppercase', letterSpacing:'0.04em' };
const LIMIT = 10;
const emptyForm = {
  full_name:'', company_name:'', email:'', phone:'', phone_alt:'',
  type:'individual', customer_category:'other',
  emirates_id:'', trade_licence:'', tax_registration:'', commercial_registration:'',
  insurer_name:'', insurer_contact:'', fleet_coordinator:'',
  address_line1:'', area:'', city:'', emirate:'',
  service_bay_id:'', latitude:'', longitude:'',
  credit_limit:'', notes:'', is_active:true,
  // New customers start as External → Walk-in, the same default the server
  // applies when nothing is sent; the form makes it visible and changeable.
  customer_class:'external', customer_subcategory:'walkin', entity_id:'',
};
const EMPTY_VEHICLE = { make:'', model:'', year:'', plate_number:'', plate_emirate:'', vehicle_type:'', vin:'', color:'', mileage:'', fuel_type:'petrol', transmission:'automatic' };
// The values the vehicles table accepts (an 'lpg' option could never be saved).
const FUEL_TYPES = ['petrol', 'diesel', 'hybrid', 'electric', 'other'];
const FUEL_LABELS = { petrol: 'Petrol', diesel: 'Diesel', hybrid: 'Hybrid', electric: 'Electric', other: 'Other' };

// Changing a customer's classification (Internal removes the estimate
// approval) is the Workshop Manager's call; job.open may only fill in a
// missing external subcategory (backend customers.js).
const MANAGER_ROLES = ['admin', 'super_admin', 'general_manager', 'workshop_manager'];
const isManager = u => !!u && (u.is_owner === true || Number(u.is_owner) === 1
  || MANAGER_ROLES.includes(u.role) || MANAGER_ROLES.includes(u.role_slug));

/* ── Helpers ── */
function Avatar({ name, size = 44 }) {
  const initials = name?.split(' ').slice(0,2).map(w=>w[0]?.toUpperCase()).join('') || '?';
  const hue = (name?.charCodeAt(0)||0) % 360;
  return (
    <div style={{ width:size, height:size, borderRadius:'50%',
      background:`hsl(${hue},55%,46%)`,
      color:'#fff', fontWeight:700, fontSize:size*0.36, flexShrink:0,
      display:'flex', alignItems:'center', justifyContent:'center' }}>
      {initials}
    </div>
  );
}

function KPICard({ label, value, sub, color }) {
  // The page kit number card (Traseallo admin): white card, label with a dot, big number
  const shown = value !== '' && value != null && Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-AE') : value;
  return (
    <div className="pk-num" style={{ flex: 1, minWidth: 155 }}>
      <span className="pk-num-label"><span className="pk-dot" style={{ background: color }} />{label}</span>
      <span className="pk-num-value">{shown}</span>
      {sub && <span className="pk-num-sub">{sub}</span>}
    </div>
  );
}

// Work order counts as the API sends them (total_/completed_work_orders), with
// the delivery-era names as a fallback for anything still sending those.
const woCount = c => parseInt(c?.total_work_orders ?? c?.total_orders) || 0;
const woDone  = c => parseInt(c?.completed_work_orders ?? c?.delivered_orders) || 0;

/*
 * Active = the customer has a Main job card open; inactive = none (client
 * request, 8 Dec 2026). Worked out by the server (has_open_job_card), not the
 * account's is_active switch, which shows as "Deactivated" beside it.
 */
const isJobActive = c => Number(c?.has_open_job_card) === 1;

function DeactivatedPill() {
  const { t } = useTranslation();
  return (
    <span style={{ display:'inline-flex', alignItems:'center', background:'#f1f5f9', color:'#64748b',
      padding:'3px 10px', borderRadius:20, fontSize:12, fontWeight:700 }}>
      {t('customers.status.deactivated', 'Deactivated')}
    </span>
  );
}

function StatusPill({ active }) {
  const { t } = useTranslation();
  return (
    <span title={active ? t('customers.status.active_hint', 'A Main job card is open')
                        : t('customers.status.inactive_hint', 'No Main job card open')}
      style={{ display:'inline-flex', alignItems:'center', gap:5,
      background:active?'#dcfce7':'#fee2e2', color:active?'#16a34a':'#dc2626',
      padding:'3px 10px', borderRadius:20, fontSize:12, fontWeight:700 }}>
      <span style={{ width:7, height:7, borderRadius:'50%', background:active?'#16a34a':'#dc2626', display:'inline-block' }} />
      {active ? t('customers.status.active') : t('customers.status.inactive')}
    </span>
  );
}

/* Internal/External + subcategory, e.g. "Internal · Fleet". */
function classLabels(t) {
  return {
    cls: {
      internal: t('customers.class.internal', 'Internal'),
      external: t('customers.class.external', 'External'),
    },
    sub: {
      fleet: t('customers.class.fleet', 'Fleet'),
      insurance: t('customers.class.insurance', 'Insurance'),
      asset: t('customers.class.asset', 'Asset'),
      staff: t('customers.class.staff', 'Staff'),
      walkin: t('customers.class.walkin', 'Walk-in'),
    },
  };
}

function ClassBadge({ cls, sub, small }) {
  const { t } = useTranslation();
  if (!cls && !sub) return null;
  const L = classLabels(t);
  const cm = CLASS_META[cls] || CLASS_META.external;
  const sm = SUB_META[sub];
  const pad = small ? '2px 8px' : '3px 10px';
  return (
    <span style={{ display:'inline-flex', alignItems:'stretch', borderRadius:20, overflow:'hidden',
      fontSize:small ? 11 : 12, fontWeight:700, border:`1px solid ${cm.color}22`, whiteSpace:'nowrap' }}>
      <span style={{ background:cm.bg, color:cm.color, padding:pad }}>{L.cls[cls] || L.cls.external}</span>
      {sm && <span style={{ background:sm.bg, color:sm.color, padding:pad }}>{L.sub[sub]}</span>}
    </span>
  );
}

/* ── Step indicator ── */
function StepBar({ current, steps }) {
  return (
    <div style={{ display:'flex', alignItems:'center', padding:'26px 32px 0', position:'relative' }}>
      {/* Connector track — full-width background rail + a proportional green fill */}
      <div style={{ position:'absolute', top:46, left:32+20, right:32+20, height:3, background:'#eef2f7', borderRadius:99, zIndex:0 }} />
      <div style={{
        position:'absolute', top:46, left:32+20, height:3, borderRadius:99, zIndex:0,
        width: `calc((100% - ${2*(32+20)}px) * ${Math.max(0, Math.min(1, (current-1)/(steps.length-1)))})`,
        background:'linear-gradient(90deg,#16a34a,#22c55e)', transition:'width 0.35s ease',
      }} />

      <div style={{ display:'flex', width:'100%', position:'relative', zIndex:1 }}>
        {steps.map((s) => {
          const done   = current > s.num;
          const active = current === s.num;
          return (
            <div key={s.num} style={{ flex:1, display:'flex', flexDirection:'column', alignItems:'center' }}>
              <div style={{
                width:40, height:40, borderRadius:'50%', fontWeight:800, fontSize:15,
                display:'flex', alignItems:'center', justifyContent:'center',
                background: done ? 'linear-gradient(135deg,#22c55e,#16a34a)'
                          : active ? 'linear-gradient(135deg,#ee7a63,#cf3f26)' : '#fff',
                border: done||active ? 'none' : '2px solid #e2e8f0',
                color: done||active?'#fff':'#94a3b8',
                boxShadow: active ? '0 4px 14px rgba(207, 63, 38,0.35), 0 0 0 5px rgba(207, 63, 38,0.14)'
                          : done ? '0 3px 10px rgba(22,163,74,0.25)' : 'none',
                transform: active ? 'scale(1.06)' : 'scale(1)',
                transition:'all 0.25s' }}>
                {done ? <CheckCircle width={19} height={19} /> : s.num}
              </div>
              <div style={{ marginTop:9, fontSize:12.5, fontWeight:active?700:600,
                color:active?'#cf3f26':done?'#16a34a':'#94a3b8',
                whiteSpace:'nowrap', textAlign:'center', letterSpacing:'0.01em' }}>
                {s.title}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}



/* ── Nominatim address search dropdown ── */
function AddressSearch({ onSelect }) {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const [q, setQ] = React.useState('');
  const [results, setResults] = React.useState([]);
  const [loading, setLoading] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const timer = React.useRef(null);
  const wrapRef = React.useRef(null);

  React.useEffect(() => {
    const handler = e => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const search = (val) => {
    setQ(val);
    clearTimeout(timer.current);
    if (!val.trim() || val.length < 3) { setResults([]); setOpen(false); return; }
    timer.current = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(val)}&format=json&addressdetails=1&limit=6`, { headers: { 'Accept-Language': 'en' } });
        const data = await res.json();
        setResults(data);
        setOpen(data.length > 0);
      } catch { setResults([]); }
      setLoading(false);
    }, 400);
  };

  const pick = (item) => {
    onSelect({
      lat: parseFloat(item.lat).toFixed(7),
      lng: parseFloat(item.lon).toFixed(7),
      display: item.display_name,
      address: item.address,
    });
    setQ(item.display_name.split(',').slice(0,2).join(','));
    setOpen(false);
  };

  return (
    <div ref={wrapRef} style={{ position:'relative', gridColumn:'1/-1', marginBottom:4 }}>
      <label style={{ display:'block', fontSize:12, fontWeight:700, color:'#374151', marginBottom:6, textTransform:'uppercase', letterSpacing:'0.04em' }}>
        {t('customers.search_location')}
      </label>
      <div style={{ position:'relative' }}>
        <input
          value={q}
          onChange={e => search(e.target.value)}
          onFocus={() => results.length > 0 && setOpen(true)}
          placeholder={t("customers.search_address_placeholder")}
          style={{ width:'100%', padding:'10px 36px 10px 13px', borderRadius:9, border:'1px solid #e2e8f0', fontSize:14, boxSizing:'border-box', outline:'none' }}
        />
        <div style={{ position:'absolute', right:10, top:'50%', transform:'translateY(-50%)', color:'#94a3b8', pointerEvents:'none' }}>
          {loading ? <Clock width={14} height={14} strokeWidth={2} /> : <Search width={14} height={14} strokeWidth={2} />}
        </div>
        {q && (
          <button type="button" onClick={() => { setQ(''); setResults([]); setOpen(false); }}
            style={{ position:'absolute', right:30, top:'50%', transform:'translateY(-50%)', background:'none', border:'none', cursor:'pointer', color:'#94a3b8', fontSize:16, padding:0, lineHeight:1 }}>
            ×
          </button>
        )}
      </div>
      {open && results.length > 0 && (
        <div style={{ position:'absolute', top:'100%', left:0, right:0, zIndex:2000, background:'#fff',
          borderRadius:12, boxShadow:'0 8px 32px rgba(0,0,0,0.15)', border:'1px solid #e2e8f0', marginTop:4, maxHeight:260, overflowY:'auto' }}>
          {results.map((r, i) => {
            const title = [r.address?.road, r.address?.suburb, r.address?.city || r.address?.town].filter(Boolean).join(', ') || r.display_name.split(',')[0];
            const sub = r.display_name;
            return (
              <button key={i} type="button" onClick={() => pick(r)}
                style={{ display:'flex', alignItems:'flex-start', gap:10, width:'100%', padding:'11px 14px', border:'none', background:'none',
                  cursor:'pointer', textAlign: isRTL ? 'right' : 'left', borderBottom: i < results.length-1 ? '1px solid #f1f5f9':'none' }}
                onMouseEnter={e => e.currentTarget.style.background='#f8fafc'}
                onMouseLeave={e => e.currentTarget.style.background='none'}>
                <span style={{ color:'#cf3f26', flexShrink:0, marginTop:2 }}><MapPin width={14} height={14} /></span>
                <div>
                  <div style={{ fontWeight:600, fontSize:13, color:'#1e293b' }}>{title}</div>
                  <div style={{ fontSize:11, color:'#94a3b8', marginTop:2, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis', maxWidth:480 }}>{sub}</div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ── Tiny Leaflet location picker (CDN-injected) ── */
function LocationPickerMap({ lat, lng, onPick }) {
  const divRef = React.useRef(null);
  const mapObj = React.useRef(null);

  React.useEffect(() => {
    const initMap = () => {
      if (mapObj.current || !divRef.current) return;
      const L = window.L;
      const center = (lat && lng) ? [parseFloat(lat), parseFloat(lng)] : [25.2048, 55.2708];
      const map = L.map(divRef.current, { zoomControl: true }).setView(center, 13);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© OSM', maxZoom: 19,
      }).addTo(map);
      const icon = L.divIcon({ html: '<div style="width:22px;height:22px;background:#cf3f26;border:3px solid #fff;border-radius:50%;box-shadow:0 2px 8px rgba(0,0,0,0.3)"></div>', className:'', iconAnchor:[11,11] });
      const marker = L.marker(center, { draggable: true, icon }).addTo(map);
      marker.on('dragend', e => { const p = e.target.getLatLng(); onPick(p.lat.toFixed(7), p.lng.toFixed(7)); });
      map.on('click', e => { marker.setLatLng(e.latlng); onPick(e.latlng.lat.toFixed(7), e.latlng.lng.toFixed(7)); });
      mapObj.current = { map, marker };
    };

    if (!document.getElementById('lf-css')) {
      const l = document.createElement('link'); l.id='lf-css'; l.rel='stylesheet';
      l.href='https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(l);
    }
    if (!document.getElementById('lf-zoom-spacing')) {
      const s = document.createElement('style'); s.id='lf-zoom-spacing';
      s.textContent = '.leaflet-control-zoom { display: flex; flex-direction: column; gap: 8px; } .leaflet-control-zoom-in, .leaflet-control-zoom-out { margin: 0 !important; }';
      document.head.appendChild(s);
    }
    if (window.L) { initMap(); }
    else {
      const s = document.createElement('script'); s.src='https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
      s.onload = initMap; document.head.appendChild(s);
    }
    return () => { if (mapObj.current) { mapObj.current.map.remove(); mapObj.current = null; } };
  }, []);

  React.useEffect(() => {
    if (!mapObj.current || !lat || !lng) return;
    const { map, marker } = mapObj.current;
    const pos = [parseFloat(lat), parseFloat(lng)];
    marker.setLatLng(pos); map.setView(pos, 14, { animate: true });
  }, [lat, lng]);

  return <div ref={divRef} style={{ height:200, borderRadius:10, border:'1px solid #e2e8f0', marginTop:8, background:'#f1f5f9' }} />;
}

/* ── Main component ── */
/**
 * The list's Stage column (18 Nov, point 2): the open enquiry — its status,
 * channel and follow-up (red once due) — else the last enquiry's outcome,
 * else a plain customer.
 */
function StageCell({ c, t, mayEnquiries }) {
  const plain = <span style={{ fontSize:12, fontWeight:700, color:'#475569', background:'#f1f5f9', padding:'4px 10px', borderRadius:20 }}>{t('customers.stage.customer_pill', 'Customer')}</span>;
  if (!c.enquiry_id || !mayEnquiries) return plain;
  const open = Number(c.open_enquiries) > 0;
  const fu = c.enquiry_follow_up_at ? new Date(String(c.enquiry_follow_up_at).replace(' ', 'T')) : null;
  const due = open && fu && fu <= new Date();
  return (
    <div style={{ cursor:'pointer' }} title={t('customers.drawer.open_enquiry', 'Open the enquiry')}>
      {open ? <EnquiryStatusPill status={c.enquiry_status} /> : plain}
      <div style={{ fontSize:11.5, color:'#64748b', marginTop:4, whiteSpace:'nowrap' }}>
        {c.enquiry_number}{open && c.enquiry_channel ? ` · ${enquiryChannelLabel(c.enquiry_channel)}` : ''}
        {!open && ` · ${t(`customers.enquiry_status.${c.enquiry_status}`, c.enquiry_status)}`}
      </div>
      {open && fu && (
        <div style={{ fontSize:11.5, marginTop:2, fontWeight: due ? 700 : 500, color: due ? '#dc2626' : '#64748b', whiteSpace:'nowrap' }}>
          {t('customers.stage.follow_up', 'Follow-up {{d}}', { d: fu.toLocaleDateString('en-AE', { day:'2-digit', month:'short' }) })}{due ? ` · ${t('customers.stage.due_short', 'due')}` : ''}
        </div>
      )}
    </div>
  );
}

/* ── Customer drawer (redesign, client feedback 8 Dec 2026) ──────────────
 * One clear header (who, status, how to reach them, one main action), a
 * slim summary row, then Vehicles, Recent work orders, Enquiries and Profile.
 * Rarely used actions (portal access, deactivate) sit in the "More" menu.
 */
const D_INK = '#1e293b', D_MUTED = '#64748b', D_FAINT = '#94a3b8', D_LINE = '#eef2f6', D_BRAND = '#cf3f26';

/** A date as "8 Dec 2026" in the UI language (MySQL "YYYY-MM-DD hh:mm:ss" too). */
function fmtDay(d, lang) {
  if (!d) return '';
  const x = serverTime(d);
  if (Number.isNaN(x.getTime())) return '';
  return x.toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** wa.me wants international digits: 050… → 97150…, 00971… → 971…. */
function waNumber(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = `971${d.slice(1)}`;
  return d.length >= 8 ? d : '';
}

/*
 * Notes as a person wrote them. Customers imported from the old Oracle system
 * carry their import record as JSON ({"src":"oracle",…,"prior_note":…}); that
 * is shown as an "Imported" tag plus any real note, never as raw JSON.
 */
const LEGACY_DEFAULT_NOTE = 'Imported from legacy system';
function readNotes(raw) {
  const s = String(raw || '').trim();
  if (!s) return { text: '', imported: false };
  if (s.startsWith('{')) {
    try {
      const j = JSON.parse(s);
      if (j && typeof j === 'object') {
        const prior = String(j.prior_note || j.note || '').trim();
        return { text: prior === LEGACY_DEFAULT_NOTE ? '' : prior, imported: !!j.src };
      }
    } catch { /* not JSON: a note that starts with a brace */ }
  }
  return { text: s, imported: false };
}

function DrawerSection({ icon: Icon, title, count, action, children }) {
  return (
    <section style={{ background:'#fff', border:`1px solid ${D_LINE}`, borderRadius:12, padding:'14px 16px', marginBottom:12 }}>
      <header style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:8, marginBottom:8 }}>
        <h4 style={{ margin:0, fontSize:13, fontWeight:700, color:D_INK, display:'flex', alignItems:'center', gap:7 }}>
          <Icon width={15} height={15} color={D_BRAND} /> {title}
          {count != null && <span style={{ color:D_FAINT, fontWeight:600 }}>({count})</span>}
        </h4>
        {action}
      </header>
      {children}
    </section>
  );
}

const DrawerEmpty = ({ children }) => (
  <div style={{ fontSize:12.5, color:D_FAINT, padding:'6px 0 2px' }}>{children}</div>
);

const ROW_BTN = { display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, width:'100%',
  padding:'9px 0', border:0, borderTop:`1px solid ${D_LINE}`, background:'none', cursor:'pointer', textAlign:'inherit', font:'inherit' };

function CustomerDrawer({
  customer: c, workOrders, loading, cur, isRTL,
  mayEdit, mayInvite, mayEnquiries, portalBusy,
  onClose, onEdit, onToggle, onPortal, onNewWorkOrder, onOpenWorkOrder,
  onNewEnquiry, onOpenEnquiry, onBookEnquiry, onConvertEnquiry, onOpenProfile,
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => { setMoreOpen(false); }, [c?.id]);
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') { if (moreOpen) setMoreOpen(false); else onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moreOpen, onClose]);

  const notes = readNotes(c.notes);
  // Imports left placeholders such as "-" in the phone; only real numbers count.
  const realPhone = v => (String(v || '').replace(/\D/g, '').length >= 6 ? v : '');
  const phone = realPhone(c.phone);
  const wa = waNumber(phone);
  const total = woCount(c);
  const open = Number(c.open_work_orders) || 0;
  const spent = parseFloat(c.lifetime_value) || 0;
  const credit = parseFloat(c.credit_limit) || 0;
  const vehicles = c.vehicles || [];
  const enquiries = c.enquiries || [];
  const recent = (workOrders || []).slice(0, 5);
  // The old drawer showed Dubai as Abu Dhabi (the workshop's only city); kept.
  const location = [...new Set([c.area, c.city, c.emirate].filter(Boolean).map(p => (p === 'Dubai' ? 'Abu Dhabi' : p)))].join(', ');
  const money = v => `${cur} ${Number(v).toLocaleString('en-AE', { maximumFractionDigits: 0 })}`;

  const iconBtn = { width:34, height:34, borderRadius:9, border:`1px solid ${D_LINE}`, background:'#fff', color:D_MUTED,
    display:'inline-flex', alignItems:'center', justifyContent:'center', cursor:'pointer', textDecoration:'none', flexShrink:0 };
  const menuItem = { display:'flex', alignItems:'center', gap:9, width:'100%', padding:'9px 12px', border:0, background:'none',
    cursor:'pointer', fontSize:13, fontWeight:600, color:D_INK, textAlign:'inherit', borderRadius:8, font:'inherit' };

  const confirmToggle = () => {
    setMoreOpen(false);
    if (c.is_active && !window.confirm(t('customers.drawer.confirm_deactivate',
      { name: c.full_name, defaultValue: 'Deactivate {{name}}? They will not be offered for new work orders until activated again.' }))) return;
    onToggle(c);
  };

  const summary = [
    { label: t('customers.drawer.work_orders', 'Work orders'), value: total.toLocaleString('en-AE') },
    { label: t('customers.drawer.open_jobs', 'Open jobs'), value: open, tone: open ? '#16a34a' : undefined },
    { label: t('customers.drawer.last_visit', 'Last visit'), value: fmtDay(c.last_visit_at, lang) || '—', small: true },
    { label: t('customers.drawer.total_spent', 'Total spent'), value: spent ? money(spent) : '—', small: true },
  ];

  const profile = [
    { label: t('customers.profile.phone'), value: phone, dir: 'ltr' },
    { label: t('customers.profile.alt_phone'), value: realPhone(c.phone_alt), dir: 'ltr' },
    { label: t('customers.profile.email'), value: c.email },
    { label: t('customers.profile.address'), value: [c.address_line1, location].filter(Boolean).join(', ') },
    { label: t('customers.profile.bay'), value: c.zone_name },
    { label: t('customers.drawer.credit_limit'), value: credit > 0 ? money(credit) : '' },
    { label: t('customers.profile.joined'), value: fmtDay(c.created_at, lang) },
    { label: t('customers.profile.notes'), value: notes.text, wrap: true },
  ].filter(r => r.value);

  return (
    <>
      <div onClick={onClose} style={{ position:'fixed', inset:0, background:'rgba(15,23,42,0.35)', zIndex:9990 }} />
      <aside role="dialog" aria-label={c.full_name}
        style={{ position:'fixed', top:0, [isRTL?'left':'right']:0, bottom:0, width:480, maxWidth:'100vw',
          background:'#f8fafc', zIndex:9991, display:'flex', flexDirection:'column',
          boxShadow: isRTL ? '8px 0 40px rgba(0,0,0,0.14)' : '-8px 0 40px rgba(0,0,0,0.14)' }}>

        {/* Header */}
        <div style={{ background:'#fff', borderBottom:`1px solid ${D_LINE}`, padding:'18px 20px 16px', flexShrink:0 }}>
          <div style={{ display:'flex', alignItems:'flex-start', gap:12 }}>
            <Avatar name={c.full_name} size={46} />
            <div style={{ flex:1, minWidth:0 }}>
              <div style={{ fontWeight:800, fontSize:17, color:D_INK, lineHeight:1.25, overflowWrap:'anywhere' }}>{c.full_name}</div>
              {c.company_name && c.company_name !== c.full_name && (
                <div style={{ color:D_MUTED, fontSize:12.5, marginTop:2, display:'flex', alignItems:'center', gap:5 }}>
                  <Building width={12} height={12} /> {c.company_name}
                </div>
              )}
              <div style={{ marginTop:8, display:'flex', gap:6, flexWrap:'wrap' }}>
                <StatusPill active={isJobActive(c)} />
                {!c.is_active && <DeactivatedPill />}
                {c.customer_class && <ClassBadge cls={c.customer_class} sub={c.customer_subcategory} />}
                {!c.customer_class && !entityOf(c) && TYPE_META[c.type] && (
                  <span style={{ background:TYPE_META[c.type].bg, color:TYPE_META[c.type].color, padding:'3px 10px', borderRadius:20, fontSize:12, fontWeight:700 }}>
                    {TYPE_META[c.type].label}
                  </span>
                )}
                {entityOf(c) && (
                  <span style={{ background:CLASS_META.internal.bg, color:CLASS_META.internal.color, padding:'3px 10px', borderRadius:20, fontSize:12, fontWeight:700 }}>
                    {entityOf(c)}
                  </span>
                )}
                {notes.imported && (
                  <span title={t('customers.drawer.imported_hint', 'Brought over from the old system')}
                    style={{ background:'#f1f5f9', color:D_MUTED, padding:'3px 10px', borderRadius:20, fontSize:12, fontWeight:600 }}>
                    {t('customers.drawer.imported', 'Imported')}
                  </span>
                )}
              </div>
            </div>
            <button type="button" onClick={onClose} aria-label={t('common.close', 'Close')}
              style={{ ...iconBtn, border:0, background:'#f1f5f9', borderRadius:'50%', width:30, height:30 }}>
              <Xmark width={15} height={15} />
            </button>
          </div>

          {/* Actions: reach the customer, start a job, edit, more */}
          <div style={{ display:'flex', alignItems:'center', gap:8, marginTop:14 }}>
            {phone && (
              <a href={`tel:${String(phone).replace(/\s/g, '')}`} style={iconBtn} title={`${t('customers.drawer.call', 'Call')} ${phone}`}>
                <Phone width={16} height={16} />
              </a>
            )}
            {wa && (
              <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" style={{ ...iconBtn, color:'#16a34a' }}
                title={t('customers.drawer.whatsapp', 'WhatsApp')}>
                <WhatsAppIcon width={16} height={16} />
              </a>
            )}
            {c.email && (
              <a href={`mailto:${c.email}`} style={iconBtn} title={`${t('customers.drawer.email', 'Email')} ${c.email}`}>
                <Mail width={16} height={16} />
              </a>
            )}
            <div style={{ flex:1 }} />
            {mayEdit && (
              <button type="button" onClick={e => onEdit(c, e)}
                style={{ height:34, padding:'0 12px', borderRadius:9, border:`1px solid #e2e8f0`, background:'#fff', color:D_INK,
                  cursor:'pointer', fontWeight:600, fontSize:13, display:'inline-flex', alignItems:'center', gap:6, whiteSpace:'nowrap' }}>
                <EditPencil width={14} height={14} /> {t('customers.drawer.edit', 'Edit')}
              </button>
            )}
            {mayEdit && !!c.is_active && (
              <button type="button" onClick={() => onNewWorkOrder(c)}
                style={{ height:34, padding:'0 14px', borderRadius:9, border:0, background:D_BRAND, color:'#fff',
                  cursor:'pointer', fontWeight:700, fontSize:13, display:'inline-flex', alignItems:'center', gap:6, whiteSpace:'nowrap' }}>
                <Plus width={14} height={14} /> {t('customers.drawer.new_work_order', 'New work order')}
              </button>
            )}
            <div style={{ position:'relative' }}>
              <button type="button" onClick={() => setMoreOpen(o => !o)} aria-haspopup="menu" aria-expanded={moreOpen}
                aria-label={t('customers.drawer.more', 'More')} title={t('customers.drawer.more', 'More')} style={iconBtn}>
                <MoreHoriz width={16} height={16} />
              </button>
              {moreOpen && (
                <>
                  <div onClick={() => setMoreOpen(false)} style={{ position:'fixed', inset:0, zIndex:1 }} />
                  <div role="menu" style={{ position:'absolute', top:40, [isRTL?'left':'right']:0, zIndex:2, minWidth:240,
                    background:'#fff', border:`1px solid ${D_LINE}`, borderRadius:12, padding:6, boxShadow:'0 12px 32px rgba(15,23,42,0.16)' }}>
                    <button type="button" role="menuitem" style={menuItem} onClick={() => { setMoreOpen(false); onOpenProfile(c); }}>
                      <OpenNewWindow width={15} height={15} color={D_MUTED} /> {t('customers.drawer.full_profile', 'Open full profile')}
                    </button>
                    {mayInvite && (
                      <button type="button" role="menuitem" style={menuItem} disabled={portalBusy}
                        title={t('portal.access.whatsapp_hint', 'Sends the customer a link to set their portal password (works for 7 days).')}
                        onClick={() => { setMoreOpen(false); onPortal(c); }}>
                        <WhatsAppIcon width={15} height={15} color="#16a34a" />
                        {portalBusy ? t('portal.access.sending', 'Sending…') : t('whatsapp.share_portal_access', 'Share Portal Access via WhatsApp')}
                      </button>
                    )}
                    {mayEdit && (
                      <button type="button" role="menuitem" onClick={confirmToggle}
                        style={{ ...menuItem, color: c.is_active ? '#dc2626' : '#16a34a', borderTop:`1px solid ${D_LINE}`, borderRadius:0, marginTop:4, paddingTop:11 }}>
                        {c.is_active ? <Prohibition width={15} height={15} /> : <CheckCircle width={15} height={15} />}
                        {c.is_active ? t('customers.button.deactivate') : t('customers.button.activate')}
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Body */}
        <div style={{ flex:1, overflowY:'auto', padding:16 }}>
          {loading ? (
            <div style={{ textAlign:'center', padding:50, color:D_FAINT }}>{t('customers.loading_details')}</div>
          ) : (
            <>
              <div style={{ display:'grid', gridTemplateColumns:'repeat(4, minmax(0, 1fr))', background:'#fff',
                border:`1px solid ${D_LINE}`, borderRadius:12, marginBottom:12 }}>
                {summary.map((s, i) => (
                  <div key={s.label} style={{ padding:'11px 12px', minWidth:0,
                    [isRTL?'borderRight':'borderLeft']: i ? `1px solid ${D_LINE}` : 0 }}>
                    <div style={{ fontSize:s.small ? 13 : 18, fontWeight:800, color:s.tone || D_INK, minHeight:22,
                      lineHeight: s.small ? '17px' : '22px', overflowWrap:'anywhere' }}>{s.value}</div>
                    <div style={{ fontSize:11, color:D_FAINT, fontWeight:600, marginTop:2 }}>{s.label}</div>
                  </div>
                ))}
              </div>

              <DrawerSection icon={Car} title={t('customers.drawer.vehicles', 'Vehicles')} count={vehicles.length || null}>
                {!vehicles.length && <DrawerEmpty>{t('customers.drawer.no_vehicles', 'No vehicles registered yet.')}</DrawerEmpty>}
                {vehicles.map(v => (
                  <div key={v.id} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, padding:'9px 0', borderTop:`1px solid ${D_LINE}` }}>
                    <div style={{ minWidth:0 }}>
                      <div style={{ fontWeight:700, fontSize:13, color:D_INK }}>
                        {[v.make, v.model].filter(Boolean).join(' ') || t('customers.drawer.vehicle', 'Vehicle')}
                        {v.year ? <span style={{ color:D_FAINT, fontWeight:500 }}> · {v.year}</span> : null}
                      </div>
                      <div style={{ fontSize:11.5, color:D_FAINT, marginTop:1 }}>
                        {Number(v.jobs)
                          ? t('customers.drawer.vehicle_jobs', { count: Number(v.jobs), date: fmtDay(v.last_job_at, lang), defaultValue: '{{count}} jobs · last {{date}}' })
                          : t('customers.drawer.vehicle_no_jobs', 'No jobs yet')}
                      </div>
                    </div>
                    {(v.plate_number || v.plate_code) && (
                      <span dir="ltr" style={{ fontFamily:'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize:12, fontWeight:700,
                        color:D_INK, border:'1.5px solid #cbd5e1', borderRadius:6, padding:'2px 8px', whiteSpace:'nowrap', flexShrink:0 }}>
                        {[v.plate_code, v.plate_number].filter(Boolean).join(' ')}
                      </span>
                    )}
                  </div>
                ))}
              </DrawerSection>

              <DrawerSection icon={PasteClipboard} title={t('customers.drawer.recent_work_orders', 'Recent work orders')}
                action={total > recent.length && recent.length ? (
                  <span style={{ fontSize:12, color:D_FAINT }}>{t('customers.drawer.showing_of', { shown: recent.length, total, defaultValue: '{{shown}} of {{total}}' })}</span>
                ) : null}>
                {!recent.length && <DrawerEmpty>{t('customers.drawer.no_work_orders', 'No work orders yet.')}</DrawerEmpty>}
                {recent.map(o => {
                  const sc = woTone(o);
                  const amount = parseFloat(o.total_amount) || 0;
                  return (
                    <button key={o.id} type="button" style={ROW_BTN} onClick={() => onOpenWorkOrder(o)}
                      title={t('customers.drawer.open_work_order', 'Open the work order')}>
                      <div style={{ minWidth:0 }}>
                        <div style={{ fontWeight:700, fontSize:13, color:D_INK }}>{o.work_order_number}</div>
                        <div style={{ fontSize:11.5, color:D_FAINT, marginTop:1 }}>
                          {[fmtDay(o.created_at, lang), amount ? money(amount) : ''].filter(Boolean).join(' · ')}
                        </div>
                      </div>
                      <span style={{ display:'flex', alignItems:'center', gap:6, flexShrink:0 }}>
                        <span style={{ background:sc.bg, color:sc.color, padding:'3px 9px', borderRadius:20, fontSize:11, fontWeight:700 }}>
                          {woLabel(t, o)}
                        </span>
                        {isRTL ? <NavArrowLeft width={14} height={14} color={D_FAINT} /> : <NavArrowRight width={14} height={14} color={D_FAINT} />}
                      </span>
                    </button>
                  );
                })}
              </DrawerSection>

              {/* Their enquiries — one module with customers (client point 12). */}
              {mayEnquiries && (
                <DrawerSection icon={Megaphone} title={t('customers.drawer.enquiries', 'Enquiries')} count={enquiries.length || null}
                  action={mayEdit ? (
                    <button type="button" onClick={() => onNewEnquiry(c)}
                      style={{ padding:'4px 10px', borderRadius:8, border:'1px solid #fac8bf', background:'#fef4f1', color:'#a3311b',
                        cursor:'pointer', fontSize:12, fontWeight:700, display:'flex', alignItems:'center', gap:4 }}>
                      <Plus width={13} height={13} /> {t('customers.drawer.new_enquiry', 'New enquiry')}
                    </button>
                  ) : null}>
                  {!enquiries.length && <DrawerEmpty>{t('customers.drawer.no_enquiries', 'No enquiries yet.')}</DrawerEmpty>}
                  {enquiries.map(e => {
                    const sm = ENQUIRY_STATUS[e.status] || ENQUIRY_STATUS.new;
                    const isOpen = ['new', 'quoted', 'nurture'].includes(e.status);
                    return (
                      <div key={e.id} style={{ borderTop:`1px solid ${D_LINE}` }}>
                        <button type="button" onClick={() => onOpenEnquiry(e.id)} style={{ ...ROW_BTN, borderTop:0 }}
                          title={t('customers.drawer.open_enquiry', 'Open the enquiry')}>
                          <div style={{ minWidth:0 }}>
                            <div style={{ fontWeight:700, fontSize:13, color:D_INK }}>{e.enquiry_number}</div>
                            <div style={{ fontSize:11.5, color:D_FAINT, marginTop:1, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                              {[fmtDay(e.created_at, lang), e.vehicle_description].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                          <span style={{ background:sm.bg, color:sm.color, padding:'3px 9px', borderRadius:20, fontSize:11, fontWeight:700, flexShrink:0 }}>
                            {t(`customers.enquiry_status.${e.status}`, sm.label)}
                          </span>
                        </button>
                        {isOpen && mayEdit && (
                          <div style={{ display:'flex', gap:6, paddingBottom:9 }}>
                            <button type="button" onClick={() => onBookEnquiry(e)}
                              style={{ padding:'4px 9px', borderRadius:7, border:'1px solid #bfdbfe', background:'#eff6ff', color:'#1d4ed8', cursor:'pointer', fontSize:11.5, fontWeight:700 }}>
                              {t('customers.drawer.book', 'Book')}
                            </button>
                            <button type="button" onClick={() => onConvertEnquiry(e)}
                              style={{ padding:'4px 9px', borderRadius:7, border:'1px solid #bbf7d0', background:'#f0fdf4', color:'#16a34a', cursor:'pointer', fontSize:11.5, fontWeight:700 }}>
                              {t('customers.drawer.convert', 'Convert')}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </DrawerSection>
              )}

              <DrawerSection icon={User} title={t('customers.drawer.profile_details', 'Profile details')}>
                {!profile.length && <DrawerEmpty>{t('customers.drawer.no_details', 'No contact details on file.')}</DrawerEmpty>}
                <dl style={{ margin:0 }}>
                  {profile.map(r => (
                    <div key={r.label} style={{ display:'grid', gridTemplateColumns:'110px minmax(0,1fr)', gap:10, padding:'8px 0', borderTop:`1px solid ${D_LINE}`, fontSize:13 }}>
                      <dt style={{ color:D_FAINT, fontSize:12, fontWeight:600 }}>{r.label}</dt>
                      <dd dir={r.dir} style={{ margin:0, color:D_INK, fontWeight:500, overflowWrap:'anywhere', whiteSpace: r.wrap ? 'pre-wrap' : 'normal',
                        textAlign: r.dir === 'ltr' && isRTL ? 'right' : undefined }}>{r.value}</dd>
                    </div>
                  ))}
                </dl>
              </DrawerSection>
            </>
          )}
        </div>
      </aside>
    </>
  );
}

export default function Customers() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { workshop, user } = useContext(AuthContext);
  const cur = workshop?.currency || 'AED';
  const navigate = useNavigate();
  // Creating and editing customers is the job.open roles' work (Service
  // Advisor, Supervisor, managers); others only look.
  const mayEdit = canDo(user, 'job.open');
  // Portal access is given by the desk that deals with the customer (the
  // server's rule in routes/customers.js: Service Advisor and managers).
  const mayInvite = canDo(user, 'estimate.raise') || canDo(user, 'customer.approval') || canDo(user, 'delivery.handover');
  const manager = isManager(user);
  // The Enquiries tab's key: the drawer lists the customer's enquiries only
  // to a role that can open them.
  const mayEnquiries = hasModule(user, 'enquiries');
  const [customers,       setCustomers]       = useState([]);
  const [stats,         setStats]         = useState({ total: 0, active: 0, business: 0, fleet: 0, total_work_orders: 0 });
  const [loading,       setLoading]       = useState(true);
  const [total,         setTotal]         = useState(0);
  const [page,          setPage]          = useState(1);
  const [search,        setSearch]        = useState('');
  const [typeFilter,    setTypeFilter]    = useState('');
  const [classFilter,   setClassFilter]   = useState('');
  const [subFilter,     setSubFilter]     = useState('');
  // The group's entities (internal accounts belong to one), and adding one (managers).
  const [entities,      setEntities]      = useState([]);
  const [showEntities,  setShowEntities]  = useState(false);
  const [entityFilter,  setEntityFilter]  = useState('');
  const [newEntity,     setNewEntity]     = useState(null); // null = not adding; '' / text = the name being typed

  const [statusFilter,  setStatusFilter]  = useState('');
  // One module with Enquiries (client feedback 18 Nov 2026, point 2): the
  // list's stage filter — '' all, 'enquiry' open enquiries, 'due' follow-ups
  // due, 'customer' no open enquiry — and the enquiry dialogs on this page.
  const [stageFilter,   setStageFilter]   = useState(() => {
    const v = new URLSearchParams(window.location.search).get('stage');
    return ['enquiry', 'due', 'customer'].includes(v) ? v : '';
  });
  const [enqDialog,     setEnqDialog]     = useState(null); // { enquiry } to edit, or { customer } for a new one
  const [convertFor,    setConvertFor]    = useState(null);
  const [showInsights,  setShowInsights]  = useState(false);
  // New Customer form, last step: log their enquiry with them.
  const [enqOn,         setEnqOn]         = useState(false);
  const [enqForm,       setEnqForm]       = useState(() => enquiryForm(null));
  const [enqPrefTouched, setEnqPrefTouched] = useState(false);
  const [showForm,      setShowForm]      = useState(false);
  const [step,          setStep]          = useState(1);
  const [selected,      setSelected]      = useState(null);
  const [drawer,        setDrawer]        = useState(null);
  const [drawerWorkOrders,  setDrawerWorkOrders]  = useState([]);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [saving,        setSaving]        = useState(false);
  const [formError,     setFormError]     = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [dupExisting, setDupExisting] = useState(null); // 409 DUPLICATE_PHONE → { id, full_name, phone, … }
  const [exporting, setExporting] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [phoneCode, setPhoneCode] = useState('+971');
  const [phoneAltCode, setPhoneAltCode] = useState('+971');
  const [vehicleForm, setVehicleForm] = useState({ ...EMPTY_VEHICLE });
  const setVeh = (k, v) => setVehicleForm(p => ({ ...p, [k]: v }));
  const set = (k, v) => setForm(p => {
    const next = { ...p, [k]: v };
    if (k === 'service_bay_id') {
      const z = service_bays.find(z => String(z.id) === String(v));
      if (z) { next.latitude = z.center_lat || ''; next.longitude = z.center_lng || ''; }
    }
    return next;
  });

  /* ── Toast ── */
  const { toasts, showToast } = useToast();

  /* ── Customer portal access by WhatsApp ──
     POST /customers/:id/portal-access creates the customer's portal login (if
     missing) and a link to set their password; the answer's whatsapp_url opens
     the advisor's WhatsApp with the message. The window is opened inside the
     click — one opened after the request would be blocked as a pop-up. E-mail
     and copy-link are on the customer's CRM page (/crm/customers/:id). */
  const [portalBusy, setPortalBusy] = useState(false);
  const sendPortalAccess = async (c) => {
    if (portalBusy || !c?.id) return;
    setPortalBusy(true);
    const win = window.open('', '_blank');
    const failed = t('portal.access.err', 'Could not give portal access.');
    try {
      const res = await api.post(`/customers/${c.id}/portal-access`, { channel: 'whatsapp' });
      if (!res.success || !res.whatsapp_url) {
        if (win) win.close();
        showToast(res.message || failed, 'error');
        return;
      }
      if (win) win.location.href = res.whatsapp_url; else window.open(res.whatsapp_url, '_blank');
      showToast(t('portal.access.whatsapp_opened', 'WhatsApp opened with the message — press send there.'));
    } catch (e) {
      if (win) win.close();
      showToast(e?.message || failed, 'error');
    } finally {
      setPortalBusy(false);
    }
  };

  /* ── Steps ── */
  // Client feedback, 8 Dec 2026: a customer added by hand is a retail
  // (External · Walk-in) customer. Business customers — corporate, fleet,
  // insurance and the group's internal accounts — come from ORBIT, so the
  // create form no longer offers them, nor the service category, address,
  // credit limit and notes. Editing an existing customer keeps every step.
  // The vehicle and enquiry steps are creation-only (one form for a customer
  // and their enquiry: client feedback 18 Nov, point 2).
  const STEPS = selected ? [
    { num:1, key:'basic',    title: 'Basic Info',      desc: 'Name & contact details' },
    { num:2, key:'business', title: 'Business Info',   desc: 'Customer type & account details' },
    { num:3, key:'address',  title: 'Address & Limit', desc: 'Location, credit limit & notes' },
  ] : [
    { num:1, key:'basic',    title: 'Basic Info',      desc: 'Name & contact details' },
    { num:2, key:'vehicle',  title: 'Vehicle',         desc: 'Optional — add their vehicle now' },
    { num:3, key:'enquiry',  title: 'Enquiry',         desc: 'Optional — what they are asking for' },
  ];
  const stepKey = STEPS[step - 1]?.key;

  /* ── ServiceBays ── */
  const [service_bays, setServiceBays] = useState([]);
  useEffect(() => {
    api.get('/service-bays').then(r => { if (r.success) setServiceBays(r.data || []); });
  }, []);

  // Workshop-wide KPI counts. Refetched after mutations so the tiles stay in
  // sync with the paginated table below.
  const fetchStats = useCallback(async () => {
    const r = await api.get('/customers/stats');
    if (r.success) setStats(r.data || {});
  }, []);
  useEffect(() => { fetchStats(); }, [fetchStats]);

  const fetchEntities = useCallback(async () => {
    const r = await api.get('/customers/entities').catch(() => null);
    if (r?.success) setEntities(r.data || []);
  }, []);
  useEffect(() => { fetchEntities(); }, [fetchEntities]);

  const addEntity = async () => {
    const name = String(newEntity || '').trim();
    if (name.length < 2) return;
    const r = await api.post('/customers/entities', { name });
    if (r?.success || r?.code === 'ENTITY_EXISTS') {
      const added = r.data;
      await fetchEntities();
      if (added?.id) setForm(f => ({ ...f, entity_id: added.id }));
      setNewEntity(null);
    } else {
      showToast(r?.message || t('customers.entity.add_failed', 'Could not add the entity.'), 'error');
    }
  };

  const fetchCustomers = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ page, limit: LIMIT });
    if (search)        params.set('search',  search);
    if (typeFilter)    params.set('type',    typeFilter);
    if (classFilter)   params.set('customer_class', classFilter);
    if (subFilter)     params.set('customer_subcategory', subFilter);
    if (entityFilter)  params.set('entity_id', entityFilter);
    if (stageFilter)   params.set('stage', stageFilter);
    if (statusFilter)  params.set('job_status', statusFilter);
    const res = await api.get(`/customers?${params}`);
    if (res.success) {
      const data = res.data || [];
      setCustomers(data);
      setTotal(res.pagination?.total || data.length);
    }
    setLoading(false);
  }, [search, typeFilter, classFilter, subFilter, entityFilter, statusFilter, stageFilter, page]);

  useEffect(() => { fetchCustomers(); }, [fetchCustomers]);

  const closeDrawer = useCallback(() => setDrawer(null), []);
  const openDrawer = async (customer) => {
    setDrawer(customer);
    setDrawerLoading(true);
    const res = await api.get(`/customers/${customer.id}`);
    // GET /customers/:id sends the recent jobs as work_orders (orders is the
    // courier-era name, so the list never showed).
    if (res.success) { setDrawer(res.data); setDrawerWorkOrders(res.data.work_orders || res.data.orders || []); }
    setDrawerLoading(false);
  };

  // ?highlight=<customer> (links from Enquiries and Vehicles) opens that customer.
  const [params, setParams] = useSearchParams();
  // ?stage= is the stage filter and stays in the address while it is on: the
  // menu's "Enquiries" entry (?stage=enquiry) lights from it and, clicked on
  // this page, switches the filter.
  const urlStage = params.get('stage');
  useEffect(() => {
    setStageFilter(['enquiry', 'due', 'customer'].includes(urlStage) ? urlStage : '');
    setPage(1);
  }, [urlStage]);
  const pickStage = (k) => {
    setStageFilter(k); setPage(1);
    const next = new URLSearchParams(params);
    if (k) next.set('stage', k); else next.delete('stage');
    setParams(next, { replace: true });
  };
  // ?enquiry=<id> (old /enquiries links, Bookings, Tasks) opens that enquiry here.
  useEffect(() => {
    const enq = params.get('enquiry');
    if (!enq) return;
    const next = new URLSearchParams(params); next.delete('enquiry'); setParams(next, { replace: true });
    api.get(`/enquiries/${encodeURIComponent(enq)}`)
      .then(r => { if (r?.success && r.data) setEnqDialog({ enquiry: r.data }); })
      .catch(() => { /* the list is still there */ });
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps
  const openEnquiry = async (id) => {
    const r = await api.get(`/enquiries/${encodeURIComponent(id)}`).catch(() => null);
    if (r?.success && r.data) setEnqDialog({ enquiry: r.data });
    else showToast(r?.message || t('customers.enquiry.load_failed', 'Could not open the enquiry.'), 'error');
  };
  const afterEnquiry = () => {
    setEnqDialog(null); setConvertFor(null);
    fetchCustomers(); fetchStats();
    if (drawer?.id) openDrawer(drawer);
  };

  useEffect(() => {
    const id = params.get('highlight');
    if (!id) return;
    const next = new URLSearchParams(params); next.delete('highlight'); setParams(next, { replace: true });
    (async () => {
      try {
        const res = await api.get(`/customers/${encodeURIComponent(id)}`);
        if (res.success && res.data) { setDrawer(res.data); setDrawerWorkOrders(res.data.work_orders || []); }
      } catch { /* the list is still there */ }
    })();
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  const openEdit = (c, e) => {
    e?.stopPropagation();
    setSelected(c);
    // Extract phone code from stored phone number (e.g. "+971501234567" → code="+971", number="501234567")
    let pCode = '+971', pNum = c.phone || '';
    let paCode = '+971', paNum = c.phone_alt || '';
    const extractCode = (phone) => {
      if (!phone) return ['+971', ''];
      const m = phone.match(/^(\+\d{1,4})(.*)/);
      return m ? [m[1], m[2]] : ['+971', phone];
    };
    [pCode, pNum] = extractCode(c.phone);
    [paCode, paNum] = extractCode(c.phone_alt);
    setPhoneCode(pCode); setPhoneAltCode(paCode);
    setForm({ ...emptyForm, ...c, phone: pNum, phone_alt: paNum,
      customer_class: c.customer_class || 'external',
      customer_subcategory: c.customer_subcategory || '',
      entity_id: c.entity_id || '' });
    setNewEntity(null);
    setFormError(''); setStep(1);
    setShowForm(true);
  };

  const openCreate = () => {
    setSelected(null); setForm(emptyForm);
    setPhoneCode('+971'); setPhoneAltCode('+971');
    setVehicleForm({ ...EMPTY_VEHICLE });
    setEnqOn(stageFilter === 'enquiry' || stageFilter === 'due'); setEnqForm(enquiryForm(null)); setEnqPrefTouched(false);
    setFormError(''); setStep(1);
    setShowForm(true);
  };
  /** The enquiry step's problem, or '' (only when "log an enquiry" is ticked). */
  const enquiryStepProblem = () => {
    if (selected || !enqOn) return '';
    if (!(enqForm.emirate || form.emirate)) return t('enquiries.emirate_required', 'Select the emirate the customer is in — it decides which team the enquiry goes to.');
    return enquiryProblem(enqForm, t);
  };

  /* validate current step before going next */
  const validateStep = () => {
    if (stepKey === 'enquiry') {
      const pr = enquiryStepProblem();
      if (pr) { setEnqPrefTouched(true); setFormError(pr); return false; }
    }
    if (stepKey === 'basic') {
      if (!form.full_name.trim()) { setFormError(t('customers.validation.full_name_required')); return false; }
      if (!form.phone.trim())     { setFormError(t('customers.validation.phone_required')); return false; }
    }
    if (stepKey === 'business' && form.customer_class === 'internal' && !form.customer_subcategory) {
      // An internal account with no subcategory never shows up in the job
      // card wizard, which lists internal accounts by Fleet/Insurance/Asset/Staff.
      setFormError(t('customers.validation.internal_sub_pick', 'Choose Fleet, Insurance, Asset or Staff for an internal customer.'));
      return false;
    }
    if (stepKey === 'business' && form.customer_class === 'internal' && entities.length && !form.entity_id) {
      setFormError(t('customers.validation.entity_pick', 'Choose the entity this internal customer belongs to.'));
      return false;
    }
    setFormError('');
    return true;
  };

  const nextStep = (e) => { e?.preventDefault(); e?.stopPropagation(); if (validateStep()) setStep(s => Math.min(s + 1, STEPS.length)); };
  const prevStep = (e) => { e?.preventDefault(); e?.stopPropagation(); setFormError(''); setStep(s => Math.max(s - 1, 1)); };

  const handleSubmit = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (step !== STEPS.length) return; // safety guard — only submit on last step
    setSaving(true); setFormError('');
    const payload = {
      ...form,
      client_category: form.customer_category, // backend field is client_category, not customer_category
      phone: form.phone ? `${phoneCode}${form.phone}` : '',
      phone_alt: form.phone_alt ? `${phoneAltCode}${form.phone_alt}` : '',
      customer_class: form.customer_class || 'external',
      // '' means "not set": sent as null, which the server stores as no subcategory.
      customer_subcategory: form.customer_subcategory || null,
      // The entity is an internal account's only.
      entity_id: (form.customer_class || 'external') === 'internal' && form.entity_id ? Number(form.entity_id) : null,
    };
    delete payload.entity_name;
    if (!selected) {
      // Retail customers only (see STEPS): exactly the fields the create form
      // asks for; the server fills in the rest (no address, no credit limit).
      for (const k of Object.keys(payload)) {
        if (!['full_name', 'phone', 'phone_alt', 'email'].includes(k)) delete payload[k];
      }
      Object.assign(payload, { type: 'individual', customer_class: 'external', customer_subcategory: 'walkin' });
    }
    // The optional vehicle: once started, the details the client requires
    // (2 Nov 2026) — VIN, plate number, emirate and model year — must be there.
    const v = vehicleForm;
    if (!selected && [v.make, v.model, v.plate_number, v.vin, v.year].some(x => String(x || '').trim())) {
      const missing = [['make', 'Make'], ['model', 'Model'], ['plate_number', 'Plate number'], ['plate_emirate', 'Emirate'], ['year', 'Year'], ['vin', 'VIN']]
        .filter(([k]) => !String(v[k] || '').trim()).map(([, label]) => label);
      if (missing.length) {
        setSaving(false); setStep(STEPS.length);
        setFormError(t('customers.validation.vehicle_missing', 'Vehicle: {{fields}} required — or clear the vehicle to skip it.', { fields: missing.join(', ') }));
        return;
      }
    }
    const enqProblem = enquiryStepProblem();
    if (enqProblem) { setSaving(false); setStep(STEPS.length); setEnqPrefTouched(true); setFormError(enqProblem); return; }
    if (payload.customer_class === 'internal' && !payload.customer_subcategory) {
      setSaving(false); setStep(2);
      setFormError(t('customers.validation.internal_sub_pick', 'Choose Fleet, Insurance, Asset or Staff for an internal customer.'));
      return;
    }
    if (payload.customer_class === 'internal' && entities.length && !payload.entity_id) {
      setSaving(false); setStep(2);
      setFormError(t('customers.validation.entity_pick', 'Choose the entity this internal customer belongs to.'));
      return;
    }
    if (selected && !manager) {
      // Not a manager: the classification is sent only to fill in a missing
      // external subcategory; otherwise it is left exactly as it is.
      delete payload.customer_class;
      if (selected.customer_subcategory || !payload.customer_subcategory || selected.customer_class === 'internal') delete payload.customer_subcategory;
    }
    setDupExisting(null);
    const res = selected
      ? await api.put(`/customers/${selected.id}`, payload)
      : await api.post('/customers', payload);
    if (res.success) {
      // Optional vehicle, new customers only — never blocks the customer
      // creation itself if it fails, since it's a "nice to have" add-on.
      if (!selected && vehicleForm.make.trim() && vehicleForm.model.trim()) {  // complete (checked above)
        try {
          const vRes = await api.post('/vehicles', {
            customer_id: res.data.id, ...vehicleForm,
            year: vehicleForm.year || null, mileage: vehicleForm.mileage || null,
          });
          if (!vRes.success) showToast(t('customers.toast.created') + ' — vehicle could not be saved: ' + (vRes.message || ''), 'error');
        } catch { showToast(t('customers.toast.created') + ' — vehicle could not be saved (network error).', 'error'); }
      }
      // Their enquiry, on the new customer (it opens its work order, as every enquiry does).
      if (!selected && enqOn) {
        try {
          const eRes = await api.post('/enquiries', {
            ...enquiryPayload(enqForm), customer_id: res.data.id,
            contact_name: form.full_name, contact_phone: payload.phone, contact_email: form.email || '',
            emirate: enqForm.emirate || form.emirate,
          });
          if (!eRes.success) showToast(t('customers.toast.created') + ' — ' + t('customers.enquiry.save_failed', 'the enquiry could not be saved: {{m}}', { m: eRes.message || '' }), 'error');
        } catch { showToast(t('customers.toast.created') + ' — ' + t('customers.enquiry.save_failed_net', 'the enquiry could not be saved (network error).'), 'error'); }
      }
      showToast(selected ? t('customers.toast.updated') : t('customers.toast.created'));
      setShowForm(false); setSelected(null);
      fetchCustomers();
      fetchStats();
      if (drawer && drawer.id === selected?.id) setDrawer(res.data);
    } else {
      // Same mobile number already on file (any format): offer that customer.
      if (res.code === 'DUPLICATE_PHONE' && res.existing) setDupExisting(res.existing);
      setFormError(res.message || t('customers.toast.save_failed'));
    }
    setSaving(false);
  };

  const handleToggle = async (c, e) => {
    e?.stopPropagation();
    const newActive = !c.is_active;
    // eslint-disable-next-line no-unused-vars
    const { customer_class, customer_subcategory, ...rest } = c; // activation never touches the classification
    const res = await api.put(`/customers/${c.id}`, { ...rest, is_active: newActive });
    if (res.success) {
      showToast(newActive ? t('customers.toast.activated', { name: c.full_name }) : t('customers.toast.deactivated', { name: c.full_name }));
      fetchCustomers();
      fetchStats();
      if (drawer?.id === c.id) setDrawer(d => ({ ...d, is_active: newActive }));
    } else {
      showToast(t('customers.toast.status_update_failed'), 'error');
    }
  };

  const handleDelete = async () => {
    if (!deleteConfirm) return;
    const { id, full_name: name } = deleteConfirm;
    const res = await api.delete(`/customers/${id}`);
    setDeleteConfirm(null);
    if (res.success !== false) {
      showToast(t('customers.toast.deactivated', { name }));
      if (drawer?.id === id) setDrawer(null);
      fetchCustomers();
      fetchStats();
    } else {
      showToast(t('customers.toast.deactivate_failed'), 'error');
    }
  };

  const exportCSV = async () => {
    setExporting(true);
    const params = new URLSearchParams({ limit: 10000 });
    if (search)        params.set('search',  search);
    if (typeFilter)    params.set('type',    typeFilter);
    if (classFilter)   params.set('customer_class', classFilter);
    if (subFilter)     params.set('customer_subcategory', subFilter);
    if (entityFilter)  params.set('entity_id', entityFilter);
    if (stageFilter)   params.set('stage', stageFilter);
    if (statusFilter)  params.set('job_status', statusFilter);
    const res = await api.get(`/customers?${params}`);
    setExporting(false);
    if (!res.success) { showToast(t('customers.toast.export_failed'), 'error'); return; }
    const filtered = res.data || [];
    const headers = ['ID','Name','Company','Type','Class','Subcategory','Phone','Email','City','WorkOrders','Completed','Credit Limit','Status'];
    const rows = filtered.map(c => [
      c.id, c.full_name, c.company_name||'', entityOf(c) || TYPE_META[c.type]?.label || c.type,
      c.customer_class||'', c.customer_subcategory||'',
      c.phone, c.email||'', c.city||'',
      woCount(c), woDone(c), c.credit_limit||0,
      (isJobActive(c) ? 'Active' : 'Inactive') + (c.is_active ? '' : ' (deactivated)'),
    ]);
    // SR-15 — quoting was correct but a leading = + @ was still a formula.
    const csv = toCsv(headers, rows);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
    a.download = `customers-${new Date().toISOString().slice(0,10)}.csv`;
    a.click();
  };

  const clearFilters = () => { setSearch(''); setTypeFilter(''); setClassFilter(''); setSubFilter(''); setEntityFilter(''); setStatusFilter(''); setPage(1); };
  const hasFilters   = search || typeFilter || classFilter || subFilter || entityFilter || statusFilter;
  const CL = classLabels(t);
  // Subcategories that exist for the chosen class (all four when no class is picked).
  const subFilterOptions = classFilter ? SUBS_BY_CLASS[classFilter] : ALL_SUBS;
  const setFormClass = (cls) => setForm(p => ({
    ...p,
    customer_class: cls,
    // Keep the subcategory if it is valid for the new class (fleet, insurance);
    // drop it if not (asset and staff are internal-only, walk-in external-only).
    customer_subcategory: SUBS_BY_CLASS[cls].includes(p.customer_subcategory) ? p.customer_subcategory : '',
  }));
  const activeCount  = customers.filter(isJobActive).length;
  const totalWorkOrders  = customers.reduce((s,c) => s + woCount(c), 0);

  /* ── Render ── */
  return (
    <div className="page-container">
      {enqDialog && (
        <EnquiryModal key={enqDialog.enquiry?.id || `new-${enqDialog.customer?.id}`} enquiry={enqDialog.enquiry || null} customer={enqDialog.customer || null}
          onClose={() => setEnqDialog(null)} onSaved={afterEnquiry} />
      )}
      {convertFor && <ConvertModal enquiry={convertFor} onClose={() => setConvertFor(null)} onSaved={afterEnquiry} />}

      {/* Page Header */}
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:24, flexWrap:'wrap', gap:12 }}>
        <div>
          <h2 style={{ margin:0, fontSize:26, fontWeight:900, color:'#1e293b', display:'flex', alignItems:'center', gap:10 }}>
            <Group width={28} height={28} color="#cf3f26" /> {t('customers.page.title')}
          </h2>
          <p style={{ margin:'5px 0 0', color:'#64748b', fontSize:14 }}>
            {t('customers.page.subtitle', { total: Number(total).toLocaleString('en-AE'), activeCount: Number(stats.active || 0).toLocaleString('en-AE') })}
            {' · '}{t('customers.page.one_module', 'Enquiries and customers in one list')}
          </p>
        </div>
        <div style={{ display:'flex', gap:10, flexWrap:'wrap' }}>
          {mayEnquiries && (
            <button onClick={() => setShowInsights(v => !v)} aria-expanded={showInsights}
              style={{ padding:'10px 18px', borderRadius:10, border:'1px solid #e2e8f0', background: showInsights ? '#fef4f1' : '#fff',
                cursor:'pointer', fontWeight:600, fontSize:13, color: showInsights ? '#a3311b' : '#475569', display:'flex', alignItems:'center', gap:7 }}>
              <StatsUpSquare width={15} height={15} /> {t('customers.button.enquiry_insights', 'Enquiry insights')}
            </button>
          )}
          {/* Client feedback (27 Nov 2026), points 3 and 14: each entity's Service Advisor and contacts */}
          {entities.length > 0 && (
            <button onClick={() => setShowEntities(true)}
              style={{ padding:'10px 18px', borderRadius:10, border:'1px solid #e2e8f0', background:'#fff',
                cursor:'pointer', fontWeight:600, fontSize:13, color:'#475569', display:'flex', alignItems:'center', gap:7 }}>
              <Group width={15} height={15} /> {t('entities.button', 'Entities')}
            </button>
          )}
          <button onClick={exportCSV} disabled={exporting}
            style={{ padding:'10px 18px', borderRadius:10, border:'1px solid #e2e8f0', background:'#fff',
              cursor:exporting?'not-allowed':'pointer', fontWeight:600, fontSize:13, color:'#475569',
              display:'flex', alignItems:'center', gap:7, opacity:exporting?0.6:1 }}>
            <Download width={15} height={15} /> {exporting ? t('customers.button.exporting') : t('customers.button.export_csv')}
          </button>
          {mayEdit && <button onClick={openCreate}
            style={{ padding:'10px 22px', borderRadius:10, border:'none',
              background:'linear-gradient(135deg,#cf3f26,#b9381f)', color:'#fff',
              cursor:'pointer', fontWeight:700, fontSize:14, display:'flex', alignItems:'center', gap:7,
              boxShadow:'0 4px 14px rgba(207, 63, 38,0.38)' }}>
            <Plus width={16} height={16} /> {t('customers.button.new_customer')}
          </button>}
        </div>
      </div>

      {showEntities && <EntitiesPanel canManage={isManager(user)} onClose={() => { setShowEntities(false); fetchEntities(); }} />}

      {/* KPI Cards */}
      <div style={{ display:'flex', gap:14, marginBottom:24, flexWrap:'wrap' }}>
        <KPICard icon={Group}          label={t('customers.kpi.total_customers')} value={stats.total || 0}                                                                sub={t('customers.kpi.active_count', { count: stats.active || 0 })} color="#cf3f26" />
        <KPICard icon={Package}        label={t('customers.kpi.total_orders')}    value={stats.total_work_orders || 0}                                                    sub={t('customers.kpi.all_time')}                                    color="#3b82f6" />
        <KPICard icon={Building}       label="Business"                           value={stats.business || 0}                                                             sub="Company / corporate accounts"                                   color="#8b5cf6" />
        <KPICard icon={Car}            label="Fleet"                              value={stats.fleet || 0}                                                                sub="Managed fleet accounts"                                         color="#10b981" />
      </div>

      {showInsights && mayEnquiries && (
        <div style={{ background:'#fff', borderRadius:14, padding:'16px 18px', boxShadow:'0 1px 3px rgba(0,0,0,0.07)', marginBottom:20 }}>
          <EnquiryInsights />
        </div>
      )}

      {/* Stage: one list for enquiries and customers (18 Nov, point 2). */}
      <div role="group" aria-label={t('customers.stage.label', 'Show')} style={{ display:'flex', gap:8, flexWrap:'wrap', alignItems:'center', marginBottom:12 }}>
        {[
          ['', t('customers.stage.all', 'Everyone'), null],
          ...(mayEnquiries ? [
            ['enquiry', t('customers.stage.enquiry', 'Open enquiries'), stats.open_enquiries],
            ['due', t('customers.stage.due', 'Follow-ups due'), stats.followups_due],
          ] : []),
          ['customer', t('customers.stage.customer', 'No open enquiry'), null],
        ].map(([k, label, n]) => {
          const on = stageFilter === k;
          return (
            <button key={k || 'all'} type="button" aria-pressed={on} onClick={() => pickStage(k)}
              style={{ padding:'7px 14px', borderRadius:20, border:`1.5px solid ${on ? '#cf3f26' : '#e2e8f0'}`, background:on ? '#fef4f1' : '#fff',
                color:on ? '#a3311b' : '#475569', fontWeight:700, fontSize:13, cursor:'pointer', display:'flex', alignItems:'center', gap:6 }}>
              {label}
              {n != null && <span style={{ background: k === 'due' && n ? '#fee2e2' : '#f1f5f9', color: k === 'due' && n ? '#b91c1c' : '#64748b', borderRadius:20, padding:'0 7px', fontSize:11.5 }}>{Number(n).toLocaleString('en-AE')}</span>}
            </button>
          );
        })}
      </div>

      {/* Filter Bar */}
      <div style={{ background:'#fff', borderRadius:14, padding:'15px 18px',
        boxShadow:'0 1px 3px rgba(0,0,0,0.07)', marginBottom:20,
        display:'flex', gap:10, flexWrap:'wrap', alignItems:'center' }}>
        <div style={{ position:'relative', flex:1, minWidth:220 }}>
          <Search width={15} height={15} color="#9ca3af"
            style={{ position:'absolute', [isRTL?'right':'left']:11, top:'50%', transform:'translateY(-50%)', pointerEvents:'none' }} />
          <input placeholder={t("customers.search_placeholder")}
            value={search} onChange={e=>{ setSearch(e.target.value); setPage(1); }}
            style={{ ...INPUT, [isRTL?'paddingRight':'paddingLeft']:33 }} />
        </div>
        <select value={typeFilter} onChange={e=>{ setTypeFilter(e.target.value); setPage(1); }}
          style={{ ...INPUT, width:148 }}>
          <option value="">{t("common.all_types")}</option>
          {Object.entries(TYPE_META).map(([t,m]) => <option key={t} value={t}>{m.label}</option>)}
        </select>
        <select value={classFilter} aria-label={t('customers.class.filter_class', 'Internal / External')}
          onChange={e=>{
            const v = e.target.value;
            setClassFilter(v);
            if (v && subFilter && !SUBS_BY_CLASS[v].includes(subFilter)) setSubFilter('');
            if (v === 'external') setEntityFilter('');
            setPage(1);
          }}
          style={{ ...INPUT, width:150 }}>
          <option value="">{t('customers.class.all_classes', 'Internal & External')}</option>
          <option value="internal">{CL.cls.internal}</option>
          <option value="external">{CL.cls.external}</option>
        </select>
        <select value={subFilter} aria-label={t('customers.class.filter_sub', 'Subcategory')}
          onChange={e=>{ setSubFilter(e.target.value); setPage(1); }}
          style={{ ...INPUT, width:150 }}>
          <option value="">{t('customers.class.all_subs', 'All subcategories')}</option>
          {subFilterOptions.map(sv => <option key={sv} value={sv}>{CL.sub[sv]}</option>)}
        </select>
        {classFilter !== 'external' && entities.length > 0 && (
          <select value={entityFilter} aria-label={t('customers.entity.filter', 'Entity')}
            onChange={e=>{ setEntityFilter(e.target.value); if (e.target.value) setClassFilter('internal'); setPage(1); }}
            style={{ ...INPUT, width:190 }}>
            <option value="">{t('customers.entity.all', 'All entities')}</option>
            {entities.map(en => <option key={en.id} value={en.id}>{en.name}</option>)}
          </select>
        )}

        <select value={statusFilter} onChange={e=>{ setStatusFilter(e.target.value); setPage(1); }}
          style={{ ...INPUT, width:128 }}>
          <option value="">{t("common.all_status")}</option>
          <option value="active">{t('customers.status.active')}</option>
          <option value="inactive">{t('customers.status.inactive')}</option>
        </select>
        {hasFilters && (
          <button onClick={clearFilters}
            style={{ padding:'9px 13px', borderRadius:8, border:'1px solid #fecaca', background:'#fff5f5',
              color:'#dc2626', cursor:'pointer', fontSize:13, fontWeight:600,
              display:'flex', alignItems:'center', gap:5 }}>
            <Xmark width={13} height={13} /> {t('customers.button.clear')}
          </button>
        )}
      </div>

      {/* Table Card */}
      <div style={{ background:'#fff', borderRadius:16, boxShadow:'0 1px 4px rgba(0,0,0,0.08)', overflow:'hidden' }}>
        {/* Segment pills */}
        <div style={{ padding:'12px 18px', borderBottom:'1px solid #f1f5f9',
          display:'flex', gap:8, flexWrap:'wrap', alignItems:'center' }}>
          <span style={{ fontSize:11, color:'#94a3b8', fontWeight:700, [isRTL?'marginLeft':'marginRight']:4, letterSpacing:'0.06em' }}>{t('customers.segment_label')}</span>
          {Object.entries(TYPE_META).map(([t,m]) => {
            const cnt    = customers.filter(c => c.type === t).length;
            const active = typeFilter === t;
            if (!cnt) return null;
            return (
              <button key={t} onClick={() => { setTypeFilter(active?'':t); setPage(1); }}
                style={{ background:active?m.color:m.bg, color:active?'#fff':m.color,
                  border:'none', borderRadius:20, padding:'4px 12px', fontSize:12, fontWeight:700, cursor:'pointer' }}>
                {m.label} ({cnt})
              </button>
            );
          })}
          <span style={{ [isRTL?'marginRight':'marginLeft']:'auto', color:'#94a3b8', fontSize:13 }}>{customers.length} {t('customers.shown')}</span>
        </div>

        {loading ? (
          <TableSkeleton rows={6} cols={5} />
        ) : customers.length === 0 ? (
          <div style={{ textAlign:'center', padding:70 }}>
            <Group width={56} height={56} color="#e2e8f0" style={{ marginBottom:14 }} />
            <div style={{ fontWeight:800, fontSize:20, marginBottom:6 }}>
              {hasFilters ? t('customers.empty.filter_mismatch') : t('customers.empty.no_customers')}
            </div>
            <div style={{ color:'#94a3b8', marginBottom:24, fontSize:14 }}>
              {hasFilters ? t('customers.empty.filter_help') : t('customers.empty.first_customer_help')}
            </div>
            {hasFilters
              ? <button onClick={clearFilters} style={{ padding:'10px 24px', borderRadius:10, border:'1px solid #e2e8f0', background:'#fff', cursor:'pointer', fontWeight:600 }}>{t("common.clear_filters")}</button>
              : mayEdit && <button onClick={openCreate}   style={{ padding:'11px 28px', borderRadius:10, border:'none', background:'#cf3f26', color:'#fff', cursor:'pointer', fontWeight:700, fontSize:15 }}>{t('customers.button.add_first')}</button>
            }
          </div>
        ) : (
          <>
            <div style={{ overflowX:'auto' }}>
              <table style={{ width:'100%', borderCollapse:'collapse', minWidth:860 }}>
                <thead>
                  <tr style={{ background:'#f8fafc', borderBottom:'2px solid #f1f5f9' }}>
                    {[t('customers.table.customer'), t('customers.table.stage', 'Stage'), t('customers.table.type'), t('customers.table.contact'), t('customers.table.location'), t('customers.table.orders'), t('customers.table.credit_limit'), t('customers.table.status'), ''].map(h => (
                      <th key={h} style={{ padding:'10px 16px', textAlign: isRTL ? 'right' : 'left', fontSize:11,
                        fontWeight:700, color:'#94a3b8', textTransform:'uppercase', letterSpacing:'0.06em' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {customers.map(customer => {
                    const tm       = TYPE_META[customer.type] || TYPE_META.other;
                    const creditL  = parseFloat(customer.credit_limit) || 0;
                    const creditU  = parseFloat(customer.credit_used   || 0);
                    const creditPct= creditL > 0 ? Math.min(100,(creditU/creditL)*100) : 0;
                    const isActive = isJobActive(customer);
                    return (
                      <tr key={customer.id} onClick={() => openDrawer(customer)}
                        style={{ borderBottom:'1px solid #f8fafc', cursor:'pointer', transition:'background 0.15s' }}
                        onMouseEnter={e => e.currentTarget.style.background='#fafafa'}
                        onMouseLeave={e => e.currentTarget.style.background='transparent'}>
                        <td style={{ padding:'13px 16px' }}>
                          <div style={{ display:'flex', alignItems:'center', gap:11 }}>
                            <Avatar name={customer.full_name} />
                            <div>
                              <div style={{ fontWeight:700, fontSize:14, color:'#1e293b' }}>{customer.full_name}</div>
                              {customer.company_name && (
                                <div style={{ fontSize:12, color:'#64748b', marginTop:1, display:'flex', alignItems:'center', gap:4 }}>
                                  <Building width={11} height={11} /> {customer.company_name}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td style={{ padding:'13px 16px' }} onClick={e => { if (customer.enquiry_id && mayEnquiries) { e.stopPropagation(); openEnquiry(customer.enquiry_id); } }}>
                          <StageCell c={customer} t={t} mayEnquiries={mayEnquiries} />
                        </td>
                        <td style={{ padding:'13px 16px' }}>
                          {entityOf(customer)
                            ? <span title={entityOf(customer)} style={{ display:'inline-block', maxWidth:220, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', verticalAlign:'bottom',
                                background:CLASS_META.internal.bg, color:CLASS_META.internal.color, padding:'4px 10px', borderRadius:20, fontSize:12, fontWeight:700 }}>{entityOf(customer)}</span>
                            : <span style={{ background:tm.bg, color:tm.color, padding:'4px 10px', borderRadius:20, fontSize:12, fontWeight:700 }}>{tm.label}</span>}
                          {customer.customer_class && (
                            <div style={{ marginTop:6 }}>
                              <ClassBadge cls={customer.customer_class} sub={customer.customer_subcategory} small />
                            </div>
                          )}
                        </td>
                        <td style={{ padding:'13px 16px' }}>
                          <div style={{ fontSize:13, fontWeight:600, color:'#1e293b', display:'flex', alignItems:'center', gap:5 }}>
                            <Phone width={12} height={12} color="#94a3b8" /> {customer.phone}
                          </div>
                          {customer.email && (
                            <div style={{ fontSize:12, color:'#94a3b8', marginTop:2, display:'flex', alignItems:'center', gap:4 }}>
                              <Mail width={11} height={11} /> {customer.email}
                            </div>
                          )}
                        </td>
                        <td style={{ padding:'13px 16px' }}>
                          <div style={{ display:'flex', alignItems:'center', gap:5, fontSize:13, color:'#475569' }}>
                            <MapPin width={13} height={13} color="#94a3b8" /> {(() => { const parts = [customer.city, customer.area, customer.emirate].filter(Boolean).map(p => p === 'Dubai' ? 'Abu Dhabi' : p); return parts.length ? [...new Set(parts)].join(', ') : t('customers.default_location', 'Abu Dhabi'); })()}
                          </div>
                        </td>
                        <td style={{ padding:'13px 16px' }}>
                          <div style={{ fontSize:17, fontWeight:800, color:'#1e293b' }}>{woCount(customer).toLocaleString('en-AE')}</div>
                          {woDone(customer)>0 && (
                            <div style={{ fontSize:11, color:'#16a34a', fontWeight:600, display:'flex', alignItems:'center', gap:3 }}>
                              <CheckCircle width={11} height={11} /> {t('customers.table.done', { count: woDone(customer) })}
                            </div>
                          )}
                        </td>
                        <td style={{ padding:'13px 16px', minWidth:130 }}>
                          {creditL > 0 ? (
                            <>
                              <div style={{ fontSize:12, color:'#64748b', marginBottom:5, fontWeight:600 }}>
                                {cur} {creditU.toFixed(0)} / {creditL.toFixed(0)}
                              </div>
                              <div style={{ height:5, background:'#f1f5f9', borderRadius:3, overflow:'hidden' }}>
                                <div style={{ height:'100%', width:creditPct+'%', borderRadius:3,
                                  background:creditPct>80?'#dc2626':creditPct>50?'#f59e0b':'#16a34a', transition:'width 0.4s' }} />
                              </div>
                            </>
                          ) : <span style={{ color:'#cbd5e1', fontSize:13 }}>{t('customers.status.no_limit')}</span>}
                        </td>
                        <td style={{ padding:'13px 16px' }}>
                          <div style={{ display:'flex', gap:4, flexWrap:'wrap' }}>
                            <StatusPill active={isActive} />
                            {!customer.is_active && <DeactivatedPill />}
                          </div>
                        </td>
                        <td style={{ padding:'13px 16px' }} onClick={e=>e.stopPropagation()}>
                          {mayEdit && <div style={{ display:'flex', gap:6 }}>
                            <button onClick={e=>openEdit(customer,e)}
                              style={{ padding:'6px 11px', borderRadius:8, border:'1px solid #e2e8f0', background:'#fff',
                                cursor:'pointer', fontSize:13, fontWeight:600, color:'#374151',
                                display:'flex', alignItems:'center', gap:5 }}>
                              <EditPencil width={13} height={13} /> {t('customers.button.edit')}
                            </button>
                            <button onClick={e=>{ e.stopPropagation(); setDeleteConfirm(customer); }}
                              style={{ padding:'6px 10px', borderRadius:8, border:'1px solid #fecaca',
                                background:'#fff5f5', color:'#dc2626', cursor:'pointer',
                                display:'flex', alignItems:'center' }}>
                              <Trash width={13} height={13} />
                            </button>
                          </div>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {total > LIMIT && (() => {
              const maxPages = Math.ceil(total / LIMIT);
              const getPageNumbers = () => {
                const pages = [];
                if (maxPages <= 7) {
                  for (let i = 1; i <= maxPages; i++) pages.push(i);
                } else {
                  pages.push(1);
                  if (page > 3) pages.push('...');
                  for (let i = Math.max(2, page - 1); i <= Math.min(page + 1, maxPages - 1); i++) {
                    if (!pages.includes(i)) pages.push(i);
                  }
                  if (page < maxPages - 2) pages.push('...');
                  if (!pages.includes(maxPages)) pages.push(maxPages);
                }
                return pages;
              };
              const pageNumbers = getPageNumbers();
              return (
                <div style={{ padding:'13px 18px', borderTop:'1px solid #f1f5f9',
                  display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                  <span style={{ fontSize:13, color:'#64748b' }}>
                    {t('customers.pagination.showing', { start: (page-1)*LIMIT+1, end: Math.min(page*LIMIT,total), total })}
                  </span>
                  <div style={{ display:'flex', gap:6, alignItems:'center' }}>
                    <button disabled={page===1} onClick={()=>setPage(p=>p-1)}
                      style={{ padding:'7px 11px', borderRadius:8, border:'1px solid #e2e8f0',
                        background:page===1?'#f8fafc':'#fff', cursor:page===1?'not-allowed':'pointer',
                        fontSize:12, fontWeight:600, opacity:page===1?0.5:1, display:'flex', alignItems:'center', gap:4 }}>
                      {isRTL ? <NavArrowRight width={13} height={13} /> : <NavArrowLeft width={13} height={13} />} {t('common.prev')}
                    </button>
                    {pageNumbers.map((p, i) => p === '...' ? (
                      <span key={`gap-${i}`} style={{ padding:'4px 8px', color:'#94a3b8', fontSize:12 }}>…</span>
                    ) : (
                      <button key={p} onClick={()=>setPage(p)}
                        style={{ padding:'6px 11px', borderRadius:6, border:'1px solid #e2e8f0',
                          background:page===p?'#244066':'#fff', color:page===p?'#fff':'#475569',
                          cursor:'pointer', fontSize:12, fontWeight:page===p?700:600,
                          transition:'all 0.2s' }}>
                        {p}
                      </button>
                    ))}
                    <button disabled={page*LIMIT>=total} onClick={()=>setPage(p=>p+1)}
                      style={{ padding:'7px 11px', borderRadius:8, border:'1px solid #e2e8f0',
                        background:page*LIMIT>=total?'#f8fafc':'#fff', cursor:page*LIMIT>=total?'not-allowed':'pointer',
                        fontSize:12, fontWeight:600, opacity:page*LIMIT>=total?0.5:1, display:'flex', alignItems:'center', gap:4 }}>
                      {t('common.next')} {isRTL ? <NavArrowLeft width={13} height={13} /> : <NavArrowRight width={13} height={13} />}
                    </button>
                  </div>
                </div>
              );
            })()}
          </>
        )}
      </div>

      {/* ── Customer Detail Drawer ── */}
      {drawer && (
        <CustomerDrawer
          customer={drawer} workOrders={drawerWorkOrders} loading={drawerLoading} cur={cur} isRTL={isRTL}
          mayEdit={mayEdit} mayInvite={mayInvite} mayEnquiries={mayEnquiries} portalBusy={portalBusy}
          onClose={closeDrawer}
          onEdit={openEdit}
          onToggle={handleToggle}
          onPortal={sendPortalAccess}
          onNewWorkOrder={cu => navigate(`/work-orders?customer_id=${cu.id}`)}
          onOpenWorkOrder={o => navigate(`/work-orders/${o.id}`)}
          onOpenProfile={cu => navigate(`/crm/customers/${cu.id}`)}
          onNewEnquiry={cu => setEnqDialog({ customer: cu })}
          onOpenEnquiry={openEnquiry}
          onBookEnquiry={e => navigate(`/appointments?new=1&enquiry=${e.id}`)}
          onConvertEnquiry={async e => { const r = await api.get(`/enquiries/${e.id}`).catch(() => null); if (r?.success) setConvertFor(r.data); }}
        />
      )}

      {/* ── Multi-Step Form Modal ── */}
      {showForm && (
        <div style={{ position:'fixed', inset:0, background:'rgba(15,23,42,0.55)', zIndex:9999,
          display:'flex', alignItems:'center', justifyContent:'center', padding:20 }}>
          <div className="new-customer-modal" style={{ background:'#fff', borderRadius:22, width:'100%', maxWidth:660,
            maxHeight:'92vh', display:'flex', flexDirection:'column', overflow:'hidden', boxShadow:'0 30px 90px rgba(15,23,42,0.35)' }}>
            <style>{`
              .new-customer-modal input:not([type=checkbox]),
              .new-customer-modal select,
              .new-customer-modal textarea {
                border: 1.5px solid #e2e8f0 !important;
                border-radius: 10px !important;
                background: #fbfcfe !important;
                color: #1e293b;
                transition: border-color .15s ease, box-shadow .15s ease, background .15s ease;
              }
              .new-customer-modal input:focus,
              .new-customer-modal select:focus,
              .new-customer-modal textarea:focus {
                border-color: #cf3f26 !important;
                box-shadow: 0 0 0 3px rgba(207, 63, 38,0.12) !important;
                background: #fff !important;
                outline: none !important;
              }
              .new-customer-modal select { cursor: pointer; }
              .new-customer-modal label {
                color: #64748b !important;
                font-weight: 700 !important;
              }
              .new-customer-modal ::-webkit-scrollbar { width: 7px; }
              .new-customer-modal ::-webkit-scrollbar-thumb { background: #e2e8f0; border-radius: 10px; }
              .new-customer-modal ::-webkit-scrollbar-thumb:hover { background: #cbd5e1; }
            `}</style>

            {/* Modal Header */}
            <div style={{ padding:'26px 32px 0', display:'flex', justifyContent:'space-between', alignItems:'center', position:'relative' }}>
              <div style={{ display:'flex', alignItems:'center', gap:14 }}>
                <div style={{ width:44, height:44, borderRadius:14, flexShrink:0,
                  background:'linear-gradient(135deg,#fef4f1,#fde6e0)', border:'1px solid #fac8bf',
                  display:'flex', alignItems:'center', justifyContent:'center' }}>
                  <Group width={22} height={22} color="#cf3f26" strokeWidth={1.8} />
                </div>
                <div>
                  <h3 style={{ margin:0, fontSize:20, fontWeight:800, color:'#1e293b' }}>
                    {selected ? t('customers.modal.edit_title') : t('customers.modal.new_title')}
                  </h3>
                  <p style={{ margin:'3px 0 0', color:'#94a3b8', fontSize:13 }}>
                    Step {step} of {STEPS.length} — {STEPS[step-1]?.desc}
                  </p>
                </div>
              </div>
              <button type="button" onClick={() => setShowForm(false)}
                style={{ background:'#f1f5f9', border:'none', cursor:'pointer', color:'#64748b',
                  width:34, height:34, borderRadius:'50%', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                <Xmark width={16} height={16} />
              </button>
            </div>

            {/* Step Bar */}
            <StepBar current={step} steps={STEPS} />

            {/* Divider */}
            <div style={{ margin:'22px 0 0', height:1, background:'#f1f5f9' }} />

            <form onSubmit={handleSubmit} style={{ display:'flex', flexDirection:'column', flex:1, overflow:'hidden' }}>
              <div style={{ overflowY:'auto', flex:1, padding:'26px 32px 26px' }}>
                {formError && (
                  <div style={{ background:'#fee2e2', color:'#dc2626', padding:'10px 14px',
                    borderRadius:8, marginBottom:16, fontSize:14,
                    display:'flex', alignItems:'center', gap:8 }}>
                    <WarningTriangle width={16} height={16} /> {formError}
                    {dupExisting && (
                      <button type="button" onClick={() => { setShowForm(false); setSelected(null); openDrawer(dupExisting); setDupExisting(null); }}
                        style={{ marginInlineStart:'auto', padding:'5px 10px', borderRadius:8, border:'1px solid #fca5a5', background:'#fff',
                          color:'#b91c1c', fontWeight:700, fontSize:12.5, cursor:'pointer', whiteSpace:'nowrap' }}>
                        {t('customers.button.open_existing', 'Open {{name}}', { name: dupExisting.full_name })}
                      </button>
                    )}
                  </div>
                )}

                {/* ── Step 1: Basic Info ── */}
                {stepKey === 'basic' && (
                  <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:16 }}>

                    {/* New customers are retail; business accounts come from ORBIT. */}
                    {!selected && (
                      <div style={{ gridColumn:'1/-1', display:'flex', gap:10, alignItems:'flex-start', padding:'10px 14px',
                        background:'#f8fafc', border:'1px solid #e2e8f0', borderRadius:10, fontSize:12.5, color:'#475569', lineHeight:1.5 }}>
                        <span style={{ background:SUB_META.walkin.bg, color:SUB_META.walkin.color, padding:'2px 9px', borderRadius:20,
                          fontSize:11.5, fontWeight:700, whiteSpace:'nowrap', flexShrink:0 }}>
                          {t('customers.create.retail_badge', 'Retail · Walk-in')}
                        </span>
                        <span>{t('customers.create.b2b_from_orbit', 'Business customers (corporate, fleet, insurance and group accounts) are added automatically from ORBIT.')}</span>
                      </div>
                    )}

                    {/* Section label */}
                    <div style={{ gridColumn:'1/-1', display:'flex', alignItems:'center', gap:8, marginBottom:2 }}>
                      <div style={{ width:3, height:18, borderRadius:4, background:'#cf3f26' }} />
                      <span style={{ fontSize:11, fontWeight:800, color:'#94a3b8', textTransform:'uppercase', letterSpacing:'0.07em' }}>
                        Contact Details
                      </span>
                    </div>

                    <div style={{ gridColumn:'1/-1' }}>
                      <label style={LABEL}>{t('customers.form.full_name')} <span style={{ color:'#cf3f26' }}>*</span></label>
                      <input required value={form.full_name} onChange={e=>set('full_name',e.target.value)}
                        style={{ ...INPUT, fontSize:15, padding:'12px 14px' }}
                        placeholder={t('customers.form.full_name_placeholder')} autoFocus />
                    </div>

                    <div>
                      <label style={LABEL}>{t('customers.form.phone')} <span style={{ color:'#cf3f26' }}>*</span></label>
                      <PhoneInputShared
                        id="customer-phone"
                        value={form.phone}
                        onChange={v => set('phone', v)}
                        phoneCode={phoneCode}
                        onPhoneCodeChange={setPhoneCode}
                        placeholder={t('customers.form.phone_placeholder')}
                        required
                      />
                    </div>
                    <div>
                      <label style={LABEL}>{t('customers.form.alternate_phone')}</label>
                      <PhoneInputShared
                        id="customer-phone-alt"
                        value={form.phone_alt}
                        onChange={v => set('phone_alt', v)}
                        phoneCode={phoneAltCode}
                        onPhoneCodeChange={setPhoneAltCode}
                        placeholder={t('customers.form.optional')}
                      />
                    </div>

                    <div style={{ gridColumn:'1/-1' }}>
                      <label style={LABEL}>{t('customers.form.email')}</label>
                      <input type="email" value={form.email} onChange={e=>set('email',e.target.value)}
                        style={INPUT} placeholder={t('customers.form.email_placeholder')} />
                    </div>

                    {/* National ID — optional, relevant for workshop */}
                    <div style={{ gridColumn:'1/-1' }}>
                      <label style={LABEL}>Emirates ID / National ID <span style={{ color:'#94a3b8', fontWeight:400, textTransform:'none', letterSpacing:0 }}>(optional)</span></label>
                      <input value={form.emirates_id} onChange={e=>set('emirates_id',e.target.value)}
                        style={INPUT} placeholder="784-XXXX-XXXXXXX-X" maxLength={18} />
                    </div>
                  </div>
                )}

                {/* ── Step 2: Business Info ── */}
                {stepKey === 'business' && (
                  <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:16 }}>

                    {/* Step 1 classification: Internal / External, then the subcategory.
                        Subcategory options follow the class — Asset and Staff
                        only for Internal, Walk-in only for External. */}
                    <div style={{ gridColumn:'1/-1' }}>
                      <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10 }}>
                        <div style={{ width:3, height:18, borderRadius:4, background:'#3730a3' }} />
                        <span style={{ fontSize:11, fontWeight:800, color:'#94a3b8', textTransform:'uppercase', letterSpacing:'0.07em' }}>
                          {t('customers.class.section', 'Classification')} <span style={{ color:'#cf3f26' }}>*</span>
                        </span>
                      </div>
                      <div role="radiogroup" aria-label={t('customers.class.section', 'Classification')}
                        style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(200px, 1fr))', gap:8, marginBottom:12 }}>
                        {[
                          { v:'internal', desc:t('customers.class.internal_desc', 'Group fleet, insurance and company assets') },
                          { v:'external', desc:t('customers.class.external_desc', 'Outside fleets, insurers and walk-in customers') },
                        ].map(({ v, desc }) => {
                          const on = form.customer_class === v;
                          const m = CLASS_META[v];
                          // Only a manager picks or changes the class.
                          const locked = !manager && !on;
                          return (
                            <button type="button" key={v} role="radio" aria-checked={on} disabled={locked} onClick={() => !locked && setFormClass(v)}
                              style={{ padding:'12px 14px', borderRadius:12, cursor: locked ? 'not-allowed' : 'pointer', textAlign: isRTL ? 'right' : 'left', opacity: locked ? 0.5 : 1,
                                border: on ? `2px solid ${m.color}` : '2px solid #e2e8f0', background: on ? m.bg : '#fff', outline:'none' }}>
                              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:8 }}>
                                <span style={{ fontWeight:800, fontSize:14, color: on ? m.color : '#374151' }}>{CL.cls[v]}</span>
                                {on && <CheckCircle width={16} height={16} color={m.color} />}
                              </div>
                              <div style={{ fontSize:11, color: on ? m.color : '#94a3b8', marginTop:2 }}>{desc}</div>
                            </button>
                          );
                        })}
                      </div>
                      <label style={LABEL}>
                        {t('customers.class.subcategory', 'Subcategory')}
                        {form.customer_class === 'internal'
                          ? <span style={{ color:'#cf3f26' }}> *</span>
                          : <span style={{ color:'#94a3b8', fontWeight:400, textTransform:'none', letterSpacing:0 }}> ({t('customers.form.optional', 'optional')})</span>}
                      </label>
                      <div role="radiogroup" aria-label={t('customers.class.subcategory', 'Subcategory')} style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
                        {SUBS_BY_CLASS[form.customer_class || 'external'].map(sv => {
                          const on = form.customer_subcategory === sv;
                          const m = SUB_META[sv];
                          // A subcategory already on file is changed by a manager only.
                          const locked = !manager && !!selected?.customer_subcategory;
                          return (
                            <button type="button" key={sv} role="radio" aria-checked={on} disabled={locked && !on}
                              onClick={() => !locked && set('customer_subcategory', on && form.customer_class !== 'internal' ? '' : sv)}
                              style={{ padding:'9px 16px', borderRadius:999, cursor: locked ? 'not-allowed' : 'pointer', fontWeight:700, fontSize:13, opacity: locked && !on ? 0.5 : 1,
                                border: on ? `2px solid ${m.color}` : '2px solid #e2e8f0',
                                background: on ? m.bg : '#fff', color: on ? m.color : '#475569',
                                display:'inline-flex', alignItems:'center', gap:6 }}>
                              {on && <CheckCircle width={13} height={13} />} {CL.sub[sv]}
                            </button>
                          );
                        })}
                      </div>
                      <div style={{ fontSize:11.5, color:'#94a3b8', marginTop:6 }}>
                        {form.customer_class === 'internal'
                          ? t('customers.class.internal_only_hint', 'Asset and Staff are for internal customers only.')
                          : t('customers.class.external_hint', 'Walk-in is for external customers only. Tap a selected subcategory again to clear it.')}
                      </div>
                      {!manager && (
                        <div style={{ fontSize:11.5, color:'#b45309', marginTop:6 }}>
                          {t('customers.class.manager_only', 'Internal accounts, and changes to a classification already set, are made by the Workshop Manager.')}
                        </div>
                      )}
                    </div>

                    {/* Customer type as visual cards */}
                    <div style={{ gridColumn:'1/-1' }}>
                      <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10 }}>
                        <div style={{ width:3, height:18, borderRadius:4, background:'#cf3f26' }} />
                        <span style={{ fontSize:11, fontWeight:800, color:'#94a3b8', textTransform:'uppercase', letterSpacing:'0.07em' }}>
                          Customer Type <span style={{ color:'#cf3f26' }}>*</span>
                        </span>
                      </div>
                      {/* An internal account's Customer Type is the group entity it belongs to
                          (client point 12, again in the feedback of 16 Nov 2026); an external
                          customer picks Retail / Corporate / Insurance / Fleet as before. */}
                      {form.customer_class === 'internal' ? (
                        <>
                          <div style={{ fontSize:12, color:CLASS_META.internal.color, background:CLASS_META.internal.bg, borderRadius:10, padding:'8px 12px', marginBottom:10 }}>
                            {t('customers.entity.type_hint', 'Internal account: its Customer Type is the group entity it belongs to.')}
                          </div>
                          <div role="radiogroup" aria-label={t('customers.entity.label_type', 'Customer type — entity')} style={{ display:'flex', gap:8, flexWrap:'wrap', alignItems:'center' }}>
                            {entities.map(en => {
                              const on = String(form.entity_id || '') === String(en.id);
                              // Moving an account to another entity is a manager's change.
                              const locked = !manager && !!selected?.entity_id;
                              return (
                                <button type="button" key={en.id} role="radio" aria-checked={on} disabled={locked && !on}
                                  onClick={() => !locked && set('entity_id', en.id)}
                                  style={{ padding:'8px 14px', borderRadius:999, cursor: locked ? 'not-allowed' : 'pointer', fontWeight:700, fontSize:13, opacity: locked && !on ? 0.5 : 1,
                                    border: on ? `2px solid ${CLASS_META.internal.color}` : '2px solid #e2e8f0',
                                    background: on ? CLASS_META.internal.bg : '#fff', color: on ? CLASS_META.internal.color : '#475569',
                                    display:'inline-flex', alignItems:'center', gap:6 }}>
                                  {on && <CheckCircle width={13} height={13} />} {en.name}
                                </button>
                              );
                            })}
                            {manager && (newEntity === null ? (
                              <button type="button" onClick={() => setNewEntity('')}
                                style={{ padding:'8px 14px', borderRadius:999, cursor:'pointer', fontWeight:700, fontSize:13,
                                  border:'2px dashed #cbd5e1', background:'#fff', color:'#475569' }}>
                                + {t('customers.entity.add', 'Add entity')}
                              </button>
                            ) : (
                              <span style={{ display:'inline-flex', gap:6, alignItems:'center' }}>
                                <input autoFocus value={newEntity} maxLength={150}
                                  placeholder={t('customers.entity.add_placeholder', 'Entity name')}
                                  onChange={e => setNewEntity(e.target.value)}
                                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addEntity(); } if (e.key === 'Escape') setNewEntity(null); }}
                                  style={{ ...INPUT, width:220, padding:'8px 11px' }} />
                                <button type="button" onClick={addEntity} disabled={String(newEntity).trim().length < 2}
                                  style={{ padding:'8px 12px', borderRadius:8, border:'none', background:CLASS_META.internal.color, color:'#fff', fontWeight:700, fontSize:12.5, cursor:'pointer' }}>
                                  {t('customers.entity.add_btn', 'Add')}
                                </button>
                                <button type="button" onClick={() => setNewEntity(null)} aria-label={t('common.cancel', 'Cancel')}
                                  style={{ padding:'8px 10px', borderRadius:8, border:'1px solid #e2e8f0', background:'#fff', color:'#64748b', fontWeight:700, fontSize:12.5, cursor:'pointer' }}>
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                        </>
                      ) : (
                      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:8 }}>
                        {Object.entries(TYPE_META).map(([typeKey, meta]) => {
                          const isSelected = form.type === typeKey;
                          return (
                            <button type="button" key={typeKey} onClick={() => set('type', typeKey)}
                              style={{
                                padding:'12px 14px', borderRadius:12, cursor:'pointer', textAlign:'left',
                                border: isSelected ? `2px solid ${meta.color}` : '2px solid #e2e8f0',
                                background: isSelected ? meta.bg : '#fff',
                                transition:'all 0.18s', outline:'none',
                              }}>
                              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:2 }}>
                                <span style={{ fontWeight:700, fontSize:13, color: isSelected ? meta.color : '#374151' }}>
                                  {meta.label}
                                </span>
                                {isSelected && (
                                  <span style={{ width:18, height:18, borderRadius:'50%', background:meta.color,
                                    display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                                    <CheckCircle width={11} height={11} color="#fff" />
                                  </span>
                                )}
                              </div>
                              <div style={{ fontSize:11, color: isSelected ? meta.color : '#94a3b8', opacity:isSelected?0.85:1 }}>
                                {meta.desc}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                      )}
                    </div>

                    {/* Company / Organisation name — shown for non-individual types */}
                    {form.type !== 'individual' && form.type !== 'other' && (
                      <div style={{ gridColumn:'1/-1' }}>
                        <label style={LABEL}>
                          {form.type === 'insurance' ? 'Vehicle Owner / Company' : 'Company Name'}
                          {form.type === 'corporate' && <span style={{ color:'#cf3f26' }}> *</span>}
                        </label>
                        <input value={form.company_name} onChange={e=>set('company_name',e.target.value)}
                          style={INPUT} placeholder={t('customers.form.company_placeholder')} />
                      </div>
                    )}

                    {/* Corporate / Credit — trade licence fields */}
                    {form.type === 'corporate' && (
                      <>
                        <div style={{ gridColumn:'1/-1', display:'flex', alignItems:'center', gap:8, marginTop:4 }}>
                          <div style={{ width:3, height:18, borderRadius:4, background:'#7c3aed' }} />
                          <span style={{ fontSize:11, fontWeight:800, color:'#94a3b8', textTransform:'uppercase', letterSpacing:'0.07em' }}>
                            Business Registration
                          </span>
                        </div>
                        <div>
                          <label style={LABEL}>Trade Licence No.</label>
                          <input value={form.trade_licence} onChange={e=>set('trade_licence',e.target.value)}
                            style={INPUT} placeholder="e.g. CN-XXXXXXX" />
                        </div>
                        <div>
                          <label style={LABEL}>Tax Registration No.</label>
                          <input value={form.tax_registration} onChange={e=>set('tax_registration',e.target.value)}
                            style={INPUT} placeholder="TRN XXXXXXXXXXXXXXX" />
                        </div>
                        <div style={{ gridColumn:'1/-1' }}>
                          <label style={LABEL}>Commercial Registration No.</label>
                          <input value={form.commercial_registration} onChange={e=>set('commercial_registration',e.target.value)}
                            style={INPUT} placeholder="Optional" />
                        </div>
                      </>
                    )}

                    {/* Insurance — insurer details */}
                    {form.type === 'insurance' && (
                      <>
                        <div style={{ gridColumn:'1/-1', display:'flex', alignItems:'center', gap:8, marginTop:4 }}>
                          <div style={{ width:3, height:18, borderRadius:4, background:'#1d4ed8' }} />
                          <span style={{ fontSize:11, fontWeight:800, color:'#94a3b8', textTransform:'uppercase', letterSpacing:'0.07em' }}>
                            Insurer Details
                          </span>
                        </div>
                        <div>
                          <label style={LABEL}>Insurer / Insurance Company <span style={{ color:'#cf3f26' }}>*</span></label>
                          <input value={form.insurer_name} onChange={e=>set('insurer_name',e.target.value)}
                            style={INPUT} placeholder="e.g. Abu Dhabi National Insurance" />
                        </div>
                        <div>
                          <label style={LABEL}>Insurer Contact / Ref.</label>
                          <input value={form.insurer_contact} onChange={e=>set('insurer_contact',e.target.value)}
                            style={INPUT} placeholder="Phone or claim reference" />
                        </div>
                      </>
                    )}

                    {/* Fleet / Internal — coordinator */}
                    {form.type === 'fleet' && (
                      <>
                        <div style={{ gridColumn:'1/-1', display:'flex', alignItems:'center', gap:8, marginTop:4 }}>
                          <div style={{ width:3, height:18, borderRadius:4, background:'#16a34a' }} />
                          <span style={{ fontSize:11, fontWeight:800, color:'#94a3b8', textTransform:'uppercase', letterSpacing:'0.07em' }}>
                            Fleet Details
                          </span>
                        </div>
                        <div style={{ gridColumn:'1/-1' }}>
                          <label style={LABEL}>Fleet Coordinator Name</label>
                          <input value={form.fleet_coordinator} onChange={e=>set('fleet_coordinator',e.target.value)}
                            style={INPUT} placeholder="Name of the assigned fleet coordinator" />
                        </div>
                      </>
                    )}

                    {/* Service category */}
                    <div style={{ gridColumn:'1/-1' }}>
                      <label style={LABEL}>Primary Service Category</label>
                      <select value={form.customer_category} onChange={e=>set('customer_category',e.target.value)} style={INPUT}>
                        {CATEGORIES.map(c => (
                          <option key={c} value={c}>
                            {{ mechanical:'Mechanical', body_paint:'Body & Paint', electrical:'Electrical',
                               tyres:'Tyres & Wheels', ac_service:'A/C Service', inspection:'Inspection / Testing', other:'Other' }[c] || c}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                {/* ── Step 3: Address & Settings ── */}
                {stepKey === 'address' && (() => {
                  const zoneData = form.service_bay_id ? service_bays.find(z => String(z.id) === String(form.service_bay_id)) : null;
                  return (
                    <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:16 }}>

                      {/* Section label */}
                      <div style={{ gridColumn:'1/-1', display:'flex', alignItems:'center', gap:8, marginBottom:2 }}>
                        <div style={{ width:3, height:18, borderRadius:4, background:'#cf3f26' }} />
                        <span style={{ fontSize:11, fontWeight:800, color:'#94a3b8', textTransform:'uppercase', letterSpacing:'0.07em' }}>
                          Address & Limits
                        </span>
                      </div>

                      {/* Active Toggle at Top */}
                      <div style={{ gridColumn:'1/-1', display:'flex', alignItems:'center', justifyContent:'space-between', padding:'14px 16px', background:'#f0fdf4', borderRadius:10, border:'1px solid #dcfce7', marginBottom:4 }}>
                        <label style={{ fontSize:14, fontWeight:700, color:'#16a34a', margin:0, cursor:'pointer', userSelect:'none' }}>
                          {t("customers.active_status")}
                        </label>
                        <button type="button" onClick={() => set('is_active', !form.is_active)}
                          style={{
                            position:'relative', width:52, height:28, borderRadius:99, border:'none',
                            background: form.is_active ? '#16a34a' : '#cbd5e1', cursor:'pointer',
                            transition:'background 0.3s',
                            padding:0, display:'flex', alignItems:'center',
                            boxShadow: form.is_active ? '0 0 0 3px rgba(22,163,74,0.1)' : 'none'
                          }}>
                          <span style={{
                            position:'absolute', [isRTL?'right':'left']: form.is_active ? '26px' : '2px',
                            width:24, height:24, background:'#fff', borderRadius:'50%',
                            transition: isRTL ? 'right 0.3s' : 'left 0.3s', boxShadow:'0 2px 4px rgba(0,0,0,0.1)'
                          }} />
                        </button>
                      </div>

                      {/* Search Location + auto-fill address fields */}
                      <div style={{ gridColumn:'1/-1' }}>
                        <AddressSearch onSelect={({ lat, lng, display, address }) => {
                          set('latitude', lat); set('longitude', lng);
                          if (display) set('address_line1', display.split(',').slice(0, 2).join(','));
                          if (address) {
                            const city = address.city || address.town || address.state || '';
                            const area = address.suburb || address.neighbourhood || address.county || '';
                            if (city) set('city', city);
                            if (area) set('area', area);
                          }
                        }} />
                      </div>

                      {/* Map — pick or adjust pin */}
                      <div style={{ gridColumn:'1/-1' }}>
                        <LocationPickerMap
                          lat={form.latitude}
                          lng={form.longitude}
                          onPick={(lat, lng) => { set('latitude', lat); set('longitude', lng); }}
                        />
                        <div style={{ display:'flex', gap:8, marginTop:8 }}>
                          {zoneData?.center_lat && (
                            <button type="button"
                              onClick={() => { set('latitude', String(zoneData.center_lat)); set('longitude', String(zoneData.center_lng)); }}
                              style={{ padding:'7px 12px', fontSize:12, borderRadius:7, border:'1px solid #cf3f26',
                                background:'#fef4f1', color:'#cf3f26', cursor:'pointer', fontWeight:600 }}>
                              {t('customers.button.use_zone_center')}
                            </button>
                          )}
                          <button type="button"
                            onClick={() => navigator.geolocation?.getCurrentPosition(
                              p => { set('latitude', p.coords.latitude.toFixed(7)); set('longitude', p.coords.longitude.toFixed(7)); },
                              () => {}
                            )}
                            style={{ padding:'7px 12px', fontSize:12, borderRadius:7, border:'1px solid #6366f1',
                              background:'#eef2ff', color:'#6366f1', cursor:'pointer', fontWeight:600, display:'flex', alignItems:'center', gap:5 }}>
                            <MapPin width={13} height={13} /> {t('customers.button.my_gps')}
                          </button>
                        </div>
                      </div>

                      {/* Auto-filled address summary (read-only) */}
                      {(form.address_line1 || form.city || form.area) && (
                        <div style={{ gridColumn:'1/-1', padding:'10px 14px', background:'#f8fafc', borderRadius:10, border:'1px solid #e2e8f0' }}>
                          <div style={{ fontSize:11, fontWeight:700, color:'#94a3b8', textTransform:'uppercase', letterSpacing:'0.04em', marginBottom:4 }}>
                            {t('customers.form.selected_address', 'Selected Address')}
                          </div>
                          <div style={{ fontSize:13, color:'#1e293b', fontWeight:500 }}>
                            {[form.address_line1, form.area, form.city].filter(Boolean).join(', ') || '—'}
                          </div>
                          {form.latitude && form.longitude && (
                            <div style={{ fontSize:11, color:'#94a3b8', marginTop:2 }}>
                              {form.latitude}, {form.longitude}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Emirate + City row */}
                      <div>
                        <label style={LABEL}>Emirate</label>
                        <select value={form.emirate} onChange={e=>set('emirate',e.target.value)} style={INPUT}>
                          <option value="">Select emirate</option>
                          {['Abu Dhabi','Dubai','Sharjah','Ajman','Umm Al Quwain','Ras Al Khaimah','Fujairah'].map(e=>(
                            <option key={e} value={e}>{e}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label style={LABEL}>City / Area</label>
                        <input value={form.city} onChange={e=>set('city',e.target.value)}
                          style={INPUT} placeholder="e.g. Al Ain" />
                      </div>

                      {/* Credit Limit */}
                      <div style={{ gridColumn:'1/-1' }}>
                        <label style={LABEL}>
                          {t('customers.form.credit_limit')}
                          {form.type === 'corporate' && (
                            <span style={{ fontWeight:400, textTransform:'none', letterSpacing:0, color:'#94a3b8', fontSize:11, marginLeft:6 }}>
                              — requires approval before activation
                            </span>
                          )}
                        </label>
                        <div style={{ position:'relative' }}>
                          <span style={{ position:'absolute', left:12, top:'50%', transform:'translateY(-50%)',
                            fontSize:13, fontWeight:700, color:'#64748b', pointerEvents:'none' }}>{cur}</span>
                          <input type="number" min="0" value={form.credit_limit}
                            onChange={e=>set('credit_limit',e.target.value)}
                            style={{ ...INPUT, paddingLeft:48 }} placeholder="0 = no limit" />
                        </div>
                      </div>

                      {/* Internal Notes */}
                      <div style={{ gridColumn:'1/-1' }}>
                        <label style={LABEL}>{t("customers.internal_notes")}</label>
                        <textarea rows={3} value={form.notes} onChange={e=>set('notes',e.target.value)}
                          style={{ ...INPUT, resize:'vertical' }}
                          placeholder={t("customers.notes_placeholder")} />
                      </div>
                    </div>
                  );
                })()}

                {/* ── Step 4: Vehicle (optional, creation only) ── */}
                {stepKey === 'vehicle' && (
                  <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:16 }}>
                    <div style={{ gridColumn:'1/-1', display:'flex', alignItems:'center', gap:8, marginBottom:2 }}>
                      <div style={{ width:3, height:18, borderRadius:4, background:'#cf3f26' }} />
                      <span style={{ fontSize:11, fontWeight:800, color:'#94a3b8', textTransform:'uppercase', letterSpacing:'0.07em' }}>
                        Vehicle (optional)
                      </span>
                    </div>
                    <div style={{ gridColumn:'1/-1', padding:'10px 14px', background:'#f8fafc', borderRadius:10, border:'1px solid #e2e8f0', fontSize:13, color:'#64748b' }}>
                      Leave this blank to skip — you can always add a vehicle for this customer later from the Vehicles page. If you add it now, the fields marked * are required.
                    </div>

                    <div>
                      <label style={LABEL}>Make *</label>
                      <MakeSelect value={vehicleForm.make} style={INPUT}
                        onChange={(make, picked) => setVehicleForm(v => ({ ...v, make, ...(picked ? { model: '' } : {}) }))} />
                    </div>
                    <div>
                      <label style={LABEL}>Model *</label>
                      <ModelSelect make={vehicleForm.make} value={vehicleForm.model} style={INPUT} onChange={m => setVeh('model', m)} />
                    </div>

                    <div>
                      <label style={LABEL}>Year *</label>
                      <input value={vehicleForm.year} onChange={e => setVeh('year', e.target.value)} style={INPUT} placeholder="2021" inputMode="numeric" maxLength={4} />
                    </div>
                    <div>
                      <label style={LABEL}>Plate number *</label>
                      <input value={vehicleForm.plate_number} onChange={e => setVeh('plate_number', e.target.value)} style={INPUT} placeholder="A 12345" />
                    </div>

                    <div>
                      <label style={LABEL}>Emirate *</label>
                      <select value={vehicleForm.plate_emirate} onChange={e => setVeh('plate_emirate', e.target.value)} style={INPUT}>
                        <option value="">Select emirate…</option>
                        {EMIRATES.map(em => <option key={em} value={em}>{em}</option>)}
                      </select>
                    </div>
                    <div>
                      <label style={LABEL}>Vehicle type</label>
                      <select value={vehicleForm.vehicle_type} onChange={e => setVeh('vehicle_type', e.target.value)} style={INPUT}>
                        <option value="">Select type…</option>
                        {VEHICLE_TYPES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                    </div>

                    <div>
                      <label style={LABEL}>Color</label>
                      <input value={vehicleForm.color} onChange={e => setVeh('color', e.target.value)} style={INPUT} placeholder="White" />
                    </div>
                    <div>
                      <label style={LABEL}>VIN *</label>
                      <input value={vehicleForm.vin} onChange={e => setVeh('vin', e.target.value.toUpperCase())} style={INPUT} placeholder="17 characters" maxLength={25} dir="ltr" />
                    </div>

                    <div>
                      <label style={LABEL}>Odometer (km)</label>
                      <input value={vehicleForm.mileage} onChange={e => setVeh('mileage', e.target.value)} style={INPUT} placeholder="45000" />
                    </div>
                    <div>
                      <label style={LABEL}>Fuel type</label>
                      <select value={vehicleForm.fuel_type} onChange={e => setVeh('fuel_type', e.target.value)} style={INPUT}>
                        {FUEL_TYPES.map(f => <option key={f} value={f}>{t(`vehicles.fuel_${f}`, FUEL_LABELS[f])}</option>)}
                      </select>
                    </div>
                  </div>
                )}
                {stepKey === 'enquiry' && (
                  <div style={{ display:'flex', flexDirection:'column', gap:14 }}>
                    <label style={{ display:'flex', gap:10, alignItems:'flex-start', padding:'12px 14px', borderRadius:12,
                      border:`1.5px solid ${enqOn ? '#cf3f26' : '#e2e8f0'}`, background: enqOn ? '#fef4f1' : '#fff', cursor:'pointer' }}>
                      <input type="checkbox" checked={enqOn} style={{ marginTop:3, accentColor:'#cf3f26' }}
                        onChange={e => {
                          const on = e.target.checked; setEnqOn(on); setFormError('');
                          // The car from the Vehicle step, the emirate from the address — unless already typed.
                          if (on) setEnqForm(f => ({ ...f,
                            emirate: f.emirate || form.emirate || '',
                            vehicle_make: f.vehicle_make || vehicleForm.make || '', vehicle_model: f.vehicle_model || vehicleForm.model || '',
                            vehicle_year: f.vehicle_year || (vehicleForm.year ? String(vehicleForm.year) : '') }));
                        }} />
                      <span>
                        <span style={{ display:'block', fontWeight:700, color:'#1e293b' }}>{t('customers.enquiry.log', 'They are enquiring about a service — log the enquiry')}</span>
                        <span style={{ display:'block', fontSize:12.5, color:'#64748b', marginTop:2 }}>{t('customers.enquiry.log_hint', 'Saved with the customer: how they reached us, what they need, their car and the follow-up. It opens its work order, as every enquiry does.')}</span>
                      </span>
                    </label>
                    {enqOn && (
                      <>
                        <div>
                          <label style={LABEL}>{t('enquiries.emirate_label', 'Emirate')} *</label>
                          <select value={enqForm.emirate || form.emirate || ''} onChange={e => setEnqForm(f => ({ ...f, emirate: e.target.value }))} style={INPUT}>
                            <option value="">{t('enquiries.select_emirate', 'Select emirate…')}</option>
                            {EMIRATES.map(em => <option key={em} value={em}>{em}</option>)}
                          </select>
                        </div>
                        <EnquiryDetails f={enqForm} setF={setEnqForm} onPart={() => setEnqPrefTouched(true)}
                          prefError={enqPrefTouched && !enqForm.parts_preference.length} />
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Footer nav — sticky */}
              <div style={{ padding:'20px 32px 24px', display:'flex', justifyContent:'space-between', alignItems:'center', borderTop:'1px solid #f1f5f9', background:'#fff', flexShrink:0 }}>
                <button type="button"
                  onClick={step > 1 ? (e) => prevStep(e) : () => setShowForm(false)}
                  style={{ padding:'11px 24px', borderRadius:11, border:'1.5px solid #e2e8f0',
                    background:'#fff', cursor:'pointer', fontWeight:600, fontSize:14,
                    display:'flex', alignItems:'center', gap:7, color:'#475569' }}>
                  <NavArrowLeft width={15} height={15} />
                  {step > 1 ? t('customers.button.back') : t('common.cancel')}
                </button>

                {step < STEPS.length ? (
                  <button type="button" onClick={(e) => nextStep(e)}
                    style={{ padding:'11px 30px', borderRadius:11, border:'none',
                      background:'linear-gradient(135deg,#cf3f26,#b9381f)', color:'#fff',
                      cursor:'pointer', fontWeight:700, fontSize:14,
                      display:'flex', alignItems:'center', gap:7,
                      boxShadow:'0 6px 18px rgba(207, 63, 38,0.35)' }}>
                    {t('common.next')} <NavArrowRight width={15} height={15} />
                  </button>
                ) : (
                  <button type="submit" disabled={saving}
                    style={{ padding:'11px 30px', borderRadius:11, border:'none',
                      background:'linear-gradient(135deg,#16a34a,#15803d)', color:'#fff',
                      cursor:saving?'not-allowed':'pointer', fontWeight:700, fontSize:14,
                      opacity:saving?0.7:1, display:'flex', alignItems:'center', gap:7,
                      boxShadow:'0 6px 18px rgba(22,163,74,0.35)' }}>
                    <CheckCircle width={15} height={15} />
                    {saving ? t('customers.button.saving') : selected ? t('customers.button.update_customer') : t('customers.button.create_customer')}
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Deactivate Confirm ── */}
      {deleteConfirm && (
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.45)', zIndex:1100,
          display:'flex', alignItems:'center', justifyContent:'center', padding:20 }}>
          <div style={{ background:'#fff', borderRadius:20, padding:34, width:390, textAlign:'center',
            boxShadow:'0 24px 70px rgba(0,0,0,0.2)' }}>
            <div style={{ width:60, height:60, borderRadius:'50%', background:'#fee2e2',
              display:'flex', alignItems:'center', justifyContent:'center', margin:'0 auto 16px' }}>
              <WarningTriangle width={28} height={28} color="#dc2626" />
            </div>
            <h3 style={{ margin:'0 0 10px', fontSize:19, fontWeight:800 }}>{t('customers.modal.deactivate_title')}</h3>
            <p style={{ color:'#64748b', marginBottom:26, lineHeight:1.6 }}>
              {t('customers.modal.deactivate_message', { name: deleteConfirm.full_name })}
            </p>
            <div style={{ display:'flex', gap:10 }}>
              <button onClick={()=>setDeleteConfirm(null)}
                style={{ flex:1, padding:12, borderRadius:10, border:'1px solid #e2e8f0',
                  background:'#fff', cursor:'pointer', fontWeight:600, fontSize:14 }}>{t("common.cancel")}</button>
              <button onClick={handleDelete}
                style={{ flex:1, padding:12, borderRadius:10, border:'none',
                  background:'#dc2626', color:'#fff', cursor:'pointer', fontWeight:700, fontSize:14 }}>
                {t('customers.button.deactivate')}
              </button>
            </div>
          </div>
        </div>
      )}

      <Toast toasts={toasts} />
    </div>
  );
}
