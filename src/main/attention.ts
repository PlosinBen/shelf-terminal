import { BrowserWindow, ipcMain, type WebContents } from 'electron';
import { ATTENTION_IPC, type AttentionItem, type AttentionWorker } from '@shared/attention';
import { attentionReport } from './attention-report';
import type { DelegationSnapshot } from '@shared/agent-delegation';
import { canAccessProjectFrame, detachedProjectForFrame, isMainWindowFrame, registeredTabProject } from './ipc/main-frame';
import {
  authorizationAttention, authorizationOwner, deferProjectAuthorizations, findAuthorization,
  registerAuthorizationHandlers, resetAuthorizationFrame, revealAuthorization,
} from './authorization';
import { createAttentionRegistry } from './attention-registry';

const registry = createAttentionRegistry<WebContents>();
const subscribers = new Set<WebContents>();
let lastBroadcast = '';
let workers: AttentionWorker[] = [];
const handoffCompletions = new Map<number, () => void>();

export function publishAttentionWorkers(entries: readonly DelegationSnapshot[]) {
  const next = entries.flatMap(({ id, spike, autopilot }) =>
    autopilot?.initError && !autopilot.ended ? [{
      id, projectId: spike.projectId, agentViewId: spike.agentViewId,
      title: spike.projectName + ' / ' + spike.displayName, detail: autopilot.initError,
    }] : []);
  if (JSON.stringify(next) === JSON.stringify(workers)) return;
  workers = next;
  for (const contents of subscribers) {
    if (contents.isDestroyed() || contents.isCrashed()) continue;
    const projectId = detachedProjectForFrame({ sender: contents, senderFrame: contents.mainFrame });
    if (projectId) contents.send(ATTENTION_IPC.workers, workers.filter(worker => worker.projectId === projectId));
  }
}

function broadcast() {
  const items = registry.items();
  const key = JSON.stringify(items);
  if (lastBroadcast === key) return;
  lastBroadcast = key;
  for (const contents of subscribers) {
    if (!contents.isDestroyed() && !contents.isCrashed()) contents.send(ATTENTION_IPC.update, items);
  }
}

export function forgetAttention(contents: WebContents) {
  subscribers.delete(contents);
  for (const jump of jumps.values()) {
    if (jump.owner === contents) jump.complete(false);
  }
  registry.remove(contents);
  broadcast();
}

export function beginAttentionTransfer(projectId: string) {
  registry.begin(projectId);
  deferProjectAuthorizations(projectId);
}

export function finishAttentionTransfer(projectId: string, contents: WebContents, complete?: () => void) {
  const handoff = registry.finish(projectId, contents);
  if (!handoff || contents.isDestroyed()) {
    complete?.();
    return;
  }
  const { token } = handoff;
  const timeout = setTimeout(() => {
    registry.expire(handoff);
    broadcast();
    finish();
    if (!contents.isDestroyed() && !contents.isCrashed()) contents.send(ATTENTION_IPC.refresh);
  }, 10_000);
  function finish() {
    clearTimeout(timeout);
    handoffCompletions.delete(token);
    complete?.();
  }
  handoffCompletions.set(handoff.token, finish);
  contents.send(ATTENTION_IPC.refresh, handoff);
}

export function registerAttentionHandlers() {
  registerAuthorizationHandlers(() => {
    registry.setSystem(authorizationAttention());
    broadcast();
  }, registry.isTransferring);
  ipcMain.handle(ATTENTION_IPC.workers, event => {
    const projectId = detachedProjectForFrame(event);
    return workers.filter(worker => worker.projectId === projectId);
  });
  ipcMain.on(ATTENTION_IPC.report, (event, payload: unknown) => {
    const main = isMainWindowFrame(event);
    if (!main && !detachedProjectForFrame(event)) return;
    const report = attentionReport.safeParse(payload);
    if (!report.success) return;
    const { items, handoff } = report.data;
    if (handoff && !canAccessProjectFrame(event, handoff.projectId)) return;
    const accepted = items.filter(item => canAccessProjectFrame(event, item.projectId)
      && ('tabId' in item.destination
        ? registeredTabProject(item.destination.tabId) === item.projectId
        : main && item.destination.parent.projectId === item.projectId));
    if (!subscribers.has(event.sender)) {
      subscribers.add(event.sender);
      event.sender.send(ATTENTION_IPC.update, registry.items());
    }
    if (registry.report(event.sender, accepted, handoff)) {
      broadcast();
      if (handoff) handoffCompletions.get(handoff.token)?.();
    }
  });

  ipcMain.handle(ATTENTION_IPC.jump, (event, occurrence: number, enterCode?: string) => {
    if (!isMainWindowFrame(event) && !detachedProjectForFrame(event)) return false;
    if (!subscribers.has(event.sender) || !Number.isSafeInteger(occurrence)) return false;
    const destination = findDestination(occurrence);
    if (!destination) return false;
    const { owner, item } = destination;
    const crossWindow = owner !== event.sender;
    const code = enterCode === 'Enter' || enterCode === 'NumpadEnter' ? enterCode : undefined;
    const requestId = ++nextJumpId;
    return new Promise<boolean>(resolve => {
      const timeout = setTimeout(() => complete(false), 2_000);
      function complete(accepted: boolean) {
        clearTimeout(timeout);
        jumps.delete(requestId);
        resolve(accepted);
      }
      jumps.set(requestId, { owner, item, crossWindow, complete, code });
      owner.send(ATTENTION_IPC.navigate, requestId, item, code);
    });
  });

  ipcMain.handle(ATTENTION_IPC.confirmJump, (event, requestId: number, actionable: boolean) => {
    const jump = jumps.get(requestId);
    if (!jump || jump.owner !== event.sender || event.senderFrame !== event.sender.mainFrame) return false;
    const destination = actionable === true && findDestination(jump.item.occurrence);
    const window = BrowserWindow.fromWebContents(jump.owner);
    const current = !!(window && destination && destination.owner === jump.owner
      && destination.item.projectId === jump.item.projectId
      && JSON.stringify(destination.item.destination) === JSON.stringify(jump.item.destination));
    const accepted = current && (jump.item.kind !== 'authorization'
      || revealAuthorization(jump.item.destination.requestId, jump.owner));
    if (accepted && jump.crossWindow && window) {
      if (jump.code) guardHeldEnter(jump.owner, jump.code);
      if (process.env.NODE_ENV !== 'test' || process.env.SHELF_E2E_NATIVE_FOCUS === '1') {
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      }
    }
    jump.complete(accepted);
    return accepted;
  });
}

interface Jump {
  owner: WebContents;
  item: AttentionItem;
  crossWindow: boolean;
  complete: (accepted: boolean) => void;
  code?: string;
}
const jumps = new Map<number, Jump>();
let nextJumpId = 0;

function findDestination(occurrence: number) {
  const item = registry.items().find(item => item.occurrence === occurrence);
  if (item?.kind === 'authorization') {
    if (registry.isTransferring(item.projectId)) return;
    const request = findAuthorization(item.destination.requestId);
    const owner = request && authorizationOwner(request);
    if (!request || !owner || owner.isDestroyed() || owner.isCrashed()
      || (request.tabId && registeredTabProject(request.tabId) !== request.projectId)) return;
    return { owner, item };
  }
  return registry.destination(occurrence, (owner, item) =>
    !owner.isDestroyed() && !owner.isCrashed()
    && canAccessProjectFrame({ sender: owner, senderFrame: owner.mainFrame }, item.projectId)
    && (!('tabId' in item.destination) || (!!item.destination.tabId && registeredTabProject(item.destination.tabId) === item.projectId)));
}

const guards = new WeakMap<WebContents, () => void>();
function guardHeldEnter(owner: WebContents, code: string) {
  guards.get(owner)?.();
  const guard = (event: Electron.Event, input: Electron.Input) => {
    if (input.code !== code) return;
    if (input.type === 'keyUp' || !input.isAutoRepeat) cleanup();
    else event.preventDefault();
  };
  const cleanup = () => {
    owner.removeListener('before-input-event', guard);
    guards.delete(owner);
  };
  guards.set(owner, cleanup);
  owner.on('before-input-event', guard);
}

export function bindAttentionWindow(contents: WebContents) {
  contents.on('render-process-gone', () => { resetAuthorizationFrame(contents, true); forgetAttention(contents); });
  contents.once('destroyed', () => { resetAuthorizationFrame(contents, true); forgetAttention(contents); });
  contents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) {
      resetAuthorizationFrame(contents, false);
      forgetAttention(contents);
    }
  });
}
