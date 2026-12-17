import { WorkerNoteDetails } from './WorkerNoteDetails';
import { useNoteAssignments } from '../note-assignments';
import { flushSync } from 'react-dom';
import { useId, useRef, useState } from 'react';
import { StopDelegationDialog } from './StopDelegationDialog';
import { tabFieldScope } from '../../utils/workspace-tab';
import { DELEGATION as D, sameAgentView, type DelegationSnapshot } from '@shared/agent-delegation';
import { AUTOPILOT as A, type AutopilotParent, type AutopilotPermissions, type ReleaseWorker, type TaskControl } from '@shared/autopilot';
import { isAgentProvider, providerLabel } from '@shared/agent-providers';
import { useDelegations, setWorkerError } from '../../delegationStore';
import { emitAgent } from '../../events';
import { GearIcon, PauseIcon, PlayIcon } from '../icons';
import { AutopilotGrants } from './AutopilotGrants';
import { getProjectById } from '../../store';
import { AUTOPILOT_OWNER_ATTRIBUTES } from '../../attention-navigation';
import { autopilotTargetIssue, readAutopilotBranches, type AutopilotBranches } from './autopilot-branches';

type WorkerRowData = {
  id: string;
  registration?: { label: string; release: ReleaseWorker; awaiting?: { goal: string; workerCount: number } };
  entry?: DelegationSnapshot;
};

function WorkerRow({ worker, busy, parentUnavailable, onConfirmStop, onResume, resumePending, operationError, resumeError, noteDetails }: {
  worker: WorkerRowData;
  busy: boolean;
  parentUnavailable: boolean;
  onConfirmStop: () => void;
  onResume: (worker: ReleaseWorker) => void;
  resumePending: boolean;
  operationError?: string;
  resumeError?: string;
  noteDetails?: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const details = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const [stopWorker, setStopWorker] = useState<{ name: string; release: ReleaseWorker } | null>(null);
  const { id, registration, entry } = worker;
  const { spike, autopilot, delivery } = entry ?? {};
  const name = spike?.projectName ?? registration?.label;
  const awaiting = registration?.awaiting;
  const { reports = [], ended, waiting, initError, noticeError } = autopilot ?? {};
  const reportsOnly = parentUnavailable && !registration;
  const model = spike?.available ? spike.currentModel : undefined;
  const provider = spike && (isAgentProvider(spike.provider) ? providerLabel(spike.provider) : spike.provider);
  const agent = provider && provider !== spike?.displayName ? spike?.displayName + ' · ' + provider : spike?.displayName;
  const progress = entry?.progress.trim();
  const deliveryIssue = !reportsOnly && (delivery?.state === D.DELIVERY.UNKNOWN || delivery?.state === D.DELIVERY.FAILED);
  const hasDetails = !!(awaiting || progress || reports.length || deliveryIssue || initError || noticeError || noteDetails);
  if (!hasDetails && expanded) setExpanded(false);
  const act = (action: typeof D.ACTION[keyof typeof D.ACTION], reportId?: string) =>
    emitAgent(D.EVENT.ACTION, { id, action, reportId });
  const execution = spike?.running ? 'Running' : 'Idle';
  const liveStatus = entry && autopilot && !(ended && registration) ? workerStatus(entry, autopilot, execution) : 'Unknown';
  const status = awaiting ? 'Awaiting resume' : liveStatus;
  const canIntervene = registration && !parentUnavailable && !ended && entry
    && (entry.spike.available || (!initError && !entry.spike.connectionDead && (waiting || entry.intervening)));
  const title = <strong className="autopilot-worker-title">{name}</strong>;
  const count = reports.length > 0 ? reports.length + (reports.length === 1 ? ' report' : ' reports') : '';
  async function resolveStop(confirmed: boolean) {
    flushSync(() => setStopWorker(null));
    if (!stopWorker) return;
    setWorkerError(id);
    try {
      if (confirmed) {
        onConfirmStop();
        await window.shelfApi.autopilot.control(stopWorker.release);
      } else {
        opener.current?.focus({ preventScroll: true });
      }
    } catch (error) {
      setWorkerError(id, String(error));
      opener.current?.focus({ preventScroll: true });
    }
  }
  return <section className="autopilot-worker" data-delegation-id={id}>
    {stopWorker && <StopDelegationDialog worker={stopWorker.name} resolve={resolveStop} />}
    <div className="autopilot-worker-summary">
      {hasDetails ? <button type="button" className="autopilot-worker-line autopilot-worker-toggle"
        aria-label={'Details for ' + name + (count ? ', ' + count : '')}
        aria-expanded={expanded} aria-controls={details} onClick={() => setExpanded(!expanded)}>
        <span aria-hidden="true" className="autopilot-chevron">›</span>
        {title}
        {count && <span className="autopilot-report-count">{count}</span>}
      </button> : <div className="autopilot-worker-line">{title}</div>}
      <div className="autopilot-worker-meta">
        {spike && <span className="autopilot-worker-agent">{agent}{model && ' (' + model + ')'}</span>}
        {canIntervene && <button type="button" className="autopilot-intervention" disabled={waiting || busy}
          onClick={() => act(entry.intervening ? D.ACTION.RESUME : D.ACTION.INTERVENE)}>{entry.intervening ? 'End intervention' : 'Intervene'}</button>}
        {!reportsOnly && <span className={'autopilot-worker-status' + (status === 'Error' ? ' autopilot-worker-error' : '')}>{status === execution && <span aria-hidden="true" className={'agent-status-dot ' + (spike?.running ? 'running' : 'idle')}>●</span>} {status}</span>}
      </div>
      {registration && <button type="button" ref={opener} className="autopilot-row-action autopilot-worker-stop"
        aria-label={'Stop delegation for ' + name} title={'Stop delegation for ' + name}
        aria-haspopup="dialog" disabled={busy} onClick={() => name && setStopWorker({ name, release: registration.release })}>×</button>}
    </div>
    {operationError && <div className="autopilot-worker-detail autopilot-worker-error" role="alert">{operationError}</div>}
    {awaiting && resumeError && <div className="autopilot-worker-detail autopilot-worker-error" role="alert">{resumeError}</div>}
    {hasDetails && <div className="autopilot-worker-detail" id={details} hidden={!expanded}>
      {expanded && noteDetails}
      {awaiting && <div>{awaiting.goal}</div>}
      {awaiting && liveStatus !== 'Unknown' && <div>Execution status: {liveStatus}</div>}
      {progress && <div className="delegation-progress">{progress}</div>}
      {!reportsOnly && delivery?.state === D.DELIVERY.UNKNOWN && <div>Work delivery unconfirmed</div>}
      {!reportsOnly && delivery?.state === D.DELIVERY.FAILED && <div role="alert">Work delivery failed{delivery.error && ': ' + delivery.error}</div>}
      {initError && <div role="alert" className="autopilot-worker-error">{initError}</div>}
      {noticeError && <div role="alert">{noticeError}</div>}
      {reports.map(r => <div className="autopilot-report" key={r.reportId}>
        <span>{r.summary}</span><button className="delegation-button" disabled={busy} onClick={() => act(D.ACTION.SEND_REPORT, r.reportId)}>Send this report</button>
      </div>)}
      {awaiting && <button type="button" className="delegation-button" disabled={busy || resumePending}
        onClick={() => onResume(registration.release)}>
        {awaiting.workerCount === 1 ? 'Resume coordination' : 'Resume coordination for ' + awaiting.workerCount + ' workers'}
      </button>}
    </div>}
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

export function AutopilotPanel({ owner, projectName, onConfirmStop }: {
  owner: AutopilotParent;
  projectName: string;
  onConfirmStop: () => void;
}) {
  const { tasks, entries, busy, workerErrors } = useDelegations();
  const noteState = useNoteAssignments(owner.parent.projectId, true);
  const compact = !owner.parentAvailable;
  const name = projectName + ' / ' + (owner.displayName ?? 'Saved Agent View');
  const owned = tasks.filter(t => sameAgentView(t.parent, owner.parent));
  const rows = new Map<string, WorkerRowData>();
  for (const task of owned) {
    for (const { delegationId, label } of task.workers) {
      rows.set(delegationId, { id: delegationId, registration: {
        label, awaiting: task.active ? undefined : { goal: task.goal, workerCount: task.workers.length },
        release: { kind: A.CONTROL.RELEASE_WORKER, parent: task.parent, taskId: task.id, delegationId },
      } });
    }
  }
  for (const entry of entries) {
    if (!entry.autopilot || !sameAgentView(entry.main, owner.parent)) continue;
    const saved = rows.get(entry.id);
    if (entry.autopilot.reports.length || (saved && !entry.autopilot.ended)) {
      rows.set(entry.id, { id: entry.id, registration: saved?.registration, entry });
    }
  }
  const visible = [...rows.values()];
  const canCollapse = !compact || visible.some(worker => worker.registration);
  const [draft, setDraft] = useState<AutopilotPermissions | null>(null);
  const [lookup, setLookup] = useState<AutopilotBranches>({ status: 'loading' });
  const branchRequest = useRef(0);
  const branchesRequested = useRef(false);
  const [saving, setSaving] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [resumeErrors, setResumeErrors] = useState<Record<string, { delegationId: string; message: string }>>({});
  const [reportError, setReportError] = useState('');
  const [permissionError, setPermissionError] = useState('');
  const [workersExpanded, setWorkersExpanded] = useState(true);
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
    setPermissionError('');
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
  async function control(action: Extract<TaskControl, { kind: typeof A.CONTROL.PERMISSIONS | typeof A.CONTROL.PAUSE_DELIVERY | typeof A.CONTROL.RESUME_DELIVERY }>) {
    const permissions = action.kind === A.CONTROL.PERMISSIONS;
    const setError = permissions ? setPermissionError : setReportError;
    setSaving(true);
    setError('');
    try { await window.shelfApi.autopilot.control(action); if (permissions) close(); }
    catch (error) { setError(String(error)); }
    finally { setSaving(false); }
  }
  async function resume({ taskId, delegationId }: ReleaseWorker) {
    setResuming(true);
    setResumeErrors(errors => {
      const next = { ...errors };
      delete next[taskId];
      return next;
    });
    try { await window.shelfApi.autopilot.control({ kind: A.CONTROL.RESUME, taskId }); }
    catch (error) { setResumeErrors(errors => ({ ...errors, [taskId]: { delegationId, message: String(error) } })); }
    finally { setResuming(false); }
  }
  return <section className="autopilot-panel" aria-label={name}
    {...{ [AUTOPILOT_OWNER_ATTRIBUTES.project]: owner.parent.projectId, [AUTOPILOT_OWNER_ATTRIBUTES.view]: owner.parent.agentViewId }}>
    <header className="autopilot-toolbar">
      <span className="autopilot-heading">
        {visible.length > 0 && canCollapse ? <button type="button" className="autopilot-list-toggle" aria-controls={workers}
          aria-expanded={workersExpanded} onClick={() => setWorkersExpanded(!workersExpanded)}>
          <span className="autopilot-chevron" aria-hidden="true">›</span><strong>{name}</strong>
        </button> : <strong>{name}</strong>}
        {paused && <span>Reports paused</span>}
        {owner.reportState === A.REPORT_STATE.WAITING && <span title="Reports resume after 10 continuous seconds of idle time">Reports waiting for idle</span>}
      </span>
      {compact && <span>Parent unavailable</span>}
      {!compact && <span className="autopilot-tools">
        <span className="autopilot-tool"><button className="autopilot-row-action" aria-label={reportAction} aria-disabled={saving}
          onClick={() => { if (!saving) void control({ kind: paused ? A.CONTROL.RESUME_DELIVERY : A.CONTROL.PAUSE_DELIVERY, parent: owner.parent }); }}>
          {paused ? <PlayIcon size={16} /> : <PauseIcon size={16} />}
        </button><span role="tooltip">{reportAction}</span></span>
        <span className="autopilot-tool"><button ref={gear} className="autopilot-row-action" aria-label="Autopilot permissions" aria-controls={editor} aria-expanded={!!draft} aria-disabled={saving}
          onClick={() => { if (saving) return; if (draft) close(); else changeDraft(owner.grants); }}><GearIcon size={16} /></button>
          {!draft && <span role="tooltip">Autopilot permissions</span>}</span>
      </span>}
      {!compact && <small className="autopilot-facts">
        <span>Fast-forward merge <b>{owner.grants.merge ? owner.grants.target : 'Off'}</b></span>
        <span>Worktree cleanup <b>{owner.grants.close ? 'On · ' + owner.grants.target : 'Off'}</b></span>
      </small>}
    </header>
    {noteState.error && <div className="delegation-error" role="alert">{noteState.error} <button className="delegation-button" onClick={noteState.refresh}>Retry</button></div>}
    {reportError && <div className="delegation-error" role="alert">{reportError}</div>}
    {!compact && <div id={editor} hidden={!draft}>{draft && <form className="autopilot-editor" {...tabFieldScope} onSubmit={e => { e.preventDefault(); if (!saving && !targetIssue) void control({ kind: A.CONTROL.PERMISSIONS, parent: owner.parent, grants: draft }); }}>
      <AutopilotGrants value={draft} change={changeDraft} disabled={saving} lookup={lookup} retry={loadBranches} />
      {permissionError && <div className="delegation-error" role="alert">{permissionError}</div>}
      <div className="autopilot-editor-actions">
        <button type="submit" className="delegation-button" disabled={saving || !!targetIssue}>Save permissions</button>
        <button type="button" className="delegation-button" disabled={saving} onClick={close}>Cancel</button>
      </div>
    </form>}</div>}
    {visible.length > 0 && <div className="autopilot-worker-list" id={workers} hidden={canCollapse && !workersExpanded}>
      {visible.map(worker => {
        const resumeError = worker.registration && resumeErrors[worker.registration.release.taskId];
        const assignments = noteState.assignments.filter(item => item.delegationId === worker.id);
        const rounds = noteState.rounds.filter(item => item.delegationId === worker.id);
        return <WorkerRow key={worker.id} worker={worker} busy={busy.includes(worker.id)} parentUnavailable={compact}
          onConfirmStop={onConfirmStop} onResume={resume} resumePending={resuming}
          operationError={workerErrors[worker.id]}
          noteDetails={assignments.length || rounds.length ? <WorkerNoteDetails projectId={owner.parent.projectId}
            assignments={assignments} rounds={rounds} running={!!worker.entry?.spike.running} refresh={noteState.refresh} /> : undefined}
          resumeError={resumeError?.delegationId === worker.id ? resumeError.message : undefined} />;
      })}
    </div>}
  </section>;
}
