import { DELEGATION as D, type DelegationView } from '@shared/agent-delegation';
import { onAgent } from './events';
import { getProjectById, getProjectIndexById, setActiveProjectById, setActiveTab } from './store';
import {
  getDelegations, setDelegations,
  setDelegationBusy, setDelegationError, setWorkerError, notifyDelegationEnded,
} from './delegationStore';

/** Called by App's central coordinator, never from a UI trigger. */
export function bindDelegationEvents() {
  const api = window.shelfApi.delegation;
  let changed = false, active = true;
  const offUpdate = api.onUpdate(value => {
    changed = true;
    const removed = getDelegations().entries.filter(old => !value.some(entry => entry.id === old.id));
    for (const entry of removed) {
      if (!getDelegations().busy.includes(entry.id)) notifyDelegationEnded(entry);
    }
    if (value.some(entry => !getDelegations().entries.some(old => old.id === entry.id))) setDelegationError(null);
    setDelegations(value);
  });
  void api.current().then(value => { if (active && !changed) setDelegations(value); }).catch(report);
  const offAction = onAgent(D.EVENT.ACTION, ({ confirmStop, ...payload }) => {
    const { busy, entries, tasks } = getDelegations();
    if (busy.includes(payload.id)) return;
    const entry = entries.find(e => e.id === payload.id);
    const workerAction = !!entry?.autopilot || tasks.some(task => task.workers.some(worker => worker.delegationId === payload.id));
    if (workerAction) setWorkerError(payload.id);
    else setDelegationError(null);
    setDelegationBusy(payload.id, true);
    void (async () => {
      try {
        if (!entry) throw new Error(D.ERROR.MISSING);
        let discard = false;
        if (payload.action === D.ACTION.STOP && entry.resultState) {
          discard = await window.shelfApi.dialog.confirm('Stop delegation?', 'This delegation has an uncollected result. Stopping will discard it.', 'Stop and discard');
          if (!discard) return;
        } else if (payload.action === D.ACTION.STOP && confirmStop) {
          const message = entry.autopilot
            ? 'Current work will continue. Pending reports will stay available.'
            : 'Stopping ends this delegation. Both Agents will stay open.';
          const confirmed = await window.shelfApi.dialog.confirm('Stop delegation?', message, 'Stop delegation');
          if (!confirmed) return;
        }
        const result = await api.action({ ...payload, discard });
        if (!result.ok) throw new Error(result.error);
        if (payload.action === D.ACTION.INTERVENE) focusView(result.data as DelegationView);
        const data = result.data as { state?: string; error?: string } | undefined;
        if (payload.action === D.ACTION.EXTRACT && data?.state !== D.DELIVERY.RECEIVED) throw new Error(data?.error ?? 'Result delivery is not confirmed; no automatic resend');
      } catch (error) {
        if (workerAction) {
          console.error('[delegation]', error);
          setWorkerError(payload.id, String(error));
        } else report(error);
      }
      finally { setDelegationBusy(payload.id, false); }
    })();
  });
  const offRename = onAgent(D.EVENT.RENAME, ({ tabId, displayName }) => { void api.rename(tabId, displayName).catch(report); });
  return () => { active = false; offUpdate(); offAction(); offRename(); };
}
function report(error: unknown) {
  console.error('[delegation]', error); setDelegationError(String(error));
}
function focusView(view: DelegationView) {
  const project = getProjectById(view.projectId);
  const index = project?.tabs.findIndex(tab => tab.id === view.tabId) ?? -1;
  if (index < 0) throw new Error('Delegated View is no longer open');
  setActiveProjectById(view.projectId); setActiveTab(getProjectIndexById(view.projectId), index);
}
export async function prepareDelegationClose(tabIds: string[], disconnect = false): Promise<boolean> {
  if (!tabIds.length) return true;
  try {
    const api = window.shelfApi.delegation;
    if (await api.prepareClose(tabIds, false, disconnect)) return true;
    const discard = await window.shelfApi.dialog.confirm('Close Agent View?', 'A delegation has an uncollected result. Closing will end the delegation and discard the result.', 'Close and discard');
    return discard ? await api.prepareClose(tabIds, true, disconnect) : false;
  } catch (error) { report(error); return false; }
}
