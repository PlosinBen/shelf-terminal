import { ipcMain } from 'electron';
import { AUTHORIZATION_TIMEOUT_MS } from '@shared/authorization';
import { IPC } from '@shared/ipc-channels';
import type { WebPermissionMeta } from '@shared/web-session';
import { beginAuthorization, decideAuthorization } from './authorization';

export type WebPermissionDecision = 'once' | 'always' | 'deny';

export function requestWebPermission(meta: WebPermissionMeta, tabId?: string, active?: () => boolean): Promise<WebPermissionDecision> {
  return new Promise(resolve => {
    const request = {
      kind: 'web-fetch' as const, requestId: crypto.randomUUID(), projectId: meta.projectId, tabId, meta,
      expiresAt: Date.now() + AUTHORIZATION_TIMEOUT_MS,
    };
    if (!beginAuthorization(request, decision => resolve(decision === 'once' || decision === 'always' ? decision : 'deny'), active)) {
      resolve('deny');
    }
  });
}

export function registerWebPermissionHandlers(): void {
  ipcMain.handle(IPC.WEB_PERMISSION_RESOLVE, (event, payload: unknown) => {
    const { requestId, decision } = (payload ?? {}) as { requestId?: string; decision?: string };
    if (typeof requestId !== 'string') return false;
    return decideAuthorization(event, requestId, 'web-fetch', decision === 'always' || decision === 'once' ? decision : 'deny');
  });
}
