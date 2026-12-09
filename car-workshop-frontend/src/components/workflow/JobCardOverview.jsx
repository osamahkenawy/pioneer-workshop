/**
 * JobCardOverview — the top of the job card page (9 Dec 2026: "the job card
 * is very poor, enhance the UI").
 *
 * One look at the job: the seven steps as a progress bar with the current
 * one lit, who acts next and what to do, four tiles (jobs with a technician,
 * parts issued, time on the job, quality check) and the jobs themselves with
 * their technician and state. Everything comes from the workflow payload the
 * page already loads (lib/workflow.js): steps, next, job_cards[].tasks /
 * parts / time / qc. The detailed steps follow underneath (JobCardWorkflow).
 */
import { useTranslation } from 'react-i18next';
import { Check, Group, Package, Timer, ShieldCheck, User, Wrench, ArrowRight, WarningTriangle } from 'iconoir-react';
import './JobCardOverview.css';

const fmtMin = m => {
  const v = Math.max(0, Math.round(Number(m) || 0));
  const h = Math.floor(v / 60);
  return h ? `${h}h ${String(v % 60).padStart(2, '0')}m` : `${v}m`;
};

const TASK_TONE = { open: 'idle', in_progress: 'run', paused: 'pause', done: 'done' };

export default function JobCardOverview({ wf, onAssign, canAssign = false, onOpenParts }) {
  const { t } = useTranslation();
  if (!wf) return null;
  const steps = wf.steps || [];
  const cards = (wf.job_cards || []).filter(c => c.status !== 'cancelled');
  const tasks = cards.flatMap(c => (c.tasks || []).map(x => ({ ...x, job_card_number: c.job_card_number })));
  const withTech = tasks.filter(x => x.mechanic_id).length;
  const parts = cards.flatMap(c => c.parts || []);
  const partsIssued = parts.filter(p => p.status === 'issued' || Number(p.quantity_issued) >= Number(p.quantity_requested)).length;
  const minutes = cards.reduce((a, c) => a + (Number(c.time?.minutes) || 0), 0);
  const running = cards.flatMap(c => c.time?.running || []);
  const qc = cards.map(c => c.qc).find(Boolean);
  const qcState = qc ? (qc.overall_result === 'failed' ? 'fail' : 'pass') : null;
  const current = steps.find(s => s.state === 'current');
  const doneN = steps.filter(s => s.state === 'done').length;
  const next = wf.next;

  const tiles = [
    {
      key: 'jobs', Icon: Group,
      value: tasks.length ? `${withTech}/${tasks.length}` : '—',
      label: t('jco.jobs', 'Jobs with a technician'),
      tone: !tasks.length ? 'muted' : withTech === tasks.length ? 'good' : 'warn',
      action: canAssign && tasks.length && withTech < tasks.length ? { text: t('jco.assign', 'Assign'), fn: onAssign } : null,
    },
    {
      key: 'parts', Icon: Package,
      value: parts.length ? `${partsIssued}/${parts.length}` : '—',
      label: parts.length ? t('jco.parts_issued', 'Parts issued by the Store') : t('jco.no_parts', 'No parts requested'),
      tone: !parts.length ? 'muted' : partsIssued === parts.length ? 'good' : 'warn',
      action: parts.length && onOpenParts ? { text: t('jco.see_parts', 'See parts'), fn: onOpenParts } : null,
    },
    {
      key: 'time', Icon: Timer,
      value: minutes ? fmtMin(minutes) : '—',
      label: running.length
        ? t('jco.running', 'Clock running · {{names}}', { names: running.map(r => String(r.mechanic_name || '').split(' ')[0]).join(', ') })
        : t('jco.time', 'Time on the job'),
      tone: running.length ? 'run' : minutes ? 'good' : 'muted',
    },
    {
      key: 'qc', Icon: ShieldCheck,
      value: qcState === 'pass' ? t('jco.pass', 'Pass') : qcState === 'fail' ? t('jco.fail', 'Fail') : '—',
      label: t('jco.qc', 'Quality check'),
      tone: qcState === 'pass' ? 'good' : qcState === 'fail' ? 'bad' : 'muted',
    },
  ];

  return (
    <section className="jco">
      {/* The seven steps */}
      <div className="jco-steps-wrap">
        <div className="jco-steps-top">
          <span className="jco-steps-title">{t('jco.progress', 'Progress')}</span>
          <span className="jco-steps-count">{t('jco.step_of', 'Step {{n}} of {{total}}', { n: current?.n || Math.min(steps.length, doneN + 1), total: steps.length || 7 })}</span>
        </div>
        <ol className="jco-steps">
          {steps.map(s => (
            <li key={s.key} className={`jco-step is-${s.state}`} title={s.summary || ''}>
              <span className="jco-dot">{s.state === 'done' ? <Check width={14} height={14} strokeWidth={2.6} /> : s.n}</span>
              <span className="jco-step-label">{t(`workflow.step.${s.title_key || s.key}`, s.title)}</span>
            </li>
          ))}
        </ol>
        {current?.summary && <p className="jco-now"><b>{t(`workflow.step.${current.title_key || current.key}`, current.title)}:</b> {current.summary}</p>}
      </div>

      {/* Who acts next */}
      {next?.text && (
        <div className={`jco-next${next.key === 'closed' ? ' is-closed' : ''}`}>
          <span className="jco-next-icon"><ArrowRight width={18} height={18} /></span>
          <div>
            <div className="jco-next-who">{next.who ? t('jco.next_who', 'Next · {{who}}', { who: next.who }) : t('jco.next', 'Next')}</div>
            <div className="jco-next-text">{next.text}</div>
          </div>
        </div>
      )}

      {/* Tiles */}
      <div className="jco-tiles">
        {tiles.map(({ key, Icon, value, label, tone, action }) => (
          <div key={key} className={`jco-tile is-${tone}`}>
            <span className="jco-tile-icon"><Icon width={18} height={18} /></span>
            <div className="jco-tile-body">
              <div className="jco-tile-value">{value}</div>
              <div className="jco-tile-label">{label}</div>
            </div>
            {action && <button type="button" className="jco-tile-btn" onClick={action.fn}>{action.text}</button>}
          </div>
        ))}
      </div>

      {/* The jobs and their technicians */}
      {tasks.length > 0 && (
        <div className="jco-jobs">
          <div className="jco-jobs-head">
            <span><Wrench width={15} height={15} /> {t('jco.jobs_title', 'Jobs on this job card')}</span>
            {canAssign && <button type="button" className="jco-link" onClick={onAssign}>{t('jco.manage_techs', 'Technicians')} →</button>}
          </div>
          <table className="jco-table">
            <thead>
              <tr>
                <th>#</th>
                <th>{t('jco.col_job', 'Job')}</th>
                <th>{t('jco.col_tech', 'Technician')}</th>
                <th>{t('jco.col_state', 'State')}</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((x, i) => (
                <tr key={x.id}>
                  <td className="jco-n">{i + 1}</td>
                  <td className="jco-job">{x.job_name}{cards.length > 1 && <span className="jco-sub">{x.job_card_number}</span>}</td>
                  <td>{x.mechanic_name
                    ? <span className="jco-tech"><User width={13} height={13} /> {x.mechanic_name}</span>
                    : <span className="jco-tech is-none"><WarningTriangle width={13} height={13} /> {t('jco.no_tech', 'Not assigned')}</span>}</td>
                  <td><span className={`jco-pill is-${TASK_TONE[x.status] || 'idle'}`}>{{
                    open: t('jco.st_open', 'Not started'), in_progress: t('jco.st_run', 'In progress'),
                    paused: t('jco.st_pause', 'Paused'), done: t('jco.st_done', 'Finished'),
                  }[x.status] || x.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
