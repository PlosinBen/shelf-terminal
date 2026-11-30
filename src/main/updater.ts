import { autoUpdater, type ProgressInfo } from 'electron-updater';
import { BrowserWindow, dialog } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { log } from '@shared/logger';
import type { UpdateStatus } from '@shared/types';
import { reduceUpdaterStatus, type UpdaterEvent } from './updater-state';

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours

let updateCheckTimer: ReturnType<typeof setTimeout> | null = null;
let lastCheckTime = 0;
let win: BrowserWindow | null = null;
let currentStatus: UpdateStatus = { state: 'idle' };
let requestExit: ((commit: () => void) => Promise<boolean>) | null = null;

function dispatch(event: UpdaterEvent) {
  const next = reduceUpdaterStatus(currentStatus, event);
  if (next === currentStatus) return false;
  currentStatus = next;
  if (win && !win.isDestroyed()) {
    win.webContents.send(IPC.UPDATE_STATUS, next);
  }
  return true;
}

async function checkForUpdates() {
  if (!win || win.isDestroyed()) return;
  if (!dispatch({ type: 'start-check' })) return;
  lastCheckTime = Date.now();
  try {
    await autoUpdater.checkForUpdates();
    // The updater can return null without emitting an outcome when inactive.
    dispatch({ type: 'check-failed' });
  } catch (err) {
    // Most failures already arrive via the updater's error event.
    if (dispatch({ type: 'check-failed' })) {
      log.error('updater', `checkForUpdates failed: ${err}`);
    }
  }
}

export function initAutoUpdater(mainWindow: BrowserWindow, prepareExit: (commit: () => void) => Promise<boolean>) {
  win = mainWindow;
  requestExit = prepareExit;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;

  autoUpdater.on('update-available', (info) => {
    log.info('updater', `update available: v${info.version}`);
    dispatch({ type: 'available', version: info.version });
  });

  autoUpdater.on('update-not-available', () => {
    dispatch({ type: 'not-available' });
  });

  autoUpdater.on('download-progress', (progress: ProgressInfo) => {
    dispatch({
      type: 'download-progress',
      percent: progress.percent,
      transferred: progress.transferred,
      total: progress.total,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    log.info('updater', `update downloaded: v${info.version}`);
    dispatch({ type: 'downloaded', version: info.version });
  });

  autoUpdater.on('error', (err) => {
    log.error('updater', `error: ${err.message}`);
    dispatch({ type: 'error' });
  });

  // Check on startup after short delay
  updateCheckTimer = setTimeout(checkForUpdates, 5000);

  // Check on window focus if enough time has passed
  win.on('focus', () => {
    if (Date.now() - lastCheckTime >= CHECK_INTERVAL_MS) {
      checkForUpdates();
    }
  });
}

export function manualCheckForUpdate() {
  void checkForUpdates();
}

/**
 * Begin downloading the available update. No-op if not in `available` state.
 */
export function startUpdateDownload() {
  if (currentStatus.state !== 'available') return;
  log.info('updater', `starting download v${currentStatus.version}`);
  dispatch({ type: 'start-download' });
  autoUpdater.downloadUpdate().catch((err) => {
    log.error('updater', `downloadUpdate failed: ${err?.message ?? err}`);
    dispatch({ type: 'error' });
  });
}

/**
 * Show a confirmation dialog and, on user approval, quit and install.
 * No-op if no update has been downloaded yet.
 */
export async function confirmAndInstallUpdate() {
  if (currentStatus.state !== 'downloaded') return;
  if (!win || win.isDestroyed()) return;

  const version = currentStatus.version;
  const result = await dialog.showMessageBox(win, {
    type: 'question',
    title: 'Install update',
    message: `Install Shelf Terminal v${version}?`,
    detail: 'The app will quit and relaunch with the new version. Make sure you have saved your work.',
    buttons: ['Cancel', 'Install and Restart'],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
  });

  if (result.response === 1) {
    log.info('updater', `user requested install v${version}, preparing exit`);
    if (!requestExit) throw new Error('Update install has no exit preparation gate');
    await requestExit(() => {
      log.info('updater', `exit approved for v${version}, quitting and installing`);
      autoUpdater.quitAndInstall();
    });
  }
}

export function stopAutoUpdater() {
  if (updateCheckTimer) {
    clearTimeout(updateCheckTimer);
    updateCheckTimer = null;
  }
}
