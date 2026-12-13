/**
 * On the work order: this car's past job cards in Orbits, the old system,
 * read live by chassis (or plate number when the chassis finds nothing).
 * Folded until opened, so the work order does not wait on Orbits (13 Dec 2026).
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Database, NavArrowDown, NavArrowUp } from 'iconoir-react';
import api from '../../lib/api';
import OrbitsJob from '../OrbitsJob';
import { JobRows } from '../../pages/Orbits';
import '../../pages/Orbits.css';

export default function OrbitsHistory({ vin, plate }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [res, setRes] = useState(null);
  const [job, setJob] = useState(null);
  if (!vin && !plate) return null;

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next && !res) {
      const p = new URLSearchParams();
      if (vin) p.set('chassis', vin);
      if (plate) p.set('plate', plate);
      const r = await api.get(`/orbits/history?${p}`);
      setRes(r?.success ? r : { error: r?.message || t('orbits.err_load', 'Could not read from Orbits.') });
    }
  };

  return (
    <section className="orb-panel">
      <div className="orb-panelHead">
        <h3><Database width={17} height={17} /> {t('orbits.history_title', 'History in Orbits (old system)')}
          {res?.data && <small>· {res.data.length ? t('orbits.n_jobs', '{{n}} job cards', { n: res.data.length }) : t('orbits.no_history_short', 'none found')}</small>}
        </h3>
        <button type="button" onClick={toggle} aria-expanded={open}>
          {open ? <NavArrowUp width={16} height={16} /> : <NavArrowDown width={16} height={16} />} {open ? t('orbits.hide', 'Hide') : t('orbits.show', 'Show')}
        </button>
      </div>
      {open && (
        <div style={{ marginTop: 10 }}>
          {!res && <p className="orb-muted">{t('orbits.loading', 'Reading from Orbits…')}</p>}
          {res?.error && <p className="orb-err">{res.error}</p>}
          {res?.data && (res.data.length ? (
            <>
              {res.matched_by === 'plate' && <p className="orb-foot" style={{ marginTop: 0, color: '#b45309' }}>{t('orbits.matched_plate_note', 'Matched by plate number only: check the emirate and the car before relying on it.')}</p>}
              <JobRows t={t} rows={res.data.slice(0, 30)} onOpen={setJob} compact />
              {res.data.length > 30 && <p className="orb-foot"><Link to={`/orbits?tab=vehicles`}>{t('orbits.more_in_orbits', 'More on the Orbits page')}</Link></p>}
            </>
          ) : <p className="orb-muted">{t('orbits.no_history', 'No job cards for this car in Orbits.')}</p>)}
        </div>
      )}
      {job && <OrbitsJob no={job} onClose={() => setJob(null)} />}
    </section>
  );
}
