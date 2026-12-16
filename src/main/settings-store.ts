import path from 'node:path';
import { app } from 'electron';
import { DEFAULT_MAX_PROJECT_WINDOWS, DEFAULT_SETTINGS, validMaxProjectWindows } from '@shared/defaults';
import { log } from '@shared/logger';
import { migrateAgentSettings } from '@shared/agent-profiles';
import { SEARCH_EVERYWHERE_ACTION } from '@shared/search-everywhere';
import { validLocalWindowsTerminalShell } from '@shared/terminal-shell';
import { FOCUS_WORKSPACE_CONTROLS_ACTION, type AppSettings } from '@shared/types';
import { readFileSync, VersionedDocumentError, VersionedFile, writeAtomic } from './storage/versioned-file';

export type LoadError = 'parse' | 'permission' | 'read' | 'schema';

export type LoadResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: LoadError; path: string; message: string };

const optionalSettings = [
  'agentProfiles', 'codexWorkerPermission', 'defaultLocalPath', 'unicode11', 'agentDisplay',
  'worktreeStartupEnabled', 'worktreeStartupText',
] as const satisfies readonly (keyof AppSettings)[];
const settingsKeys = [...Object.keys(DEFAULT_SETTINGS), ...optionalSettings];

function pickFields(value: object, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter(key => Object.hasOwn(value, key))
    .map(key => [key, (value as Record<string, unknown>)[key]]));
}

function pickSettings(value: unknown): Partial<AppSettings> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new VersionedDocumentError('parse', 'Settings must be an object');
  }
  const agentSettings = migrateAgentSettings(value);
  const settings = pickFields(value, settingsKeys) as Partial<AppSettings>;
  if (!validLocalWindowsTerminalShell(settings.localWindowsTerminalShell)) delete settings.localWindowsTerminalShell;
  if (settings.keybindings) {
    settings.keybindings = pickFields(settings.keybindings, Object.keys(DEFAULT_SETTINGS.keybindings)) as AppSettings['keybindings'];
  }
  return { ...settings, ...agentSettings };
}

const settingsFile = new VersionedFile<AppSettings, Partial<AppSettings>>({
  version: 1,
  payloadKey: 'settings',
  indentation: 2,
  decode: envelope => pickSettings(envelope.settings),
  migrateUnversioned: pickSettings,
  encode: pickSettings,
});

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

export function loadSettings(): LoadResult<AppSettings> {
  const filePath = getSettingsPath();
  const file = readFileSync(filePath);
  if (!file.ok) {
    log.error('settings-store', `failed to read ${filePath}: ${file.error.message}`);
    return { ok: false, error: file.error.kind === 'permission' ? 'permission' : 'read', path: filePath, message: file.error.message };
  }
  if (file.state === 'missing') return { ok: true, value: { ...DEFAULT_SETTINGS } };

  let saved: Partial<AppSettings>;
  try {
    saved = settingsFile.decode(file.data, undefined);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error('settings-store', `failed to load ${filePath}: ${message}`);
    return { ok: false, error: error instanceof VersionedDocumentError && error.stage === 'schema' ? 'schema' : 'parse', path: filePath, message };
  }
  const merged = { ...DEFAULT_SETTINGS, ...saved };
  if (!validMaxProjectWindows(merged.maxProjectWindows)) merged.maxProjectWindows = DEFAULT_MAX_PROJECT_WINDOWS;
  if (saved.keybindings) {
    const previous = saved.keybindings;
    merged.keybindings = { ...DEFAULT_SETTINGS.keybindings, ...previous };
    const defaultFocusCombo = DEFAULT_SETTINGS.keybindings[FOCUS_WORKSPACE_CONTROLS_ACTION];
    // A new default must not take a key already assigned in an older profile.
    if (!Object.hasOwn(previous, FOCUS_WORKSPACE_CONTROLS_ACTION) && Object.values(previous).includes(defaultFocusCombo)) {
      merged.keybindings[FOCUS_WORKSPACE_CONTROLS_ACTION] = '';
    }
    const previousSearch = previous[SEARCH_EVERYWHERE_ACTION];
    if (previousSearch === undefined || previousSearch === 'double-shift') {
      const defaultSearchCombo = DEFAULT_SETTINGS.keybindings[SEARCH_EVERYWHERE_ACTION];
      merged.keybindings[SEARCH_EVERYWHERE_ACTION] = Object.values(previous).includes(defaultSearchCombo)
        ? '' : defaultSearchCombo;
    }
  }
  return { ok: true, value: merged };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  const result = await writeAtomic(getSettingsPath(), settingsFile.encode(settings), 'replace', { mode: 0o600 });
  if (!result.ok) {
    throw new Error(`Could not save ${result.error.path}: ${result.error.message}`, { cause: result.error.cause });
  }
}
