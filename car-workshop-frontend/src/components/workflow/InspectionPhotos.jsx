/**
 * Inspection photos on the work order (13 Dec 2026): "the images taken at the
 * first inspection have to be in the work order details".
 *
 * Shows the vehicle photos of the physical (intake) inspection, then of the
 * handover (joint) inspection when it has any, with the customer's signature
 * and a link to the full inspection. Photos are private files read with the
 * staff login (GET /vehicle-inspections/:id/photos/:photoId), so they are
 * fetched as blobs; phone photos are large, so nothing downloads until the
 * section scrolls into view. Click a photo for the full-size viewer
 * (← → to move, Esc to close).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Camera, NavArrowLeft, NavArrowRight, Xmark, OpenNewWindow, EditPencil } from 'iconoir-react';
import api from '../../lib/api';
import './InspectionPhotos.css';

const TYPES = ['intake', 'joint'];

export default function InspectionPhotos({ workOrderId }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const isAr = String(i18n.language || '').startsWith('ar');
  const [inspections, setInspections] = useState([]);
  const [urls, setUrls] = useState({});           // `${inspectionId}:${photoId}` → blob URL
  const [visible, setVisible] = useState(false);
  const [viewer, setViewer] = useState(null);      // index into `all`
  const boxRef = useRef(null);

  useEffect(() => {
    let live = true;
    api.get(`/vehicle-inspections?work_order_id=${workOrderId}`).then(r => {
      if (!live || !r?.success) return;
      const rows = (r.data || [])
        .filter(i => TYPES.includes(i.inspection_type) && ((i.photos || []).length || i.signature_url))
        .sort((a, b) => TYPES.indexOf(a.inspection_type) - TYPES.indexOf(b.inspection_type));
      setInspections(rows);
    }).catch(() => {});
    return () => { live = false; };
  }, [workOrderId]);

  // Start downloading only once the section is on screen.
  useEffect(() => {
    if (!inspections.length || visible || !boxRef.current) return undefined;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return undefined; }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setVisible(true); io.disconnect(); } }, { rootMargin: '200px' });
    io.observe(boxRef.current);
    return () => io.disconnect();
  }, [inspections.length, visible]);

  useEffect(() => {
    if (!visible) return undefined;
    let live = true;
    const made = [];
    (async () => {
      for (const ins of inspections) {
        for (const p of ins.photos || []) {
          if (!live) return;
          try {
            const res = await api.raw(`/vehicle-inspections/${ins.id}/photos/${p.id}`);
            if (!res.ok) continue;
            const u = URL.createObjectURL(await res.blob());
            made.push(u);
            if (live) setUrls(prev => ({ ...prev, [`${ins.id}:${p.id}`]: u }));
          } catch { /* left as a placeholder */ }
        }
      }
    })();
    return () => { live = false; made.forEach(u => URL.revokeObjectURL(u)); };
  }, [visible, inspections]);

  const all = inspections.flatMap(ins => (ins.photos || []).map(p => ({ ins, p, key: `${ins.id}:${p.id}` })));
  const move = useCallback(d => setViewer(v => (v === null ? v : (v + d + all.length) % all.length)), [all.length]);

  useEffect(() => {
    if (viewer === null) return undefined;
    const onKey = e => {
      if (e.key === 'Escape') setViewer(null);
      else if (e.key === 'ArrowRight') move(isAr ? -1 : 1);
      else if (e.key === 'ArrowLeft') move(isAr ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewer, move, isAr]);

  if (!inspections.length) return null;

  const title = type => (type === 'intake'
    ? t('orderDetail.physical_inspection', 'Physical inspection')
    : t('orderDetail.joint_inspection_short', 'Handover inspection'));
  const when = v => (v ? new Date(String(v).includes('T') ? v : `${String(v).replace(' ', 'T')}Z`)
    .toLocaleString(isAr ? 'ar-AE' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' }) : '');

  const current = viewer !== null ? all[viewer] : null;

  return (
    <section className="wojc ip-box" ref={boxRef}>
      <h3 className="odc-h ip-head">
        <span><Camera width={15} height={15} /> {t('orderDetail.inspection_photos', 'Inspection photos')}</span>
        <span className="ip-count">{all.length}</span>
      </h3>
      {inspections.map(ins => {
        const photos = ins.photos || [];
        return (
          <div key={ins.id} className="ip-group">
            <div className="ip-groupHead">
              <strong>{title(ins.inspection_type)}</strong>
              <span className="ip-muted">
                {ins.status === 'completed' ? `✓ ${when(ins.completed_at)}` : t('orderDetail.inspection_draft', 'Draft')}
                {ins.odometer ? ` · ${Number(ins.odometer).toLocaleString()} km` : ''}
                {Array.isArray(ins.marks) && ins.marks.length ? ` · ${t('orderDetail.damage_marks', '{{n}} damage marks', { n: ins.marks.length })}` : ''}
              </span>
              <button type="button" className="ip-open" onClick={() => navigate(`/work-orders/${workOrderId}/inspection?type=${ins.inspection_type}`)}>
                {ins.status === 'completed' ? <OpenNewWindow width={13} height={13} /> : <EditPencil width={13} height={13} />}
                {t('orderDetail.open_inspection', 'Open inspection')}
              </button>
            </div>
            <div className="ip-grid">
              {photos.map(p => {
                const key = `${ins.id}:${p.id}`;
                const idx = all.findIndex(a => a.key === key);
                return (
                  <button type="button" key={key} className="ip-thumb" onClick={() => urls[key] && setViewer(idx)} disabled={!urls[key]}
                    title={p.name || ''}>
                    {urls[key] ? <img src={urls[key]} alt={p.name || t('orderDetail.vehicle_photo', 'Vehicle photo')} loading="lazy" /> : <span className="ip-wait" />}
                  </button>
                );
              })}
              {ins.signature_url && (
                <a className="ip-thumb ip-sig" href={ins.signature_url} target="_blank" rel="noopener noreferrer"
                  title={t('orderDetail.customer_signature', 'Customer signature')}>
                  <img src={ins.signature_url} alt={t('orderDetail.customer_signature', 'Customer signature')} />
                  <span>{t('orderDetail.signature', 'Signature')}{ins.signed_by_name ? `: ${ins.signed_by_name}` : ''}</span>
                </a>
              )}
            </div>
          </div>
        );
      })}

      {current && (
        <div className="ip-viewer" role="dialog" aria-modal="true" onClick={() => setViewer(null)}>
          <div className="ip-viewerTop" onClick={e => e.stopPropagation()}>
            <span>{title(current.ins.inspection_type)} · {viewer + 1} / {all.length}</span>
            <span className="ip-viewerBtns">
              <a href={urls[current.key]} target="_blank" rel="noopener noreferrer" title={t('orderDetail.open_full', 'Open full size')}><OpenNewWindow width={18} height={18} /></a>
              <button type="button" onClick={() => setViewer(null)} aria-label={t('common.close', 'Close')}><Xmark width={20} height={20} /></button>
            </span>
          </div>
          {all.length > 1 && <button type="button" className="ip-nav ip-prev" onClick={e => { e.stopPropagation(); move(-1); }} aria-label="Previous"><NavArrowLeft width={28} height={28} /></button>}
          <img className="ip-big" src={urls[current.key]} alt="" onClick={e => e.stopPropagation()} />
          {all.length > 1 && <button type="button" className="ip-nav ip-next" onClick={e => { e.stopPropagation(); move(1); }} aria-label="Next"><NavArrowRight width={28} height={28} /></button>}
        </div>
      )}
    </section>
  );
}
