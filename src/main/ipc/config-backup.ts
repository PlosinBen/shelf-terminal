import os from 'os';
import { ipcMain } from 'electron';
import { IPC } from '@shared/ipc-channels';
import type { BackupListResult, ConfigBackupBinding, BackupExpectedRevisions, BackupPreviewRequest } from '@shared/config-backup';
import { sanitizeMachineLabel } from '@shared/config-backup';
import { loadBinding, saveBinding } from '../config-backup/binding-store';
import { loadIntent } from '../config-backup/intent-store';
import { enumerateLiveInventory } from '../config-backup/enumerate';
import { compareBackup, runBackup } from '../config-backup/backup';
import { listBackupSources, listImportItems, applyImport, previewImport } from '../config-backup/import';

/**
 * IPC surface for App-Level Config Backup & Copy.
 * The Backup UI is a trigger; all git/transport work lives in ../config-backup.
 */
export function registerConfigBackupHandlers(): void {
  ipcMain.handle(IPC.CONFIG_BACKUP_GET_BINDING, async () => {
    return loadBinding();
  });

  // Save the remote settings verbatim — no preflight, no validation. Any real
  // problem surfaces when Back up runs (config is just config).
  ipcMain.handle(IPC.CONFIG_BACKUP_SAVE_SETTINGS, async (_event, payload: ConfigBackupBinding) => {
    saveBinding(payload);
  });

  ipcMain.handle(IPC.CONFIG_BACKUP_LIST, async (): Promise<BackupListResult> => {
    // Local inventory is available while the independent comparison runs.
    const binding = loadBinding();
    const { items, issues } = await enumerateLiveInventory();
    return {
      binding,
      items,
      issues,
      intent: binding ? loadIntent() : [],
      suggestedLabel: sanitizeMachineLabel(os.hostname()),
    };
  });

  ipcMain.handle(IPC.CONFIG_BACKUP_COMPARE, async () => {
    const result = await compareBackup();
    if (!result.items) throw new Error('Comparison unavailable.');
    return { items: result.items, comparisons: result.comparisons, issues: result.issues };
  });

  ipcMain.handle(IPC.CONFIG_BACKUP_PREVIEW, async (_event, request: BackupPreviewRequest) => {
    if (request.direction === 'import') {
      return previewImport(request.remoteUrl, request.sourceRevision, request.itemId, request.revision);
    }
    const result = await compareBackup(request.itemId, request.revision);
    if (!result.diff) throw new Error('Preview unavailable.');
    return result.diff;
  });

  ipcMain.handle(IPC.CONFIG_BACKUP_RUN, async (
    _event, { selectedIds, expected }: { selectedIds: string[]; expected: BackupExpectedRevisions },
  ) => runBackup(selectedIds, undefined, expected ?? {}));

  // ── Import (copy from a chosen branch into live) ──
  ipcMain.handle(IPC.CONFIG_BACKUP_LIST_SOURCES, async (_event, remoteUrl: string) => {
    return listBackupSources(remoteUrl);
  });

  ipcMain.handle(
    IPC.CONFIG_BACKUP_LIST_IMPORT_ITEMS,
    async (_event, payload: { remoteUrl: string; sourceRevision: string }) => {
      return listImportItems(payload.remoteUrl, payload.sourceRevision);
    },
  );

  ipcMain.handle(
    IPC.CONFIG_BACKUP_APPLY_IMPORT,
    async (
      _event,
      payload: { remoteUrl: string; sourceRevision: string; selectedIds: string[]; expected: BackupExpectedRevisions },
    ) => applyImport(payload.remoteUrl, payload.sourceRevision, payload.selectedIds, undefined, payload.expected ?? {}),
  );
}
