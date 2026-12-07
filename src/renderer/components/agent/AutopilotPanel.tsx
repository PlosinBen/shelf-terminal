import { useId, useRef, useState } from 'react';
import { tabFieldScope } from '../../utils/workspace-tab';
import { DELEGATION as D, sameAgentView, type DelegationSnapshot } from '@shared/agent-delegation';
import { AUTOPILOT as A, type AutopilotParent, type AutopilotPermissions, type TaskControl } from '@shared/autopilot';
import { isAgentProvider, providerLabel } from '@shared/agent-providers';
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
  const { reports, ended, waiting, initError, noticeError } = autopilot;
  const model = spike.available ? spike.currentModel : undefined;
  const provider = isAgentProvider(spike.provider) ? providerLabel(spike.provider) : spike.provider;
  const agent = provider && provider !== spike.displayName ? spike.displayName + ' · ' + provider : spike.displayName;
  const progress = entry.progress.trim();
  const deliveryIssue = !reportsOnly && (delivery?.state === D.DELIVERY.UNKNOWN || delivery?.state === D.DELIVERY.FAILED);
  const hasDetails = !!(progress || reports.length || deliveryIssue || initError || noticeError);
  if (!hasDetails && expanded) setExpanded(false);
  const act = (action: typeof D.ACTION[keyof typeof D.ACTION], reportId?: string) =>
    emitAgent(D.EVENT.ACTION, { id: entry.id, action, reportId });
  const execution = spike.running ? 'Running' : 'Idle';
  const status = workerStatus(entry, autopilot, execution);
  const canControl = !reportsOnly && !ended;
  const canIntervene = canControl && (spike.available || (!initError && !spike.connectionDead && (waiting || entry.intervening)));
  const title = <strong className="autopilot-worker-title">{name}</strong>;
  const count = reports.length > 0 ? reports.length + (reports.length === 1 ? ' report' : ' reports') : '';
  return <section className="autopilot-worker" data-delegation-id={entry.id}>
    <div className="autopilot-worker-summary">
      {hasDetails ? <button type="button" className="autopilot-worker-line autopilot-worker-toggle"
        aria-label={'Details for ' + name + (count ? ', ' + count : '')}
        aria-expanded={expanded} aria-controls={details} onClick={() => setExpanded(!expanded)}>
        <span aria-hidden="true" className="autopilot-chevron">›</span>
        {title}
        {count && <span className="autopilot-report-count">{count}</span>}
      </button> : <div className="autopilot-worker-line">{title}</div>}
      <div className="autopilot-worker-meta">
        <span className="autopilot-worker-agent">{agent}{model && ' (' + model + ')'}</span>
        {canIntervene && <button type="button" className="autopilot-intervention" disabled={waiting || busy}
          onClick={() => act(entry.intervening ? D.ACTION.RESUME : D.ACTION.INTERVENE)}>{entry.intervening ? 'End intervention' : 'Intervene'}</button>}
        {!reportsOnly && <span className={'autopilot-worker-status' + (initError ? ' autopilot-worker-error' : '')}>{status === execution && <span aria-hidden="true" className={'agent-status-dot ' + (spike.running ? 'running' : 'idle')}>●</span>} {status}</span>}
      </div>
      {canControl && <button className="autopilot-row-action autopilot-worker-stop" aria-label={'Stop delegation for ' + name} title={'Stop delegation for ' + name}
        aria-haspopup="dialog" disabled={busy} onClick={() => dialog.current?.showModal()}>×</button>}
    </div>
    {hasDetails && <div className="autopilot-worker-detail" id={details} hidden={!expanded}>
      {progress && <div className="delegation-progress">{progress}</div>}
      {!reportsOnly && delivery?.state === D.DELIVERY.UNKNOWN && <div>Work delivery unconfirmed</div>}
      {!reportsOnly && delivery?.state === D.DELIVERY.FAILED && <div role="alert">Work delivery failed{delivery.error && ': ' + delivery.error}</div>}
      {initError && <div role="alert" className="autopilot-worker-error">{initError}</div>}
      {noticeError && <div role="alert">{noticeError}</div>}
      {reports.map(r => <div className="autopilot-report" key={r.reportId}>
        <span>{r.summary}</span><button className="delegation-button" disabled={busy} onClick={() => act(D.ACTION.SEND_REPORT, r.reportId)}>Send this report</button>
      </div>)}
    </div>}
    {canControl && <dialog className="autopilot-stop-dialog" ref={dialog} aria-label={'Stop delegation for ' + name + '?'}>
      <strong>Stop delegation for {name}?</strong>
      <p>Current work will continue. Pending reports will stay available.</p>
      <form method="dialog"><button className="delegation-button" autoFocus>Cancel</button>
        <button className="delegation-button delegation-stop" onClick={() => act(D.ACTION.STOP)}>Stop delegation</button>
      </form>
    </dialog>}
  </section>;
}

function workerStatus(entry: DelegationSnapshot, pilot: NonNullable<DelegationSnapshot['autopilot']>, execution: 'Running' | 'Idle') {
  if (pilot.ended) return 'Delegation ended';
  if (pilot.initError) return 'Error';
  if (entry.spike.connectionDead) return 'Disconnected';
  if (entry.intervening) return 'User intervention';
  if (entry.spike.available) return execution;
  return pilot.waiting ? 'Waiting' : 'Unknown';
}

export function AutopilotPanel({ owner, projectName }: { owner: AutopilotParent; projectName: string }) {
  const { tasks, entries, busy, taskErrors } = useDelegations();
  const compact = !owner.parentAvailable;
  const name = projectName + ' / ' + (owner.displayName ?? 'Saved Agent View');
  const owned = tasks.filter(t => sameAgentView(t.parent, owner.parent));
  const outgoing = entries.filter(e => e.autopilot && sameAgentView(e.main, owner.parent));
  const visible = outgoing.filter(e => e.autopilot!.reports.length || (!compact && !e.autopilot!.ended));
  const awaiting = owned.filter(t => !t.active && t.workers.length);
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
  return <section className="autopilot-panel" aria-label={name}>
    <header className="autopilot-toolbar">
      <span className="autopilot-heading">
        {visible.length > 0 && !compact ? <button type="button" className="autopilot-list-toggle" aria-controls={workers}
          aria-expanded={workersExpanded} onClick={() => setWorkersExpanded(!workersExpanded)}>
          <span className="autopilot-chevron" aria-hidden="true">›</span><strong>{name}</strong>
        </button> : <strong>{name}</strong>}
        {paused && <span>Reports paused</span>}
        {owner.reportState === A.REPORT_STATE.WAITING && <span title="Reports resume after 10 continuous seconds of idle time">Waiting for idle</span>}
      </span>
      {compact && <span>Parent unavailable</span>}
      {!compact && <span className="autopilot-tools">
        <span className="autopilot-tool"><button className="autopilot-row-action" aria-label={reportAction} aria-disabled={saving}
          onClick={() => { if (!saving) void control({ kind: paused ? A.CONTROL.RESUME_DELIVERY : A.CONTROL.PAUSE_DELIVERY, parent: owner.parent }); }}>
          {paused ? <PlayIcon size={16} /> : <PauseIcon size={16} />}
        </button><span role="tooltip">{reportAction}</span></span>
        <span className="autopilot-tool"><button ref={gear} className="autopilot-row-action" aria-label="Autopilot permissions" aria-controls={editor} aria-expanded={!!draft} aria-disabled={saving}
          onClick={() => { if (saving) return; setTaskError(key); if (draft) close(); else changeDraft(owner.grants); }}><GearIcon size={16} /></button>
          {!draft && <span role="tooltip">Autopilot permissions</span>}</span>
      </span>}
      {!compact && <small className="autopilot-facts">
        <span>Fast-forward merge <b>{owner.grants.merge ? owner.grants.target : 'Off'}</b></span>
        <span>Worktree cleanup <b>{owner.grants.close ? 'On · ' + owner.grants.target : 'Off'}</b></span>
      </small>}
    </header>
    {taskErrors[key] && <div className="delegation-error" role="alert">{taskErrors[key]}</div>}
    {!compact && <div id={editor} hidden={!draft}>{draft && <form className="autopilot-editor" {...tabFieldScope} onSubmit={e => { e.preventDefault(); if (!saving && !targetIssue) void control({ kind: A.CONTROL.PERMISSIONS, parent: owner.parent, grants: draft }); }}>
      <AutopilotGrants value={draft} change={changeDraft} disabled={saving} lookup={lookup} retry={loadBranches} />
      <div className="autopilot-editor-actions">
        <button type="submit" className="delegation-button" disabled={saving || !!targetIssue}>Save permissions</button>
        <button type="button" className="delegation-button" disabled={saving} onClick={() => { setTaskError(key); close(); }}>Cancel</button>
      </div>
    </form>}</div>}
    {awaiting.map(t => <div key={t.id} className="autopilot-notice">Awaiting resume · {t.goal}
      <button disabled={saving} onClick={() => void control({ kind: A.CONTROL.RESUME, taskId: t.id })}>Resume task</button></div>)}
    {visible.length > 0 && <div className="autopilot-worker-list" id={workers} hidden={!compact && !workersExpanded}>
      {visible.map(entry => <WorkerRow key={entry.id} entry={entry} busy={busy.includes(entry.id)} reportsOnly={compact} />)}
    </div>}
  </section>;
}
