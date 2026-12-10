import { ipcMain } from 'electron';
import { TERMINAL_STARTUP_LOG_TAG } from '../terminal-init-session';
import { log } from '@shared/logger';
import { IPC } from '@shared/ipc-channels';
import { trackPtySize, spawnPty, writePty, resizePty, killPty, setMuted } from '../pty-manager';
import { claimProjectTab, forgetProjectTab, ownerWindowForContents, ownsProjectTab } from '../project-windows';
import { getProjectsRepository } from '../projects/repository-provider';
import { resolveProjectEnv } from '../project-env';
import type { PtySpawnPayload, PtyInputPayload, PtyResizePayload, PtyKillPayload } from '@shared/types';
import { createConnector } from '../connector';
import { ensureExternalUrlLauncher } from '../external-url-launcher';

export function registerPtyHandlers(): void {
  ipcMain.handle(IPC.PTY_SPAWN, async (event, payload: PtySpawnPayload) => {
    const project = getProjectsRepository().get(payload.projectId);
    if (!project) throw new Error('Project no longer exists');
    if (!claimProjectTab(event, project.id, payload.tabId)) throw new Error('Terminal belongs to another renderer');
    const { cwd, connection, initScript } = project;
    const started = Date.now();
    const context = `project=${payload.projectId} tab=${payload.tabId} connection=${connection.type}`;
    let stage = 'request';
    const trace = (next: string) => {
      stage = next;
      log.info(TERMINAL_STARTUP_LOG_TAG, `${context} stage=${stage} elapsedMs=${Date.now() - started}`);
    };
    trace(stage);
    const contents = event.sender;
    const mainWindow = {
      webContents: contents,
      isDestroyed: () => contents.isDestroyed(),
      isFocused: () => ownerWindowForContents(contents)?.isFocused() ?? false,
    };
    if (mainWindow) {
      const stopTrackingSize = trackPtySize(payload.tabId, payload.size);
      try {
        trace('environment:start');
        // Resolve canonical project env in MAIN instead of trusting a renderer payload.
        const env = resolveProjectEnv(payload.projectId);
        trace('environment:complete');
        trace('launcher:start');
        const launcher = await ensureExternalUrlLauncher(
          createConnector(connection),
          connection,
          undefined,
          (step) => trace(`launcher:${step}`),
        );
        trace('launcher:complete');
        trace('spawn:start');
        await spawnPty(
          payload.projectId,
          payload.tabId,
          cwd,
          connection,
          mainWindow,
          initScript ?? undefined,
          payload.tabCmd,
          env,
          { BROWSER: launcher },
        );
        trace('spawn:returned');
      } catch (error) {
        stopTrackingSize();
        // Exec errors can contain full commands/env; record only the failed boundary.
        log.error(TERMINAL_STARTUP_LOG_TAG, `${context} stage=${stage} failed elapsedMs=${Date.now() - started}`);
        throw error;
      }
    } else {
      log.warn(TERMINAL_STARTUP_LOG_TAG, `${context} skipped=no-main-window`);
    }
  });

  ipcMain.handle(IPC.PTY_KILL, (event, payload: PtyKillPayload) => {
    if (!ownsProjectTab(event, payload.tabId)) throw new Error('Terminal belongs to another renderer');
    killPty(payload.tabId);
    forgetProjectTab(payload.tabId);
  });

  // Renderer → Main (send, fire-and-forget)
  ipcMain.on(IPC.PTY_INPUT, (event, payload: PtyInputPayload) => {
    if (ownsProjectTab(event, payload.tabId)) writePty(payload.tabId, payload.data);
  });

  ipcMain.on(IPC.PTY_RESIZE, (event, payload: PtyResizePayload) => {
    if (ownsProjectTab(event, payload.tabId)) resizePty(payload.tabId, payload.cols, payload.rows);
  });

  ipcMain.on(IPC.PTY_MUTE, (event, payload: { tabId: string; muted: boolean }) => {
    if (ownsProjectTab(event, payload.tabId)) setMuted(payload.tabId, payload.muted);
  });
}
