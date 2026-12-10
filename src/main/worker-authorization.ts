import { ipcMain, type WebContents } from 'electron';
import type { AgentViewRef, DelegationPicker } from '@shared/agent-delegation';
import { IPC } from '@shared/ipc-channels';
import { getMainWindow } from './app-state';
import { isMainWindowFrame } from './ipc/main-frame';

export function registerWorkerAuthorization(exitPending: () => boolean) {
  const pending = new Map<string, {
    request: DelegationPicker;
    resolve: (target: AgentViewRef | null) => void;
  }>();
  let renderer: WebContents | undefined;
  const head = () => pending.values().next().value;
  const publish = () => {
    if (renderer && !renderer.isDestroyed()) {
      renderer.send(IPC.WORKER_AUTHORIZATION_REQUEST, exitPending() ? null : head()?.request ?? null);
    }
  };

  ipcMain.on(IPC.WORKER_AUTHORIZATION_SUBSCRIBE, event => {
    if (!isMainWindowFrame(event)) return;
    const sender = event.sender;
    if (renderer !== sender) {
      renderer = sender;
      const reset = () => {
        sender.off('did-start-loading', reset);
        sender.off('render-process-gone', reset);
        sender.off('destroyed', reset);
        if (renderer !== sender) return;
        renderer = undefined;
        for (const entry of pending.values()) entry.resolve(null);
      };
      sender.once('did-start-loading', reset);
      sender.once('render-process-gone', reset);
      sender.once('destroyed', reset);
    }
    publish();
  });

  ipcMain.on(IPC.WORKER_AUTHORIZATION_RESULT, (event, requestId: unknown, index: unknown) => {
    if (!isMainWindowFrame(event) || renderer !== event.sender || exitPending()) return;
    const entry = head();
    if (!entry || entry.request.requestId !== requestId) return;
    if (index === null) {
      entry.resolve(null);
      return;
    }
    const candidate = typeof index === 'number' && Number.isSafeInteger(index) ? entry.request.candidates[index] : undefined;
    if (candidate && !candidate.unavailableReason) entry.resolve(candidate.view);
  });

  return (request: DelegationPicker | { requestId: string }, resolve: (target: AgentViewRef | null) => void): boolean => {
    if (!('candidates' in request)) {
      const wasHead = head()?.request.requestId === request.requestId;
      pending.delete(request.requestId);
      if (wasHead) publish();
      return true;
    }
    const owner = getMainWindow();
    if (!owner || owner.isDestroyed() || exitPending()) return false;
    const wasEmpty = pending.size === 0;
    pending.set(request.requestId, { request, resolve });
    if (wasEmpty) publish();
    return true;
  };
}
