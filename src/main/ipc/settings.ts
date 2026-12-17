import { detachedProjectForFrame, requireMainWindowFrame } from './main-frame';
import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { saveSettings } from '../settings-store';
import { setLogLevel } from '@shared/logger';
import { getMainWindow, getSettings, setSettings } from '../app-state';
import { setAgentIdleTeardownMinutes } from '../agent';
import type { AppSettings } from '@shared/types';
import { mergeSettingsDraft } from '@shared/settings-draft';
import { detachedWindowContents } from '../detached-project-windows';
import { setProcessMemoryPublishingEnabled } from '../process-memory-manager';
import { validMaxProjectWindows } from '@shared/defaults';
import { validLocalWindowsTerminalShell } from '@shared/terminal-shell';
import { validNotesTrashRetentionDays } from '@shared/notes-trash';

export function registerSettingsHandlers(): void {
  let pendingSave = Promise.resolve();
  ipcMain.handle(IPC.SETTINGS_LOAD, event => {
    if (!detachedProjectForFrame(event)) requireMainWindowFrame(event);
    return getSettings();
  });

  ipcMain.handle(IPC.SETTINGS_SAVE, (event, draft: AppSettings, baseline?: AppSettings) => {
    requireMainWindowFrame(event);
    const saved = pendingSave.then(async () => {
      const latest = getSettings();
      const settings = baseline ? mergeSettingsDraft(baseline, draft, latest) : mergeSettingsDraft(latest, draft, latest);
      if (settings.localWindowsTerminalShell !== undefined && !validLocalWindowsTerminalShell(settings.localWindowsTerminalShell)) {
        throw new Error('Invalid Local Windows terminal shell');
      }
      if (settings.maxProjectWindows !== undefined && !validMaxProjectWindows(settings.maxProjectWindows)) {
        throw new Error('Max Project Windows must be a positive whole number');
      }
      if (!Object.is(settings.notesTrashRetentionDays, latest.notesTrashRetentionDays)
        && !validNotesTrashRetentionDays(settings.notesTrashRetentionDays)) {
        throw new Error('Notes Trash Retention must be a positive whole number of days within range');
      }
      await saveSettings(settings);
      if (settings === latest) return latest;
      setSettings(settings);
      const contents = getMainWindow()?.webContents;
      if (contents && !contents.isDestroyed()) contents.send(IPC.SETTINGS_CHANGED, settings);
      for (const detached of detachedWindowContents()) detached.send(IPC.SETTINGS_CHANGED, settings);
      if (settings.showMemoryUsage !== latest.showMemoryUsage) {
        setProcessMemoryPublishingEnabled(settings.showMemoryUsage);
      }
      setLogLevel(settings.logLevel);
      setAgentIdleTeardownMinutes(settings.agentIdleTeardownMinutes ?? 0);
      return settings;
    });
    pendingSave = saved.then(() => {}, () => {});
    return saved;
  });
}
