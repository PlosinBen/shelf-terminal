import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/defaults';
import { IPC } from '@shared/ipc-channels';
import type { AppSettings } from '@shared/types';

const { handle, saveSettings, send, requireShell, recordProjectSettingsLoad } = vi.hoisted(() => ({
  handle: vi.fn(),
  saveSettings: vi.fn<(settings: AppSettings) => Promise<void>>(),
  send: vi.fn(),
  requireShell: vi.fn(),
  recordProjectSettingsLoad: vi.fn(),
}));
let latest: AppSettings;

vi.mock('electron', () => ({ ipcMain: { handle } }));
vi.mock('../app-state', () => ({
  getSettings: () => latest,
  setSettings: (settings: AppSettings) => { latest = settings; },
  getMainWindow: () => null,
}));
vi.mock('../settings-store', () => ({ saveSettings }));
vi.mock('../agent', () => ({ setAgentIdleTeardownMinutes: vi.fn() }));
vi.mock('../project-windows', () => ({ requireShell, recordProjectSettingsLoad, liveProjectContents: () => [{ send }] }));
vi.mock('../shelf-modal', () => ({ isSettingsModalSender: () => false, shelfModalContents: () => [] }));

const { registerSettingsHandlers } = await import('./settings');

beforeEach(() => {
  latest = DEFAULT_SETTINGS;
  vi.resetAllMocks();
  saveSettings.mockResolvedValue(undefined);
});

function saveHandler(): (event: object, draft: AppSettings, baseline: AppSettings) => Promise<AppSettings> {
  registerSettingsHandlers();
  return handle.mock.calls.find(([channel]) => channel === IPC.SETTINGS_SAVE)![1];
}

it('records the settings load sender and returns current settings', () => {
  registerSettingsHandlers();
  const load = handle.mock.calls.find(([channel]) => channel === IPC.SETTINGS_LOAD)![1];
  const event = { sender: { id: 42 } };
  expect(load(event)).toBe(latest);
  expect(recordProjectSettingsLoad).toHaveBeenCalledExactlyOnceWith(event);
});

it('serializes writes and merges each draft against the last successful save', async () => {
  let finishFirst!: () => void;
  saveSettings.mockImplementationOnce(() => new Promise<void>(resolve => { finishFirst = resolve; }));
  const save = saveHandler();
  const baseline = latest;
  const first = save({}, { ...baseline, fontSize: 16 }, baseline);
  const second = save({}, { ...baseline, sidebarWidth: 320 }, baseline);

  await vi.waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  expect(latest).toBe(baseline);
  expect(send).not.toHaveBeenCalled();

  finishFirst();
  await first;
  const result = await second;
  expect(result).toMatchObject({ fontSize: 16, sidebarWidth: 320 });
  expect(saveSettings).toHaveBeenLastCalledWith(result);
  expect(latest).toBe(result);
  expect(send).toHaveBeenNthCalledWith(1, IPC.SETTINGS_CHANGED, { ...baseline, fontSize: 16 });
  expect(send).toHaveBeenNthCalledWith(2, IPC.SETTINGS_CHANGED, result);
});

it('leaves memory and broadcasts unchanged on failure and processes the next save', async () => {
  saveSettings.mockRejectedValueOnce(new Error('write failed'));
  const save = saveHandler();
  const baseline = latest;
  const first = save({}, { ...baseline, fontSize: 16 }, baseline);
  const second = save({}, { ...baseline, sidebarWidth: 320 }, baseline);

  await expect(first).rejects.toThrow('write failed');
  await expect(second).resolves.toEqual({ ...baseline, sidebarWidth: 320 });
  expect(send).toHaveBeenCalledExactlyOnceWith(IPC.SETTINGS_CHANGED, { ...baseline, sidebarWidth: 320 });
});
