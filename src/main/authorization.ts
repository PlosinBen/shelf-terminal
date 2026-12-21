import { WEB_DOWNLOAD_AUTHORIZATION_KIND } from '@shared/web-session';
import { BrowserWindow, ipcMain, type WebContents } from 'electron';
import { AUTHORIZATION_IPC, type AuthorizationDecision, type AuthorizationPane, type AuthorizationRequest } from '@shared/authorization';
import type { AttentionBlocker } from '@shared/attention';
import { getProjectsRepository } from './projects/repository-provider';
import { getMainWindow } from './app-state';
import { canAccessProjectFrame, detachedProjectForFrame, getProjectTabOwner, isMainWindowFrame, registeredTabProject } from './ipc/main-frame';
import { createAuthorizationStore, isForegroundAuthorization } from './authorization-store';

const panes = new WeakMap<WebContents, AuthorizationPane>();
const listeners = new Set<WebContents>();
let onChange = () => {};
let moving = (_projectId: string) => false;
const store = createAuthorizationStore<WebContents>(() => {
  onChange();
  for (const owner of listeners) {
    if (!owner.isDestroyed() && !owner.isCrashed()) owner.send(AUTHORIZATION_IPC.changed);
  }
});

export function authorizationOwner(request: AuthorizationRequest) {
  return request.kind === 'worker-authorization' ? getMainWindow()?.webContents : getProjectTabOwner(request.projectId);
}

export function beginAuthorization(request: AuthorizationRequest, settle: (decision: AuthorizationDecision) => void,
  active: () => boolean = () => true) {
  const main = getMainWindow();
  const liveSource = () => !!getProjectsRepository().get(request.projectId) && active()
    && (!request.tabId || registeredTabProject(request.tabId) === request.projectId);
  if (!main || main.isDestroyed() || !liveSource()) return false;
  const owner = authorizationOwner(request);
  const foreground = owner && !moving(request.projectId) && isForegroundAuthorization(request, panes.get(owner),
    BrowserWindow.getFocusedWindow()?.webContents === owner);
  return store.add(request, foreground ? owner : undefined, settle, liveSource);
}

export function authorizationAttention(): AttentionBlocker[] {
  return store.background().map(request => ({
    key: request.requestId, kind: 'authorization', projectId: request.projectId,
    destination: { requestId: request.requestId, tabId: request.tabId },
    title: { 'browser-open': 'Open Web tab', 'web-fetch': 'Allow browser session access',
      [WEB_DOWNLOAD_AUTHORIZATION_KIND]: 'Allow browser download', 'worker-authorization': 'Authorize Autopilot worker' }[request.kind],
    detail: getProjectsRepository().get(request.projectId)?.name ?? request.projectId, expiresAt: request.expiresAt,
  }));
}

export const findAuthorization = store.request;
export const revealAuthorization = store.reveal;
export const withdrawAuthorization = store.withdraw;
export const cancelTabAuthorizations = store.cancelTab;

export function deferProjectAuthorizations(projectId: string) {
  const owner = getProjectTabOwner(projectId);
  if (owner) store.defer(owner, projectId);
}

export function resetAuthorizationFrame(contents: WebContents, closed: boolean) {
  panes.delete(contents);
  listeners.delete(contents);
  if (closed) store.defer(contents);
}

type Sender = Parameters<typeof isMainWindowFrame>[0];
export function decideAuthorization(event: Sender, id: string, kind: AuthorizationRequest['kind'], decision: AuthorizationDecision) {
  const request = store.request(id);
  if (!request || moving(request.projectId) || event.sender !== authorizationOwner(request)) return false;
  if (kind === 'worker-authorization' ? !isMainWindowFrame(event) : !canAccessProjectFrame(event, request.projectId)) return false;
  return store.decide(id, event.sender, kind, decision);
}

export function registerAuthorizationHandlers(changed: () => void, isTransferring: (projectId: string) => boolean) {
  onChange = changed;
  moving = isTransferring;
  ipcMain.handle(AUTHORIZATION_IPC.current, event => {
    if (!isMainWindowFrame(event) && !detachedProjectForFrame(event)) return [];
    listeners.add(event.sender);
    return store.presented(event.sender).filter(request => authorizationOwner(request) === event.sender);
  });
  ipcMain.on(AUTHORIZATION_IPC.pane, (event, pane: AuthorizationPane | null) => {
    if (!isMainWindowFrame(event) && !detachedProjectForFrame(event)) return;
    if (!pane) { panes.delete(event.sender); return; }
    if (!canAccessProjectFrame(event, pane.projectId) || !Array.isArray(pane.tabIds)) return;
    panes.set(event.sender, { projectId: pane.projectId, tabIds: pane.tabIds
      .filter(id => registeredTabProject(id) === pane.projectId).slice(0, 2) });
  });
}
