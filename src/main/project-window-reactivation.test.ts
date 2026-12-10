import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { IPC } from '@shared/ipc-channels';
import * as projectWindows from './project-windows';

const mocks = vi.hoisted(() => ({ shell: undefined as unknown, owner: undefined as unknown, ipc: undefined as unknown }));

class Contents extends EventEmitter {
  constructor(private readonly focusOnNavigation = false) { super(); }

  mainFrame = {};
  destroyed = false;
  isDestroyed = () => this.destroyed;
  setBackgroundThrottling = vi.fn();
  send = vi.fn();
  focus = vi.fn(() => {
    mocks.owner = this;
    this.emit('focus');
  });
  loadURL = async () => {
    if (this.focusOnNavigation) this.focus();
    (mocks.ipc as EventEmitter).emit(IPC.PROJECT_WINDOW_READY, { sender: this, senderFrame: this.mainFrame });
  };
  close = () => {
    this.destroyed = true;
    this.emit('destroyed');
  };
}

class View {
  webContents: Contents;
  constructor(options?: Electron.WebContentsViewConstructorOptions) {
    this.webContents = new Contents(options?.webPreferences?.focusOnNavigation ?? true);
  }

  visible = true;
  getVisible = () => this.visible;
  setVisible = (visible: boolean) => { this.visible = visible; };
  setBounds = vi.fn();
}

vi.mock('electron', () => ({
  app: { commandLine: { hasSwitch: () => false } },
  get ipcMain() { return mocks.ipc; },
  get WebContentsView() { return View; },
  webContents: { getFocusedWebContents: () => mocks.owner },
}));
vi.mock('./app-state', () => ({ getMainWindow: () => mocks.shell }));
vi.mock('./projects/repository-provider', () => ({ getProjectsRepository: () => ({ get: () => ({}) }) }));

const shell = Object.assign(new EventEmitter(), {
  webContents: new Contents(),
  isDestroyed: () => false,
  isEnabled: () => true,
  isFocused: () => mocks.owner !== undefined,
  getChildWindows: () => [],
  contentView: {
    children: [] as View[],
    addChildView(view: View) { this.children.push(view); },
    removeChildView(view: View) { this.children = this.children.filter(child => child !== view); },
  },
});
const layout = (projectId: string | null) => (mocks.ipc as EventEmitter).emit(IPC.PROJECT_WINDOW_LAYOUT, {
  sender: shell.webContents, senderFrame: shell.webContents.mainFrame,
}, projectId, projectId ? { x: 0, y: 0, width: 600, height: 400 } : null);
let modalOpening = false;

beforeEach(() => {
  modalOpening = false;
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
  mocks.ipc = Object.assign(new EventEmitter(), { handle: vi.fn() });
  mocks.shell = shell;
  mocks.owner = shell.webContents;
  projectWindows.registerProjectWindowHandlers({ preload: '', rendererUrl: () => 'file:///index.html', setup: () => {}, exitPending: () => false });
  projectWindows.bindProjectWindowReactivation(shell as unknown as Electron.BrowserWindow, () => modalOpening);
});

afterEach(() => {
  layout(null);
  projectWindows.closeProjectWindows();
  shell.removeAllListeners();
  shell.webContents.removeAllListeners();
  shell.contentView.children.length = 0;
  vi.unstubAllGlobals();
});

async function openProject() {
  layout('project-a');
  await projectWindows.openProjectContents('project-a');
  return shell.contentView.children[0].webContents;
}

function leave(owner: Contents) {
  mocks.owner = undefined;
  shell.webContents.emit('blur');
  if (owner !== shell.webContents) owner.emit('blur');
  shell.emit('blur');
}

function returnToShell() {
  shell.webContents.focus();
  shell.emit('focus');
}

test('restores the inline Project that owned focus before macOS activation picked the Shell', async () => {
  const project = await openProject();
  project.focus();
  leave(project);
  returnToShell();
  expect(mocks.owner).toBe(project);
});

test('opening a background Project keeps the selected Project focused until selection changes', async () => {
  const parent = await openProject();
  expect(mocks.owner).toBe(parent);

  const worker = await projectWindows.openProjectContents('project-b');
  expect(worker?.setBackgroundThrottling).toHaveBeenNthCalledWith(1, false);
  expect(worker?.setBackgroundThrottling).toHaveBeenNthCalledWith(2, true);
  expect(worker?.focus).not.toHaveBeenCalled();
  expect(mocks.owner).toBe(parent);

  layout('project-b');
  expect(mocks.owner).toBe(worker);
});

test('waits 30 seconds for startup and removes the failed child view before retry', async () => {
  vi.useFakeTimers();
  const failure = new Error('Project renderer did not become ready');
  try {
    // Discard READY while navigation succeeds.
    const ipc = mocks.ipc as EventEmitter;
    const [ready] = ipc.listeners(IPC.PROJECT_WINDOW_READY);
    ipc.removeAllListeners(IPC.PROJECT_WINDOW_READY);
    const startup = projectWindows.openProjectContents('project-a');
    const outcome = startup.catch(error => error);
    const [view] = shell.contentView.children;
    expect(view.webContents.setBackgroundThrottling).toHaveBeenCalledExactlyOnceWith(false);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(view.webContents.isDestroyed()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toEqual(failure);
    expect(view.webContents.setBackgroundThrottling).toHaveBeenNthCalledWith(2, true);
    expect(view.webContents.isDestroyed()).toBe(true);
    expect(shell.contentView.children).toEqual([]);

    ipc.on(IPC.PROJECT_WINDOW_READY, ready as () => void);
    expect(await projectWindows.openProjectContents('project-a')).not.toBe(view.webContents);
    expect(shell.contentView.children).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

test.each(['shell input', 'popup', 'opening popup', 'covered', 'switched', 'destroyed'])('leaves focus alone with %s', async scenario => {
  const project = await openProject();
  project.focus();
  if (scenario === 'shell input') shell.webContents.focus();
  if (scenario === 'popup') shell.contentView.addChildView(new View());
  if (scenario === 'opening popup') modalOpening = true;
  leave(mocks.owner as Contents);
  if (scenario === 'covered') {
    (mocks.ipc as EventEmitter).emit(IPC.PROJECT_WINDOW_LAYOUT, { sender: shell.webContents, senderFrame: shell.webContents.mainFrame }, 'project-a', null);
  }
  if (scenario === 'switched') layout('project-b');
  if (scenario === 'destroyed') project.close();
  returnToShell();
  expect(mocks.owner).toBe(shell.webContents);
});
