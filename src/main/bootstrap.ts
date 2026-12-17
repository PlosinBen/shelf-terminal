import fs from 'fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { app, dialog } from 'electron';
import { DEFAULT_SETTINGS } from '@shared/defaults';
import { log } from '@shared/logger';
import { CORRUPT_CONFIG_BACKUP_SUFFIX, loadSettings, type LoadResult } from './settings-store';
import type { AppSettings } from '@shared/types';
import { createProjectConfigFileIo } from './projects/project-config-file-io';
import { createProjectConfigPersistence } from './projects/project-config-persistence';
import { createProjectCleanup } from './projects/project-cleanup';
import { getRootNotesCleanup } from './records/root-notes';
import {
  createMainProjectsRepository,
  type MainProjectsRepository,
} from './projects/projects-repository';

export interface BootstrapResult {
  projectsRepository: MainProjectsRepository;
  settings: AppSettings;
}

type DialogChoice = 'quit' | 'continue';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function timestampSuffix(): string {
  const d = new Date();
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function getMockResponse(): DialogChoice | null {
  const v = process.env.SHELF_BOOTSTRAP_DIALOG_RESPONSE;
  if (v === 'quit' || v === 'continue') return v;
  return null;
}

function showParseDialog(label: string, filePath: string, message: string): DialogChoice {
  const mock = getMockResponse();
  if (mock) {
    log.info('bootstrap', `mock dialog (parse) ${label} → ${mock}`);
    return mock;
  }
  const result = dialog.showMessageBoxSync({
    type: 'error',
    title: 'Shelf Terminal — Config error',
    message: `Failed to parse ${label}`,
    detail: `File: ${filePath}\n\n${message}\n\nQuit to inspect the file, or back up the corrupt copy and continue with defaults.`,
    buttons: ['Quit', 'Backup & Continue'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return result === 1 ? 'continue' : 'quit';
}

function showPermissionDialog(label: string, filePath: string, message: string): void {
  const mock = getMockResponse();
  if (mock) {
    log.info('bootstrap', `mock dialog (permission) ${label} → quit`);
    return;
  }
  dialog.showMessageBoxSync({
    type: 'error',
    title: 'Shelf Terminal — Permission denied',
    message: `Cannot read ${label}`,
    detail: `File: ${filePath}\n\n${message}\n\nFix the file permissions (e.g. \`chmod 600 "${filePath}"\`) and relaunch.`,
    buttons: ['Quit'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
}

function showReadDialog(label: string, filePath: string, message: string): void {
  const mock = getMockResponse();
  if (mock) {
    log.info('bootstrap', `mock dialog (read) ${label} → quit`);
    return;
  }
  dialog.showMessageBoxSync({
    type: 'error',
    title: 'Shelf Terminal — Config read error',
    message: `Cannot read ${label}`,
    detail: `File: ${filePath}\n\n${message}`,
    buttons: ['Quit'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
}

function showBackupFailedDialog(filePath: string, message: string): void {
  const mock = getMockResponse();
  if (mock) {
    log.info('bootstrap', `mock dialog (backup-failed) → quit`);
    return;
  }
  dialog.showMessageBoxSync({
    type: 'error',
    title: 'Shelf Terminal — Backup failed',
    message: 'Could not back up the corrupt config file',
    detail: `File: ${filePath}\n\n${message}\n\nResolve the file manually before relaunching.`,
    buttons: ['Quit'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
}

/**
 * Rename `filePath` to `<filePath>.corrupt.<timestamp>`.
 * Returns null on success, error message on failure.
 */
function backupCorruptFile(filePath: string): string | null {
  const backupPath = `${filePath}${CORRUPT_CONFIG_BACKUP_SUFFIX}${timestampSuffix()}`;
  try {
    fs.renameSync(filePath, backupPath);
    log.info('bootstrap', `renamed corrupt config: ${filePath} → ${backupPath}`);
    return null;
  } catch (err: any) {
    const msg = err?.message ?? String(err);
    log.error('bootstrap', `failed to back up ${filePath}: ${msg}`);
    return msg;
  }
}

function handleLoadError<T>(
  label: string,
  fallback: T,
  result: Extract<LoadResult<T>, { ok: false }>,
): T {
  if (result.error === 'parse') {
    const choice = showParseDialog(label, result.path, result.message);
    if (choice === 'quit') {
      app.exit(0);
      throw new Error('app exiting');
    }
    const backupErr = backupCorruptFile(result.path);
    if (backupErr) {
      showBackupFailedDialog(result.path, backupErr);
      app.exit(1);
      throw new Error('app exiting');
    }
    return fallback;
  }
  if (result.error === 'permission') {
    showPermissionDialog(label, result.path, result.message);
    app.exit(0);
    throw new Error('app exiting');
  }
  // Read failures and unsupported versions leave the original file in place.
  showReadDialog(label, result.path, result.message);
  app.exit(0);
  throw new Error('app exiting');
}

function loadProjectsRepository(onProjectRemoved?: (projectId: string) => void): MainProjectsRepository {
  const filePath = path.join(app.getPath('userData'), 'projects.json');
  const createRepository = () => createMainProjectsRepository(
    createProjectConfigPersistence(filePath, createProjectConfigFileIo()),
    randomUUID,
    createProjectCleanup({ rootStorage: getRootNotesCleanup() }),
    onProjectRemoved,
  );

  const created = createRepository();
  if (created.ok) return created.repository;
  const failure = created.error;
  if (failure.stage === 'decode' || failure.stage === 'parse' || failure.stage === 'schema') {
    const choice = showParseDialog('projects.json', failure.path, failure.message);
    if (choice === 'quit') {
      app.exit(0);
      throw new Error('app exiting');
    }
    const backupError = backupCorruptFile(failure.path);
    if (backupError) {
      showBackupFailedDialog(failure.path, backupError);
      app.exit(1);
      throw new Error('app exiting');
    }
    const empty = createRepository();
    if (empty.ok) return empty.repository;
    throw new Error(`projects repository failed after config backup: ${empty.error.message}`);
  }
  if (failure.kind === 'permission') {
    showPermissionDialog('projects.json', failure.path, failure.message);
  } else {
    showReadDialog('projects.json', failure.path, failure.message);
  }
  app.exit(0);
  throw new Error('app exiting');
}

export function bootstrap(onProjectRemoved?: (projectId: string) => void): BootstrapResult {
  const projectsRepository = loadProjectsRepository(onProjectRemoved);

  const settingsResult = loadSettings();
  // Corrupt-file recovery may continue with defaults. Keep automatic Trash
  // deletion paused until the retention field is explicitly set.
  const settings: AppSettings = settingsResult.ok
    ? settingsResult.value
    : handleLoadError('settings.json', { ...DEFAULT_SETTINGS, notesTrashRetentionDays: 0 }, settingsResult);

  return { projectsRepository, settings };
}
