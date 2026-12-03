import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import type { ProcessMemorySummary } from '@shared/process-memory';
import { getMainWindow } from '../app-state';
import { liveProjectContents } from '../project-windows';
import {
  getCurrentProcessMemorySummary,
  setProcessMemorySummarySink,
} from '../process-memory-manager';

export function registerProcessMemoryHandlers(): void {
  ipcMain.handle(
    IPC.AGENT_MEMORY_USAGE_CURRENT,
    (): ProcessMemorySummary | null => getCurrentProcessMemorySummary(),
  );

  setProcessMemorySummarySink((summary) => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) win.webContents.send(IPC.AGENT_MEMORY_USAGE, summary);
    for (const contents of liveProjectContents()) contents.send(IPC.AGENT_MEMORY_USAGE, summary);
  });
}
