import { initializeMetricsStore, closeMetricsStore } from './storage/metrics-store';
import { openPerformanceMetrics, registerPerformanceMetricsHandlers } from './performance-metrics-window';
import { detachedWindowContents, registerProjectWindowHandlers } from './detached-project-windows';
import { app, BrowserWindow, dialog, Menu, ipcMain, powerMonitor } from 'electron';
import path from 'path';
import fs from 'fs';
import { killAllPtys, setPtyObserver } from './pty-manager';
import { bootstrap } from './bootstrap';
import { initAutoUpdater, stopAutoUpdater, manualCheckForUpdate } from './updater';
import { buildAppMenu } from './app-menu';
import { isReloadKeyEvent } from './reload-guard';
import { isOrdinaryReloadKey } from '@shared/reload-shortcut';
import { isDevToolsKeyEvent } from './devtools-guard';
import { shouldInstallAppMenu } from './menu-platform';
import { cleanupConnectors } from './connector';
import { log, setLogLevel, setFileWriter } from '@shared/logger';
import { initializeChannelLog } from './channel-log';
import { applyUserDataIsolation } from './user-data-path';
import { initAgentManager, disposeAllAgents, hasPendingProjectPermission, agentWakeDiagnostics } from './agent';
import { getMainWindow, setMainWindow, setSettings } from './app-state';
import { setProjectsRepository } from './projects/repository-provider';
import { getRootNotesCleanup } from './records/root-notes';
import { closeAgentHistoryStore, getAgentHistoryStore, initializeAgentHistoryStore } from './storage/agent-history-store';
import { registerAllIpcHandlers } from './ipc';
import { startNotesTrashRetention } from './records/notes-trash-service';
import { hardenWebSession, installWebviewHardening } from './web-session-harden';
import { registerLocalDocumentScheme } from './local-document-web';
import { shouldRecreateWindowOnActivate } from './window-lifecycle';
import { primeShellEnv } from './connector/shell-env';
import { disposeProcessMemory, initProcessMemory } from './process-memory-manager';
import { requestExternalUrlIntent } from './external-url-intent';
import { createExternalWindowOpenHandler, handleExternalWillNavigate } from './external-navigation';
import { formatTabLogId } from '@shared/tab-id';
import { registerWorkerAuthorization } from './worker-authorization';
import { IPC } from '@shared/ipc-channels';
import { APP_EXIT_DECISION } from '@shared/app-exit';
import { createAppExitBridge, createAppExitController } from './app-exit';
import { bindSearchWindow, registerSearchEverywhereHandlers } from './search-everywhere';
import { createSearchRecentsStore } from './storage/search-recents-store';
import { bindAttentionWindow, registerAttentionHandlers } from './attention';

applyUserDataIsolation();
registerLocalDocumentScheme();

function createWindow() {
  const isMac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    autoHideMenuBar: true,
    show: process.env.NODE_ENV !== 'test',
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // Enables the <webview> tag used by the Web tab (login surface + agent
      // web.fetch session). Web content stays isolated in its own process; the
      // webview itself is hardened in WebTabView (no nodeintegration, scoped
      // partition). See web-tab network-identity design.
      webviewTag: true,
    },
  });
  setMainWindow(win);
  bindAttentionWindow(win.webContents);
  bindSearchWindow(win.webContents);
  win.webContents.on('did-attach-webview', (_event, guest) => {
    guest.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && isOrdinaryReloadKey(input, isMac)) {
        event.preventDefault();
        if (!input.isAutoRepeat && !exitController.preparing()) guest.reload();
        return;
      }
      const modOnly = isMac ? input.meta && !input.control : input.control && !input.meta;
      if (input.type !== 'keyDown' || !modOnly || input.shift || input.alt || !/^[1-9]$/.test(input.key)) return;
      event.preventDefault();
      win.webContents.send(IPC.WEB_SWITCH_TAB, Number(input.key));
    });
  });
  win.on('close', event => {
    if (exitController.committed()) return;
    event.preventDefault();
    void requestQuit();
  });

  // Win/Linux: drop the in-window menu bar so Alt no longer reveals/toggles it
  // (layout tearing). macOS keeps its system top menu bar. See menu-platform.ts.
  if (!isMac) win.removeMenu();

  const reportExternalUrlFailure = (message: string) => {
    void dialog.showMessageBox(win, {
      type: 'warning',
      title: 'External link blocked',
      message: 'Shelf could not handle this external link.',
      detail: message,
      buttons: ['OK'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
  };
  const externalNavigation = {
    request: requestExternalUrlIntent,
    reportFailure: reportExternalUrlFailure,
  };

  const openExternal = createExternalWindowOpenHandler(externalNavigation);
  win.webContents.setWindowOpenHandler(openExternal);

  // Defense-in-depth: if anything tries to navigate the renderer frame away
  // from Shelf (markdown link missing target=_blank, stray window.location,
  // form submission, etc.), block the navigation and offer to open the URL
  // in the system browser instead. We never want the renderer to actually
  // navigate — that wipes agent state, terminal scrollback, panel layout.
  win.webContents.on('will-navigate', (event, url) => {
    // Initial app load (file:// in prod, vite dev server URL in dev) is allowed
    // to pass through; only intercept post-load navigations.
    handleExternalWillNavigate(
      event,
      url,
      win.webContents.getURL(),
      externalNavigation,
    );
  });

  const confirmReload = () => {
    if (exitController.preparing()) return;
    dialog
      .showMessageBox(win, {
        type: 'question',
        title: 'Reload Shelf?',
        message: 'Reloading the window clears terminal scrollback.',
        detail: 'Active pty processes keep running, but visible output history will be lost. Continue?',
        buttons: ['Cancel', 'Reload'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      .then((result) => {
        if (result.response === 1 && !win.isDestroyed()) {
          win.webContents.reload();
        }
      });
  };

  // Ordinary reload reaches the host DOM so the address input can claim it.
  // The application menu deliberately has no reload accelerator.
  win.webContents.on('before-input-event', (event, input) => {
    // Keep the DevTools escape hatch in main in case the renderer is broken.
    if (isDevToolsKeyEvent(input)) {
      event.preventDefault();
      win.webContents.toggleDevTools();
      return;
    }
    if (!isReloadKeyEvent(input) || isOrdinaryReloadKey(input, isMac)) return;
    event.preventDefault();
    confirmReload();
  });
  const onConfirmReload = (event: Electron.IpcMainEvent) => {
    if (event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame) confirmReload();
  };
  ipcMain.on(IPC.WINDOW_CONFIRM_RELOAD, onConfirmReload);
  const onResume = () => {
    if (!win.isDestroyed()) win.webContents.send(IPC.WINDOW_SYSTEM_RESUMED);
    for (const contents of detachedWindowContents()) {
      if (!contents.isCrashed()) contents.send(IPC.WINDOW_SYSTEM_RESUMED);
    }
  };
  powerMonitor.on('resume', onResume);

  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, '../index.html'));
  }

  win.on('closed', () => {
    powerMonitor.removeListener('resume', onResume);
    ipcMain.removeListener(IPC.WINDOW_CONFIRM_RELOAD, onConfirmReload);
    setMainWindow(null);
  });
}

registerAllIpcHandlers();
registerPerformanceMetricsHandlers();
registerAttentionHandlers();
registerProjectWindowHandlers(hasPendingProjectPermission, () => exitController.committed());
const presentWorkerAuthorization = registerWorkerAuthorization(() => exitController.preparing() || exitController.committed());
// ── App lifecycle ──

app.whenReady().then(async () => {
  // macOS only — owns the system top menu bar. Win/Linux drop the menu
  // entirely (createWindow → win.removeMenu()). See menu-platform.ts.
  if (shouldInstallAppMenu(process.platform)) {
    Menu.setApplicationMenu(buildAppMenu({
      onCheckForUpdates: manualCheckForUpdate,
      onOpenPerformanceMetrics: openPerformanceMetrics,
      onOpenSearchEverywhere: () => {
        const main = getMainWindow()?.webContents;
        const focused = BrowserWindow.getFocusedWindow()?.webContents;
        const target = focused && detachedWindowContents().includes(focused) ? focused : main;
        if (target && !target.isDestroyed() && !target.isCrashed()) target.send(IPC.SEARCH_EVERYWHERE_OPEN);
      },
    }));
  }

  const logBaseDir = path.join(app.getPath('userData'), 'logs');
  setFileWriter((line) => {
    const now = new Date();
    const yyyymm = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
    const mmdd = `${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    const dir = path.join(logBaseDir, yyyymm);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `${mmdd}.log`), line + '\n');
  });

  initializeChannelLog(logBaseDir);
  const envLogLevel = process.env.LOG_LEVEL as import('../shared/types').LogLevel | undefined;
  if (envLogLevel) setLogLevel(envLogLevel);

  const { projectsRepository, settings } = bootstrap(projectId => searchRecents?.prune(projectId));
  setProjectsRepository(projectsRepository);
  try {
    const projectsFile = path.join(app.getPath('userData'), 'projects.json');
    await getRootNotesCleanup().recoverStorage(fs.existsSync(projectsFile) ? projectsRepository.getAll() : null);
  } catch (error) {
    log.error('root-notes', 'Could not recover pending project storage cleanup', error);
  }
  searchRecents = createSearchRecentsStore(app.getPath('userData'), id => !!projectsRepository.get(id));
  registerSearchEverywhereHandlers(searchRecents);
  try {
    initializeAgentHistoryStore(path.join(app.getPath('userData'), 'agent-history.sqlite'));
    const projects = projectsRepository.getAll();
    getAgentHistoryStore().recoverProjectCleanup(
      new Set(projects.map(project => project.id)),
      new Set(projects.flatMap(project => Object.keys(project.agentViews))),
    );
  } catch (error) {
    log.error('agent-history', `Could not initialize Agent history storage: ${String(error)}`);
  }
  try {
    initializeMetricsStore(path.join(app.getPath('userData'), 'metrics.sqlite'));
  } catch (error) {
    log.error('metrics', `Could not initialize performance metrics storage: ${String(error)}`);
  }
  setSettings(settings);
  startNotesTrashRetention();
  initProcessMemory(settings.showMemoryUsage);

  if (!envLogLevel) setLogLevel(settings.logLevel);

  log.info('app', `starting, logLevel=${settings.logLevel}, userData=${app.getPath('userData')}`);

  hardenWebSession();
  installWebviewHardening();
  createWindow();

  // Warm the login-shell env in the background now that the window is up. Not
  // done at import (it cost ~6s synchronously on cold start); projects start
  // disconnected so nothing needs it until the user connects, by which point
  // this async prime has usually finished. No-op on Windows.
  primeShellEnv();

  // Agent View wiring
  initAgentManager(() => getMainWindow(), presentWorkerAuthorization);
  powerMonitor.on('suspend', agentWakeDiagnostics.suspend);
  powerMonitor.on('resume', agentWakeDiagnostics.resume);

  setPtyObserver({
    onExternalUrl: (projectId, tabId, url) => {
      void requestExternalUrlIntent({
        url,
        reason: 'Open a link requested by a terminal command',
        source: { kind: 'project-tab', projectId, tabId },
      }).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        log.error(
          'external-url-intent',
          `terminal request rejected project=${projectId} tab=${formatTabLogId(tabId)}: ${message}`,
        );
      });
    },
    onProtocolAnomaly: (projectId, tabId, anomaly) => {
      log.error(
        'external-url-intent',
        `terminal protocol anomaly project=${projectId} tab=${formatTabLogId(tabId)} kind=${anomaly}`,
      );
    },
  });
  if (process.env.NODE_ENV !== 'test' && app.isPackaged) {
    initAutoUpdater(getMainWindow()!, requestQuit);
  }
});

let searchRecents: ReturnType<typeof createSearchRecentsStore> | undefined;
let shutdownStarted = false;
function shutdown() {
  if (shutdownStarted) return;
  shutdownStarted = true;
  powerMonitor.removeListener('suspend', agentWakeDiagnostics.suspend);
  powerMonitor.removeListener('resume', agentWakeDiagnostics.resume);
  agentWakeDiagnostics.dispose();
  searchRecents?.flush();
  disposeProcessMemory();
  killAllPtys();
  disposeAllAgents();
  stopAutoUpdater();
  cleanupConnectors();
}

const exitBridges = new Map<Electron.WebContents, ReturnType<typeof createAppExitBridge>>();
function prepareExit(requestId: string) {
  const contents = getMainWindow()?.webContents;
  if (!contents || contents.isDestroyed()) throw new Error('Shelf renderer is unavailable');
  return Promise.all([contents, ...detachedWindowContents()].map(renderer => {
    const bridge = createAppExitBridge({
      send: (request, cancelled) => {
        if (renderer.isDestroyed()) {
          if (cancelled) return;
          throw new Error('Shelf renderer is unavailable');
        }
        renderer.send(cancelled ? IPC.APP_EXIT_CANCEL : IPC.APP_EXIT_PREPARE, request);
      },
      isCurrentSender: sender => sender === renderer,
      warn: message => log.warn('app-exit', message),
    });
    exitBridges.set(renderer, bridge);
    return bridge.prepare(requestId);
  })).then(() => {});
}

function cancelExit(requestId: string) {
  for (const bridge of exitBridges.values()) bridge.cancel(requestId);
  exitBridges.clear();
}

ipcMain.on(IPC.APP_EXIT_RESULT, (event, result) => {
  if (event.senderFrame === event.sender.mainFrame) exitBridges.get(event.sender)?.accept(event.sender, result);
});

const exitController = createAppExitController({
  prepare: prepareExit,
  cancel: cancelExit,
  quit: () => app.quit(),
  prompt: async ({ error, unresponsive }) => {
    const detail = error instanceof Error ? error.message : String(error);
    log.warn('app-exit', `history preparation failed unresponsive=${unresponsive}: ${detail}`);
    const result = await dialog.showMessageBox({
      type: 'warning',
      title: 'Could not save Agent history',
      message: unresponsive ? 'Shelf did not respond while saving Agent history.' : 'Agent history could not be saved.',
      detail: `${detail}\n\n${unresponsive ? 'Exit anyway may lose unsaved content. ' : ''}Cancel exit to keep the current Views running, or retry saving.`,
      buttons: unresponsive ? ['Cancel exit', 'Retry', 'Exit anyway'] : ['Cancel exit', 'Retry'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (result.response === 1) return APP_EXIT_DECISION.RETRY;
    if (unresponsive && result.response === 2) {
      log.warn('app-exit', 'user explicitly chose exit without confirmed history persistence');
      return APP_EXIT_DECISION.FORCE;
    }
    return APP_EXIT_DECISION.CANCEL;
  },
});

async function requestQuit(commit?: () => void): Promise<boolean> {
  try { return await exitController.request(commit); }
  catch (error) {
    log.error('app-exit', `exit preparation failed: ${String(error)}`);
    dialog.showErrorBox('Could not exit Shelf', String(error));
    return false;
  }
}

app.on('window-all-closed', () => {
  shutdown();
  app.quit();
});

app.on('before-quit', event => {
  if (!exitController.committed() && getMainWindow()) {
    event.preventDefault();
    void requestQuit();
    return;
  }
  shutdown();
});

app.on('will-quit', closeAgentHistoryStore);
app.on('will-quit', closeMetricsStore);

// macOS can emit `activate` on launch BEFORE the app is ready; creating a
// BrowserWindow then crashes the process ("Cannot create BrowserWindow before
// app is ready"). Guard on app.isReady() in addition to the no-window check.
app.on('activate', () => {
  if (shouldRecreateWindowOnActivate(app.isReady(), getMainWindow() !== null)) {
    createWindow();
  }
});
