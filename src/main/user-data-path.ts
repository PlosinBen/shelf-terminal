import { app } from 'electron';
import path from 'node:path';

// Single source of truth for userData isolation. Called once, top-level
// in src/main/index.ts — must run before app.whenReady() and before any
// Electron internals (Cookies, Cache, Preferences) touch userData.
//
// Electron selects the packaged and CLI-override cases before the optional
// dev profile and the default dev suffix:
//
//   - app.isPackaged = true  → real end-user install, use OS-default path
//     (e.g. ~/Library/Application Support/shelf-terminal on macOS).
//
//   - --user-data-dir=<path> passed on the command line → caller is in
//     charge of the path (E2E tests pass a fresh tempdir each run), so
//     we stay out of the way.
//
//   - SHELF_DEV_USER_DATA_DIR → use the selected absolute unpackaged path.
//
//   - Otherwise (dev / `npx electron .` / `npm run pack` output) → append
//     `-dev` suffix. Safe-by-default: any unpackaged launch that did not
//     explicitly pick its own path gets isolated from production data.

let applied = false;

export function applyUserDataIsolation(): void {
  if (applied) return;
  applied = true;
  if (app.isPackaged) return;
  if (app.commandLine.hasSwitch('user-data-dir')) return;
  const devProfile = process.env.SHELF_DEV_USER_DATA_DIR;
  if (devProfile && !path.isAbsolute(devProfile)) throw new Error('SHELF_DEV_USER_DATA_DIR must be an absolute path');
  app.setPath('userData', devProfile || app.getPath('userData') + '-dev');
}

// Test-only. Production code never resets the guard.
export function __resetForTests(): void {
  applied = false;
}
