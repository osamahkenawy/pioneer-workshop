/**
 * JobTabs — the tabs of one job on the Work Order and Job Card pages (owner,
 * 30 Nov 2026: "once I open a work order it still shows the module tabs; it
 * has to be the job cards of this work order, the estimates of this work
 * order and so on"). The shell hides its module tabs on these pages
 * (components/Layout.jsx) and this bar takes their place, same look.
 *
 *   <JobTabs tabs={[{ key, label, n }]} active="estimates" onSelect={key => …} />
 *   <EstimatesPanel wf money user />     the work order's estimates (main and supplementary)
 *   <TechnicalPanel wf user />           its technical report
 *   <WarrantyPanel claims user />        warranty claims raised on it, against it, or resolved by it
 *   <FleetIntakePanel wf />              the fleet intake it was opened from
 *
 * The panels read the workflow payload (GET /workflow/work-orders/:id) the
 * page already has; the claims come from GET /warranty-claims?work_order_id=.
 */
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Page, NavArrowRight, ShieldCheck, Calendar, User, Wrench, Truck } from 'iconoir-react';
import { hasModule } from '../../lib/modules';
import './WorkOrderJobCards.css';

const fmtWhen = d => (d ? new Date(d).toLocaleString('en-AE', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const humanize = s => String(s || '').replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase());

export function JobTabs({ tabs, active, onSelect, label }) {
  return (
    <nav className="sh-tabs jt-tabs" aria-label={label}>
      {tabs.map(tab => (
        <button key={tab.key} type="button" className={`sh-tab${active === tab.key ? ' is-active' : ''}`}
          aria-current={active === tab.key ? 'page' : undefined} onClick={() => onSelect(tab.key)}>
          {tab.label}{tab.n > 0 && <span className="jt-n">{tab.n}</span>}
        </button>
      ))}
    </nav>
  );
}

/** A panel: title, rows, or the empty line. */
function Panel({ title, sub, empty, children, count }) {
  return (
    <section className="wojc">
      <header className="wojc-head">
        <div>
          <h3>{title}{count > 0 && <span className="wojc-count">{count}</span>}</h3>
          {sub && <p className="wojc-sub">{sub}</p>}
        </div>
      </header>
      {count > 0 ? <ul className="wojc-list">{children}</ul> : <p className="jt-empty">{empty}</p>}
    </section>
  );
}

function Row({ icon: Icon = Page, number, name, pill, pillTone, meta, onOpen, openLabel }) {
  const { t } = useTranslation();
  return (
    <li className="wojc-row">
      <div className="wojc-id">
        <span className="wojc-ico" aria-hidden="true"><Icon width={16} height={16} /></span>
        <div className="wojc-name" title={`${number}${name ? ` · ${name}` : ''}`}>
          <strong>{number}</strong>
          {name && <span>{name}</span>}
        </div>
      </div>
      <div className="wojc-state">{pill && <span className={`wojc-pill jt-pill is-${pillTone || 'neutral'}`}>{pill}</span>}</div>
      <div className="wojc-meta">{meta}</div>
      {onOpen ? (
        <button type="button" className="wojc-open" onClick={onOpen} aria-label={openLabel}>
          {t('woJobCards.open', 'Open')} <NavArrowRight width={14} height={14} />
        </button>
      ) : <span />}
    </li>
  );
}

const EST_TONE = { draft: 'warn', sent_to_customer: 'info', partially_approved: 'good', approved: 'good', converted: 'good', rejected: 'bad', expired: 'neutral' };

export function EstimatesPanel({ wf, money, user }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const list = wf?.estimates || [];
  const words = {
    draft: t('progress.est_draft', 'Being priced'), sent_to_customer: t('progress.est_sent', 'With customer'),
    partially_approved: t('progress.est_partial', 'Partly approved'), approved: t('progress.est_approved', 'Approved'),
    converted: t('progress.est_approved', 'Approved'), rejected: t('progress.est_rejected', 'Rejected'), expired: t('progress.est_expired', 'Expired'),
  };
  const canOpen = hasModule(user, 'estimates');
  return (
    <Panel title={t('jobTabs.estimates', 'Estimates')} count={list.length}
      sub={t('jobTabs.estimates_sub', 'The estimates of this work order: the main one and any supplementary estimate.')}
      empty={t('jobTabs.estimates_none', 'No estimate yet. It is raised after the technical inspection.')}>
      {list.map(e => (
        <Row key={e.id} number={e.estimate_number}
          name={e.kind === 'supplementary' ? t('jobTabs.est_supplementary', 'Supplementary estimate') : t('jobTabs.est_main', 'Main estimate')}
          pill={words[e.status] || humanize(e.status)} pillTone={EST_TONE[e.status]}
          meta={<>
            <span><strong className="jt-amount">{money(e.total_amount)}</strong></span>
            {e.sent_to_customer_at && <span><Calendar width={13} height={13} /> {t('jobTabs.sent', { when: fmtWhen(e.sent_to_customer_at), defaultValue: 'Sent {{when}}' })}</span>}
            {e.customer_approved_at && <span className="is-good"><ShieldCheck width={13} height={13} /> {t('jobTabs.approved_on', { when: fmtWhen(e.customer_approved_at), defaultValue: 'Approved {{when}}' })}</span>}
            {!e.sent_to_customer_at && <span className="wojc-when">{t('jobTabs.created', { when: fmtWhen(e.created_at), defaultValue: 'Created {{when}}' })}</span>}
          </>}
          onOpen={canOpen ? () => navigate(`/estimates?id=${e.id}`) : null}
          openLabel={t('jobTabs.open_estimate', { n: e.estimate_number, defaultValue: 'Open estimate {{n}}' })} />
      ))}
    </Panel>
  );
}

const METHOD = { test_drive: ['jobTabs.m_test_drive', 'Test drive'], on_jack: ['jobTabs.m_on_jack', 'On the jack'], both: ['jobTabs.m_both', 'Test drive and on the jack'] };

export function TechnicalPanel({ wf, user }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const ti = wf?.technical_inspection || null;
  const woId = wf?.work_order?.id;
  const done = ti?.status === 'completed';
  return (
    <Panel title={t('jobTabs.technical', 'Technical report')} count={ti ? 1 : 0}
      sub={t('jobTabs.technical_sub', 'What the Supervisor or Foreman found: each job with its labour and parts.')}
      empty={t('jobTabs.technical_none', 'The technical inspection has not started yet.')}>
      {ti && (
        <Row icon={Wrench} number={t('jobTabs.technical_report', 'Technical report')}
          name={ti.inspection_method && METHOD[ti.inspection_method] ? t(...METHOD[ti.inspection_method]) : null}
          pill={done ? t('jobTabs.ti_done', 'Completed') : t('jobTabs.ti_draft', 'In progress')} pillTone={done ? 'good' : 'warn'}
          meta={<>
            <span>{t('jobTabs.lines', { count: ti.lines || 0, defaultValue: '{{count}} job(s)' })}</span>
            {(ti.completed_by_name || ti.inspected_by_name) && <span><User width={13} height={13} /> {ti.completed_by_name || ti.inspected_by_name}</span>}
            {ti.completed_at && <span className="wojc-when">{t('jobTabs.completed_on', { when: fmtWhen(ti.completed_at), defaultValue: 'Completed {{when}}' })}</span>}
            {ti.shared_at && <span className="is-good"><ShieldCheck width={13} height={13} /> {t('jobTabs.shared', 'Shared with the customer')}</span>}
          </>}
          onOpen={woId && hasModule(user, 'work-orders') ? () => navigate(`/work-orders/${woId}/technical-inspection`) : null}
          openLabel={t('jobTabs.open_report', 'Open the technical report')} />
      )}
    </Panel>
  );
}

const CLAIM_TONE = { requested: 'warn', approved: 'info', pickup_scheduled: 'info', in_progress: 'info', picked_up: 'info',
  resolved: 'good', closed: 'good', received: 'good', refunded: 'good', rejected: 'bad', cancelled: 'neutral' };

export function WarrantyPanel({ claims, user, error }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const list = claims || [];
  return (
    <Panel title={t('jobTabs.warranty', 'Warranty claims')} count={list.length}
      sub={t('jobTabs.warranty_sub', 'Claims raised on this job, against it as the original job, or resolved by it.')}
      empty={error || t('jobTabs.warranty_none', 'No warranty claim on this job.')}>
      {list.map(c => (
        <Row key={c.id} icon={ShieldCheck} number={t('jobTabs.claim_n', { n: c.id, defaultValue: 'Claim #{{n}}' })}
          name={c.reason ? String(c.reason).slice(0, 80) : null}
          pill={t(`returns.status_labels.${c.status}`, humanize(c.status))} pillTone={CLAIM_TONE[c.status]}
          meta={<>
            {c.determination && <span>{humanize(c.determination)}</span>}
            <span className="wojc-when">{t('jobTabs.created', { when: fmtWhen(c.created_at), defaultValue: 'Created {{when}}' })}</span>
          </>}
          onOpen={hasModule(user, 'warranty-claims') ? () => navigate('/warranty-claims') : null}
          openLabel={t('jobTabs.open_claims', 'Open warranty claims')} />
      ))}
    </Panel>
  );
}

export function FleetIntakePanel({ wf, user }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const id = wf?.work_order?.fleet_intake_id;
  return (
    <Panel title={t('jobTabs.fleet', 'Fleet intake')} count={id ? 1 : 0}
      empty={t('jobTabs.fleet_none', 'This job was not opened from a fleet intake.')}>
      {id && (
        <Row icon={Truck} number={t('jobTabs.fleet_n', { n: id, defaultValue: 'Fleet intake #{{n}}' })}
          name={t('jobTabs.fleet_from', 'This job was opened from it')}
          onOpen={hasModule(user, 'fleet-intake') ? () => navigate('/fleet-intake') : null} openLabel={t('jobTabs.open_fleet', 'Open fleet intake')} />
      )}
    </Panel>
  );
}
