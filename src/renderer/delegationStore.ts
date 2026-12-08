import type { AutopilotSnapshot } from '@shared/autopilot';
import { useSyncExternalStore } from 'react';
import type { DelegationSnapshot } from '@shared/agent-delegation';

export interface DelegationEndedNotice { delegationId: string }
interface State extends AutopilotSnapshot { taskErrors: Record<string, string>; workerErrors: Record<string, string>; endedNotices: Record<string, DelegationEndedNotice>; entries: DelegationSnapshot[]; busy: string[]; error: string | null }
let state: State = { tasks: [], parents: [], taskErrors: {}, workerErrors: {}, endedNotices: {}, entries: [], busy: [], error: null };
const listeners = new Set<() => void>();
const get = () => state;
function update(patch: Partial<State>) { state = { ...state, ...patch }; for (const listener of listeners) listener(); }
export const getDelegations = get;
export function useDelegations() {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, get);
}
export function setDelegations(entries: DelegationSnapshot[]) { update({ entries }); }
export function setDelegationBusy(id: string, busy: boolean) {
  update({ busy: busy ? [...new Set([...state.busy, id])] : state.busy.filter(value => value !== id) });
}
export function setDelegationError(error: string | null) { update({ error }); }

export function notifyDelegationEnded(entry: DelegationSnapshot) {
  const notice = { delegationId: entry.id };
  update({ endedNotices: { ...state.endedNotices, [entry.main.tabId]: notice, [entry.spike.tabId]: notice } });
}
export function dismissDelegationEnded(tabId: string, notice: DelegationEndedNotice) {
  if (state.endedNotices[tabId] !== notice) return;
  const endedNotices = { ...state.endedNotices };
  delete endedNotices[tabId];
  update({ endedNotices });
}

export function setAutopilotSnapshot(snapshot: AutopilotSnapshot) { update(snapshot); }
export function setWorkerError(delegationId: string, error?: string) {
  if (state.workerErrors[delegationId] === error) return;
  const workerErrors = { ...state.workerErrors };
  if (error) workerErrors[delegationId] = error;
  else delete workerErrors[delegationId];
  update({ workerErrors });
}

export function setTaskError(id: string, error?: string) {
  const taskErrors = { ...state.taskErrors };
  if (error) taskErrors[id] = error;
  else delete taskErrors[id];
  update({ taskErrors });
}
