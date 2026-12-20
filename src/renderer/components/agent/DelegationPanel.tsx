import { DELEGATION as D, type DelegationPicker } from '@shared/agent-delegation';
import { emitAgent } from '../../events';
import { useDelegations, dismissDelegationEnded } from '../../delegationStore';
import { ShelfModalSurface } from '../ShelfModalSurface';
import { moveMenuFocus } from '../../utils/renderer-overlay';
import { DelegationNoteLinks } from '../WorkNoteLinks';

export function DelegationPanel({ tabId }: { tabId: string }) {
  const { entries, busy, error, endedNotices, workerErrors } = useDelegations();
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
      const compact = recipient && !!pilot;
      const status = pilot?.waiting ? 'Waiting for child Agent' : entry.intervening ? 'User intervention' : 'Delegation active';
      const actions = !pilot?.ended && <div className="delegation-actions">
        <button className="delegation-button" disabled={pilot?.waiting || busy.includes(entry.id)} onClick={() => act(entry.intervening ? D.ACTION.RESUME : D.ACTION.INTERVENE)}>{entry.intervening ? 'End intervention' : 'Intervene'}</button>
        {!recipient && !pilot && <button className="delegation-button delegation-collect" disabled={busy.includes(entry.id) || entry.resultState !== D.RESULT.READY} onClick={() => act(D.ACTION.EXTRACT)}>Collect result</button>}
        <button className="delegation-button delegation-stop" disabled={busy.includes(entry.id)}
          onClick={() => emitAgent(D.EVENT.ACTION, { id: entry.id, action: D.ACTION.STOP, confirmStop: true })}>Stop delegation</button>
      </div>;
      return <section className={`delegation-card ${recipient ? 'delegation-incoming' : 'delegation-outgoing'}`} key={entry.id} data-delegation-id={entry.id}>
        {compact ? <div className="delegation-compact-header"><strong>{status}</strong>{actions}</div>
          : <div className="delegation-heading"><span aria-hidden="true">{recipient ? '↙' : '↗'}</span> {recipient ? 'Incoming delegation' : 'Outgoing delegation'}</div>}
        <div className="delegation-peer">
          <span>{recipient ? 'From' : 'To'}: <strong title={peer.projectName + ' / ' + peer.displayName}>{peer.projectName} / {peer.displayName}</strong></span>
          {compact && <DelegationNoteLinks projectId={entry.spike.projectId} delegationId={entry.id} />}
        </div>
        {(!compact || entry.resultState || entry.delivery?.state === D.DELIVERY.UNKNOWN || entry.delivery?.state === D.DELIVERY.FAILED) &&
        <div className="delegation-status">
          {!compact && status}
          {entry.resultState && <span> · {entry.resultState === D.RESULT.READY ? 'Result ready' : entry.resultState === D.RESULT.EXTRACTING ? 'Collecting result…' : 'Delivery unconfirmed'}</span>}
          {entry.delivery?.state === D.DELIVERY.UNKNOWN && <span> · Work delivery unconfirmed</span>}
          {entry.delivery?.state === D.DELIVERY.FAILED && <span> · Work delivery failed{entry.delivery.error && `: ${entry.delivery.error}`}</span>}
        </div>}
        {!compact && entry.progress && <div className="delegation-progress">{entry.progress}</div>}
        {workerErrors[entry.id] && <div className="delegation-error" role="alert">{workerErrors[entry.id]}</div>}
        {!compact && actions}
      </section>;
    })}
  </div>;
}


export const WORKER_AUTHORIZATION_SURFACE_CLASS = 'worker-authorization-surface';

export function DelegationTargetDialog({ request, choose }: {
  request: DelegationPicker;
  choose: (index: number | null) => void;
}) {
  return <ShelfModalSurface className={WORKER_AUTHORIZATION_SURFACE_CLASS} label="Select delegated Agent" initialFocus=".conn-btn-cancel" dismiss={() => choose(null)}>
    <div className="web-perm-overlay modal-centered"><div className="delegation-picker" onKeyDown={moveMenuFocus}>
      <div className="settings-header">Authorize Autopilot worker</div>
      <div className="delegation-picker-body">
        <div className="delegation-requester">
          <span>Requested by:</span> {request.caller.projectName} / {request.caller.displayName}
        </div>
        <p className="delegation-picker-note">Authorize this worker for Autopilot assignments and automatic reports until released. Other worker, merge and cleanup permissions stay unchanged.</p>
        <div className="delegation-targets">
          {request.candidates.length === 0 && <p className="delegation-picker-empty">No worktree projects are registered.</p>}
          {request.candidates.map(({ view, unavailableReason }, index) => <button className="delegation-target" key={JSON.stringify([view.projectId, view.agentViewId])} disabled={!!unavailableReason} onClick={() => choose(index)}>
            <span className="delegation-target-heading"><strong>{view.projectName} / {view.displayName}</strong><span className="delegation-provider">{view.provider}</span></span>
            <span className="delegation-target-path">{view.cwd}</span>
            {unavailableReason && <span className="delegation-target-reason">{unavailableReason}</span>}
          </button>)}
        </div>
      </div>
      <div className="project-edit-footer"><button className="conn-btn conn-btn-cancel" onClick={() => choose(null)}>Cancel</button></div>
    </div></div>
  </ShelfModalSurface>;
}
