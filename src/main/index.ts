import { app, BrowserWindow, dialog, Menu, ipcMain, type WebContents } from 'electron';
import path from 'path';
import { pathToFileURL } from 'node:url';
import fs from 'fs';
import { writePty, killAllPtys, setPtyObserver } from './pty-manager';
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
import { migratePmNotes } from './migrations/migrate-pm-notes';
import { handlePmSend, handleTabEvent, stopGeneration, setWritePtyFn, initAwayMode, initPmActive, initTelegramBridge, setProjectsProvider, setStateChangeCallback, stopTelegram, setMessageCallback, setCallbackQueryHandler, setStopCallback, handlePtyData, handlePtyRemove, handlePtyClear } from './pm';
import { applyPmActive } from './ipc/pm';
import { initAgentManager, disposeAllAgents } from './agent';
import { getMainWindow, setMainWindow, setSettings, getSettings } from './app-state';
import { setProjectsRepository } from './projects/repository-provider';
import { registerAllIpcHandlers } from './ipc';
import { isShelfModalBlocking, openReservedShellWindow, registerShelfModals } from './shelf-modal';
import { hardenWebSession, installWebviewHardening } from './web-session-harden';
import { registerLocalDocumentScheme } from './local-document-web';
import { shouldRecreateWindowOnActivate } from './window-lifecycle';
import { primeShellEnv } from './connector/shell-env';
import { disposeProcessMemory, initProcessMemory } from './process-memory-manager';
import { requestExternalUrlIntent } from './external-url-intent';
import { createExternalWindowOpenHandler, handleExternalWillNavigate } from './external-navigation';
import { formatTabLogId } from '@shared/tab-id';
import { IPC } from '@shared/ipc-channels';
import { APP_EXIT_DECISION } from '@shared/app-exit';
import { createAppExitBridge, createAppExitController } from './app-exit';

import { bindProjectWindowReactivation, closeProjectWindows, ownerWindowForContents, projectIdForContents, projectContentsForExit, projectRuntimeSender, registerProjectWindowHandlers } from './project-windows';

const shelfPreload = path.join(__dirname, '../preload/preload.js');
const rendererUrl = () => process.env.VITE_DEV_SERVER_URL ?? pathToFileURL(path.join(__dirname, '../index.html')).href;

applyUserDataIsolation();
registerLocalDocumentScheme();

function confirmProjectShellReload(contents: WebContents) {
  const shell = getMainWindow();
  const owner = ownerWindowForContents(contents);
  if (exitController.preparing() || !shell || shell.isDestroyed() || !owner || owner.isDestroyed()) return;
  void dialog.showMessageBox(owner, {
    type: 'question',
    title: 'Reload Shelf?',
    message: 'Reload the main Shelf interface?',
    detail: 'Live project tabs remain open.',
    buttons: ['Cancel', 'Reload'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  }).then(result => {
    if (result.response === 1 && !shell.isDestroyed()) shell.webContents.reload();
  });
}

function bindProjectWebContents(contents: WebContents) {
  const isMac = process.platform === 'darwin';
  contents.on('did-attach-webview', (_event, guest) => {
    guest.on('before-input-event', (event, input) => {
      if (isShelfModalBlocking(guest)) return;
      if (input.type === 'keyDown' && isOrdinaryReloadKey(input, isMac)) {
        event.preventDefault();
        if (!input.isAutoRepeat && !exitController.preparing()) guest.reload();
        return;
      }
      const modOnly = isMac ? input.meta && !input.control : input.control && !input.meta;
      if (input.type !== 'keyDown' || !modOnly || input.shift || input.alt || !/^[1-9]$/.test(input.key)) return;
      event.preventDefault();
      if (!contents.isDestroyed()) contents.send(IPC.WEB_SWITCH_TAB, Number(input.key));
    });
  });
  const navigation = {
    request: (input: Parameters<typeof requestExternalUrlIntent>[0]) => requestExternalUrlIntent(input, projectIdForContents(contents)),
    reportFailure: (message: string) => {
      const owner = ownerWindowForContents(contents);
      if (owner && !owner.isDestroyed()) void dialog.showMessageBox(owner, { type: 'warning', message });
    },
  };
  contents.setWindowOpenHandler(createExternalWindowOpenHandler(navigation));
  contents.on('will-navigate', (event, url) => handleExternalWillNavigate(event, url, contents.getURL(), navigation));
  contents.on('before-input-event', (event, input) => {
    if (isShelfModalBlocking(contents)) return;
    if (isDevToolsKeyEvent(input)) {
      event.preventDefault();
      contents.toggleDevTools();
    } else if (isReloadKeyEvent(input) && !isOrdinaryReloadKey(input, isMac)) {
      event.preventDefault();
      confirmProjectShellReload(contents);
    }
  });
}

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
  bindProjectWindowReactivation(win, () => isShelfModalBlocking(win.webContents));
  win.webContents.on('did-attach-webview', (_event, guest) => {
    guest.on('before-input-event', (event, input) => {
      if (isShelfModalBlocking(guest)) return;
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
  win.webContents.setWindowOpenHandler(details => openReservedShellWindow(win.webContents, details) ?? openExternal(details));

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
    if (isShelfModalBlocking(win.webContents)) return;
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

  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, '../index.html'));
  }

  win.on('closed', () => {
    ipcMain.removeListener(IPC.WINDOW_CONFIRM_RELOAD, onConfirmReload);
    setMainWindow(null);
  });
}

registerAllIpcHandlers();
const presentWorkerAuthorization = registerShelfModals(shelfPreload, rendererUrl, () => exitController.preparing() || exitController.committed());
ipcMain.on(IPC.WINDOW_CONFIRM_RELOAD, event => {
  if (projectRuntimeSender(event)) confirmProjectShellReload(event.sender);
});
registerProjectWindowHandlers({
  preload: shelfPreload,
  rendererUrl,
  setup: bindProjectWebContents,
  exitPending: () => exitController.preparing() || exitController.committed(),
});

// ── App lifecycle ──

app.whenReady().then(async () => {
  // macOS only — owns the system top menu bar. Win/Linux drop the menu
  // entirely (createWindow → win.removeMenu()). See menu-platform.ts.
  if (shouldInstallAppMenu(process.platform)) {
    Menu.setApplicationMenu(buildAppMenu({ onCheckForUpdates: manualCheckForUpdate }));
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

  const { projectsRepository, settings } = bootstrap();
  setProjectsRepository(projectsRepository);
  setSettings(settings);
  initProcessMemory();

  if (!envLogLevel) setLogLevel(settings.logLevel);

  log.info('app', `starting, logLevel=${settings.logLevel}, userData=${app.getPath('userData')}`);

  await migratePmNotes();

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

  // PM wiring
  initAwayMode(getMainWindow()!);
  initPmActive(getMainWindow()!);
  // Telegram bridge's permanent global agent-event observer. Registered once
  // here so it lives the process lifetime, regardless of PM Active on/off.
  // The handler's mode-gate decides whether to forward events to Telegram —
  // PM Active off → `mode = pm` → everything dropped on the floor.
  initTelegramBridge();
  setProjectsProvider(() => projectsRepository.getAll().map((project) => ({
    name: project.name,
    connectionType: project.connection.type,
  })));
  setWritePtyFn(writePty);
  // Feed PTY output/lifecycle into PM scrollback + tab-watcher (P1-1: the
  // dependency now points pm→infra via this injection, not pty-manager→pm).
  setPtyObserver({
    onData: handlePtyData,
    onRemove: handlePtyRemove,
    onClear: handlePtyClear,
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
  setStateChangeCallback((tabId, tabName, projectName, oldState, newState) => {
    const win = getMainWindow();
    const pmProvider = getSettings().pmProvider;
    if (win && pmProvider) {
      handleTabEvent(tabId, tabName, projectName, oldState, newState, pmProvider, win);
    }
  });
  setMessageCallback(async (text, _chatId) => {
    const win = getMainWindow();
    const pmProvider = getSettings().pmProvider;
    if (win && pmProvider) {
      // If Away Mode is OFF and user sends a command (not just a question),
      // PM will respond read-only. The user can use /away to toggle.
      handlePmSend(`[from Telegram] ${text}`, pmProvider, win);
    }
  });
  setCallbackQueryHandler((action, tabId) => {
    const win = getMainWindow();
    const pmProvider = getSettings().pmProvider;
    if (win && pmProvider) {
      const verb = action === 'allow' ? 'approved' : 'denied';
      handlePmSend(`[from Telegram] User ${verb} the permission request for tab ${tabId}. Send the appropriate keystroke.`, pmProvider, win);
    }
  });
  setStopCallback(() => {
    stopGeneration();
  });
  // Restore persisted PM Active intent: start the listener if it was on AND
  // telegram is configured. A bad token / taken-over on first fetch will then
  // auto-stop via the listener-stopped path (handleListenerStopped).
  if (settings.pmActive && settings.telegram?.botToken && settings.telegram?.chatId) {
    applyPmActive(true);
  }

  if (process.env.NODE_ENV !== 'test' && app.isPackaged) {
    initAutoUpdater(getMainWindow()!, requestQuit);
  }
});

let shutdownStarted = false;
function shutdown() {
  if (shutdownStarted) return;
  shutdownStarted = true;
  closeProjectWindows();
  disposeProcessMemory();
  killAllPtys();
  disposeAllAgents();
  stopAutoUpdater();
  stopTelegram();
  cleanupConnectors();
}

const exitBridges = new Map<WebContents, ReturnType<typeof createAppExitBridge>>();
function prepareExit(requestId: string) {
  const shell = getMainWindow();
  if (!shell || shell.isDestroyed()) throw new Error('Shelf renderer is unavailable');
  exitBridges.clear();
  return Promise.all([shell.webContents, ...projectContentsForExit()].map(contents => {
    const bridge = createAppExitBridge({
      send: (request, cancelled) => {
        if (contents.isDestroyed()) {
          if (cancelled) return;
          throw new Error('Shelf renderer is unavailable');
        }
        contents.send(cancelled ? IPC.APP_EXIT_CANCEL : IPC.APP_EXIT_PREPARE, request);
      },
      isCurrentSender: sender => sender === contents,
      warn: message => log.warn('app-exit', message),
    });
    exitBridges.set(contents, bridge);
    return bridge.prepare(requestId);
  })).then(() => {});
}
function cancelExit(requestId: string) {
  for (const bridge of exitBridges.values()) bridge.cancel(requestId);
  exitBridges.clear();
}
ipcMain.on(IPC.APP_EXIT_RESULT, (event, result) => {
  if (!event.sender.isDestroyed() && event.senderFrame === event.sender.mainFrame) {
    exitBridges.get(event.sender)?.accept(event.sender, result);
  }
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

// macOS can emit `activate` on launch BEFORE the app is ready; creating a
// BrowserWindow then crashes the process ("Cannot create BrowserWindow before
// app is ready"). Guard on app.isReady() in addition to the no-window check.
app.on('activate', () => {
  if (shouldRecreateWindowOnActivate(app.isReady(), getMainWindow() !== null)) {
    createWindow();
  }
});
