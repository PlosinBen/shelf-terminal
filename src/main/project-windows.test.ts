import { afterEach, expect, test, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { IPC } from '@shared/ipc-channels';
import { log } from '@shared/logger';
import {
  claimProjectTab,
  forgetProjectTab,
  isShelfSender,
  openProjectContents,
  ownsProjectTab,
  recordProjectSettingsLoad,
  registerProjectWindowHandlers,
  requireProjectOrShell,
} from './project-windows';

const shellFrame = {};
const contents = { mainFrame: shellFrame, isDestroyed: () => false, send: vi.fn() };
const shell = { sender: contents, senderFrame: shellFrame } as unknown as Electron.IpcMainInvokeEvent;
const child = { ...shell, senderFrame: {} } as unknown as Electron.IpcMainInvokeEvent;
const other = { ...shell, sender: { ...contents } } as unknown as Electron.IpcMainInvokeEvent;

const { ipc, projectContents } = vi.hoisted(() => ({ ipc: { handle: vi.fn(), on: vi.fn() }, projectContents: vi.fn() }));
vi.mock('electron', () => ({
  app: { commandLine: { hasSwitch: () => true } },
  ipcMain: ipc,
  WebContentsView: class {
    webContents = projectContents();
    getVisible = () => false;
    setVisible = vi.fn();
  },
}));
vi.mock('./app-state', () => ({
  getMainWindow: () => ({
    webContents: contents,
    isDestroyed: () => false,
    isFocused: () => false,
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  }),
}));
vi.mock('./projects/repository-provider', () => ({ getProjectsRepository: () => ({ get: () => ({}) }) }));
vi.mock('@shared/logger', () => ({ log: { warn: vi.fn(), error: vi.fn() } }));
vi.mock('node:os', () => ({ loadavg: () => [1.234, 0, 0] }));

afterEach(() => forgetProjectTab('tab-a'));
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

test('privileged shell and tab actions bind to the registered main frame', () => {
  expect(isShelfSender(shell)).toBe(true);
  expect(isShelfSender(child)).toBe(false);
  expect(isShelfSender(other)).toBe(false);
  expect(claimProjectTab(child, 'project-a', 'tab-a')).toBe(false);
  expect(claimProjectTab(shell, 'project-a', 'tab-a')).toBe(true);
  expect(claimProjectTab(shell, 'project-b', 'tab-a')).toBe(false);
  expect(ownsProjectTab(shell, 'tab-a')).toBe(true);
  expect(ownsProjectTab(child, 'tab-a')).toBe(false);
  expect(ownsProjectTab(other, 'tab-a')).toBe(false);
  expect(() => requireProjectOrShell(child, 'project-a')).toThrow('Project belongs to another renderer');
});

test.each(['timeout', 'slow', 'fast'] as const)('captures startup diagnostics and removes listeners on %s', async outcome => {
  vi.useFakeTimers();
  const webContents = Object.assign(new EventEmitter(), {
    id: 42,
    mainFrame: {},
    isDestroyed: () => false,
    close: () => webContents.emit('destroyed'),
    send: vi.fn(),
    setBackgroundThrottling: vi.fn(),
    loadURL: vi.fn().mockResolvedValue(undefined),
  });
  projectContents.mockReturnValue(webContents);
  registerProjectWindowHandlers({
    preload: '',
    rendererUrl: () => 'file:///index.html',
    setup: vi.fn(),
    exitPending: () => false,
  });
  const completion = openProjectContents('project-a').catch((error: unknown) => error);
  const sender = webContents as unknown as Electron.WebContents;
  const event = { sender, senderFrame: sender.mainFrame };
  const onReady = ipc.on.mock.calls.find(([channel]) => channel === IPC.PROJECT_WINDOW_READY)![1];

  await vi.advanceTimersByTimeAsync(10);
  webContents.emit('did-start-loading');
  recordProjectSettingsLoad({ ...event, senderFrame: null });
  await vi.advanceTimersByTimeAsync(10);
  webContents.emit('did-start-loading');
  webContents.emit('dom-ready');
  await vi.advanceTimersByTimeAsync(10);
  recordProjectSettingsLoad(event);
  await vi.advanceTimersByTimeAsync(10);
  recordProjectSettingsLoad(event);
  webContents.emit('did-finish-load');
  webContents.emit('console-message', { level: 'info', lineNumber: 1, message: 'ignored' });
  if (outcome !== 'fast') {
    const messages = [
      'Loading https://secret.example/index.js?token=secret',
      'Failed at /Users/private name/app.asar',
      String.raw`Failed at C:\Users\private name\app.asar`,
      'x'.repeat(200),
      'ReferenceError: boot failed\n    at /Users/private/app.js',
      'over capacity',
    ];
    messages.forEach((message, index) => {
      webContents.emit('console-message', {
        level: index === 0 ? 'warning' : 'error',
        lineNumber: index + 2,
        sourceId: 'file:///private/source.js',
        message,
      });
    });
  }

  const elapsedMs = { timeout: 30_000, slow: 5_000, fast: 4_999 }[outcome];
  await vi.advanceTimersByTimeAsync(elapsedMs - 40);
  if (outcome !== 'timeout') onReady(event);
  const result = await completion;
  if (outcome === 'timeout') {
    expect(result).toBeInstanceOf(Error);
    expect(result).toHaveProperty('message', 'Project renderer did not become ready');
  } else {
    expect(result).toBe(webContents);
  }
  expect(webContents.eventNames().filter(name => name !== 'destroyed')).toEqual([]);
  expect(webContents.setBackgroundThrottling.mock.calls).toEqual([[false], [true]]);
  webContents.emit('destroyed');

  const summary = {
    projectId: 'project-a', webContentsId: 42, elapsedMs, visible: false, liveRuntimes: 1, loadAvg1m: 1.23,
    didStartLoadingMs: 10, domReadyMs: 20, settingsLoadedMs: 30, didFinishLoadMs: 40,
    consoleSignals: [
      { level: 'warning', line: 2, message: '[redacted]' },
      { level: 'error', line: 3, message: '[redacted]' },
      { level: 'error', line: 4, message: '[redacted]' },
      { level: 'error', line: 5, message: 'x'.repeat(159) + '…' },
      { level: 'error', line: 6, message: 'ReferenceError: boot failed…' },
    ],
  };
  if (outcome === 'timeout') {
    expect(log.error).toHaveBeenCalledExactlyOnceWith('project-window', 'Project renderer startup failed', {
      ...summary, failure: 'timeout', mainFrameLoad: 'finished', ready: 'missing',
    });
  } else {
    expect(log.error).not.toHaveBeenCalled();
  }
  if (outcome === 'slow') {
    expect(log.warn).toHaveBeenCalledExactlyOnceWith('project-window', 'Project renderer startup slow', {
      ...summary, readyMs: 5_000,
    });
  } else {
    expect(log.warn).not.toHaveBeenCalled();
  }
});
