import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '@shared/ipc-channels';
import { E2E_SHELF_MODAL_STARTUP_TIMEOUT_VAR, SHELF_MODAL } from '@shared/shelf-modal';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: never[]) => unknown>(),
  error: vi.fn(),
  warn: vi.fn(),
  view: undefined as { webContents: unknown } | undefined,
}));

class Contents extends EventEmitter {
  id = 42;
  mainFrame = {};
  isDestroyed = vi.fn(() => false);
  setBackgroundThrottling = vi.fn();
  setWindowOpenHandler = vi.fn();
  loadURL = vi.fn(async () => {});
  close = vi.fn();
}

vi.mock('electron', () => ({
  app: new EventEmitter(),
  ipcMain: Object.assign(new EventEmitter(), {
    handle: (channel: string, handler: (...args: never[]) => unknown) => mocks.handlers.set(channel, handler),
  }),
  webContents: { getFocusedWebContents: () => undefined },
  WebContentsView: class {
    webContents = new Contents();
    setBackgroundColor = vi.fn();
    setVisible = vi.fn();
    getVisible = () => true;
    setBounds = vi.fn();
    constructor() { mocks.view = this; }
  },
}));
vi.mock('@shared/logger', () => ({ log: { error: mocks.error, warn: mocks.warn } }));
vi.mock('./app-state', () => ({ getMainWindow: () => undefined }));
vi.mock('./projects/repository-provider', () => ({ getProjectsRepository: () => ({}) }));
vi.mock('./project-windows', () => ({
  projectRuntimeSender: () => undefined,
  isShelfSender: () => true,
  hasSelectedInlineProject: () => true,
  ownerWindowForContents: (contents: { owner: unknown }) => contents.owner,
}));

const startupEvents = [
  'did-start-loading', 'dom-ready', 'did-finish-load', 'did-fail-load',
  'preload-error', 'render-process-gone', 'console-message',
];

async function openModal() {
  const { registerShelfModals } = await import('./shelf-modal');
  const { ipcMain } = await import('electron');
  registerShelfModals('/preload.js', () => 'file:///renderer.html', () => false);
  const sender = new Contents();
  const owner = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    isFocused: () => false,
    getContentSize: () => [800, 600],
    contentView: { children: [{ webContents: sender }], addChildView: vi.fn(), removeChildView: vi.fn() },
  });
  Object.assign(sender, { owner });
  const invoke = mocks.handlers.get(IPC.SHELF_MODAL_OPEN) as (event: unknown, request: unknown) => Promise<boolean>;
  const opened = invoke({ sender, senderFrame: sender.mainFrame }, { kind: SHELF_MODAL.settings });
  const contents = mocks.view?.webContents as Contents;
  const event = { sender: contents, senderFrame: contents.mainFrame };
  const content = mocks.handlers.get(IPC.SHELF_MODAL_CONTENT) as (event: unknown) => unknown;
  return {
    contents, opened, content: () => content(event),
    ready: () => ipcMain.emit(IPC.SHELF_MODAL_READY, event),
    close: () => ipcMain.emit(IPC.SHELF_MODAL_CLOSE, event),
  };
}

describe('native Shelf modal startup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });

  afterEach(async () => {
    const { ipcMain, app } = await import('electron');
    (ipcMain as unknown as EventEmitter).removeAllListeners();
    (app as unknown as EventEmitter).removeAllListeners();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('restores throttling and drops startup listeners on slow readiness', async () => {
    const modal = await openModal();
    try {
      const { contents } = modal;
      expect(contents.setBackgroundThrottling.mock.calls).toEqual([[false]]);
      contents.emit('did-start-loading');
      await vi.advanceTimersByTimeAsync(200);
      contents.emit('dom-ready');
      modal.content();
      await vi.advanceTimersByTimeAsync(300);
      contents.emit('did-finish-load');
      modal.content();
      await vi.advanceTimersByTimeAsync(4_500);
      modal.ready();
      modal.ready();
      expect(contents.setBackgroundThrottling.mock.calls).toEqual([[false], [true]]);
      expect(mocks.warn).toHaveBeenCalledExactlyOnceWith('shelf-modal', 'Shelf modal startup slow', expect.objectContaining({
        kind: SHELF_MODAL.settings, webContentsId: 42, elapsedMs: 5_000,
        didStartLoadingMs: 0, domReadyMs: 200, contentLoadedMs: 200, didFinishLoadMs: 500,
        loadAvg1m: expect.any(Number), consoleSignals: [],
      }));
      expect(startupEvents.filter(event => contents.listenerCount(event))).toEqual(['render-process-gone']);
    } finally {
      modal.close();
      await modal.opened;
    }
    expect(modal.contents.setBackgroundThrottling.mock.calls).toEqual([[false], [true]]);
    expect(startupEvents.filter(event => modal.contents.listenerCount(event))).toEqual([]);
  });

  it('logs a timeout with bounded diagnostic signals and restores throttling before closing', async () => {
    vi.stubEnv(E2E_SHELF_MODAL_STARTUP_TIMEOUT_VAR, '100');
    const { contents, opened, close } = await openModal();
    const result = opened.catch(error => error);
    try {
      contents.emit('did-start-loading');
      contents.emit('preload-error', {}, '/private/preload.js', { name: '/private/name', message: 'private' });
      const emitConsole = (level: string, message: string) => contents.emit('console-message', { level, lineNumber: 4, message });
      emitConsole('info', 'ignored');
      emitConsole('warning', 'URL https://private.example/path');
      emitConsole('error', 'Path /Users/private/file');
      emitConsole('error', 'x'.repeat(200));
      emitConsole('error', 'safe headline\n/private/stack');
      emitConsole('error', 'last');
      emitConsole('error', 'over limit');
      await vi.advanceTimersByTimeAsync(100);
      expect(mocks.error).toHaveBeenCalledExactlyOnceWith('shelf-modal', 'Shelf modal startup failed', expect.objectContaining({
        kind: SHELF_MODAL.settings, webContentsId: 42, elapsedMs: 100, failure: 'timeout',
        didStartLoadingMs: 0, loadAvg1m: expect.any(Number), preloadError: { name: 'unknown' },
        consoleSignals: [
          { level: 'warning', line: 4, message: '[redacted]' },
          ...['[redacted]', 'x'.repeat(159) + '…', 'safe headline…', 'last'].map(message => ({ level: 'error', line: 4, message })),
        ],
      }));
      expect(await result).toEqual(new Error('Shelf modal did not become ready'));
      expect(contents.setBackgroundThrottling.mock.calls).toEqual([[false], [true]]);
      expect(contents.setBackgroundThrottling.mock.invocationCallOrder[1]).toBeLessThan(contents.close.mock.invocationCallOrder[0]);
      expect(startupEvents.filter(event => contents.listenerCount(event))).toEqual([]);
    } finally {
      close();
      await result;
    }
  });

  it('reports only the main-frame load error code and the allowlisted preload error name', async () => {
    const { contents, opened } = await openModal();
    const result = opened.catch(error => error);
    contents.emit('preload-error', {}, '/private/preload.js', new TypeError('private message'));
    contents.emit('did-fail-load', {}, -3, 'private iframe', 'file:///private/iframe', false);
    expect(mocks.error).not.toHaveBeenCalled();
    contents.emit('did-fail-load', {}, -6, 'private description', 'file:///private/main', true);
    expect(await result).toEqual(new Error('Could not load Shelf modal'));
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith('shelf-modal', 'Shelf modal startup failed', {
      kind: SHELF_MODAL.settings, webContentsId: 42, elapsedMs: 0, failure: 'load-rejected',
      loadAvg1m: expect.any(Number), didFailLoad: { errorCode: -6 },
      preloadError: { name: 'TypeError' }, renderProcessGone: undefined, consoleSignals: [],
    });
    expect(startupEvents.filter(event => contents.listenerCount(event))).toEqual([]);
  });

  it('records a renderer exit during startup and skips throttling restoration on destroyed contents', async () => {
    const { contents, opened } = await openModal();
    const result = opened.catch(error => error);
    contents.isDestroyed.mockReturnValue(true);
    contents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 9, extra: '/private/file' });
    expect(await result).toEqual(new Error('Shelf modal renderer exited during startup'));
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith('shelf-modal', 'Shelf modal startup failed', expect.objectContaining({
      failure: 'render-process-gone', renderProcessGone: { reason: 'crashed', exitCode: 9 },
    }));
    expect(contents.setBackgroundThrottling.mock.calls).toEqual([[false]]);
    expect(startupEvents.filter(event => contents.listenerCount(event))).toEqual([]);
  });

  it('allows 30 seconds by default and restores throttling on dismissal before readiness', async () => {
    vi.stubEnv(E2E_SHELF_MODAL_STARTUP_TIMEOUT_VAR, undefined);
    const { contents, opened, close } = await openModal();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(contents.close).not.toHaveBeenCalled();
    close();
    await expect(opened).resolves.toBe(true);
    expect(contents.setBackgroundThrottling.mock.calls).toEqual([[false], [true]]);
    expect(startupEvents.filter(event => contents.listenerCount(event))).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.error).not.toHaveBeenCalled();
  });
});
