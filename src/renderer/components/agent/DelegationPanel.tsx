import { DELEGATION as D, sameAgentView } from '@shared/agent-delegation';
import { emitAgent } from '../../events';
import { useDelegations, dismissDelegationEnded } from '../../delegationStore';
import type { ProjectView } from '../../store-projects';
import { AutopilotPanel } from './AutopilotPanel';
import { containDialogTab, dismissOnEscape, useDialogFocus } from '../../utils/renderer-overlay';

export function UnmountedAutopilotTasks({ project }: { project: { id: string; tabs: readonly ProjectView['tabs'][number][] } }) {
  const { parents } = useDelegations();
  return <>{parents.filter(p => p.parent.projectId === project.id && !project.tabs.some(tab =>
    tab.type === 'agent' && tab.id === p.parentTabId && tab.sessionId === p.parent.agentViewId,
  )).map(owner => <AutopilotPanel key={JSON.stringify([owner.parent.projectId, owner.parent.agentViewId])} owner={owner} compact />)}</>;
}

export function AgentAutopilot({ tabId, projectId, sessionId }: { tabId: string; projectId: string; sessionId: string }) {
  const { parents } = useDelegations();
  const owner = parents.find(p => p.parentTabId === tabId && sameAgentView(p.parent, { projectId, agentViewId: sessionId }));
  if (!owner) return null;
  return <AutopilotPanel key={JSON.stringify([owner.parent.projectId, owner.parent.agentViewId])} owner={owner} compact={!owner.parentAvailable} />;
}

export function DelegationPanel({ tabId }: { tabId: string }) {
  const { entries, busy, error, endedNotices } = useDelegations();
  const relevant = entries.filter(e => !e.autopilot?.ended && (e.spike.tabId === tabId || (!e.autopilot && e.main.tabId === tabId)));
  const notice = endedNotices[tabId];
  if (!relevant.length && !error && !notice) return null;
  return <div className="delegation-panel" data-testid="delegation-panel">
    {notice && <div className="delegation-error" role="status">
      <span>The other View closed or the delegation ended. This does not stop this Agent.</span>
      <button className="delegation-button" aria-label="Dismiss delegation ended notice" onClick={() => dismissDelegationEnded(tabId, notice)}>Dismiss</button>
    </div>}
    {error && <div className="delegation-error" role="status">{error}</div>}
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
        {!pilot?.ended && <div className="delegation-actions">
          <button className="delegation-button" disabled={pilot?.waiting || busy.includes(entry.id)} onClick={() => act(entry.intervening ? D.ACTION.RESUME : D.ACTION.INTERVENE)}>{entry.intervening ? 'End intervention' : 'Intervene'}</button>
          {!recipient && !pilot && <button className="delegation-button delegation-collect" disabled={busy.includes(entry.id) || entry.resultState !== D.RESULT.READY} onClick={() => act(D.ACTION.EXTRACT)}>Collect result</button>}
          <button className="delegation-button delegation-stop" disabled={busy.includes(entry.id)}
            onClick={() => emitAgent(D.EVENT.ACTION, { id: entry.id, action: D.ACTION.STOP, confirmStop: true })}>Stop delegation</button>
        </div>}
      </section>;
    })}
  </div>;
}

export function DelegationTargetPicker() {
  const request = useDelegations().pickers[0];
  if (!request) return null;
  return <DelegationTargetDialog key={request.requestId} request={request} />;
}

function DelegationTargetDialog({ request }: { request: ReturnType<typeof useDelegations>['pickers'][number] }) {
  const dialog = useDialogFocus('.conn-btn-cancel');
  const choose = (target: typeof request.caller | null) => emitAgent(D.EVENT.SELECT, { requestId: request.requestId, target });
  return <div className="web-perm-overlay"><div className="delegation-picker" role="dialog" aria-modal="true" aria-label="Select delegated Agent"
    ref={dialog} tabIndex={-1} onKeyDown={event => {
      containDialogTab(event);
      dismissOnEscape(event, () => choose(null));
    }}>
    <div className="settings-header">Authorize Autopilot worker</div>
    <div className="delegation-picker-body">
      <div className="delegation-requester">
        <span>Requested by:</span> {request.caller.projectName} / {request.caller.displayName}
      </div>
      <p className="delegation-picker-note">Authorize this worker for Autopilot assignments and automatic reports until released. Other worker, merge and cleanup permissions stay unchanged.</p>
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
