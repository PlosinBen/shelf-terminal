import fs from 'fs';
import path from 'path';
import { app } from 'electron';
import { DEFAULT_MAX_PROJECT_WINDOWS, DEFAULT_SETTINGS, validMaxProjectWindows } from '@shared/defaults';
import { log } from '@shared/logger';
import { FOCUS_WORKSPACE_CONTROLS_ACTION, type AppSettings } from '@shared/types';

export type LoadError = 'parse' | 'permission' | 'read';

export type LoadResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: LoadError; path: string; message: string };

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

export function loadSettings(): LoadResult<AppSettings> {
  const filePath = getSettingsPath();
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      log.info('settings-store', `no settings.json at ${filePath}, using defaults`);
      return { ok: true, value: { ...DEFAULT_SETTINGS } };
    }
    if (err?.code === 'EACCES' || err?.code === 'EPERM') {
      log.error('settings-store', `permission denied reading ${filePath}: ${err?.message ?? err}`);
      return { ok: false, error: 'permission', path: filePath, message: err?.message ?? String(err) };
    }
    log.error('settings-store', `failed to read ${filePath}: ${err?.message ?? err}`);
    return { ok: false, error: 'read', path: filePath, message: err?.message ?? String(err) };
  }
  try {
    const saved = JSON.parse(raw) as Partial<AppSettings>;
    const merged = { ...DEFAULT_SETTINGS, ...saved };
    if (!validMaxProjectWindows(merged.maxProjectWindows)) merged.maxProjectWindows = DEFAULT_MAX_PROJECT_WINDOWS;
    // Deep-merge keybindings so new defaults are preserved when user config is older
    if (saved.keybindings) {
      const previous = saved.keybindings;
      merged.keybindings = { ...DEFAULT_SETTINGS.keybindings, ...previous };
      const defaultFocusCombo = DEFAULT_SETTINGS.keybindings[FOCUS_WORKSPACE_CONTROLS_ACTION];
      // A new default must not take a key already assigned in an older profile.
      if (!Object.hasOwn(previous, FOCUS_WORKSPACE_CONTROLS_ACTION) && Object.values(previous).includes(defaultFocusCombo)) {
        merged.keybindings[FOCUS_WORKSPACE_CONTROLS_ACTION] = '';
      }
    }
    return { ok: true, value: merged };
  } catch (err: any) {
    log.error('settings-store', `failed to parse ${filePath}: ${err?.message ?? err}`);
    return { ok: false, error: 'parse', path: filePath, message: err?.message ?? String(err) };
  }
}

export function saveSettings(settings: AppSettings): void {
  const filePath = getSettingsPath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(filePath, JSON.stringify(settings, null, 2), 'utf-8');
}
