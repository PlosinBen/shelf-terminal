import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import type { ProcessMemorySummary } from '@shared/process-memory';
import { requireMainWindowFrame } from './main-frame';
import { getMainWindow, getSettings } from '../app-state';
import {
  getCurrentProcessMemorySummary,
  setProcessMemorySummarySink,
} from '../process-memory-manager';

export function registerProcessMemoryHandlers(): void {
  ipcMain.handle(
    IPC.AGENT_MEMORY_USAGE_CURRENT,
    (event): ProcessMemorySummary | null => {
      requireMainWindowFrame(event);
      return getSettings().showMemoryUsage ? getCurrentProcessMemorySummary() : null;
    },
  );

  setProcessMemorySummarySink((summary) => {
    if (!getSettings().showMemoryUsage) return;
    const win = getMainWindow();
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(IPC.AGENT_MEMORY_USAGE, summary);
  });
}
