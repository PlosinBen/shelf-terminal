import { BrowserWindow, ipcMain } from 'electron';
import { TERMINAL_STARTUP_LOG_TAG } from '../terminal-init-session';
import { log } from '@shared/logger';
import { IPC } from '@shared/ipc-channels';
import { isPtyPresentedTo, attachPtyPresentation, trackPtySize, spawnPty, writePty, resizePty, killPty, setMuted, terminalPreviewContext, recallPtyCommand } from '../pty-manager';
import { getMainWindow, getSettings } from '../app-state';
import { canAccessProjectFrame, hasRegisteredTab, registeredTabProject, registerTab, unregisterTab } from './main-frame';
import { getProjectsRepository } from '../projects/repository-provider';
import { resolveProjectEnv } from '../project-env';
import type { PtyAttachPayload, PtySpawnPayload, PtyInputPayload, PtyResizePayload, PtyKillPayload } from '@shared/types';
import { createConnector } from '../connector';
import { ensureExternalUrlLauncher } from '../external-url-launcher';
import { readLinkFile } from '../link-file-preview';
import type { LinkPreviewResult, TerminalPreviewInput } from '@shared/link-open-intent';
import type { TerminalRecallInput } from '@shared/terminal-recall';

function senderWindow(contents: Electron.WebContents) {
  const main = getMainWindow();
  return contents === main?.webContents ? main : BrowserWindow.fromWebContents(contents);
}

export function registerPtyHandlers(): void {
  ipcMain.handle(IPC.PTY_SPAWN, async (event, payload: PtySpawnPayload) => {
    const project = getProjectsRepository().get(payload.projectId);
    if (!project) throw new Error('Project no longer exists');
    if (!registerTab(event, project.id, payload.tabId)) throw new Error('Terminal belongs to another renderer');
    const { cwd, connection, initScript, terminalShell } = project;
    const started = Date.now();
    const context = `project=${payload.projectId} tab=${payload.tabId} connection=${connection.type}`;
    let stage = 'request';
    const trace = (next: string) => {
      stage = next;
      log.info(TERMINAL_STARTUP_LOG_TAG, `${context} stage=${stage} elapsedMs=${Date.now() - started}`);
    };
    trace(stage);
    const window = senderWindow(event.sender);
    if (!window) throw new Error('Terminal renderer is no longer available');
    const stopTrackingSize = trackPtySize(payload.tabId, payload.size);
    try {
      trace('environment:start');
      // Resolve canonical project env in MAIN instead of trusting a renderer payload.
      const env = resolveProjectEnv(payload.projectId);
      trace('environment:complete');
      trace('spawn:start');
      await spawnPty(
        payload.projectId,
        payload.tabId,
        cwd,
        connection,
        window,
        initScript ?? undefined,
        payload.tabCmd,
        env,
        undefined,
        {
          projectShell: terminalShell,
          localWindowsShell: getSettings().localWindowsTerminalShell,
          async prepareRequiredEnv() {
            trace('launcher:start');
            const launcher = await ensureExternalUrlLauncher(
              createConnector(connection), connection, undefined, (step) => trace(`launcher:${step}`),
            );
            trace('launcher:complete');
            if (!hasRegisteredTab(event, payload.tabId)) throw new Error('Terminal ownership changed during startup');
            return { BROWSER: launcher };
          },
        },
      );
      trace('spawn:returned');
    } catch {
      stopTrackingSize();
      // Exec errors can contain full commands/env; record only the failed boundary.
      log.error(TERMINAL_STARTUP_LOG_TAG, `${context} stage=${stage} failed elapsedMs=${Date.now() - started}`);
      throw new Error('Terminal launch could not be prepared. Check the project connection and configuration.');
    }
  });

  ipcMain.handle(IPC.PTY_ATTACH, (event, { projectId, tabId, size }: PtyAttachPayload) => {
    if (!hasRegisteredTab(event, tabId) || !canAccessProjectFrame(event, projectId)) {
      throw new Error('Terminal belongs to another renderer');
    }
    if (!Number.isSafeInteger(size?.cols) || size.cols < 1 || !Number.isSafeInteger(size.rows) || size.rows < 1) {
      throw new Error('Invalid terminal dimensions');
    }
    const window = senderWindow(event.sender);
    if (!window || !attachPtyPresentation(projectId, tabId, window, size)) {
      throw new Error('Terminal is unavailable for attach');
    }
  });

  ipcMain.handle(IPC.PTY_KILL, (event, payload: PtyKillPayload) => {
    if (!hasRegisteredTab(event, payload.tabId)) throw new Error('Terminal belongs to another renderer');
    killPty(payload.tabId);
    unregisterTab(event, payload.tabId);
  });

  ipcMain.handle(IPC.PTY_PREVIEW_FILE, async (event, payload: TerminalPreviewInput): Promise<LinkPreviewResult> => {
    const { tabId, projectId, commandId, url } = payload ?? {};
    if (typeof url !== 'string' || !url || url.length > 8192 || /[\p{Cc}\p{Cf}]/u.test(url)
      || (commandId !== undefined && (!Number.isSafeInteger(commandId) || commandId < 1))) {
      throw new Error('Invalid Terminal file preview request');
    }
    const context = () => {
      if (!hasRegisteredTab(event, tabId) || registeredTabProject(tabId) !== projectId || !getProjectsRepository().get(projectId)) {
        throw new Error('Terminal belongs to another renderer');
      }
      return terminalPreviewContext(event.sender, projectId, tabId, commandId);
    };
    const target = context();
    const result = await readLinkFile({ url }, target, target.runtime, true);
    if (context().lease !== target.lease) throw new Error('Terminal presentation changed');
    return result;
  });

  ipcMain.handle(IPC.PTY_RECALL_COMMAND, (event, payload: TerminalRecallInput) =>
    !!payload && hasRegisteredTab(event, payload.tabId) && Number.isSafeInteger(payload.promptId)
    && recallPtyCommand(event.sender, payload));

  // Renderer → Main (send, fire-and-forget)
  ipcMain.on(IPC.PTY_INPUT, (event, payload: PtyInputPayload) => {
    if (hasRegisteredTab(event, payload.tabId) && isPtyPresentedTo(payload.tabId, event.sender)) writePty(payload.tabId, payload.data);
  });

  ipcMain.on(IPC.PTY_RESIZE, (event, payload: PtyResizePayload) => {
    if (hasRegisteredTab(event, payload.tabId) && isPtyPresentedTo(payload.tabId, event.sender)) resizePty(payload.tabId, payload.cols, payload.rows);
  });

  ipcMain.on(IPC.PTY_MUTE, (event, payload: { tabId: string; muted: boolean }) => {
    if (hasRegisteredTab(event, payload.tabId)) setMuted(payload.tabId, payload.muted);
  });
}
