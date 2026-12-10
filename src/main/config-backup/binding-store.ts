import path from 'path';
import fs from 'fs';
import { app } from 'electron';
import { log } from '@shared/logger';
import { VersionedDocumentError, VersionedFile, writeAtomic } from '../storage/versioned-file';
import { getAppInstanceId } from '../app-instance-id';
import { CONFIG_BACKUP_FILE, backupBranchRef, type ConfigBackupBinding } from '@shared/config-backup';

/**
 * Machine-local store for the config-backup binding (remote URL + this machine's
 * display label). Source of truth = `<userData>/config-backup.json`.
 *
 * This file is deliberately SEPARATE from settings.json and is NEVER part of any
 * backup payload — it describes *where this machine backs up to*, which is
 * machine-specific (like credentials / projects.json). Backing it up would be
 * circular and would leak the remote URL into every branch.
 */

function bindingPath(): string {
  return path.join(app.getPath('userData'), CONFIG_BACKUP_FILE);
}

function decodeBinding(value: unknown): ConfigBackupBinding {
  if (
    typeof value !== 'object' || value === null ||
    !('remoteUrl' in value) || typeof value.remoteUrl !== 'string' ||
    !('machineLabel' in value) || typeof value.machineLabel !== 'string'
  ) {
    throw new VersionedDocumentError('schema', 'expected remoteUrl and machineLabel strings');
  }
  return { remoteUrl: value.remoteUrl, machineLabel: value.machineLabel };
}

const payloadKey = 'binding';
const bindingFile = new VersionedFile<ConfigBackupBinding, ConfigBackupBinding>({
  version: 1,
  payloadKey,
  indentation: 2,
  decode: envelope => decodeBinding(envelope[payloadKey]),
  migrateUnversioned: decodeBinding,
  encode: binding => binding,
});

/** Read the binding, or null if missing or unreadable. */
export function loadBinding(): ConfigBackupBinding | null {
  const filePath = bindingPath();
  try {
    return bindingFile.readSync(filePath) ?? null;
  } catch (error) {
    log.error('config-backup', `failed to read ${filePath}`, error);
    return null;
  }
}

/**
 * Persist the remote settings verbatim (trimmed) — NO validation. Settings are
 * just settings: whatever the user typed is saved, and any real problem (git
 * missing, remote unreachable, blank URL) surfaces when Back up actually runs.
 * Both fields blank = "no remote configured" → the file is removed.
 */
export function saveBinding(binding: ConfigBackupBinding): void {
  const remoteUrl = binding.remoteUrl.trim();
  const machineLabel = binding.machineLabel.trim();
  if (!remoteUrl && !machineLabel) {
    clearBinding();
    return;
  }
  const filePath = bindingPath();
  bindingFile.readSync(filePath);
  const written = writeAtomic(filePath, bindingFile.encode({ remoteUrl, machineLabel }) + '\n', 'replace', { sync: true });
  if (!written.ok) throw written.error.cause;
}

/** Remove the binding (unbind this machine from its remote). Missing = no-op. */
export function clearBinding(): void {
  const filePath = bindingPath();
  if (!bindingFile.readSync(filePath)) return;
  try {
    fs.rmSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      log.error('config-backup', `failed to remove ${bindingPath()}`, err);
    }
  }
}

/**
 * This machine's backup branch ref — deterministic from the stable
 * `app-instance-id`, so it is identical across app restarts and never collides
 * with another machine's branch.
 */
export function thisMachineBranchRef(): string {
  return backupBranchRef(getAppInstanceId());
}
