/**
 * DigitalInspection — the vehicle health check on the tablet (WS2 2A.4.1-2A.4.3).
 * /work-orders/:id/digital-inspection, from the job card workflow (Step 4)
 * and the technician's job page.
 *
 * The checklist comes from the template chosen for the car when the
 * inspection starts (routes/dvi.js). Each line: Good / Needs attention /
 * Urgent, Pass / Fail, or a measurement the server rates green, amber or red
 * from the template's limits (nobody picks a colour for a number). Amber and
 * red lines carry a recommendation, and photos and video (lib/dviUpload.js
 * queues them on the tablet and resumes after a dropped connection).
 *
 * Completed: the advisor sends the customer the link (WhatsApp / SMS /
 * e-mail / copy), and sees each flagged line's decision. A decision given in
 * person or by phone is recorded here with the customer's name. Approved lines
 * go to the technical report as jobs; declined ones become reminders.
 *
 * Words: t('dvi.*', 'English default').
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Camera, VideoCamera, Trash, Check, Whatsapp, SendMail, Copy, ChatBubble, Refresh } from 'iconoir-react';
import api from '../lib/api';
import { enqueue, queued, onQueueChange, run, discard } from '../lib/dviUpload';
import './DigitalInspection.css';
import { serverTime } from '../lib/serverTime';

const fmt = d => (d ? serverTime(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
const fmtDay = d => (d ? serverTime(d).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '');
const RATING_LABEL = t => ({ green: t('dvi.green', 'Good'), amber: t('dvi.amber', 'Needs attention'), red: t('dvi.red', 'Urgent'), na: t('dvi.na', 'Not checked') });
const limitsText = (t, rule) => {
  if (!rule || rule.green == null) return '';
  const op = rule.direction === 'lower' ? '≤' : '≥';
  return t('dvi.limits', 'Green {{op}} {{g}}, amber {{op}} {{a}} {{unit}}', { op, g: rule.green, a: rule.amber, unit: rule.unit || '' });
};

export default function DigitalInspection() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const RL = RATING_LABEL(t);
  const [phase, setPhase] = useState('loading');
  const [wo, setWo] = useState(null);
  const [ins, setIns] = useState(null);
  const [you, setYou] = useState({});
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState('');
  const [flagIds, setFlagIds] = useState([]);
  const [queue, setQueue] = useState([]);
  const [history, setHistory] = useState({});
  const [drafts, setDrafts] = useState({});
  const timers = useRef({});
  const draftsRef = useRef({});

  const load = useCallback(async () => {
    const r = await api.get(`/dvi?work_order_id=${encodeURIComponent(id)}`);
    if (!r?.success) { setPhase(r?.status === 404 ? 'notfound' : 'error'); setMsg({ kind: 'bad', text: r?.message }); return; }
    if (!r.data) { setWo(r.work_order); setYou(r.you || {}); setIns(null); setPhase('none'); return; }
    setIns(r.data); setWo(r.data.work_order); setYou(r.data.you || {}); setPhase('ready');
  }, [id]);
  useEffect(() => { load(); }, [load]);

  // Earlier readings of this car, for the trend next to each measurement.
  useEffect(() => {
    if (!ins?.vehicle_id || !you.can_send) return;
    api.get(`/dvi/history?vehicle_id=${ins.vehicle_id}`).then(r => {
      if (!r?.success) return;
      const by = {};
      for (const h of r.data) if (h.work_order_number !== ins.work_order.work_order_number) by[`${h.item_key}|${h.position}`] = h;
      setHistory(by);
    });
  }, [ins?.vehicle_id, ins?.work_order?.work_order_number, you.can_send]);

  // The upload queue for this inspection.
  useEffect(() => {
    if (!ins?.id) return undefined;
    queued(ins.id).then(setQueue);
    run();
    return onQueueChange((items, extra) => {
      setQueue(items.filter(i => i.inspection_id === ins.id));
      if (extra?.done?.inspection_id === ins.id && extra.done.media) {
        setIns(prev => (prev && !prev.media.some(m => m.id === extra.done.media.id) ? { ...prev, media: [...prev.media, extra.done.media] } : prev));
      }
    });
  }, [ins?.id]);

  const start = async () => {
    setBusy('start'); setMsg(null);
    const r = await api.post('/dvi', { work_order_id: Number(id) });
    setBusy('');
    if (r?.success) { setIns(r.data); setYou(r.data.you || {}); setPhase('ready'); }
    else setMsg({ kind: 'bad', text: r?.message || t('dvi.err_start', 'Could not start the inspection.') });
  };

  const save = useCallback(async (changes) => {
    const r = await api.put(`/dvi/${ins.id}/results`, { results: changes });
    if (!r?.success) { setMsg({ kind: 'bad', text: r?.message || t('dvi.err_save', 'Not saved. Check the connection.') }); if (r?.result_id) setFlagIds([r.result_id]); return; }
    setIns(prev => ({ ...prev, results: prev.results.map(x => r.data.find(y => y.id === x.id) || x), summary: r.summary }));
    setFlagIds(f => f.filter(x => !changes.some(c => c.id === x)));
  }, [ins?.id, t]);

  /** Typing: keep it locally and save after a pause; buttons save at once. */
  const edit = (row, patch, delay = 0) => {
    draftsRef.current = { ...draftsRef.current, [row.id]: { ...(draftsRef.current[row.id] || {}), ...patch } };
    setDrafts(draftsRef.current);
    clearTimeout(timers.current[row.id]);
    timers.current[row.id] = setTimeout(async () => {
      const { [row.id]: mine, ...rest } = draftsRef.current;
      if (!mine) return;
      await save([{ id: row.id, ...mine }]);
      // Keep anything typed while it was saving.
      if (draftsRef.current[row.id] === mine) { draftsRef.current = { ...rest, ...Object.fromEntries(Object.entries(draftsRef.current).filter(([k]) => k !== String(row.id))) }; setDrafts(draftsRef.current); }
    }, delay);
  };

  const complete = async () => {
    setBusy('complete'); setMsg(null);
    const r = await api.patch(`/dvi/${ins.id}/complete`);
    setBusy('');
    if (r?.success) { setIns(r.data); setMsg({ kind: 'good', text: t('dvi.completed_ok', 'Inspection completed.') }); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    else { setMsg({ kind: 'bad', text: r?.message }); setFlagIds(r?.result_ids || []); if (r?.result_ids?.[0]) document.getElementById(`dvi-row-${r.result_ids[0]}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  };
  const reopen = async () => {
    setBusy('reopen');
    const r = await api.patch(`/dvi/${ins.id}/reopen`);
    setBusy('');
    if (r?.success) setIns(r.data); else setMsg({ kind: 'bad', text: r?.message });
  };

  const addMedia = async (row, files) => {
    for (const file of files) {
      try { await enqueue({ inspectionId: ins.id, resultId: row.id, file }); }
      catch { setMsg({ kind: 'bad', text: t('dvi.err_file', 'That file could not be read.') }); }
    }
  };
  const removeMedia = async (m) => {
    if (!window.confirm(t('dvi.confirm_remove', 'Remove this photo or video?'))) return;
    const r = await api.delete(`/dvi/${ins.id}/media/${m.id}`);
    if (r?.success) setIns(prev => ({ ...prev, media: prev.media.filter(x => x.id !== m.id) }));
    else setMsg({ kind: 'bad', text: r?.message });
  };

  if (phase === 'loading') return <div className="dvi-page"><div className="dvi-card">{t('dvi.loading', 'Loading…')}</div></div>;
  if (phase === 'notfound' || phase === 'error') {
    return <div className="dvi-page"><div className="dvi-card dvi-bad">{msg?.text || t('dvi.not_found', 'Work order not found.')}</div></div>;
  }

  const header = (
    <div className="dvi-top">
      <button type="button" className="dvi-btn ghost" onClick={() => navigate(-1)}><ArrowLeft width={16} height={16} /> {t('dvi.back', 'Back')}</button>
      <div className="dvi-title">
        <h1>{t('dvi.title', 'Vehicle health check')}</h1>
        <div className="dvi-sub">
          <span dir="ltr">{wo?.plate_number || '—'}</span> · <span dir="ltr">{wo?.work_order_number}</span>
          {wo?.make && <> · {[wo.year, wo.make, wo.model].filter(Boolean).join(' ')}</>}
        </div>
      </div>
    </div>
  );

  if (phase === 'none') {
    return (
      <div className="dvi-page">
        {header}
        <div className="dvi-card">
          <p>{t('dvi.not_started', 'No health check yet. The checklist is chosen for this car (body type, powertrain and job type) when you start.')}</p>
          {msg && <p className={`dvi-msg ${msg.kind}`}>{msg.text}</p>}
          {you.can_write && <button type="button" className="dvi-btn primary" disabled={busy === 'start'} onClick={start}>{t('dvi.start', 'Start the health check')}</button>}
        </div>
      </div>
    );
  }

  const done = ins.status === 'completed';
  const writable = you.can_write && !done;
  const s = ins.summary || {};
  const sections = [];
  for (const r of ins.results) {
    let sec = sections[sections.length - 1];
    if (!sec || sec.title !== r.section_title) { sec = { title: r.section_title, rows: [] }; sections.push(sec); }
    sec.rows.push(r);
  }
  const flagged = ins.results.filter(r => r.decision);

  return (
    <div className="dvi-page">
      {header}

      <div className="dvi-card dvi-summary">
        <div className="dvi-tpl">
          {ins.template?.name} · v{ins.template?.version}
          {ins.template?.interim && <span className="dvi-tag warn" title={t('dvi.interim_hint', 'A generic checklist until the WS1 standard is agreed')}>{t('dvi.interim', 'Interim checklist')}</span>}
          <span className={`dvi-tag ${done ? 'good' : 'warn'}`}>{done ? t('dvi.state_done', 'Completed') : t('dvi.state_draft', 'In progress')}</span>
        </div>
        <div className="dvi-counts">
          <span className="dvi-count red">{s.red || 0} {RL.red}</span>
          <span className="dvi-count amber">{s.amber || 0} {RL.amber}</span>
          <span className="dvi-count green">{s.green || 0} {RL.green}</span>
          {!done && <span className="dvi-count">{t('dvi.mandatory_left', '{{n}} mandatory left', { n: s.missing_mandatory || 0 })}</span>}
          {queue.length > 0 && <span className="dvi-count">{t('dvi.uploading', '{{n}} uploading', { n: queue.length })}</span>}
        </div>
        {done && <p className="dvi-note">{t('dvi.completed_by', 'Completed by {{name}} on {{date}}.', { name: ins.completed_by_name || '—', date: fmt(ins.completed_at) })}</p>}
        {msg && <p className={`dvi-msg ${msg.kind}`} role="status">{msg.text}</p>}
      </div>

      {done && you.can_send && <SharePanel t={t} ins={ins} setIns={setIns} setMsg={setMsg} />}
      {done && flagged.length > 0 && <Decisions t={t} ins={ins} setIns={setIns} canRecord={you.can_send} setMsg={setMsg} RL={RL} />}

      {sections.map(sec => (
        <section key={sec.title} className="dvi-card">
          <h2 className="dvi-h2">{sec.title}</h2>
          {sec.rows.map(row => (
            <Row key={row.id} t={t} RL={RL} row={{ ...row, ...(drafts[row.id] ? { _draft: drafts[row.id] } : {}) }} writable={writable}
              flagged={flagIds.includes(row.id)} edit={edit} save={save}
              media={ins.media.filter(m => m.result_id === row.id)} queue={queue.filter(q => q.result_id === row.id)}
              insId={ins.id} addMedia={addMedia} removeMedia={removeMedia} history={history[`${row.item_key}|${row.position}`]} />
          ))}
        </section>
      ))}

      <div className="dvi-bar">
        {writable && (
          <button type="button" className="dvi-btn primary" disabled={busy === 'complete' || Object.keys(drafts).length > 0} onClick={complete}>
            <Check width={16} height={16} /> {t('dvi.complete', 'Complete the health check')}
          </button>
        )}
        {done && you.can_write && !flagged.some(r => r.decision !== 'pending') && (
          <button type="button" className="dvi-btn ghost" disabled={busy === 'reopen'} onClick={reopen}>{t('dvi.reopen', 'Reopen to change it')}</button>
        )}
        {done && <Link className="dvi-btn ghost" to={`/work-orders/${wo.id}/technical-inspection`}>{t('dvi.to_report', 'Technical report')}</Link>}
      </div>
    </div>
  );
}

function Row({ t, RL, row, writable, flagged, edit, save, media, queue, insId, addMedia, removeMedia, history }) {
  const d = row._draft || {};
  const value = d.value !== undefined ? d.value : (row.check_type === 'measurement' ? (row.value_num ?? '') : (row.value_text ?? ''));
  const note = d.note !== undefined ? d.note : (row.note ?? '');
  const rec = d.recommendation !== undefined ? d.recommendation : (row.recommendation ?? '');
  const showRec = ['amber', 'red'].includes(row.rating);
  const photoRef = useRef(null), videoRef = useRef(null);
  const choice = (val, label, tone) => (
    <button type="button" className={`dvi-choice ${tone}${row.value_text === val && row.rating !== 'na' ? ' on' : ''}`} disabled={!writable}
      onClick={() => save([{ id: row.id, value: val }])}>{label}</button>
  );
  return (
    <div id={`dvi-row-${row.id}`} className={`dvi-row${flagged ? ' flagged' : ''}${row.rating ? ` r-${row.rating}` : ''}`}>
      <div className="dvi-row-head">
        <span className="dvi-label">{row.label}{row.mandatory && <span className="dvi-req" title={t('dvi.mandatory', 'Mandatory')}> *</span>}</span>
        {row.rating && <span className={`dvi-rating ${row.rating}`}>{RL[row.rating]}</span>}
        {row.decision && <span className={`dvi-tag ${row.decision === 'approved' ? 'good' : row.decision === 'declined' ? 'bad' : 'warn'}`}>
          {row.decision === 'approved' ? t('dvi.approved', 'Approved') : row.decision === 'declined' ? t('dvi.declined', 'Declined') : t('dvi.pending', 'Awaiting customer')}</span>}
      </div>

      <div className="dvi-inputs">
        {row.check_type === 'condition' && <>{choice('good', RL.green, 'green')}{choice('attention', RL.amber, 'amber')}{choice('urgent', RL.red, 'red')}</>}
        {row.check_type === 'pass_fail' && <>{choice('pass', t('dvi.pass', 'Pass'), 'green')}{choice('fail', t('dvi.fail', 'Fail'), 'red')}</>}
        {row.check_type === 'measurement' && (
          <label className="dvi-measure">
            <input type="number" inputMode="decimal" step="any" dir="ltr" value={value} disabled={!writable}
              onChange={e => edit(row, { value: e.target.value }, 900)} aria-label={row.label} />
            <span>{row.unit}</span>
            <small>{limitsText(t, row.rule)}</small>
          </label>
        )}
        {row.check_type === 'note' && (
          <textarea rows={2} value={value} disabled={!writable} maxLength={500} onChange={e => edit(row, { value: e.target.value }, 1200)} />
        )}
        {row.check_type !== 'note' && writable && (
          <button type="button" className={`dvi-choice na${row.rating === 'na' ? ' on' : ''}`} onClick={() => save([{ id: row.id, na: true }])}>{RL.na}</button>
        )}
      </div>
      {history && (
        <div className="dvi-hist">{t('dvi.last_visit', 'Last visit ({{date}}): {{v}}', { date: fmtDay(history.completed_at), v: `${history.value_num ?? history.value_text ?? '—'} ${history.unit || ''}` })}
          {history.rating && <span className={`dvi-dot ${history.rating}`} />}</div>
      )}

      {(showRec || row.rating === 'na' || note || writable) && row.check_type !== 'note' && (
        <div className="dvi-extra">
          {showRec && (
            <label>{t('dvi.recommendation', 'Recommendation (the customer sees this)')}
              <input type="text" value={rec} maxLength={300} disabled={!writable} onChange={e => edit(row, { recommendation: e.target.value }, 1200)} /></label>
          )}
          {(writable || note) && (
            <label>{row.rating === 'na' ? t('dvi.why_na', 'Why was it not checked?') : t('dvi.note', 'Note')}
              <input type="text" value={note} maxLength={1000} disabled={!writable} onChange={e => edit(row, { note: e.target.value }, 1200)} /></label>
          )}
        </div>
      )}

      {(media.length > 0 || queue.length > 0 || (writable && row.check_type !== 'note')) && (
        <div className="dvi-media">
          {media.map(m => (
            <div key={m.id} className="dvi-thumb">
              <a href={`/api/dvi/${insId}/media/${m.id}`} target="_blank" rel="noreferrer">
                {m.has_thumb ? <img src={`/api/dvi/${insId}/media/${m.id}?thumb=1`} alt="" loading="lazy" /> : <span className="dvi-ph">{m.kind === 'video' ? '▶' : '🖼'}</span>}
                {m.kind === 'video' && <span className="dvi-play">▶</span>}
              </a>
              {writable && <button type="button" className="dvi-x" aria-label={t('dvi.remove', 'Remove')} onClick={() => removeMedia(m)}><Trash width={12} height={12} /></button>}
            </div>
          ))}
          {queue.map(q => (
            <div key={q.client_id} className={`dvi-thumb pending ${q.state}`} title={q.error || ''}>
              {q.thumb ? <img src={q.thumb} alt="" /> : <span className="dvi-ph">{q.kind === 'video' ? '▶' : '🖼'}</span>}
              <span className="dvi-progress">{q.state === 'refused' ? '!' : `${Math.round((q.sent / q.size) * 100)}%`}</span>
              {q.state === 'refused' && <button type="button" className="dvi-x" onClick={() => discard(q.client_id)} aria-label={t('dvi.remove', 'Remove')}><Trash width={12} height={12} /></button>}
            </div>
          ))}
          {writable && row.check_type !== 'note' && <>
            <button type="button" className="dvi-media-btn" onClick={() => photoRef.current?.click()}><Camera width={16} height={16} /> {t('dvi.photo', 'Photo')}</button>
            <button type="button" className="dvi-media-btn" onClick={() => videoRef.current?.click()}><VideoCamera width={16} height={16} /> {t('dvi.video', 'Video')}</button>
            <input ref={photoRef} type="file" accept="image/*" capture="environment" multiple hidden onChange={e => { addMedia(row, [...e.target.files]); e.target.value = ''; }} />
            <input ref={videoRef} type="file" accept="video/*" capture="environment" hidden onChange={e => { addMedia(row, [...e.target.files]); e.target.value = ''; }} />
          </>}
        </div>
      )}
      {queue.some(q => q.state === 'refused') && <p className="dvi-msg bad">{queue.find(q => q.state === 'refused').error}</p>}
    </div>
  );
}

function SharePanel({ t, ins, setIns, setMsg }) {
  const [busy, setBusy] = useState('');
  const sh = ins.share || {};
  const send = async (channel) => {
    setBusy(channel);
    // WhatsApp: open the window first, so the browser does not block it.
    const win = channel === 'whatsapp' ? window.open('', '_blank') : null;
    const r = await api.post(`/dvi/${ins.id}/share`, { channel });
    setBusy('');
    if (!r?.success) { win?.close(); setMsg({ kind: 'bad', text: r?.message }); return; }
    if (r.data) setIns(r.data);
    if (channel === 'whatsapp' && r.whatsapp_url) { if (win) win.location = r.whatsapp_url; else window.open(r.whatsapp_url, '_blank'); }
    if (channel === 'link' && r.url) { try { await navigator.clipboard.writeText(r.url); } catch { /* shown below */ } }
    setMsg({ kind: r.sms_stub ? 'bad' : 'good', text: r.message || (channel === 'link' ? t('dvi.copied', 'Link copied.') : t('dvi.sent', 'Sent.')) });
  };
  return (
    <div className="dvi-card">
      <h2 className="dvi-h2">{t('dvi.send_title', 'Send to the customer')}</h2>
      <p className="dvi-note">
        {sh.shared_at ? t('dvi.shared', 'Sent by {{via}} on {{date}}.', { via: sh.shared_via, date: fmt(sh.shared_at) }) : t('dvi.not_shared', 'Not sent yet.')}
        {' '}{sh.expires_at && (sh.expired ? t('dvi.link_expired', 'The link has expired: send it again for a new period.') : t('dvi.link_until', 'The link works until {{date}}.', { date: fmt(sh.expires_at) }))}
      </p>
      <div className="dvi-row-btns">
        <button type="button" className="dvi-btn wa" disabled={!!busy} onClick={() => send('whatsapp')}><Whatsapp width={16} height={16} /> WhatsApp</button>
        <button type="button" className="dvi-btn ghost" disabled={!!busy} onClick={() => send('sms')}><ChatBubble width={16} height={16} /> SMS</button>
        <button type="button" className="dvi-btn ghost" disabled={!!busy} onClick={() => send('email')}><SendMail width={16} height={16} /> {t('dvi.email', 'E-mail')}</button>
        <button type="button" className="dvi-btn ghost" disabled={!!busy} onClick={() => send('link')}><Copy width={16} height={16} /> {t('dvi.copy', 'Copy link')}</button>
      </div>
      {sh.url && <p className="dvi-note dvi-url" dir="ltr">{sh.url}</p>}
    </div>
  );
}

function Decisions({ t, ins, setIns, canRecord, setMsg, RL }) {
  const rows = ins.results.filter(r => r.decision);
  const pending = rows.filter(r => r.decision === 'pending');
  const [pick, setPick] = useState({});
  const [name, setName] = useState('');
  const [channel, setChannel] = useState('in_person');
  const [busy, setBusy] = useState(false);
  const record = async () => {
    setBusy(true);
    const r = await api.post(`/dvi/${ins.id}/decide`, { decisions: pick, name, channel });
    setBusy(false);
    if (!r?.success) { setMsg({ kind: 'bad', text: r?.message }); return; }
    setIns(r.data); setPick({});
    setMsg({ kind: 'good', text: t('dvi.recorded', '{{a}} approved (added to the technical report), {{d}} declined (reminders set).', { a: r.approved, d: r.declined }) });
  };
  const via = { whatsapp: 'WhatsApp', sms: 'SMS', email: t('dvi.email', 'E-mail'), link: t('dvi.via_link', 'the link'), in_person: t('dvi.in_person', 'in person'), phone: t('dvi.phone', 'phone') };
  return (
    <div className="dvi-card">
      <h2 className="dvi-h2">{t('dvi.decisions', "The customer's decisions")} <span className="dvi-note">{t('dvi.decisions_count', '{{n}} of {{all}} decided', { n: rows.length - pending.length, all: rows.length })}</span></h2>
      <table className="dvi-table">
        <tbody>
          {rows.map(r => (
            <tr key={r.id}>
              <td><span className={`dvi-dot ${r.rating}`} title={RL[r.rating]} /> {r.recommendation || r.label}<div className="dvi-note">{r.label}</div></td>
              <td>
                {r.decision === 'pending' ? (canRecord ? (
                  <span className="dvi-seg">
                    <button type="button" className={pick[r.id] === 'approved' ? 'on good' : ''} onClick={() => setPick(p => ({ ...p, [r.id]: 'approved' }))}>{t('dvi.approve', 'Approve')}</button>
                    <button type="button" className={pick[r.id] === 'declined' ? 'on bad' : ''} onClick={() => setPick(p => ({ ...p, [r.id]: 'declined' }))}>{t('dvi.decline', 'Decline')}</button>
                  </span>
                ) : <span className="dvi-tag warn">{t('dvi.pending', 'Awaiting customer')}</span>) : (
                  <span>
                    <span className={`dvi-tag ${r.decision === 'approved' ? 'good' : 'bad'}`}>{r.decision === 'approved' ? t('dvi.approved', 'Approved') : t('dvi.declined', 'Declined')}</span>
                    <div className="dvi-note">{t('dvi.decided_by', '{{name}}, {{via}}, {{date}}', { name: r.decided_by_name || '—', via: via[r.decided_via] || r.decided_via, date: fmt(r.decided_at) })}</div>
                    {r.decision === 'approved' && r.added_to_report && <div className="dvi-note">{t('dvi.on_report', 'On the technical report: price it on the estimate.')}</div>}
                    {r.decision === 'declined' && r.reminder_id && <div className="dvi-note">{t('dvi.reminder_set', 'Reminder set.')}</div>}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {canRecord && pending.length > 0 && Object.keys(pick).length > 0 && (
        <div className="dvi-record">
          <select value={channel} onChange={e => setChannel(e.target.value)}>
            <option value="in_person">{t('dvi.in_person_opt', 'Decided in person')}</option>
            <option value="phone">{t('dvi.phone_opt', 'Decided by phone')}</option>
          </select>
          <input type="text" placeholder={t('dvi.customer_name', "Customer's name")} value={name} onChange={e => setName(e.target.value)} maxLength={150} />
          <button type="button" className="dvi-btn primary" disabled={busy || name.trim().length < 2} onClick={record}>{t('dvi.record', 'Record {{n}} decision(s)', { n: Object.keys(pick).length })}</button>
        </div>
      )}
      <button type="button" className="dvi-btn ghost sm" onClick={async () => { const r = await api.get(`/dvi?work_order_id=${ins.work_order_id}`); if (r?.data) setIns(r.data); }}>
        <Refresh width={14} height={14} /> {t('dvi.refresh', 'Refresh')}
      </button>
    </div>
  );
}
