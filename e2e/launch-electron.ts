import { _electron as electron } from '@playwright/test';
import path from 'node:path';
import { E2E_BACKGROUND_WINDOWS_SWITCH } from '../src/shared/project-windows';

type LaunchOptions = NonNullable<Parameters<typeof electron.launch>[0]>;
export type ElectronActivation = 'accessory' | 'native';
export const macosAccessoryPreload = path.join(__dirname, 'macos-accessory.cjs');

export function electronLaunchOptions(
  options: LaunchOptions,
  activation: ElectronActivation = 'accessory',
  platform = process.platform,
): LaunchOptions {
  if (platform !== 'darwin' || activation === 'native') return options;
  // The isolated Chromium profile must never prompt for the desktop keychain.
  return {
    ...options,
    args: ['-r', macosAccessoryPreload, '--use-mock-keychain', `--${E2E_BACKGROUND_WINDOWS_SWITCH}`, ...(options.args ?? [])],
  };
}

export function launchElectron(options: LaunchOptions, activation?: ElectronActivation) {
  return electron.launch(electronLaunchOptions(options, activation));
}
