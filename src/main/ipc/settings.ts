import { liveProjectContents, recordProjectSettingsLoad, requireShell } from '../project-windows';
import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { saveSettings } from '../settings-store';
import { setLogLevel } from '@shared/logger';
import { getMainWindow, getSettings, setSettings } from '../app-state';
import { setAgentIdleTeardownMinutes } from '../agent';
import type { AppSettings } from '@shared/types';
import { mergeSettingsDraft } from '@shared/settings-draft';
import { validMaxProjectWindows } from '@shared/defaults';
import { isSettingsModalSender, shelfModalContents } from '../shelf-modal';

export function registerSettingsHandlers(): void {
  let pendingSave = Promise.resolve();
  ipcMain.handle(IPC.SETTINGS_LOAD, event => {
    recordProjectSettingsLoad(event);
    return getSettings();
  });

  ipcMain.handle(IPC.SETTINGS_SAVE, (event, draft: AppSettings, baseline?: AppSettings) => {
    const fromModal = isSettingsModalSender(event);
    if (!fromModal || !baseline) requireShell(event);
    const saved = pendingSave.then(async () => {
      const latest = getSettings();
      const settings = baseline ? mergeSettingsDraft(baseline, draft, latest) : draft;
      if (settings.maxProjectWindows !== undefined && !validMaxProjectWindows(settings.maxProjectWindows)) {
        throw new Error('Max Project Windows must be a positive whole number');
      }
      await saveSettings(settings);
      if (settings === latest) return latest;
      setSettings(settings);
      for (const contents of [...liveProjectContents(), ...shelfModalContents()]) contents.send(IPC.SETTINGS_CHANGED, settings);
      const shell = getMainWindow()?.webContents;
      if (fromModal && shell && !shell.isDestroyed()) shell.send(IPC.SETTINGS_CHANGED, settings);
      setLogLevel(settings.logLevel);
      setAgentIdleTeardownMinutes(settings.agentIdleTeardownMinutes ?? 0);
      return settings;
    });
    pendingSave = saved.then(() => {}, () => {});
    return saved;
  });
}
