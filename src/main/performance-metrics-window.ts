import { BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import { IPC } from '@shared/ipc-channels';
import { METRICS_PRELOAD_ARGUMENT, METRICS_TITLE, METRICS_WINDOW } from '@shared/performance-metrics';
import { log } from '@shared/logger';
import { getSettings } from './app-state';
import { isMainWindowFrame } from './ipc/main-frame';
import { getMetricsStore, parseMetricsFilter, resetMetrics } from './storage/metrics-store';

let metricsWindow: BrowserWindow | undefined;

export function openPerformanceMetrics(): void {
  if (metricsWindow && !metricsWindow.isDestroyed()) {
    if (metricsWindow.isMinimized()) metricsWindow.restore();
    metricsWindow.focus();
    return;
  }
  const win = new BrowserWindow({
    title: METRICS_TITLE,
    width: 1200,
    height: 780,
    minWidth: 720,
    minHeight: 480,
    show: process.env.NODE_ENV !== 'test',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [METRICS_PRELOAD_ARGUMENT],
    },
  });
  metricsWindow = win;
  if (process.platform !== 'darwin') win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.on('closed', () => { if (metricsWindow === win) metricsWindow = undefined; });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  const load = devUrl
    ? win.loadURL(new URL(`?window=${METRICS_WINDOW}`, devUrl).href)
    : win.loadFile(path.join(__dirname, '../index.html'), { query: { window: METRICS_WINDOW } });
  void load.catch(error => log.error('metrics', `Could not load Performance Metrics: ${String(error)}`));
}

function requireMetricsWindow(event: Electron.IpcMainInvokeEvent): void {
  if (event.sender !== metricsWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('Performance metrics require the metrics window');
  }
}

export function registerPerformanceMetricsHandlers(): void {
  ipcMain.handle(IPC.PERFORMANCE_METRICS_OPEN, event => {
    if (!isMainWindowFrame(event)) throw new Error('Opening Performance Metrics requires the workspace');
    openPerformanceMetrics();
  });
  ipcMain.handle(IPC.PERFORMANCE_METRICS_SNAPSHOT, (event, filter: unknown) => {
    requireMetricsWindow(event);
    return getMetricsStore().snapshot(parseMetricsFilter(filter));
  });
  ipcMain.handle(IPC.PERFORMANCE_METRICS_RESET, event => {
    requireMetricsWindow(event);
    resetMetrics();
  });
  ipcMain.handle(IPC.PERFORMANCE_METRICS_APPEARANCE, event => {
    requireMetricsWindow(event);
    const { themeName, interfaceFontFamily, fontFamily } = getSettings();
    return { themeName, interfaceFontFamily, fontFamily };
  });
}
