import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { getMainWindow } from './app-state';
import { log } from '@shared/logger';
import type { WebPermissionMeta } from '@shared/web-session';

// Generic "main needs a user decision about web.fetch" channel. DECOUPLED from
// the agent tool-permission path: the request originates at the resource layer
// (handleAppTool → web session), so it's provider-agnostic.

export type WebPermissionDecision = 'once' | 'always' | 'deny';

const TIMEOUT_MS = 5 * 60_000;

interface Pending {
  settle: (decision: WebPermissionDecision) => void;
  timer: ReturnType<typeof setTimeout>;
}

let seq = 0;
const pending = new Map<string, Pending>();

export function requestWebPermission(meta: WebPermissionMeta): Promise<WebPermissionDecision> {
  seq += 1;
  const requestId = `wp-${seq}`;

  return new Promise<WebPermissionDecision>((resolve) => {
    const timer = setTimeout(() => {
      log.error('web-permission', `request ${requestId} for ${meta.origin} timed out → deny`);
      finish(requestId, 'deny');
    }, TIMEOUT_MS);
    timer.unref?.();

    pending.set(requestId, { settle: resolve, timer });

    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC.WEB_PERMISSION_REQUEST, { requestId, ...meta });
    } else {
      finish(requestId, 'deny');
    }
  });
}

function finish(requestId: string, decision: WebPermissionDecision): void {
  const p = pending.get(requestId);
  if (!p) return;
  pending.delete(requestId);
  clearTimeout(p.timer);

  // Dismiss the desktop popup if it's still up.
  const win = getMainWindow();
  if (win && !win.isDestroyed()) win.webContents.send(IPC.WEB_PERMISSION_CLOSE, { requestId });

  p.settle(decision);
}

function normalize(value: string): WebPermissionDecision {
  return value === 'always' ? 'always' : value === 'once' ? 'once' : 'deny';
}

export function registerWebPermissionHandlers(): void {
  ipcMain.handle(IPC.WEB_PERMISSION_RESOLVE, (_e, payload: unknown) => {
    const { requestId, decision } = (payload ?? {}) as { requestId?: string; decision?: string };
    if (!requestId) return;
    finish(requestId, normalize(decision ?? 'deny'));
  });
}
