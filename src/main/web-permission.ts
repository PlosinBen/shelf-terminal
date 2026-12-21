import { ipcMain } from 'electron';
import { AUTHORIZATION_TIMEOUT_MS, type AuthorizationRequest } from '@shared/authorization';
import { IPC } from '@shared/ipc-channels';
import { WEB_DOWNLOAD_AUTHORIZATION_KIND, type WebPermissionMeta } from '@shared/web-session';
import { beginAuthorization, decideAuthorization, findAuthorization, withdrawAuthorization } from './authorization';

export type WebPermissionDecision = 'once' | 'always' | 'deny';

export function requestWebPermission(meta: WebPermissionMeta, tabId?: string, active?: () => boolean): Promise<WebPermissionDecision>;
export function requestWebPermission(meta: WebPermissionMeta, tabId: string | undefined, active: () => boolean,
  signal: AbortSignal): Promise<WebPermissionDecision | null>;
export function requestWebPermission(meta: WebPermissionMeta, tabId?: string, active?: () => boolean,
  signal?: AbortSignal): Promise<WebPermissionDecision | null> {
  return new Promise(resolve => {
    const kind = meta.downloadDestination ? WEB_DOWNLOAD_AUTHORIZATION_KIND : 'web-fetch';
    const request: AuthorizationRequest = { kind, requestId: crypto.randomUUID(), projectId: meta.projectId, tabId, meta,
      expiresAt: Date.now() + AUTHORIZATION_TIMEOUT_MS };
    const cancel = () => {
      withdrawAuthorization(request.requestId);
      resolve(null);
    };
    if (signal?.aborted) {
      resolve(null);
      return;
    }
    if (!beginAuthorization(request, decision => {
      signal?.removeEventListener('abort', cancel);
      if (decision === 'once' || decision === 'always' || decision === 'deny') resolve(decision);
      else resolve(signal ? null : 'deny');
    }, active)) {
      resolve(signal ? null : 'deny');
      return;
    }
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

export function registerWebPermissionHandlers(): void {
  ipcMain.handle(IPC.WEB_PERMISSION_RESOLVE, (event, payload: unknown) => {
    const { requestId, decision } = (payload ?? {}) as { requestId?: string; decision?: string };
    if (typeof requestId !== 'string') return false;
    const kind = findAuthorization(requestId)?.kind;
    if (kind !== 'web-fetch' && kind !== WEB_DOWNLOAD_AUTHORIZATION_KIND) return false;
    return decideAuthorization(event, requestId, kind, decision === 'always' || decision === 'once' ? decision : 'deny');
  });
}
