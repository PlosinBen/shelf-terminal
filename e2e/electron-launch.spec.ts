import { expect, test } from '@playwright/test';
import path from 'node:path';
import { electronLaunchOptions } from './launch-electron';

const options = { args: ['/test/app', '--user-data-dir=/test/profile'], env: { NODE_ENV: 'test' } };

test('macOS launches preload accessory policy before the app', () => {
  expect(electronLaunchOptions(options, undefined, 'darwin')).toEqual({
    ...options,
    args: ['-r', path.join(__dirname, 'macos-accessory.cjs'), ...options.args],
  });
});

test('native macOS and other platforms keep their launch options', () => {
  expect(electronLaunchOptions(options, 'native', 'darwin')).toEqual(options);
  expect(electronLaunchOptions(options, undefined, 'linux')).toEqual(options);
  expect(electronLaunchOptions(options, undefined, 'win32')).toEqual(options);
});
