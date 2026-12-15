import { BrowserWindow, ipcMain, type WebContents } from 'electron';
import path from 'node:path';
import { IPC } from '@shared/ipc-channels';
import { DEFAULT_MAX_PROJECT_WINDOWS } from '@shared/defaults';
import { PROJECT_WINDOW_PRELOAD_ARGUMENT, PROJECT_WINDOW_QUERY, type ProjectWindowSnapshot } from '@shared/project-window';
import { getMainWindow, getSettings } from './app-state';
import { beginAttentionTransfer, bindAttentionWindow, finishAttentionTransfer, forgetAttention } from './attention';
import { bindDetachedProjectFrame, isMainWindowFrame, registeredTabProject, releaseDetachedProjectFrame, requireMainWindowFrame, setProjectTabOwner } from './ipc/main-frame';
import { bindSearchWindow } from './search-everywhere';
import { suspendPtyPresentation } from './pty-manager';
import { getProjectsRepository } from './projects/repository-provider';

interface ProjectWindow {
  projectId: string;
  main: WebContents;
  window: BrowserWindow;
  contents: WebContents;
  state: 'loading' | 'detaching' | 'detached' | 'capturing' | 'returning';
  events: Array<{ channel: string; args: unknown[] }>;
  snapshot?: ProjectWindowSnapshot;
  resolveBoot?: (ready: boolean) => void;
  timeout?: ReturnType<typeof setTimeout>;
}

const windows = new Map<string, ProjectWindow>();

export function detachedWindowContents(): WebContents[] {
  return [...windows.values()].map(entry => entry.contents).filter(contents => !contents.isDestroyed());
}

export function sendProjectAgentEvent(projectId: string | undefined, channel: string, args: unknown[]): boolean {
  const entry = projectId && windows.get(projectId);
  if (!entry || entry.state === 'loading') return false;
  if (entry.state === 'detached' && !entry.contents.isDestroyed()) entry.contents.send(channel, ...args);
  else entry.events.push({ channel, args });
  return true;
}

function sendPending(entry: ProjectWindow, contents: WebContents): void {
  const events = entry.events.splice(0);
  for (const { channel, args } of events) contents.send(channel, ...args);
}

function announce(): void {
  const main = getMainWindow()?.webContents;
  if (main && !main.isDestroyed()) main.send(IPC.PROJECT_WINDOW_CHANGED, [...windows.values()]
    .filter(entry => entry.snapshot && entry.state !== 'returning').map(entry => entry.projectId));
}

function cleanup(entry: ProjectWindow): void {
  clearTimeout(entry.timeout);
  entry.resolveBoot?.(false);
  windows.delete(entry.projectId);
  releaseDetachedProjectFrame(entry.projectId, entry.contents);
  announce();
}

function restoreMain(entry: ProjectWindow): void {
  clearTimeout(entry.timeout);
  if (entry.main.isDestroyed() || !entry.snapshot) {
    cleanup(entry);
    if (!entry.main.isDestroyed()) {
      sendPending(entry, entry.main);
      finishAttentionTransfer(entry.projectId, entry.main);
    }
    return;
  }
  beginAttentionTransfer(entry.projectId);
  entry.state = 'returning';
  for (const tabId of entry.snapshot.terminalTabIds) suspendPtyPresentation(entry.projectId, tabId);
  setProjectTabOwner(entry.projectId, entry.main);
  entry.main.send(IPC.PROJECT_WINDOW_RESTORE, entry.projectId, entry.snapshot);
}

function askReturn(entry: ProjectWindow): void {
  if (entry.state !== 'detached') return;
  entry.state = 'capturing';
  beginAttentionTransfer(entry.projectId);
  entry.contents.send(IPC.PROJECT_WINDOW_CAPTURE, entry.projectId);
  entry.timeout = setTimeout(() => {
    entry.state = 'detached';
    sendPending(entry, entry.contents);
    finishAttentionTransfer(entry.projectId, entry.contents);
  }, 10_000);
}

function assertSnapshotScope(projectId: string, snapshot: ProjectWindowSnapshot): void {
  const runtime = snapshot?.runtime as { tabs?: Array<{ id: string; type: string }> } | undefined;
  if (!Array.isArray(runtime?.tabs) || !Array.isArray(snapshot.terminalTabIds)
    || !Array.isArray(snapshot.agents) || !Array.isArray(snapshot.drafts)) {
    throw new Error('Invalid project presentation snapshot');
  }
  const tabIds = new Set<string>();
  for (const tab of runtime.tabs) {
    if (typeof tab?.id !== 'string' || tabIds.has(tab.id)) throw new Error('Invalid project tab');
    const owner = registeredTabProject(tab.id);
    if ((owner !== undefined || tab.type !== 'web') && owner !== projectId) throw new Error('Tab belongs to another project');
    tabIds.add(tab.id);
  }
  for (const tabId of snapshot.terminalTabIds) {
    if (!tabIds.has(tabId) || registeredTabProject(tabId) !== projectId) throw new Error('Terminal belongs to another project');
  }
  if (snapshot.health?.some(([tabId, health]) => !tabIds.has(tabId)
    || !['healthy', 'slow', 'unstable', 'dead'].includes(health?.state)
    || (health.rttMs !== undefined && !Number.isFinite(health.rttMs)))) {
    throw new Error('Invalid project connection health');
  }
  for (const entries of [snapshot.agents, snapshot.drafts]) {
    for (const entry of entries) {
      if (!Array.isArray(entry) || !tabIds.has(entry[0]) || registeredTabProject(entry[0]) !== projectId) {
        throw new Error('Agent View belongs to another project');
      }
    }
  }
}

export function registerProjectWindowHandlers(hasPendingPermission: (projectId: string) => boolean, isExiting: () => boolean): void {
  ipcMain.handle(IPC.PROJECT_WINDOW_OPEN, async (event, projectId: string) => {
    requireMainWindowFrame(event);
    if (isExiting()) throw new Error('Shelf is preparing to exit');
    if (windows.has(projectId)) throw new Error('The project already has a window');
    if (windows.size >= (getSettings().maxProjectWindows ?? DEFAULT_MAX_PROJECT_WINDOWS)) throw new Error('Max Project Windows reached');
    const project = getProjectsRepository().get(projectId);
    if (!project) throw new Error('Project no longer exists');
    if (hasPendingPermission(projectId)) throw new Error('Resolve the pending Agent permission request before opening this project in a window.');
    const window = new BrowserWindow({
      width: 1050, height: 740, show: false, title: project.name, autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, '../preload/preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: true,
        additionalArguments: [PROJECT_WINDOW_PRELOAD_ARGUMENT],
      },
    });
    const contents = window.webContents;
    const entry: ProjectWindow = { projectId, main: event.sender, window, contents, state: 'loading', events: [] };
    const booted = new Promise<boolean>(resolve => { entry.resolveBoot = resolve; });
    windows.set(projectId, entry);
    bindDetachedProjectFrame(projectId, contents);
    bindAttentionWindow(contents);
    bindSearchWindow(contents);
    contents.on('render-process-gone', () => {
      if (windows.get(projectId) === entry && !window.isDestroyed()) window.destroy();
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', navigation => navigation.preventDefault());
    window.on('close', close => {
      if (isExiting() || entry.state === 'loading') return;
      close.preventDefault();
      askReturn(entry);
    });
    window.on('closed', () => {
      forgetAttention(contents);
      if (windows.get(projectId) !== entry) return;
      if (isExiting() || entry.state === 'loading') cleanup(entry);
      else if (entry.state !== 'returning') restoreMain(entry);
    });
    try {
      if (process.env.VITE_DEV_SERVER_URL) {
        const url = new URL(process.env.VITE_DEV_SERVER_URL);
        url.searchParams.set(PROJECT_WINDOW_QUERY, projectId);
        await window.loadURL(url.href);
      } else {
        await window.loadFile(path.join(__dirname, '../index.html'), { query: { [PROJECT_WINDOW_QUERY]: projectId } });
      }
      const ready = await Promise.race([
        booted,
        new Promise<boolean>((_resolve, reject) => {
          entry.timeout = setTimeout(() => reject(new Error('Project renderer did not become ready')), 10_000);
        }),
      ]);
      clearTimeout(entry.timeout);
      if (!ready || window.isDestroyed()) throw new Error('Project window closed during load');
      if (hasPendingPermission(projectId)) throw new Error('Resolve the pending Agent permission request before opening this project in a window.');
      entry.state = 'detaching';
      beginAttentionTransfer(projectId);
      entry.main.send(IPC.PROJECT_WINDOW_CAPTURE, projectId);
      entry.timeout = setTimeout(() => {
        if (entry.snapshot) restoreMain(entry);
        else {
          sendPending(entry, entry.main);
          cleanup(entry);
          finishAttentionTransfer(projectId, entry.main);
          window.destroy();
        }
      }, 10_000);
    } catch (error) {
      if (windows.get(projectId) === entry) cleanup(entry);
      if (!window.isDestroyed()) window.destroy();
      throw error;
    }
  });

  ipcMain.handle(IPC.PROJECT_WINDOW_BOOT, event => {
    const entry = [...windows.values()].find(candidate => candidate.contents === event.sender && event.senderFrame === candidate.contents.mainFrame);
    entry?.resolveBoot?.(true);
    return !!entry;
  });
  ipcMain.handle(IPC.PROJECT_WINDOW_CAPTURED, (event, projectId: string, snapshot: ProjectWindowSnapshot) => {
    const entry = windows.get(projectId);
    if (!entry) throw new Error('Project window is unavailable');
    const detaching = entry.state === 'detaching' && isMainWindowFrame(event);
    const returning = entry.state === 'capturing' && entry.contents === event.sender && event.senderFrame === entry.contents.mainFrame;
    if (!detaching && !returning) throw new Error('Project capture is unavailable');
    assertSnapshotScope(projectId, snapshot);
    entry.snapshot = snapshot;
    for (const tabId of snapshot.terminalTabIds) suspendPtyPresentation(projectId, tabId);
    if (detaching) {
      setProjectTabOwner(projectId, entry.contents);
      entry.contents.send(IPC.PROJECT_WINDOW_RESTORE, projectId, snapshot);
      announce();
    } else restoreMain(entry);
  });
  ipcMain.handle(IPC.PROJECT_WINDOW_READY, (event, projectId: string) => {
    const entry = windows.get(projectId);
    if (!entry) return;
    if (entry.state === 'detaching' && entry.contents === event.sender && event.senderFrame === entry.contents.mainFrame) {
      entry.state = 'detached';
      clearTimeout(entry.timeout);
      sendPending(entry, entry.contents);
      finishAttentionTransfer(projectId, entry.contents);
      if (process.env.NODE_ENV !== 'test') entry.window.showInactive();
    } else if (entry.state === 'returning' && isMainWindowFrame(event)) {
      sendPending(entry, entry.main);
      cleanup(entry);
      finishAttentionTransfer(projectId, entry.main, () => {
        if (!entry.window.isDestroyed()) entry.window.destroy();
      });
    }
  });
  ipcMain.handle(IPC.PROJECT_WINDOW_FOCUS, (event, projectId: string) => {
    requireMainWindowFrame(event);
    const entry = windows.get(projectId);
    if (entry?.state === 'detached' && (process.env.NODE_ENV !== 'test' || process.env.SHELF_E2E_NATIVE_FOCUS === '1')) {
      entry.window.show();
      entry.window.focus();
    }
  });
  ipcMain.handle(IPC.PROJECT_WINDOW_RETURN, (event, projectId: string) => {
    const entry = windows.get(projectId);
    if (!entry || (!isMainWindowFrame(event) && (event.sender !== entry.contents || event.senderFrame !== entry.contents.mainFrame))) {
      throw new Error('Project window is unavailable');
    }
    askReturn(entry);
  });
}
