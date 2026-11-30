/**
 * TammVerify — "Verify with TAMM" in the vehicle's view (pages/Vehicles.jsx).
 *
 *   GET  /api/integrations-hub/tamm/vehicle/:id   the last check (and whether TAMM is connected)
 *   POST /api/integrations-hub/tamm/verify        { vehicle_id } → registered owner, registration
 *                                                 expiry, make / model, compared with the account
 *
 * The TAMM connector runs in Sandbox in the demo: the registry answer is simulated from the
 * plate / VIN (the same vehicle always gets the same answer) and logged in the Integrations hub.
 */
import { useState, useEffect, useCallback, useContext } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ShieldCheck, CheckCircle, XmarkCircle, WarningTriangle, Refresh } from 'iconoir-react';
import api from '../../lib/api';
import { isManager } from '../../lib/modules';
import { AuthContext } from '../../context/AuthContext';
import './integrations.css';

const fmt = (s, lang) => {
  if (!s) return '';
  const d = new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(lang || undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};
const fmtDay = (s, lang) => {
  if (!s) return '—';
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(lang || undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

export default function TammVerify({ vehicleId }) {
  const { t, i18n } = useTranslation();
  const { user } = useContext(AuthContext);
  const [result, setResult] = useState(null);
  const [connector, setConnector] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadLast = useCallback(() => {
    api.get(`/integrations-hub/tamm/vehicle/${vehicleId}`).then(r => {
      if (r.success) { setResult(r.data); setConnector(r.connector); }
    }).catch(() => {});
  }, [vehicleId]);
  useEffect(() => { setResult(null); setError(''); loadLast(); }, [loadLast]);

  const verify = async () => {
    setBusy(true); setError('');
    const r = await api.post('/integrations-hub/tamm/verify', { vehicle_id: vehicleId }).catch(() => null);
    setBusy(false);
    if (r?.success) setResult(r.data);
    else setError(r?.message || t('tamm.failed', 'TAMM did not answer. Try again.'));
  };

  const off = connector && (connector.mode === 'not_connected' || !connector.enabled);
  const tone = result?.status === 'verified' ? 'ok' : result?.status === 'attention' ? 'bad' : 'warn';
  const reg = result?.registry;
  return (
    <section className="ixc-tamm">
      <div className="ixc-tamm-head">
        <div className="ixc-tamm-title">
          <ShieldCheck width={16} height={16} />
          <b>{t('tamm.title', 'TAMM registration')}</b>
          {connector?.mode === 'sandbox' && <span className="ixc-sbx">{t('ihub.mode_sandbox', 'Sandbox')}</span>}
        </div>
        <button type="button" className="ixc-btn" disabled={busy || off} onClick={verify}>
          {busy ? <span className="ixc-spin" /> : result ? <Refresh width={14} height={14} /> : <ShieldCheck width={14} height={14} />}
          {busy ? t('tamm.checking', 'Checking TAMM…') : result ? t('tamm.verify_again', 'Verify again') : t('tamm.verify', 'Verify with TAMM (sandbox)')}
        </button>
      </div>

      {off && (
        <p className="ixc-muted">
          {t('tamm.not_connected', 'TAMM is not connected.')}{' '}
          {isManager(user) ? <Link to="/integrations-hub?connector=tamm">{t('tamm.connect', 'Switch it to Sandbox in the Integrations hub')}</Link> : t('tamm.ask_manager', 'A manager can switch it on in the Integrations hub.')}
        </p>
      )}
      {error && <p className="ixc-error">{error}</p>}
      {!result && !off && !error && <p className="ixc-muted">{t('tamm.intro', 'Check the registered owner, registration expiry and make / model against this vehicle and its customer account.')}</p>}

      {result && reg && (
        <div className={`ixc-tamm-result tone-${tone}`}>
          <div className="ixc-tamm-status">
            {tone === 'ok' ? <CheckCircle width={15} height={15} /> : tone === 'bad' ? <XmarkCircle width={15} height={15} /> : <WarningTriangle width={15} height={15} />}
            <b>{{ verified: t('tamm.st_verified', 'Verified'), verified_with_notes: t('tamm.st_notes', 'Verified — with notes'), attention: t('tamm.st_attention', 'Needs attention') }[result.status]}</b>
            <span className="ixc-muted">{fmt(result.checked_at, i18n.language)}{result.latency_ms ? ` · ${result.latency_ms} ms` : ''}</span>
          </div>
          <dl className="ixc-facts">
            <div><dt>{t('tamm.owner', 'Registered owner')}</dt><dd>{reg.registered_owner}<small>{reg.owner_type === 'company' ? t('tamm.company', 'Company') : t('tamm.individual', 'Individual')} · {reg.owner_id}</small></dd></div>
            <div><dt>{t('tamm.expiry', 'Registration')}</dt><dd className={reg.registration_status === 'expired' ? 'bad' : ''}>{reg.registration_status === 'expired' ? t('tamm.expired', 'Expired') : t('tamm.valid_until', 'Valid until')} {fmtDay(reg.registration_expiry, i18n.language)}</dd></div>
            <div><dt>{t('tamm.vehicle', 'TAMM vehicle')}</dt><dd>{[reg.make, reg.model, reg.year].filter(Boolean).join(' ')}</dd></div>
            <div><dt>{t('tamm.plate', 'Plate · emirate')}</dt><dd>{reg.plate || '—'} · {reg.emirate}</dd></div>
            <div><dt>{t('tamm.traffic_file', 'Traffic file')}</dt><dd>{reg.traffic_file_no}</dd></div>
            <div><dt>{t('tamm.insurance', 'Insurance until')}</dt><dd>{fmtDay(reg.insurance_expiry, i18n.language)}</dd></div>
          </dl>
          <ul className="ixc-checks">
            {result.checks.map(c => (
              <li key={c.key} className={c.ok ? 'ok' : c.warn ? 'warn' : 'bad'}>
                {c.ok ? <CheckCircle width={13} height={13} /> : c.warn ? <WarningTriangle width={13} height={13} /> : <XmarkCircle width={13} height={13} />}
                <span><b>{c.label}</b>{!c.ok && c.detail ? <small>{c.detail}</small> : null}</span>
              </li>
            ))}
          </ul>
          {result.sandbox && <p className="ixc-foot">{t('tamm.sandbox_note', 'Sandbox answer — simulated from the plate and VIN, logged in the Integrations hub. No call left the system.')}</p>}
        </div>
      )}
    </section>
  );
}
