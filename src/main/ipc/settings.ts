import { liveProjectContents, requireShell } from '../project-windows';
import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { saveSettings } from '../settings-store';
import { setLogLevel } from '@shared/logger';
import { startTelegram, isPmActive } from '../pm';
import { applyPmActive } from './pm';
import { getMainWindow, getSettings, setSettings } from '../app-state';
import { setAgentIdleTeardownMinutes } from '../agent';
import type { AppSettings } from '@shared/types';
import { mergeSettingsDraft } from '@shared/settings-draft';
import { validMaxProjectWindows } from '@shared/defaults';
import { stopDelegationContents } from '../stop-delegation-dialog';
import { isSettingsModalSender, shelfModalContents } from '../shelf-modal';

export function registerSettingsHandlers(): void {
  ipcMain.handle(IPC.SETTINGS_LOAD, () => {
    return getSettings();
  });

  ipcMain.handle(IPC.SETTINGS_SAVE, (event, draft: AppSettings, baseline?: AppSettings) => {
    const fromModal = isSettingsModalSender(event);
    if (!fromModal || !baseline) requireShell(event);
    const latest = getSettings();
    const settings = baseline ? mergeSettingsDraft(baseline, draft, latest) : draft;
    if (settings.maxProjectWindows !== undefined && !validMaxProjectWindows(settings.maxProjectWindows)) {
      throw new Error('Max Project Windows must be a positive whole number');
    }
    if (settings === latest) return latest;
    saveSettings(settings);
    setSettings(settings);
    for (const contents of [...liveProjectContents(), ...shelfModalContents()]) contents.send(IPC.SETTINGS_CHANGED, settings);
    const shell = getMainWindow()?.webContents;
    if (fromModal && shell && !shell.isDestroyed()) shell.send(IPC.SETTINGS_CHANGED, settings);
    const popup = stopDelegationContents();
    if (popup && !popup.isDestroyed()) popup.send(IPC.SETTINGS_CHANGED, settings);
    setLogLevel(settings.logLevel);
    setAgentIdleTeardownMinutes(settings.agentIdleTeardownMinutes ?? 0);
    // The telegram listener is driven by PM Active now (not config presence).
    // Only react to config changes while already active: restart with the new
    // config, or drop active if the config was removed.
    if (isPmActive()) {
      if (settings.telegram?.botToken && settings.telegram?.chatId) {
        startTelegram(settings.telegram);
      } else {
        applyPmActive(false);
      }
    }
    return getSettings();
  });
}
