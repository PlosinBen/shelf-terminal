import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/defaults';
import { IPC } from '@shared/ipc-channels';
import type { AppSettings } from '@shared/types';

const { handle, saveSettings, send, setProcessMemoryPublishingEnabled } = vi.hoisted(() => ({
  handle: vi.fn(),
  saveSettings: vi.fn<(settings: AppSettings) => Promise<void>>(),
  send: vi.fn(),
  setProcessMemoryPublishingEnabled: vi.fn(),
}));
let latest: AppSettings;
const contents = { send, isDestroyed: () => false, mainFrame: {} };
const mainEvent = { sender: contents, senderFrame: contents.mainFrame };

vi.mock('electron', () => ({ ipcMain: { handle } }));
vi.mock('../app-state', () => ({
  getSettings: () => latest,
  setSettings: (settings: AppSettings) => { latest = settings; },
  getMainWindow: () => ({ webContents: contents }),
}));
vi.mock('../process-memory-manager', () => ({ setProcessMemoryPublishingEnabled }));
vi.mock('../settings-store', () => ({ saveSettings }));
vi.mock('../agent', () => ({ setAgentIdleTeardownMinutes: vi.fn() }));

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

it('loads settings only for the Shelf main frame', () => {
  registerSettingsHandlers();
  const load = handle.mock.calls.find(([channel]) => channel === IPC.SETTINGS_LOAD)![1];
  expect(load(mainEvent)).toBe(latest);
  expect(() => load({ ...mainEvent, senderFrame: {} })).toThrow('Shelf main frame');
});

it('validates the Local Windows shell choice before saving and broadcasting', async () => {
  const save = saveHandler();
  const baseline = latest;
  const invalid = { ...baseline, localWindowsTerminalShell: 'other' } as unknown as AppSettings;
  await expect(save(mainEvent, invalid, baseline)).rejects.toThrow('Invalid Local Windows terminal shell');
  expect(saveSettings).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  await expect(save(mainEvent, { ...baseline, localWindowsTerminalShell: 'pwsh' }, baseline))
    .resolves.toMatchObject({ localWindowsTerminalShell: 'pwsh' });
});

it('serializes writes and merges each draft against the last successful save', async () => {
  let finishFirst!: () => void;
  saveSettings.mockImplementationOnce(() => new Promise<void>(resolve => { finishFirst = resolve; }));
  const save = saveHandler();
  const baseline = latest;
  const first = save(mainEvent, { ...baseline, fontSize: 16 }, baseline);
  const second = save(mainEvent, { ...baseline, sidebarWidth: 320 }, baseline);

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

it('rejects invalid trash retention changes and preserves an invalid legacy value until explicitly corrected', async () => {
  const save = saveHandler();
  const baseline = { ...latest, notesTrashRetentionDays: 0 };
  latest = baseline;
  await expect(save(mainEvent, { ...baseline, notesTrashRetentionDays: 1.5 }, baseline)).rejects.toThrow('Trash Retention');
  expect(saveSettings).not.toHaveBeenCalled();
  await expect(save(mainEvent, { ...baseline, fontSize: 17 }, baseline)).resolves.toMatchObject({ notesTrashRetentionDays: 0 });
  await expect(save(mainEvent, { ...baseline, notesTrashRetentionDays: 45 }, baseline))
    .resolves.toMatchObject({ notesTrashRetentionDays: 45, fontSize: 17 });
});

it('leaves memory and broadcasts unchanged on failure and processes the next save', async () => {
  saveSettings.mockRejectedValueOnce(new Error('write failed'));
  const save = saveHandler();
  const baseline = latest;
  const first = save(mainEvent, { ...baseline, fontSize: 16 }, baseline);
  const second = save(mainEvent, { ...baseline, sidebarWidth: 320 }, baseline);

  await expect(first).rejects.toThrow('write failed');
  await expect(second).resolves.toEqual({ ...baseline, sidebarWidth: 320 });
  expect(send).toHaveBeenCalledExactlyOnceWith(IPC.SETTINGS_CHANGED, { ...baseline, sidebarWidth: 320 });
});

it('changes memory publication only after persisting a visibility toggle', async () => {
  const save = saveHandler();
  const disabled = latest;
  saveSettings.mockRejectedValueOnce(new Error('write failed'));
  await expect(save(mainEvent, { ...disabled, showMemoryUsage: true }, disabled)).rejects.toThrow('write failed');
  expect(setProcessMemoryPublishingEnabled).not.toHaveBeenCalled();

  const enabled = await save(mainEvent, { ...disabled, showMemoryUsage: true }, disabled);
  await save(mainEvent, { ...enabled, fontSize: enabled.fontSize + 1 }, enabled);
  await save(mainEvent, { ...latest, showMemoryUsage: false }, latest);
  expect(setProcessMemoryPublishingEnabled.mock.calls).toEqual([[true], [false]]);
});
