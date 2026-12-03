import { expect, test } from '@playwright/test';
import path from 'node:path';
import { electronLaunchOptions } from './launch-electron';
import { E2E_BACKGROUND_WINDOWS_SWITCH } from '../src/shared/project-windows';

const options = { args: ['/test/app', '--user-data-dir=/test/profile'], env: { NODE_ENV: 'test' } };

test('macOS accessory launches preload the policy and isolate Chromium from the desktop keychain', () => {
  expect(electronLaunchOptions(options, undefined, 'darwin')).toEqual({
    ...options,
    args: ['-r', path.join(__dirname, 'macos-accessory.cjs'), '--use-mock-keychain', `--${E2E_BACKGROUND_WINDOWS_SWITCH}`, ...options.args],
  });
});

test('native macOS and other platforms keep their launch options', () => {
  expect(electronLaunchOptions(options, 'native', 'darwin')).toEqual(options);
  expect(electronLaunchOptions(options, undefined, 'linux')).toEqual(options);
  expect(electronLaunchOptions(options, undefined, 'win32')).toEqual(options);
});
