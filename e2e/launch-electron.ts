import { _electron as electron } from '@playwright/test';
import path from 'node:path';

type LaunchOptions = NonNullable<Parameters<typeof electron.launch>[0]>;
export type ElectronActivation = 'accessory' | 'native';
export const macosAccessoryPreload = path.join(__dirname, 'macos-accessory.cjs');

export function electronLaunchOptions(
  options: LaunchOptions,
  activation: ElectronActivation = 'accessory',
  platform = process.platform,
): LaunchOptions {
  if (platform !== 'darwin' || activation === 'native') return options;
  return { ...options, args: ['-r', macosAccessoryPreload, ...(options.args ?? [])] };
}

export function launchElectron(options: LaunchOptions, activation?: ElectronActivation) {
  return electron.launch(electronLaunchOptions(options, activation));
}
