import { ipcMain } from 'electron';
import { AUTHORIZATION_TIMEOUT_MS } from '@shared/authorization';
import { IPC } from '@shared/ipc-channels';
import { getMainWindow } from './app-state';
import { sendProjectAgentEvent } from './detached-project-windows';
import type { BrowserOpenMeta, BrowserOpenDecision } from '@shared/web-session';
import { beginAuthorization, decideAuthorization } from './authorization';

export function requestBrowserOpen(meta: BrowserOpenMeta, tabId?: string, active?: () => boolean): Promise<BrowserOpenDecision> {
  return new Promise(resolve => {
    const request = {
      kind: 'browser-open' as const, requestId: crypto.randomUUID(), projectId: meta.projectId, tabId, meta,
      expiresAt: Date.now() + AUTHORIZATION_TIMEOUT_MS,
    };
    if (!beginAuthorization(request, decision => resolve(decision === 'open' ? 'open' : 'deny'), active)) resolve('deny');
  });
}

/** Route approved Web tabs through the same ownership barrier as Agent events. */
export function openWebTab(projectId: string, url: string): void {
  const payload = { projectId, url };
  if (sendProjectAgentEvent(projectId, IPC.WEB_OPEN_TAB, [payload])) return;
  const contents = getMainWindow()?.webContents;
  if (contents && !contents.isDestroyed()) contents.send(IPC.WEB_OPEN_TAB, payload);
}

export function registerBrowserOpenHandlers(): void {
  ipcMain.handle(IPC.WEB_BROWSER_OPEN_RESOLVE, (event, payload: unknown) => {
    const { requestId, decision } = (payload ?? {}) as { requestId?: string; decision?: string };
    if (typeof requestId !== 'string') return false;
    return decideAuthorization(event, requestId, 'browser-open', decision === 'open' ? 'open' : 'deny');
  });
}
