import path from 'path';
import { app } from 'electron';
import { log } from '@shared/logger';
import { VersionedDocumentError, VersionedFile, writeAtomic } from '../storage/versioned-file';
import { CONFIG_BACKUP_INTENT_FILE } from '@shared/config-backup';

/**
 * Machine-local store for the backup INTENT — the set of item ids this machine
 * chose to back up. Source of truth = `<userData>/config-backup-intent.json`.
 *
 * The intent is a machine-local preference, deliberately decoupled from the
 * remote branch: which items I want backed up is MY choice, not something to
 * re-derive from the remote (that forced a network fetch just to open the
 * checklist). It seeds the checklist pre-tick; it is written when a Backup
 * succeeds (the committed set) and is otherwise left untouched — changing or
 * clearing the remote never affects it. Like the settings, it is NEVER part of
 * any backup payload.
 */

function intentPath(): string {
  return path.join(app.getPath('userData'), CONFIG_BACKUP_INTENT_FILE);
}

function decodeIds(value: unknown): string[] {
  if (Array.isArray(value) && value.every(id => typeof id === 'string')) return value;
  throw new VersionedDocumentError('schema', 'expected an array of backup item IDs');
}

const payloadKey = 'ids';
const intentFile = new VersionedFile<string[], string[]>({
  version: 1,
  payloadKey,
  indentation: 2,
  decode: envelope => decodeIds(envelope[payloadKey]),
  migrateUnversioned: decodeIds,
  encode: ids => [...new Set(ids)].sort(),
});

/** The last-chosen backup item ids, or [] if missing or unreadable. */
export function loadIntent(): string[] {
  const filePath = intentPath();
  try {
    return intentFile.readSync(filePath) ?? [];
  } catch (error) {
    log.error('config-backup', `failed to read ${filePath}`, error);
    return [];
  }
}

/** Persist the chosen backup item ids (sorted for a stable file). */
export function saveIntent(ids: string[]): void {
  const filePath = intentPath();
  intentFile.readSync(filePath);
  const written = writeAtomic(filePath, intentFile.encode(ids) + '\n', 'replace', { sync: true });
  if (!written.ok) throw written.error.cause;
}
