import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => void>(),
  quitAndInstall: vi.fn(),
  showMessageBox: vi.fn(),
  checkForUpdates: vi.fn(),
}));
vi.mock('electron-updater', () => ({ autoUpdater: {
  on: (event: string, handler: (...args: any[]) => void) => { mocks.handlers.set(event, handler); },
  quitAndInstall: mocks.quitAndInstall,
  checkForUpdates: mocks.checkForUpdates,
} }));
vi.mock('electron', () => ({ app: { getVersion: () => 'test' }, dialog: { showMessageBox: mocks.showMessageBox } }));

import { initAutoUpdater, confirmAndInstallUpdate, manualCheckForUpdate, stopAutoUpdater } from './updater';
import type { BrowserWindow } from 'electron';
import { IPC } from '@shared/ipc-channels';

afterEach(() => { stopAutoUpdater(); vi.clearAllMocks(); });

it('publishes check progress, latest and failure and allows retry', async () => {
  const send = vi.fn();
  const window = { isDestroyed: () => false, on: vi.fn(), webContents: { send } } as unknown as BrowserWindow;
  initAutoUpdater(window, vi.fn());
  let finishCheck!: () => void;
  mocks.checkForUpdates.mockImplementationOnce(() => new Promise<void>(resolve => { finishCheck = resolve; }));
  manualCheckForUpdate();
  manualCheckForUpdate();
  expect(mocks.checkForUpdates).toHaveBeenCalledOnce();
  expect(send.mock.calls).toEqual([[IPC.UPDATE_STATUS, { state: 'checking' }]]);
  mocks.handlers.get('update-not-available')!();
  finishCheck();
  await Promise.resolve();
  expect(send.mock.calls).toEqual([
    [IPC.UPDATE_STATUS, { state: 'checking' }],
    [IPC.UPDATE_STATUS, { state: 'latest' }],
  ]);

  mocks.checkForUpdates.mockRejectedValueOnce(new Error('fixture check failed'));
  manualCheckForUpdate();
  await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith(IPC.UPDATE_STATUS, { state: 'check-failed' }));
  mocks.checkForUpdates.mockImplementationOnce(async () => {
    mocks.handlers.get('update-available')!({ version: 'test-next' });
  });
  manualCheckForUpdate();
  expect(send).toHaveBeenLastCalledWith(IPC.UPDATE_STATUS, { state: 'available', version: 'test-next' });
  expect(mocks.showMessageBox).not.toHaveBeenCalled();
});

it('does not install when history preparation is cancelled, and installs only inside an approved commit', async () => {
  const window = { isDestroyed: () => false, on: vi.fn(), webContents: { send: vi.fn() } } as unknown as BrowserWindow;
  const requestExit = vi.fn(async (_commit: () => void) => false);
  mocks.showMessageBox.mockResolvedValue({ response: 1 });
  initAutoUpdater(window, requestExit);
  mocks.handlers.get('update-downloaded')!({ version: 'test-next' });
  manualCheckForUpdate();
  expect(mocks.checkForUpdates).not.toHaveBeenCalled();
  await confirmAndInstallUpdate();
  expect(requestExit).toHaveBeenCalledOnce();
  expect(mocks.quitAndInstall).not.toHaveBeenCalled();
  requestExit.mockImplementationOnce(async commit => { commit(); return true; });
  await confirmAndInstallUpdate();
  expect(mocks.quitAndInstall).toHaveBeenCalledOnce();
});
