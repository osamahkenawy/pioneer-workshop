/**
 * One Orbits job card, read live (GET /api/orbits/jobs/:no), in a side panel
 * (13 Dec 2026). Used by the Orbits page and the work order's Orbits history.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Xmark } from 'iconoir-react';
import api from '../lib/api';
import '../pages/Orbits.css';

const money = n => (n == null ? '—' : Number(n).toLocaleString('en-AE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
export const statusTone = s => ({ CLO: 'done', PRG: 'prog', OPN: 'open' }[s] || 'open');

export default function OrbitsJob({ no, onClose }) {
  const { t } = useTranslation();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    setData(null); setErr('');
    api.get(`/orbits/jobs/${encodeURIComponent(no)}`).then(r => {
      if (!live) return;
      if (r?.success) setData(r.data); else setErr(r?.message || t('orbits.err_load', 'Could not read from Orbits.'));
    });
    const esc = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => { live = false; window.removeEventListener('keydown', esc); };
  }, [no]); // eslint-disable-line react-hooks/exhaustive-deps

  const j = data?.job;
  const lines = data?.lines || [];
  const labour = lines.filter(l => l.type === 'labour');
  const goods = lines.filter(l => l.type !== 'labour');
  const typeLabel = ty => t(`orbits.line_${ty}`, { part: 'Part', consumable: 'Consumable', sublet: 'Sublet', returned: 'Returned', warranty: 'Warranty', other: 'Other' }[ty] || ty);

  return (
    <div className="orb-overlay" onClick={onClose}>
      <aside className="orb-drawer" onClick={e => e.stopPropagation()} role="dialog" aria-label={no}>
        <header className="orb-dHead">
          <div>
            <span className="orb-src">{t('orbits.from_orbits', 'From Orbits · read only')}</span>
            <h2>{no}</h2>
            {j && <p>{[j.doctdate, j.branch_name, j.kind_name || j.type_name].filter(Boolean).join(' · ')}</p>}
          </div>
          <button className="orb-x" onClick={onClose} aria-label={t('common.close', 'Close')}><Xmark width={20} height={20} /></button>
        </header>
        {!data && !err && <p className="orb-muted orb-pad">{t('orbits.loading', 'Reading from Orbits…')}</p>}
        {err && <p className="orb-err orb-pad">{err}</p>}
        {j && (
          <div className="orb-dBody">
            <div className="orb-facts">
              <Fact k={t('orbits.status', 'Status')} v={<span className={`orb-pill ${statusTone(j.jobstats)}`}>{j.status_name}</span>} />
              <Fact k={t('orbits.customer', 'Customer')} v={j.partynam} />
              <Fact k={t('orbits.vehicle', 'Vehicle')} v={[j.make_name, j.model_name].filter(Boolean).join(' ')} />
              <Fact k={t('orbits.plate', 'Plate')} v={j.plate} />
              <Fact k={t('orbits.chassis', 'Chassis')} v={j.chasisno} mono />
              <Fact k={t('orbits.km_in', 'Km in')} v={j.okilomtr != null ? Number(j.okilomtr).toLocaleString() : null} />
              <Fact k={t('orbits.supervisor', 'Supervisor')} v={j.supervisor_name} />
              <Fact k={t('orbits.brought_by', 'Brought by')} v={j.brougtby || j.contprsn} />
              <Fact k={t('orbits.closed', 'Closed')} v={j.jobcdate} />
              <Fact k={t('orbits.invoice', 'Invoice')} v={j.invnumbr ? `${j.invnumbr}${j.idocdate ? ` · ${j.idocdate}` : ''}` : t('orbits.not_invoiced', 'Not invoiced')} />
              {j.nextpmkm && <Fact k={t('orbits.next_service', 'Next service')} v={[j.nextpmkm ? `${Number(j.nextpmkm).toLocaleString()} km` : null, j.nextpmdt].filter(Boolean).join(' · ')} />}
            </div>
            {(j.oremarks || j.cremarks || j.gremarks || j.remarkss) && (
              <div className="orb-remarks">{[j.oremarks, j.cremarks, j.gremarks, j.remarkss].filter(Boolean).map((r, i) => <p key={i}>{r}</p>)}</div>
            )}

            <h3>{t('orbits.work', 'Work')} <small>{data.work.length}</small></h3>
            {data.work.length ? (
              <table className="orb-table"><tbody>
                {data.work.map((a, i) => (
                  <tr key={i}><td className="mono">{a.itemcode}</td><td>{a.itemdesc}{a.remarkss && <small>{a.remarkss}</small>}</td>
                    <td>{a.department_name}</td><td className="num">{a.estmhurs != null ? `${a.estmhurs} h` : ''}</td></tr>
                ))}
              </tbody></table>
            ) : <p className="orb-muted">{t('orbits.none', 'None')}</p>}

            <h3>{t('orbits.tech_time', 'Technician time')} <small>{labour.length}</small></h3>
            {labour.length ? (
              <table className="orb-table">
                <thead><tr><th>{t('orbits.technician', 'Technician')}</th><th>{t('orbits.dept', 'Dept')}</th><th className="num">{t('orbits.minutes', 'Minutes')}</th><th className="num">{t('orbits.rate', 'Rate /h')}</th><th className="num">AED</th></tr></thead>
                <tbody>{labour.map((l, i) => (
                  <tr key={i}><td>{l.technician}<small className="mono">{l.itemcode}</small></td><td>{l.department_name}</td>
                    <td className="num">{l.billhurs ?? '—'}</td><td className="num">{money(l.unitrate)}</td><td className="num">{money(l.amount)}</td></tr>
                ))}</tbody>
              </table>
            ) : <p className="orb-muted">{t('orbits.none', 'None')}</p>}

            <h3>{t('orbits.parts_other', 'Parts and other lines')} <small>{goods.length}</small></h3>
            {goods.length ? (
              <table className="orb-table">
                <thead><tr><th>{t('orbits.item', 'Item')}</th><th>{t('orbits.type', 'Type')}</th><th className="num">{t('orbits.qty', 'Qty')}</th><th className="num">{t('orbits.unit_price', 'Unit')}</th><th className="num">AED</th></tr></thead>
                <tbody>{goods.map((l, i) => (
                  <tr key={i}><td>{l.itemdesc}<small className="mono">{l.itemcode}</small></td><td>{typeLabel(l.type)}</td>
                    <td className="num">{l.actquant ?? l.estquant ?? ''} {l.unitcode || ''}</td><td className="num">{money(l.unitrate)}</td><td className="num">{money(l.amount)}</td></tr>
                ))}</tbody>
              </table>
            ) : <p className="orb-muted">{t('orbits.none', 'None')}</p>}

            <div className="orb-totals">
              {[['labour', t('orbits.t_labour', 'Labour')], ['parts', t('orbits.t_parts', 'Parts')], ['consumables', t('orbits.t_consumables', 'Consumables')], ['sublet', t('orbits.t_sublet', 'Sublet')]]
                .filter(([k]) => data.totals[k]).map(([k, label]) => <span key={k}>{label} <b>AED {money(data.totals[k])}</b></span>)}
            </div>
            <p className="orb-foot">{t('orbits.amounts_note', 'Line amounts as on the Orbits job card, before VAT and discounts. Read live from Orbits, not stored here.')}</p>
          </div>
        )}
      </aside>
    </div>
  );
}

function Fact({ k, v, mono }) {
  if (v == null || v === '') return null;
  return <div className="orb-fact"><span>{k}</span><b className={mono ? 'mono' : ''}>{v}</b></div>;
}
