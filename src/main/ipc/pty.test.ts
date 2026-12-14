import { beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '@shared/ipc-channels';
import type { PtySpawnPayload } from '@shared/types';
import { log } from '@shared/logger';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, payload: PtySpawnPayload) => Promise<void>>(),
  listeners: new Map<string, (event: unknown, payload: unknown) => void>(),
  attach: vi.fn(),
  isPresented: vi.fn(),
  write: vi.fn(),
  resize: vi.fn(),
  launcher: vi.fn(),
  spawn: vi.fn(),
  previewContext: vi.fn(),
  previewRead: vi.fn(),
}));
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: (webContents: unknown) => ({ webContents }) }, ipcMain: {
  handle: (channel: string, handler: (event: unknown, payload: PtySpawnPayload) => Promise<void>) => h.handlers.set(channel, handler),
  on: (channel: string, handler: (event: unknown, payload: unknown) => void) => h.listeners.set(channel, handler),
} }));
vi.mock('../pty-manager', () => ({
  trackPtySize: () => vi.fn(),
  attachPtyPresentation: h.attach, isPtyPresentedTo: h.isPresented,
  spawnPty: h.spawn, writePty: h.write, resizePty: h.resize, killPty: vi.fn(), setMuted: vi.fn(),
  terminalPreviewContext: h.previewContext,
}));
vi.mock('../link-file-preview', () => ({ readLinkFile: h.previewRead }));
const contents = { isDestroyed: () => false, mainFrame: {} };
const mainEvent = { sender: contents, senderFrame: contents.mainFrame };
vi.mock('../app-state', () => ({
  getMainWindow: () => ({ webContents: contents }),
  getSettings: () => ({ localWindowsTerminalShell: 'cmd' }),
}));
vi.mock('../projects/repository-provider', () => ({ getProjectsRepository: () => ({
  get: (id: string) => id === 'p' ? {
    id: 'p', cwd: '/private-path', connection: { type: 'wsl', distro: 'Ubuntu' }, terminalShell: 'fish',
  } : undefined,
}) }));
vi.mock('../project-env', () => ({ resolveProjectEnv: () => ({ SECRET: 'private-env' }) }));
vi.mock('../connector', () => ({ createConnector: () => ({}) }));
vi.mock('../external-url-launcher', () => ({ ensureExternalUrlLauncher: h.launcher }));
const { registerPtyHandlers } = await import('./pty');

beforeEach(() => { vi.clearAllMocks(); registerPtyHandlers(); });

it('passes canonical shell options to spawn and omits sensitive launcher errors from IPC', async () => {
  const info = vi.spyOn(log, 'info').mockImplementation(() => {});
  const error = vi.spyOn(log, 'error').mockImplementation(() => {});
  const failure = new Error('command contains private-env');
  h.launcher.mockImplementation(async (_connector, _connection, _dependencies, stage) => {
    stage('upload:start');
    throw failure;
  });
  h.spawn.mockImplementationOnce(async (...args: Parameters<typeof import('../pty-manager').spawnPty>) => {
    const options = args[9]!;
    expect(options).toMatchObject({ projectShell: 'fish', localWindowsShell: 'cmd' });
    await options.prepareRequiredEnv?.();
  });
  try {
    await expect(h.handlers.get(IPC.PTY_SPAWN)!(mainEvent, {
      projectId: 'p', tabId: 't', cwd: '/noncanonical', connection: { type: 'local' },
    })).rejects.toThrow('Terminal launch could not be prepared');
    expect(h.spawn).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledWith('terminal-startup', expect.stringContaining('stage=launcher:upload:start failed'));
    const messages = [...info.mock.calls, ...error.mock.calls].map((call) => call[1]).join('\n');
    expect(messages).toContain('project=p tab=t connection=wsl');
    expect(messages).not.toContain('private');
  } finally { info.mockRestore(); error.mockRestore(); }
});

it('rejects input and resize from the old owner and waits for the new owner to attach', async () => {
  const { bindDetachedProjectFrame, registerTab, releaseDetachedProjectFrame, setProjectTabOwner } = await import('./main-frame');
  const main = mainEvent as unknown as Parameters<typeof registerTab>[0];
  const detached = { ...contents } as unknown as Electron.WebContents;
  const destination = { sender: detached, senderFrame: detached.mainFrame };
  const tabId = 'moving-tab';
  expect(registerTab(main, 'p', tabId)).toBe(true);
  bindDetachedProjectFrame('p', detached);
  const input = h.listeners.get(IPC.PTY_INPUT)!;
  const resize = h.listeners.get(IPC.PTY_RESIZE)!;
  const size = { cols: 120, rows: 40 };
  const payload = { tabId, data: 'pwd' };
  try {
    h.isPresented.mockReturnValue(false);
    setProjectTabOwner('p', detached);
    input(main, payload);
    input(destination, payload);
    resize(destination, { tabId, ...size });
    expect(h.write).not.toHaveBeenCalled();
    expect(h.resize).not.toHaveBeenCalled();

    h.attach.mockImplementation(() => {
      h.isPresented.mockImplementation((_tabId, sender) => sender === detached);
      return true;
    });
    const attach = h.handlers.get(IPC.PTY_ATTACH)! as unknown as (event: unknown, payload: unknown) => void;
    expect(() => attach(main, { projectId: 'p', tabId, size })).toThrow('Terminal belongs to another renderer');
    attach(destination, { projectId: 'p', tabId, size });
    input(main, payload);
    input(destination, payload);
    resize(destination, { tabId, ...size });
    expect(h.write).toHaveBeenCalledExactlyOnceWith(tabId, 'pwd');
    expect(h.resize).toHaveBeenCalledExactlyOnceWith(tabId, 120, 40);
  } finally {
    releaseDetachedProjectFrame('p', detached);
  }
});

it('requires the registered Terminal owner and rechecks its launch after a file preview read', async () => {
  const { bindDetachedProjectFrame, registerTab, releaseDetachedProjectFrame, setProjectTabOwner } = await import('./main-frame');
  const main = mainEvent as unknown as Parameters<typeof registerTab>[0];
  const detached = { ...contents } as unknown as Electron.WebContents;
  const destination = { sender: detached, senderFrame: detached.mainFrame };
  const tabId = 'preview-tab';
  const payload = { projectId: 'p', tabId, commandId: 2, url: 'same.txt:5' };
  const handle = h.handlers.get(IPC.PTY_PREVIEW_FILE)! as unknown as (event: unknown, input: typeof payload) => Promise<unknown>;
  await expect(handle(main, payload)).rejects.toThrow('another renderer');
  expect(registerTab(main, 'p', tabId)).toBe(true);
  bindDetachedProjectFrame('p', detached);
  try {
    setProjectTabOwner('p', detached);
    await expect(handle(main, payload)).rejects.toThrow('another renderer');
    await expect(handle({ ...destination, senderFrame: {} }, payload)).rejects.toThrow('another renderer');
    await expect(handle(destination, { ...payload, projectId: 'other' })).rejects.toThrow('another renderer');
    expect(h.previewContext).not.toHaveBeenCalled();
    const target = { cwd: '/spawn/child', connection: { type: 'local' }, runtime: {}, lease: {} };
    h.previewContext.mockReturnValue(target);
    const file = { kind: 'file', content: 'spawn-time file' };
    h.previewRead.mockResolvedValueOnce(file);
    await expect(handle(destination, payload)).resolves.toEqual(file);
    expect(h.previewContext).toHaveBeenCalledWith(detached, 'p', tabId, 2);
    expect(h.previewRead).toHaveBeenCalledWith({ url: payload.url }, target, target.runtime, true);
    h.previewRead.mockImplementationOnce(async () => {
      setProjectTabOwner('p', contents as unknown as Electron.WebContents);
      return file;
    });
    await expect(handle(destination, payload)).rejects.toThrow('another renderer');
  } finally {
    releaseDetachedProjectFrame('p', detached);
  }
});
