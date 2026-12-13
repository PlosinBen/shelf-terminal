import { ipcMain } from 'electron';
import type { AgentViewRef, DelegationPicker } from '@shared/agent-delegation';
import { AUTHORIZATION_TIMEOUT_MS } from '@shared/authorization';
import { IPC } from '@shared/ipc-channels';
import { beginAuthorization, decideAuthorization, findAuthorization, withdrawAuthorization } from './authorization';

export function registerWorkerAuthorization(exitPending: () => boolean) {
  ipcMain.on(IPC.WORKER_AUTHORIZATION_RESULT, (event, requestId: unknown, index: unknown) => {
    if (typeof requestId !== 'string' || exitPending()) return;
    const request = findAuthorization(requestId);
    if (request?.kind !== 'worker-authorization') return;
    if (index !== null && (typeof index !== 'number' || !Number.isSafeInteger(index)
      || !request.picker.candidates[index] || request.picker.candidates[index].unavailableReason)) return;
    decideAuthorization(event, requestId, 'worker-authorization', index as number | null);
  });

  return (request: DelegationPicker | { requestId: string }, resolve: (target: AgentViewRef | null) => void): boolean => {
    if (!('candidates' in request)) { withdrawAuthorization(request.requestId); return true; }
    if (exitPending()) return false;
    return beginAuthorization({
      kind: 'worker-authorization', requestId: request.requestId, projectId: request.caller.projectId, tabId: request.caller.tabId,
      expiresAt: request.expiresAt ?? Date.now() + AUTHORIZATION_TIMEOUT_MS, picker: request,
    }, index => resolve(typeof index === 'number' ? request.candidates[index]?.view ?? null : null));
  };
}
