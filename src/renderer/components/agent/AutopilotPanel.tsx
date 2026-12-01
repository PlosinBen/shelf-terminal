import { useId, useRef, useState } from 'react';
import { DELEGATION as D, sameAgentView, type DelegationSnapshot } from '@shared/agent-delegation';
import { AUTOPILOT as A, type AutopilotParent, type AutopilotPermissions, type TaskControl } from '@shared/autopilot';
import { useDelegations, setTaskError } from '../../delegationStore';
import { emitAgent } from '../../events';
import { GearIcon, PauseIcon, PlayIcon } from '../icons';
import { AutopilotGrants } from './AutopilotGrants';
import { getProjectById } from '../../store';
import { autopilotTargetIssue, readAutopilotBranches, type AutopilotBranches } from './autopilot-branches';

function WorkerRow({ entry, busy, reportsOnly = false }: { entry: DelegationSnapshot; busy: boolean; reportsOnly?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const details = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const { spike, autopilot, delivery } = entry;
  if (!autopilot) return null;
  const name = spike.projectName;
  const { reports, ended, waiting, noticeError } = autopilot;
  const model = spike.available ? spike.currentModel : undefined;
  const agent = spike.displayName + (model ? ' (' + model + ')' : '');
  const progress = entry.progress.trim();
  const deliveryIssue = !reportsOnly && (delivery?.state === D.DELIVERY.UNKNOWN || delivery?.state === D.DELIVERY.FAILED);
  const hasDetails = !!(progress || reports.length || deliveryIssue || noticeError);
  if (!hasDetails && expanded) setExpanded(false);
  const heading = <>
    <span className="autopilot-worker-title" title={name + ' · ' + agent}>
      <strong>{name}</strong><span className="autopilot-worker-agent"> · {agent}</span>
    </span>
    {reports.length > 0 && <span className="autopilot-report-count">{reports.length} {reports.length === 1 ? 'report' : 'reports'}</span>}
  </>;
  const act = (action: typeof D.ACTION[keyof typeof D.ACTION], reportId?: string) =>
    emitAgent(D.EVENT.ACTION, { id: entry.id, action, reportId });
  const execution = spike.running ? 'Running' : 'Idle';
  const status = ended ? 'Delegation ended' : entry.intervening ? 'User intervention' : waiting ? 'Waiting' : !spike.available ? 'Unknown' : execution;
  return <section className="autopilot-worker" data-delegation-id={entry.id}>
    <div className="autopilot-worker-line">
      {hasDetails ? <button type="button" className="autopilot-worker-heading autopilot-worker-toggle" aria-expanded={expanded} aria-controls={details} onClick={() => setExpanded(!expanded)}>
        <span aria-hidden="true" className="autopilot-chevron">›</span>
        {heading}
      </button> : <div className="autopilot-worker-heading">{heading}</div>}
      {!reportsOnly && <span className="autopilot-worker-status">{status === execution && <span aria-hidden="true" className={'agent-status-dot ' + (spike.running ? 'running' : 'idle')}>●</span>} {status}</span>}
      {!reportsOnly && !ended && <button type="button" className="autopilot-intervention" disabled={waiting || busy}
        onClick={() => act(entry.intervening ? D.ACTION.RESUME : D.ACTION.INTERVENE)}>{entry.intervening ? 'End intervention' : 'Intervene'}</button>}
      {!reportsOnly && !ended && <button className="autopilot-row-action" aria-label={'Stop delegation for ' + name} title={'Stop delegation for ' + name}
        aria-haspopup="dialog" disabled={busy} onClick={() => dialog.current?.showModal()}>×</button>}
    </div>
    {hasDetails && <div className="autopilot-worker-detail" id={details} hidden={!expanded}>
      {progress && <div className="delegation-progress">{progress}</div>}
      {!reportsOnly && delivery?.state === D.DELIVERY.UNKNOWN && <div>Work delivery unconfirmed</div>}
      {!reportsOnly && delivery?.state === D.DELIVERY.FAILED && <div role="alert">Work delivery failed{delivery.error && ': ' + delivery.error}</div>}
      {noticeError && <div role="alert">{noticeError}</div>}
      {reports.map(r => <div className="autopilot-report" key={r.reportId}>
        <span>{r.summary}</span><button className="delegation-button" disabled={busy} onClick={() => act(D.ACTION.SEND_REPORT, r.reportId)}>Send this report</button>
      </div>)}
    </div>}
    {!reportsOnly && !ended && <dialog className="autopilot-stop-dialog" ref={dialog} aria-label={'Stop delegation for ' + name + '?'}>
      <strong>Stop delegation for {name}?</strong>
      <p>Current work will continue. Pending reports will stay available.</p>
      <form method="dialog"><button className="delegation-button" autoFocus>Cancel</button>
        <button className="delegation-button delegation-stop" onClick={() => act(D.ACTION.STOP)}>Stop delegation</button>
      </form>
    </dialog>}
  </section>;
}

export function AutopilotPanel({ owner, compact }: { owner: AutopilotParent; compact: boolean }) {
  const { tasks, entries, busy, taskErrors } = useDelegations();
  const owned = tasks.filter(t => sameAgentView(t.parent, owner.parent));
  const outgoing = entries.filter(e => e.autopilot && sameAgentView(e.main, owner.parent));
  const visible = outgoing.filter(e => e.autopilot!.reports.length || (!compact && !e.autopilot!.ended));
  const awaiting = owned.filter(t => !t.active && t.workers.length);
  const count = owned.reduce((total, task) => total + task.workers.length, 0);
  const [draft, setDraft] = useState<AutopilotPermissions | null>(null);
  const [lookup, setLookup] = useState<AutopilotBranches>({ status: 'loading' });
  const branchRequest = useRef(0);
  const branchesRequested = useRef(false);
  const [saving, setSaving] = useState(false);
  const [workersExpanded, setWorkersExpanded] = useState(true);
  const key = JSON.stringify([owner.parent.projectId, owner.parent.agentViewId]);
  const paused = owner.reportState === A.REPORT_STATE.PAUSED;
  const reportAction = paused ? 'Resume reports' : 'Pause reports';
  const gear = useRef<HTMLButtonElement>(null);
  const editor = useId();
  const workers = useId();
  const close = () => {
    ++branchRequest.current;
    branchesRequested.current = false;
    setLookup({ status: 'loading' });
    setDraft(null);
    gear.current?.focus();
  };
  async function loadBranches() {
    const request = ++branchRequest.current;
    branchesRequested.current = true;
    setLookup({ status: 'loading' });
    const project = getProjectById(owner.parent.projectId);
    const result: AutopilotBranches = project ? await readAutopilotBranches(project)
      : { status: 'failed', error: 'Parent project is unavailable.' };
    if (branchRequest.current === request) setLookup(result);
  }
  function changeDraft(value: AutopilotPermissions) {
    setDraft(value);
    if ((value.merge || value.close) && !branchesRequested.current) void loadBranches();
  }
  const targetIssue = draft && autopilotTargetIssue(draft, lookup);
  async function control(action: TaskControl) {
    setSaving(true);
    setTaskError(key);
    try { await window.shelfApi.autopilot.control(action); if (action.kind === A.CONTROL.PERMISSIONS) close(); }
    catch (error) { setTaskError(key, String(error)); }
    finally { setSaving(false); }
  }
  if (compact && !awaiting.length && !visible.length) return null;
  return <section className="autopilot-panel" aria-label="Autopilot">
    {!compact && <header className="autopilot-toolbar">
      <span className="autopilot-heading">
        {visible.length > 0 ? <button type="button" className="autopilot-list-toggle" aria-controls={workers}
          aria-expanded={workersExpanded} onClick={() => setWorkersExpanded(!workersExpanded)}>
          <span className="autopilot-chevron" aria-hidden="true">›</span><strong>Autopilot</strong>
        </button> : <strong>Autopilot</strong>}
        {paused && <span>Reports paused</span>}
        {owner.reportState === A.REPORT_STATE.WAITING && <span title="Reports resume after 10 continuous seconds of idle time">Waiting for idle</span>}
      </span>
      <small className="autopilot-facts">
        <span>Fast-forward merge <b>{owner.grants.merge ? owner.grants.target : 'Off'}</b></span>
        <span>Worktree cleanup <b>{owner.grants.close ? 'On · ' + owner.grants.target : 'Off'}</b></span>
      </small>
      <span className="autopilot-tools">
        <span>{count} {count === 1 ? 'worker' : 'workers'}</span>
        <span className="autopilot-tool"><button className="autopilot-row-action" aria-label={reportAction} aria-disabled={saving}
          onClick={() => { if (!saving) void control({ kind: paused ? A.CONTROL.RESUME_DELIVERY : A.CONTROL.PAUSE_DELIVERY, parent: owner.parent }); }}>
          {paused ? <PlayIcon size={16} /> : <PauseIcon size={16} />}
        </button><span role="tooltip">{reportAction}</span></span>
        <span className="autopilot-tool"><button ref={gear} className="autopilot-row-action" aria-label="Autopilot permissions" aria-controls={editor} aria-expanded={!!draft} aria-disabled={saving}
          onClick={() => { if (saving) return; setTaskError(key); if (draft) close(); else changeDraft(owner.grants); }}><GearIcon size={16} /></button>
          {!draft && <span role="tooltip">Autopilot permissions</span>}</span>
      </span>
    </header>}
    {taskErrors[key] && <div className="delegation-error" role="alert">{taskErrors[key]}</div>}
    {!compact && <div id={editor} hidden={!draft}>{draft && <form className="autopilot-editor" onSubmit={e => { e.preventDefault(); if (!saving && !targetIssue) void control({ kind: A.CONTROL.PERMISSIONS, parent: owner.parent, grants: draft }); }}>
      <AutopilotGrants value={draft} change={changeDraft} disabled={saving} lookup={lookup} retry={loadBranches} />
      <div className="autopilot-editor-actions">
        <button type="submit" className="delegation-button" disabled={saving || !!targetIssue}>Save permissions</button>
        <button type="button" className="delegation-button" disabled={saving} onClick={() => { setTaskError(key); close(); }}>Cancel</button>
      </div>
    </form>}</div>}
    {awaiting.map(t => <div key={t.id} className="autopilot-notice">Awaiting resume · {t.goal}
      <button disabled={saving} onClick={() => void control({ kind: A.CONTROL.RESUME, taskId: t.id })}>Resume task</button></div>)}
    {visible.length > 0 && <div id={workers} hidden={!compact && !workersExpanded}>
      {visible.map(entry => <WorkerRow key={entry.id} entry={entry} busy={busy.includes(entry.id)} reportsOnly={compact} />)}
    </div>}
  </section>;
}
