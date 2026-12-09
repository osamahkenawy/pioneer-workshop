/**
 * WorkOrderJobCards — every job card of a work order, on the Work Order page
 * (owner, 30 Nov 2026: "once I open a work order it should show all job cards
 * under it"). The Inspection / Main job card first, its sub-job cards under
 * it, each with its status, the jobs and who works them, time booked and the
 * quality check, and where the whole job stands now (step and who is next).
 *
 * Reads the workflow payload JobCardWorkflow already loads
 * (GET /workflow/work-orders/:id, passed up through its onData), so the page
 * makes no extra request.
 *
 *   <WorkOrderJobCards wf={workflowData} user={user} />
 */
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Page, NavArrowRight, User, Clock, ShieldCheck, WarningTriangle, List } from 'iconoir-react';
import { jcLabel, jcTone } from '../../lib/statusLabels';
import { hasModule } from '../../lib/modules';
import './WorkOrderJobCards.css';

const hoursText = (t, minutes) => {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  const h = Math.floor(m / 60);
  return h ? t('woJobCards.h_min', { h, m: m % 60, defaultValue: '{{h}} h {{m}} min' }) : t('woJobCards.min', { m, defaultValue: '{{m}} min' });
};
const fmtWhen = d => (d ? new Date(d).toLocaleString('en-AE', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

/** The main card is the Inspection job card until it is converted (client feedback, 27 Nov 2026, point 5). */
const cardName = (t, c) => (c.parent_job_card_id
  ? `${t('workflow.sub', 'Sub-job card')}${c.title ? ` · ${c.title}` : ''}`
  : c.converted_at ? t('workflow.main_card', 'Main job card') : t('workflow.inspection_card', 'Inspection job card'));

/** Up to two job names, then "+n". */
const jobsText = (t, names) => {
  if (!names.length) return '';
  const shown = names.slice(0, 2).join(', ');
  return names.length > 2 ? `${shown} ${t('woJobCards.more', { n: names.length - 2, defaultValue: '+{{n}}' })}` : shown;
};

export default function WorkOrderJobCards({ wf, user }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // A job card is shown from the customer's approval (9 Dec 2026).
  const cards = (wf?.job_cards || []).filter(c => c.parent_job_card_id || c.converted_at);
  if (!cards.length) return null;

  const wo = wf.work_order;
  const closed = wo.status === 'completed' || wo.status === 'cancelled';
  const canOpen = hasModule(user, 'job-cards');
  const step = wf.current_step ? wf.steps?.[wf.current_step - 1] : null;
  const next = !closed ? wf.next : null;
  const open = () => navigate(`/job-cards/${wo.id}`);

  return (
    <section className="wojc" aria-labelledby="wojc-title">
      <header className="wojc-head">
        <div>
          <h3 id="wojc-title">
            {t('woJobCards.title', 'Job cards')} <span className="wojc-count">{cards.length}</span>
          </h3>
          <p className="wojc-sub">
            {wo.status === 'cancelled' ? t('woJobCards.cancelled', 'The job was cancelled.')
              : wo.status === 'completed' ? t('woJobCards.closed', 'The job is closed.')
              : step ? t('woJobCards.where', { n: step.n, title: t(`workflow.steps.${step.title_key || step.key}`, step.title), defaultValue: 'Now at step {{n}} of 7 · {{title}}' })
              : ''}
          </p>
        </div>
      </header>

      {next && (
        <div className="wojc-next">
          <span className="wojc-who">{next.who_key ? t(`workflow.who.${next.who_key}`, next.who) : '·'}</span>
          <span className="wojc-next-text">{t(`workflow.next.${next.key}`, { defaultValue: next.text, ...(next.params || {}) })}</span>
        </div>
      )}

      <ul className="wojc-list">
        {cards.map(c => {
          const stopped = !c.parent_job_card_id && !!c.stopped_at_inspection_at;
          const tone = jcTone(c.status);
          const tasks = c.tasks || [];
          const techs = [...new Set(tasks.map(x => x.mechanic_name).filter(Boolean))];
          if (!techs.length && c.mechanic_name) techs.push(c.mechanic_name);
          const jobNames = tasks.length ? tasks.map(x => x.job_name) : (c.items || []).map(i => i.name);
          const minutes = c.time?.minutes || 0;
          const running = c.time?.state === 'running';
          const qc = c.qc?.overall_result || (c.qc_passed_at ? 'passed' : null);
          return (
            <li key={c.id} className={`wojc-row${c.parent_job_card_id ? ' is-sub' : ''}`}>
              <div className="wojc-id">
                <span className="wojc-ico" aria-hidden="true"><Page width={16} height={16} /></span>
                <div className="wojc-name" title={`${c.job_card_number} · ${cardName(t, c)}`}>
                  <strong>{c.job_card_number}</strong>
                  <span>{cardName(t, c)}{c.department ? ` · ${t(`woJobCards.dept.${c.department}`, String(c.department).replace(/_/g, ' ').replace(/^\w/, x => x.toUpperCase()))}` : ''}</span>
                </div>
              </div>

              <div className="wojc-state">
                {stopped
                  ? <span className="wojc-pill is-stopped"><WarningTriangle width={12} height={12} /> {t('workflow.stopped_pill', 'Stopped at inspection')}</span>
                  : <span className="wojc-pill" style={{ background: tone.bg, color: tone.color }}>{jcLabel(t, c.status)}</span>}
              </div>

              <div className="wojc-meta">
                <span title={t('woJobCards.techs', 'Technicians')}>
                  <User width={13} height={13} /> {techs.length ? techs.join(', ') : <em>{t('woJobCards.no_tech', 'No technician yet')}</em>}
                </span>
                {jobNames.length > 0 && (
                  <span title={jobNames.join(', ')}><List width={13} height={13} /> {jobsText(t, jobNames)}</span>
                )}
                {(minutes > 0 || running) && (
                  <span className={running ? 'is-running' : ''}>
                    <Clock width={13} height={13} /> {hoursText(t, minutes)}{running ? ` · ${t('woJobCards.running', 'clock running')}` : ''}
                  </span>
                )}
                {qc && (
                  <span className={qc === 'passed' ? 'is-good' : 'is-bad'}>
                    <ShieldCheck width={13} height={13} /> {qc === 'passed' ? t('woJobCards.qc_passed', 'QC passed') : t('woJobCards.qc_failed', 'QC failed')}
                  </span>
                )}
                <span className="wojc-when">{t('woJobCards.opened', { when: fmtWhen(c.created_at), defaultValue: 'Opened {{when}}' })}</span>
              </div>

              {canOpen && (
                <button type="button" className="wojc-open" onClick={open}
                  aria-label={t('woJobCards.open_aria', { n: c.job_card_number, defaultValue: 'Open job card {{n}}' })}>
                  {t('woJobCards.open', 'Open')} <NavArrowRight width={14} height={14} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
