import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import type { WebSessionEntry, WebGrantsByProject } from '@shared/web-session';
import { listSessions, deleteSession } from '../web-session';
import { listDownloadGrants, revokeDownloadGrant } from '../web-download-grants';
import { listAllGrants, revoke } from '../web-grants';
import { listOriginLabels, setOriginLabel } from '../web-origin-labels';
import { requireMainWindowFrame } from './main-frame';
import { registerWebPermissionHandlers } from '../web-permission';
import { registerBrowserOpenHandlers } from '../browser-open';

// IPC for the Web settings UI and tab shortcuts. The web.fetch op itself + its
// permission gate are wired separately (with the agent-server op).
export function registerWebHandlers(): void {
  ipcMain.handle(IPC.WEB_LIST_SESSIONS, (): Promise<WebSessionEntry[]> => listSessions());

  ipcMain.handle(IPC.WEB_DELETE_SESSION, (_e, domain: unknown): Promise<void> => {
    if (typeof domain !== 'string' || !domain) return Promise.resolve();
    return deleteSession(domain);
  });

  ipcMain.handle(IPC.WEB_LIST_GRANTS, (): WebGrantsByProject => listAllGrants());

  ipcMain.handle(IPC.WEB_LIST_DOWNLOAD_GRANTS, event => {
    requireMainWindowFrame(event);
    return listDownloadGrants();
  });

  ipcMain.handle(IPC.WEB_REVOKE_DOWNLOAD_GRANT, (event, payload: unknown) => {
    requireMainWindowFrame(event);
    const { projectId, origin, destinationKey } = (payload ?? {}) as Record<string, unknown>;
    if (typeof projectId !== 'string' || typeof origin !== 'string' || typeof destinationKey !== 'string') return;
    revokeDownloadGrant(projectId, origin, destinationKey);
  });

  ipcMain.handle(IPC.WEB_LIST_ORIGIN_LABELS, event => {
    requireMainWindowFrame(event);
    return listOriginLabels();
  });

  ipcMain.handle(IPC.WEB_SET_ORIGIN_LABEL, (event, origin: unknown, label: unknown) => {
    requireMainWindowFrame(event);
    return setOriginLabel(origin, label);
  });

  ipcMain.handle(IPC.WEB_REVOKE_GRANT, (_e, payload: unknown): void => {
    const { projectId, origin } = (payload ?? {}) as { projectId?: string; origin?: string };
    if (!projectId || !origin) return;
    revoke(projectId, origin);
  });

  registerWebPermissionHandlers();
  registerBrowserOpenHandlers();
}
