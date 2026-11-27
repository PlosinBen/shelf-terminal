import { useState } from 'react';
import { type TaskView, type TaskControl, grantsSchema } from '@shared/autopilot';
import { AutopilotGrants } from './AutopilotGrants';
import { DELEGATION as D } from '@shared/agent-delegation';
import { emitAgent } from '../../events';
import { useDelegations, dismissDelegationEnded, setTaskError } from '../../delegationStore';

function TaskPanel({ task }: { task: TaskView }) {
  const error = useDelegations().taskErrors[task.id];
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.grants);
  const [busy, setBusy] = useState(false);
  async function control(action: TaskControl) {
    setBusy(true);
    setTaskError(task.id);
    try { await window.shelfApi.autopilot.control(action); setEditing(false); }
    catch (cause) { setTaskError(task.id, String(cause)); }
    finally { setBusy(false); }
  }
  return <details className="autopilot-task"><summary>Autopilot · {task.goal}{task.active ? '' : ' · Awaiting resume'}</summary>
    {error && <div className="delegation-error" role="alert">{error}</div>}
    <div>{task.workers.length} assigned · Merge {task.grants.merge ? 'to ' + task.grants.target : 'off'} · Close {task.grants.close ? 'on' : 'off'}</div>
    {!task.active && <button disabled={busy} onClick={() => void control({ kind: 'resume', taskId: task.id })}>Resume task</button>}
    {editing ? <>
      <AutopilotGrants value={draft} change={setDraft} />
      <button disabled={busy || !grantsSchema.safeParse(draft).success} onClick={() => void control({ kind: 'permissions', taskId: task.id, grants: draft })}>Save permissions</button>
      <button onClick={() => { setTaskError(task.id); setEditing(false); }}>Cancel</button>
    </> : <button onClick={() => { setDraft(task.grants); setEditing(true); }}>Edit permissions</button>}
    <button disabled={busy} onClick={() => void control({ kind: 'end', taskId: task.id })}>End task</button>
  </details>;
}

export function UnmountedAutopilotTasks({ projectId }: { projectId: string }) {
  const { tasks } = useDelegations();
  return <>{tasks.filter(t => t.parent.projectId === projectId && !t.parentTabId).map(t => <TaskPanel key={t.id} task={t} />)}</>;
}

export function DelegationPanel({ tabId }: { tabId: string }) {
  const { entries, tasks, busy, error, endedNotices } = useDelegations();
  const owned = tasks.filter(t => t.parentTabId === tabId);
  const relevant = entries.filter(e => e.autopilot?.ended
    ? e.main.tabId === tabId && e.autopilot.reports.length > 0
    : e.main.tabId === tabId || e.spike.tabId === tabId);
  const pausedEntry = relevant.find(e => e.main.tabId === tabId && e.autopilot?.paused && !e.autopilot.ended);
  const notice = endedNotices[tabId];
  if (!owned.length && !relevant.length && !error && !notice) return null;
  return <div className="delegation-panel" data-testid="delegation-panel">
    {owned.map(task => <TaskPanel key={task.id} task={task} />)}
    {notice && <div className="delegation-error" role="status">
      <span>The other View closed or the delegation ended. This does not stop this Agent.</span>
      <button className="delegation-button" aria-label="Dismiss delegation ended notice" onClick={() => dismissDelegationEnded(tabId, notice)}>Dismiss</button>
    </div>}
    {error && <div className="delegation-error" role="status">{error}</div>}
    {pausedEntry && <button className="delegation-button" onClick={() => emitAgent(D.EVENT.ACTION,
      { id: pausedEntry.id, action: D.ACTION.RESUME_REPORTS })}>Resume report delivery</button>}
    {relevant.map(entry => {
      const pilot = entry.autopilot;
      const recipient = entry.spike.tabId === tabId;
      const peer = recipient ? entry.main : entry.spike;
      const act = (action: typeof D.ACTION[keyof typeof D.ACTION]) => emitAgent(D.EVENT.ACTION, { id: entry.id, action });
      return <section className={`delegation-card ${recipient ? 'delegation-incoming' : 'delegation-outgoing'}`} key={entry.id} data-delegation-id={entry.id}>
        <div className="delegation-heading"><span aria-hidden="true">{recipient ? '↙' : '↗'}</span> {recipient ? 'Incoming delegation' : 'Outgoing delegation'}</div>
        <div className="delegation-peer"><span>{recipient ? 'From' : 'To'}:</span> <strong>{peer.projectName} / {peer.displayName}</strong></div>
        <div className="delegation-status">
          {pilot?.ended ? 'Autopilot ended' : pilot?.waiting ? 'Waiting for child Agent' : entry.intervening ? 'User intervention' : 'Delegation active'}
          {entry.resultState && <span> · {entry.resultState === D.RESULT.READY ? 'Result ready' : entry.resultState === D.RESULT.EXTRACTING ? 'Collecting result…' : 'Delivery unconfirmed'}</span>}
          {entry.delivery?.state === D.DELIVERY.UNKNOWN && <span> · Work delivery unconfirmed</span>}
          {entry.delivery?.state === D.DELIVERY.FAILED && <span> · Work delivery failed{entry.delivery.error && `: ${entry.delivery.error}`}</span>}
        </div>
        {entry.progress && <div className="delegation-progress">{entry.progress}</div>}
        {pilot && !recipient && <div className="delegation-reports">
          {pilot.reports.length > 0 && <span>Pending reports ({pilot.reports.length})</span>}
          {pilot.noticeError && <div role="alert">{pilot.noticeError}</div>}
          {pilot.reports.map(report => <div key={report.reportId}>{report.summary}{' '}
            <button className="delegation-button" onClick={() => emitAgent(D.EVENT.ACTION,
              { id: entry.id, action: D.ACTION.SEND_REPORT, reportId: report.reportId })}>Send this report</button>
          </div>)}
        </div>}
        {!pilot?.ended && <div className="delegation-actions">
          <button className="delegation-button" disabled={pilot?.waiting || busy.includes(entry.id)} onClick={() => act(entry.intervening ? D.ACTION.RESUME : D.ACTION.INTERVENE)}>{entry.intervening ? 'End intervention' : 'Intervene'}</button>
          {!recipient && !pilot && <button className="delegation-button delegation-collect" disabled={busy.includes(entry.id) || entry.resultState !== D.RESULT.READY} onClick={() => act(D.ACTION.EXTRACT)}>Collect result</button>}
          <button className="delegation-button delegation-stop" disabled={busy.includes(entry.id)} onClick={() => act(D.ACTION.STOP)}>Stop delegation</button>
        </div>}
      </section>;
    })}
  </div>;
}

export function DelegationTargetPicker() {
  const request = useDelegations().pickers[0];
  if (!request) return null;
  const choose = (target: typeof request.caller | null) => emitAgent(D.EVENT.SELECT, { requestId: request.requestId, target });
  return <div className="web-perm-overlay"><div className="delegation-picker" role="dialog" aria-modal="true" aria-label="Select delegated Agent">
    <div className="settings-header">Select worktree Agent</div>
    <div className="delegation-picker-body">
      <div className="delegation-requester">
        <span>Requested by:</span> {request.caller.projectName} / {request.caller.displayName}
      </div>
      <p className="delegation-picker-note">Selecting an Agent allows repeated delegation until stopped.</p>
      <div className="delegation-targets">
        {request.candidates.length === 0 && <p className="delegation-picker-empty">No worktree projects are registered.</p>}
        {request.candidates.map(({ view, unavailableReason }) => <button className="delegation-target" key={JSON.stringify([view.projectId, view.agentViewId])} disabled={!!unavailableReason} onClick={() => choose(view)}>
          <span className="delegation-target-heading"><strong>{view.projectName} / {view.displayName}</strong><span className="delegation-provider">{view.provider}</span></span>
          <span className="delegation-target-path">{view.cwd}</span>
          {unavailableReason && <span className="delegation-target-reason">{unavailableReason}</span>}
        </button>)}
      </div>
    </div>
    <div className="project-edit-footer"><button className="conn-btn conn-btn-cancel" onClick={() => choose(null)}>Cancel</button></div>
  </div></div>;
}
