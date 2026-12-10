import { app, BaseWindow, WebContentsView, dialog, ipcMain, webContents, type BrowserWindow, type Event, type RenderProcessGoneDetails, type WebContents, type WebFrameMain } from 'electron';
import { loadavg } from 'node:os';
import { IPC } from '@shared/ipc-channels';
import { isAgentProvider } from '@shared/agent-providers';
import { DEFAULT_MAX_PROJECT_WINDOWS } from '@shared/defaults';
import { log } from '@shared/logger';
import { DOCUMENT_SOURCE } from '@shared/link-open-intent';
import { TAB_TYPES } from '@shared/types';
import {
  E2E_BACKGROUND_WINDOWS_SWITCH,
  E2E_PROJECT_STARTUP_TIMEOUT_VAR,
  PROJECT_WINDOW_COMMAND,
  PROJECT_WINDOW_SHELL_ACTIONS,
  PROJECT_WINDOW_TAB_ACTIONS,
  type ProjectWindowShellAction,
  type ProjectWindowTabAction,
  type ProjectWindowBounds,
  type ProjectWindowCommand,
  type ProjectWindowChatStage,
  type ProjectWindowTabRequest,
  type ProjectWindowRuntime,
  type ProjectWindowState,
} from '@shared/project-windows';
import { getMainWindow, getSettings } from './app-state';
import { getProjectsRepository } from './projects/repository-provider';

interface Runtime {
  projectId: string;
  view: WebContentsView;
  detached: BaseWindow | null;
  state: ProjectWindowRuntime | null;
  ready: Promise<void>;
  rendererReady: () => void;
  receivingCommands: boolean;
  visible: boolean;
}

const runtimes = new Map<string, Runtime>();
// Index 0 is the Shell renderer. Native dialogs sit above all Project views.
const SHELL_PROJECT_LAYER = 1;
let selectedProjectId: string | null = null;
let inlineBounds: ProjectWindowBounds | null = null;

interface ReactivationFocus {
  project: Runtime | null;
  inactive: boolean;
}

const reactivationFocus = new WeakMap<BrowserWindow, ReactivationFocus>();

function canRestoreProjectFocus(shell: BrowserWindow, runtime: Runtime) {
  return runtime.projectId === selectedProjectId && !runtime.detached && runtime.view.getVisible()
    && !runtime.view.webContents.isDestroyed() && shell.isEnabled()
    && !shell.getChildWindows().some(child => child.isModal() && child.isVisible())
    && !shell.contentView.children.some(view => view instanceof WebContentsView && view.getVisible()
      && view.webContents !== shell.webContents && view !== runtime.view);
}

export function bindProjectWindowReactivation(shell: BrowserWindow, hasBlockingShelfModal: () => boolean) {
  if (process.platform !== 'darwin') return;
  const focus: ReactivationFocus = { project: null, inactive: false };
  reactivationFocus.set(shell, focus);
  shell.webContents.on('focus', () => {
    if (!focus.inactive) focus.project = null;
  });
  shell.on('blur', () => { focus.inactive = true; });
  shell.on('focus', () => {
    if (!focus.inactive) return;
    focus.inactive = false;
    const project = focus.project;
    focus.project = null;
    // On macOS BrowserWindow restores its primary contents before emitting focus.
    // The previous WebContents is already unavailable when the window blurs.
    const owner = webContents.getFocusedWebContents();
    if (!project || hasBlockingShelfModal() || !canRestoreProjectFocus(shell, project)) return;
    if (owner === shell.webContents) project.view.webContents.focus();
    if (owner === project.view.webContents) focus.project = project;
  });
}

type FrameSender = { sender: WebContents; senderFrame: WebFrameMain | null };

function isMainFrame(event: FrameSender, contents: WebContents | undefined): boolean {
  return !!contents && !contents.isDestroyed() && event.sender === contents && event.senderFrame === contents.mainFrame;
}

export function isShelfSender(event: FrameSender): boolean {
  return isMainFrame(event, getMainWindow()?.webContents);
}

export function projectRuntimeSender(event: FrameSender): string | undefined {
  return [...runtimes.values()].find(runtime => isMainFrame(event, runtime.view.webContents))?.projectId;
}

export function requireProjectOrShell(event: FrameSender, projectId: string): void {
  if (!isShelfSender(event) && (typeof projectId !== 'string' || projectRuntimeSender(event) !== projectId)) {
    throw new Error('Project belongs to another renderer');
  }
}

export function projectIdForContents(contents: WebContents): string | undefined {
  return [...runtimes.values()].find(runtime => runtime.view.webContents === contents)?.projectId;
}

export function contentsForProject(projectId: string | undefined): WebContents | undefined {
  return projectId ? runtimes.get(projectId)?.view.webContents : undefined;
}

export function liveProjectContents(): WebContents[] {
  return [...runtimes.values()].map(runtime => runtime.view.webContents).filter(contents => !contents.isDestroyed());
}

export function projectContentsForExit(): WebContents[] {
  return [...runtimes.values()].filter(runtime => runtime.receivingCommands && !runtime.view.webContents.isDestroyed())
    .map(runtime => runtime.view.webContents);
}

export function hasProjectRuntime(projectId: string): boolean {
  return runtimes.has(projectId);
}

const tabOwners = new Map<string, { projectId: string; sender: WebContents }>();

export function claimProjectTab(event: FrameSender, projectId: string, tabId: string): boolean {
  if (typeof projectId !== 'string' || typeof tabId !== 'string' || !tabId) return false;
  const scoped = projectRuntimeSender(event);
  if (scoped !== projectId && (!isMainFrame(event, getMainWindow()?.webContents) || hasProjectRuntime(projectId))) return false;
  const previous = tabOwners.get(tabId);
  if (previous) return previous.sender === event.sender && previous.projectId === projectId;
  tabOwners.set(tabId, { projectId, sender: event.sender });
  return true;
}

export function ownsProjectTab(event: FrameSender, tabId: string): boolean {
  return isMainFrame(event, tabOwners.get(tabId)?.sender);
}

export function contentsForTab(tabId: string): WebContents | undefined {
  return tabOwners.get(tabId)?.sender;
}

export function forgetProjectTab(tabId: string) {
  tabOwners.delete(tabId);
}

export function ownerWindowForContents(contents: WebContents): BaseWindow | null {
  const runtime = [...runtimes.values()].find(entry => entry.view.webContents === contents);
  return runtime?.detached ?? getMainWindow();
}

export function notifyProjectConfigChanged(projectId: string, source?: WebContents) {
  const shell = getMainWindow()?.webContents;
  const runtime = contentsForProject(projectId);
  for (const contents of [shell, runtime]) {
    if (contents && contents !== source && !contents.isDestroyed()) contents.send(IPC.PROJECT_WINDOW_CONFIG_CHANGED);
  }
}

export function requireShell(event: FrameSender) {
  if (!isShelfSender(event)) throw new Error('Project window command requires the Shelf window');
}

function projectWindowState(projectId: string, runtime?: Runtime): ProjectWindowState {
  return { projectId, detached: !!runtime?.detached, runtime: runtime?.state ?? null };
}

function publish(projectId: string, runtime?: Runtime) {
  const shell = getMainWindow();
  if (!shell || shell.isDestroyed()) return;
  shell.webContents.send(IPC.PROJECT_WINDOW_STATE, projectWindowState(projectId, runtime));
}

function setRuntimeVisible(runtime: Runtime, presented: boolean, visible = presented) {
  runtime.view.setVisible(presented);
  if (runtime.visible === visible) return;
  runtime.visible = visible;
  if (!runtime.view.webContents.isDestroyed()) runtime.view.webContents.send(IPC.PROJECT_WINDOW_VISIBILITY, visible);
}

function placeInline(runtime: Runtime) {
  if (runtime.detached) return;
  const selected = selectedProjectId === runtime.projectId;
  const bounds = selected ? inlineBounds : null;
  const shouldFocus = runtime.visible ? !runtime.view.getVisible() : getMainWindow()?.isFocused();
  // Shell dialogs cover the native view while its selected pane retains its DOM focus.
  setRuntimeVisible(runtime, !!bounds, selected);
  if (!bounds) return;
  runtime.view.setBounds(bounds);
  if (shouldFocus) focusProjectContents(runtime.view.webContents);
}

export function usesBackgroundWindows() {
  return process.env.NODE_ENV === 'test' && app.commandLine.hasSwitch(E2E_BACKGROUND_WINDOWS_SWITCH);
}

export function hasSelectedInlineProject(): boolean {
  const runtime = selectedProjectId ? runtimes.get(selectedProjectId) : undefined;
  return !!runtime && !runtime.detached;
}

function focusProjectContents(contents: WebContents) {
  // On macOS Electron focuses the owner window before focusing the contents.
  if (!usesBackgroundWindows()) contents.focus();
}

function focusNativeWindow(window: BaseWindow, mode: 'reveal' | 'focus' = 'focus') {
  if (usesBackgroundWindows()) return;
  if (mode === 'reveal') window.show();
  window.focus();
}

function focusProjectWindow(runtime: Runtime, window: BaseWindow) {
  focusNativeWindow(window, 'reveal');
  focusProjectContents(runtime.view.webContents);
}

function returnToShell(runtime: Runtime, focus: boolean) {
  const shell = getMainWindow();
  const window = runtime.detached;
  if (!window || !shell || shell.isDestroyed()) return;
  window.contentView.removeChildView(runtime.view);
  try { shell.contentView.addChildView(runtime.view, SHELL_PROJECT_LAYER); }
  catch (error) {
    window.contentView.addChildView(runtime.view);
    throw error;
  }
  runtime.detached = null;
  placeInline(runtime);
  publish(runtime.projectId, runtime);
  if (focus && selectedProjectId === runtime.projectId && inlineBounds) {
    focusNativeWindow(shell);
    focusProjectContents(runtime.view.webContents);
  }
}

function disposeRuntime(runtime: Runtime) {
  if (runtimes.get(runtime.projectId) !== runtime) return;
  runtimes.delete(runtime.projectId);
  for (const [tabId, owner] of tabOwners) {
    if (owner.projectId === runtime.projectId) forgetProjectTab(tabId);
  }
  runtime.detached?.destroy();
  publish(runtime.projectId);
}

const preloadErrorNames = new Set([
  'Error', 'AggregateError', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError',
]);

const PROJECT_STARTUP_TIMEOUT_MS = 30_000;
const PROJECT_STARTUP_SLOW_MS = 5_000;
const STARTUP_CONSOLE_SIGNAL_LIMIT = 5;
const STARTUP_CONSOLE_MESSAGE_LIMIT = 160;

interface StartupMilestones {
  didStartLoadingMs?: number;
  domReadyMs?: number;
  didFinishLoadMs?: number;
  settingsLoadedMs?: number;
  readyMs?: number;
}

const startupDiagnostics = new Map<number, { startedAt: number; milestones: StartupMilestones }>();

function markStartupMilestone(webContentsId: number, milestone: keyof StartupMilestones) {
  const startup = startupDiagnostics.get(webContentsId);
  if (startup) startup.milestones[milestone] ??= Math.round(performance.now() - startup.startedAt);
}

export function recordProjectSettingsLoad(event: FrameSender) {
  const contents = event.sender;
  if (startupDiagnostics.has(contents.id) && isMainFrame(event, contents)) {
    markStartupMilestone(contents.id, 'settingsLoadedMs');
  }
}

function summarizeStartupConsoleMessage(message: string): string {
  const [firstLine] = message.split(/\r\n|[\r\n\u2028\u2029]/, 1);
  // Redact the whole line when a path or URL may contain spaces.
  if (/[\\/]|%2f|%5c|\b[a-z][a-z\d+.-]*:[^\s]/i.test(firstLine)) return '[redacted]';
  if (firstLine.length === message.length && firstLine.length <= STARTUP_CONSOLE_MESSAGE_LIMIT) return firstLine;
  return firstLine.slice(0, STARTUP_CONSOLE_MESSAGE_LIMIT - 1) + '…';
}

function projectStartupTimeoutMs(): number {
  if (process.env.NODE_ENV === 'test') {
    const override = Number(process.env[E2E_PROJECT_STARTUP_TIMEOUT_VAR]);
    if (Number.isInteger(override) && override > 0 && override <= PROJECT_STARTUP_TIMEOUT_MS) return override;
  }
  return PROJECT_STARTUP_TIMEOUT_MS;
}

async function waitForStartup(runtime: Runtime, url: string, listening: Promise<void>) {
  const contents = runtime.view.webContents;
  const webContentsId = contents.id;
  const startedAt = performance.now();
  const milestones: StartupMilestones = {};
  const consoleSignals: { level: 'warning' | 'error'; line: number; message: string }[] = [];
  let mainFrameLoad: 'pending' | 'finished' | 'failed' = 'pending';
  let didFailLoad: { errorCode: number } | undefined;
  let preloadError: { name: string } | undefined;
  let renderProcessGone: RenderProcessGoneDetails | undefined;

  const onStartLoading = () => markStartupMilestone(webContentsId, 'didStartLoadingMs');
  const onDomReady = () => markStartupMilestone(webContentsId, 'domReadyMs');
  const onFinishLoad = () => {
    markStartupMilestone(webContentsId, 'didFinishLoadMs');
    mainFrameLoad = 'finished';
  };
  const onConsoleMessage = ({ level, lineNumber, message }: Event<Electron.WebContentsConsoleMessageEventParams>) => {
    if (consoleSignals.length >= STARTUP_CONSOLE_SIGNAL_LIMIT || (level !== 'warning' && level !== 'error')) return;
    consoleSignals.push({ level, line: lineNumber, message: summarizeStartupConsoleMessage(message) });
  };
  const onFailLoad = (_event: Event, errorCode: number, _description: string, _url: string, isMainFrame: boolean) => {
    if (!isMainFrame) return;
    mainFrameLoad = 'failed';
    didFailLoad = { errorCode };
  };
  const onPreloadError = (_event: Event, _path: string, error: Error) => {
    preloadError = { name: preloadErrorNames.has(error.name) ? error.name : 'unknown' };
  };
  const onRenderProcessGone = (_event: Event, { reason, exitCode }: RenderProcessGoneDetails) => {
    renderProcessGone = { reason, exitCode };
  };

  const summary = (elapsedMs: number) => ({
    projectId: runtime.projectId,
    webContentsId,
    elapsedMs,
    ...milestones,
    visible: runtime.visible,
    liveRuntimes: runtimes.size,
    loadAvg1m: Math.round(loadavg()[0] * 100) / 100,
    ...(consoleSignals.length ? { consoleSignals } : {}),
  });

  startupDiagnostics.set(webContentsId, { startedAt, milestones });
  contents.on('did-start-loading', onStartLoading);
  contents.on('dom-ready', onDomReady);
  contents.on('did-finish-load', onFinishLoad);
  contents.on('console-message', onConsoleMessage);
  contents.on('did-fail-load', onFailLoad);
  contents.on('preload-error', onPreloadError);
  contents.on('render-process-gone', onRenderProcessGone);
  const timeoutError = new Error('Project renderer did not become ready');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeoutError), projectStartupTimeoutMs());
  });
  try {
    contents.setBackgroundThrottling(false);
    await Promise.race([Promise.all([contents.loadURL(url), listening]), timeout]);
    const elapsedMs = Math.round(performance.now() - startedAt);
    if (elapsedMs >= PROJECT_STARTUP_SLOW_MS) {
      log.warn('project-window', 'Project renderer startup slow', summary(elapsedMs));
    }
  } catch (error) {
    log.error('project-window', 'Project renderer startup failed', {
      ...summary(Math.round(performance.now() - startedAt)),
      failure: error === timeoutError ? 'timeout' : 'load-rejected',
      mainFrameLoad,
      ready: runtime.receivingCommands ? 'matched' : 'missing',
      didFailLoad,
      preloadError,
      renderProcessGone,
    });
    throw error;
  } finally {
    clearTimeout(timer);
    startupDiagnostics.delete(webContentsId);
    contents.off('did-start-loading', onStartLoading);
    contents.off('dom-ready', onDomReady);
    contents.off('did-finish-load', onFinishLoad);
    contents.off('console-message', onConsoleMessage);
    contents.off('did-fail-load', onFailLoad);
    contents.off('preload-error', onPreloadError);
    contents.off('render-process-gone', onRenderProcessGone);
    if (!contents.isDestroyed()) contents.setBackgroundThrottling(true);
  }
}

async function ensureRuntime(projectId: string, preload: string, rendererUrl: string, setup: (contents: WebContents) => void) {
  if (!getProjectsRepository().get(projectId)) throw new Error('Project no longer exists');
  const existing = runtimes.get(projectId);
  if (existing) {
    await existing.ready;
    return existing;
  }
  const shell = getMainWindow();
  if (!shell || shell.isDestroyed()) throw new Error('Shelf window is unavailable');
  const view = new WebContentsView({
    webPreferences: {
      preload, webviewTag: true, contextIsolation: true, nodeIntegration: false, sandbox: true,
      // Inline presentation owns focus. Background renderer startup also navigates.
      focusOnNavigation: false,
    },
  });
  let rendererReady = () => {};
  const listening = new Promise<void>(resolve => { rendererReady = resolve; });
  const runtime: Runtime = {
    projectId, view, detached: null, state: null, ready: Promise.resolve(),
    rendererReady, receivingCommands: false, visible: false,
  };
  runtimes.set(projectId, runtime);
  const focus = reactivationFocus.get(shell);
  if (focus) view.webContents.on('focus', () => {
    if (!focus.inactive && !runtime.detached && view.getVisible()) focus.project = runtime;
  });
  view.webContents.once('destroyed', () => disposeRuntime(runtime));
  setup(view.webContents);
  shell.contentView.addChildView(view, SHELL_PROJECT_LAYER);
  placeInline(runtime);
  const url = new URL(rendererUrl);
  url.searchParams.set('projectWindow', projectId);
  runtime.ready = waitForStartup(runtime, url.href, listening);
  try { await runtime.ready; }
  catch (error) {
    if (!shell.isDestroyed()) {
      try { shell.contentView.removeChildView(view); }
      catch { /* The native view may already have been removed during window teardown. */ }
    }
    if (!view.webContents.isDestroyed()) view.webContents.close();
    disposeRuntime(runtime);
    throw error;
  }
  return runtime;
}

function detach(runtime: Runtime) {
  if (runtime.detached) return;
  if (!runtime.state?.tabs.length) throw new Error('Connect the project before opening a Project Window');
  const used = [...runtimes.values()].filter(entry => entry.detached).length;
  const limit = getSettings().maxProjectWindows ?? DEFAULT_MAX_PROJECT_WINDOWS;
  if (used >= limit) throw new Error(`Project Window limit reached (${used} of ${limit})`);
  const shell = getMainWindow();
  if (!shell || shell.isDestroyed()) throw new Error('Shelf window is unavailable');
  const window = new BaseWindow({ show: false, width: 1000, height: 700, title: getProjectsRepository().get(runtime.projectId)?.name ?? 'Shelf' });
  const resize = () => {
    const [width, height] = window.getContentSize();
    runtime.view.setBounds({ x: 0, y: 0, width, height });
  };
  try {
    shell.contentView.removeChildView(runtime.view);
    window.contentView.addChildView(runtime.view);
    runtime.detached = window;
    setRuntimeVisible(runtime, true);
    resize();
    window.on('resize', resize);
    window.on('close', event => {
      if (projectWindowConfig?.exitPending()) { event.preventDefault(); return; }
      try { returnToShell(runtime, true); }
      catch (error) {
        event.preventDefault();
        void dialog.showMessageBox(window, { type: 'error', message: 'Could not return Project Tabs', detail: String(error) });
      }
    });
    focusProjectWindow(runtime, window);
    publish(runtime.projectId, runtime);
  } catch (error) {
    window.contentView.removeChildView(runtime.view);
    shell.contentView.addChildView(runtime.view);
    runtime.detached = null;
    placeInline(runtime);
    window.destroy();
    throw error;
  }
}

interface ProjectWindowConfig {
  preload: string;
  rendererUrl: () => string;
  setup: (contents: WebContents) => void;
  exitPending: () => boolean;
}

let projectWindowConfig: ProjectWindowConfig | undefined;

export async function openProjectContents(projectId: string): Promise<WebContents | undefined> {
  const config = projectWindowConfig;
  if (!config) return;
  if (config.exitPending()) throw new Error('Shelf is preparing to exit');
  const runtime = await ensureRuntime(projectId, config.preload, config.rendererUrl(), config.setup);
  if (config.exitPending()) throw new Error('Shelf is preparing to exit');
  return runtime.view.webContents;
}

export function registerProjectWindowHandlers(config: ProjectWindowConfig) {
  projectWindowConfig = config;
  ipcMain.on(IPC.PROJECT_WINDOW_SHELL_ACTION, (event, action: ProjectWindowShellAction) => {
    if (!projectRuntimeSender(event) || !PROJECT_WINDOW_SHELL_ACTIONS.includes(action) || config.exitPending()) return;
    const shell = getMainWindow();
    if (!shell || shell.isDestroyed()) return;
    focusNativeWindow(shell);
    focusProjectContents(shell.webContents);
    shell.webContents.send(IPC.PROJECT_WINDOW_SHELL_ACTION, action);
  });
  ipcMain.on(IPC.PROJECT_WINDOW_TAB_ACTION, (event, projectId: string, action: ProjectWindowTabAction) => {
    if (!isShelfSender(event) || config.exitPending()) return;
    const runtime = runtimes.get(projectId);
    if (!runtime || runtime.detached || !runtime.state?.tabs.length) return;
    if (!PROJECT_WINDOW_TAB_ACTIONS.some(item => item === action) && !/^switchTab_[1-9]$/.test(action)) return;
    focusProjectContents(runtime.view.webContents);
    runtime.view.webContents.send(IPC.PROJECT_WINDOW_TAB_ACTION, action);
  });
  ipcMain.handle(IPC.PROJECT_WINDOW_STAGE_CHAT, (event, projectId: string, draft: ProjectWindowChatStage) => {
    requireShell(event);
    const runtime = runtimes.get(projectId);
    if (config.exitPending() || !runtime?.state?.tabs.some(tab => tab.type === 'agent')) {
      throw new Error('Project Agent is unavailable');
    }
    if (typeof draft?.text !== 'string' || !Array.isArray(draft.images)
      || !draft.images.every(image => typeof image === 'string')) throw new Error('Invalid note draft');
    runtime.view.webContents.send(IPC.PROJECT_WINDOW_STAGE_CHAT, draft);
    if (runtime.detached) focusProjectWindow(runtime, runtime.detached);
  });
  ipcMain.handle(IPC.PROJECT_WINDOW_OPEN_TAB, async (event, projectId: string, tab: ProjectWindowTabRequest) => {
    requireShell(event);
    if (!tab || !TAB_TYPES.some(kind => kind === tab.kind)) throw new Error('Invalid project tab');
    if (tab.kind === 'agent' && !isAgentProvider(tab.provider)) throw new Error('Invalid Agent provider');
    if (tab.kind === 'web') {
      const invalidString = [tab.url, tab.name, tab.partition, tab.returnTabId].some(value => value !== undefined && typeof value !== 'string');
      const invalidSource = tab.documentSource !== undefined && (!tab.partition || !Object.values(DOCUMENT_SOURCE).includes(tab.documentSource));
      if (invalidString || invalidSource) throw new Error('Invalid Web tab');
    }
    const contents = await openProjectContents(projectId);
    if (!contents) throw new Error('Project runtime is unavailable');
    if (config.exitPending()) throw new Error('Shelf is preparing to exit');
    const command: ProjectWindowCommand = { kind: PROJECT_WINDOW_COMMAND.openTab, tab };
    contents.send(IPC.PROJECT_WINDOW_COMMAND, command);
    const runtime = runtimes.get(projectId);
    if (runtime?.detached) focusProjectWindow(runtime, runtime.detached);
  });
  ipcMain.handle(IPC.PROJECT_WINDOW_REPORT_WORKTREE_ERROR, (event, projectId: string, tabId: string, text: string) => {
    requireShell(event);
    const runtime = runtimes.get(projectId);
    if (config.exitPending() || !runtime?.state?.tabs.some(tab => tab.id === tabId && tab.type === 'agent')
      || contentsForTab(tabId) !== runtime.view.webContents) throw new Error('Project Agent is unavailable');
    if (typeof text !== 'string' || !text.trim()) throw new Error('Worktree diagnostic is empty');
    const command: ProjectWindowCommand = { kind: PROJECT_WINDOW_COMMAND.reportWorktreeError, tabId, text };
    runtime.view.webContents.send(IPC.PROJECT_WINDOW_COMMAND, command);
  });
  ipcMain.on(IPC.PROJECT_WINDOW_READY, event => {
    const projectId = projectRuntimeSender(event);
    const runtime = projectId ? runtimes.get(projectId) : undefined;
    if (runtime) {
      markStartupMilestone(event.sender.id, 'readyMs');
      runtime.receivingCommands = true;
      runtime.rendererReady();
      runtime.view.webContents.send(IPC.PROJECT_WINDOW_VISIBILITY, runtime.visible);
    }
  });
  ipcMain.handle(IPC.PROJECT_WINDOW_LIST, event => {
    requireShell(event);
    return [...runtimes.values()].map(runtime => projectWindowState(runtime.projectId, runtime));
  });
  ipcMain.handle(IPC.PROJECT_WINDOW_CONNECT, async (event, projectId: string, webOnly?: boolean) => {
    requireShell(event);
    const contents = await openProjectContents(projectId);
    if (!contents) throw new Error('Project runtime is unavailable');
    if (config.exitPending()) throw new Error('Shelf is preparing to exit');
    const command: ProjectWindowCommand = { kind: PROJECT_WINDOW_COMMAND.connect, webOnly };
    contents.send(IPC.PROJECT_WINDOW_COMMAND, command);
  });
  ipcMain.handle(IPC.PROJECT_WINDOW_DISCONNECT, (event, projectId: string) => {
    requireShell(event);
    if (config.exitPending()) throw new Error('Shelf is preparing to exit');
    const command: ProjectWindowCommand = { kind: PROJECT_WINDOW_COMMAND.disconnect };
    contentsForProject(projectId)?.send(IPC.PROJECT_WINDOW_COMMAND, command);
  });
  ipcMain.handle(IPC.PROJECT_WINDOW_DETACH, (event, projectId: string) => {
    requireShell(event);
    if (config.exitPending()) throw new Error('Shelf is preparing to exit');
    const runtime = runtimes.get(projectId);
    if (!runtime) throw new Error('Project runtime is unavailable');
    detach(runtime);
  });
  ipcMain.handle(IPC.PROJECT_WINDOW_FOCUS, (event, projectId: string) => {
    requireShell(event);
    const runtime = runtimes.get(projectId);
    if (!runtime?.detached) return;
    focusProjectWindow(runtime, runtime.detached);
  });
  ipcMain.on(IPC.PROJECT_WINDOW_LAYOUT, (event, projectId: string | null, bounds: ProjectWindowBounds | null) => {
    const shell = getMainWindow();
    if (!shell || !isMainFrame(event, shell.webContents)) return;
    if (bounds && (!Object.values(bounds).every(Number.isSafeInteger) || bounds.width < 0 || bounds.height < 0)) return;
    const focus = reactivationFocus.get(shell);
    if (focus?.project && (focus.project.projectId !== projectId || !bounds)) focus.project = null;
    selectedProjectId = projectId;
    inlineBounds = bounds;
    for (const runtime of runtimes.values()) placeInline(runtime);
  });
  ipcMain.on(IPC.PROJECT_WINDOW_STATE, (event, state: ProjectWindowRuntime) => {
    const projectId = projectRuntimeSender(event);
    const runtime = projectId ? runtimes.get(projectId) : undefined;
    if (!runtime || !Array.isArray(state?.tabs)
      || !state.tabs.every(tab => typeof tab.id === 'string' && typeof tab.label === 'string')) return;
    runtime.state = state;
    publish(runtime.projectId, runtime);
  });
  ipcMain.on(IPC.PROJECT_WINDOW_RELEASE, event => {
    const projectId = projectRuntimeSender(event);
    if (!projectId || config.exitPending()) return;
    const runtime = runtimes.get(projectId);
    if (runtime && !runtime.state?.tabs.length) runtime.view.webContents.close();
  });
}

export function closeRemovedProjectWindows() {
  const repository = getProjectsRepository();
  for (const runtime of runtimes.values()) {
    if (repository.get(runtime.projectId)) continue;
    if (!runtime.view.webContents.isDestroyed()) runtime.view.webContents.close();
    disposeRuntime(runtime);
  }
}

export function closeProjectWindows() {
  for (const runtime of [...runtimes.values()]) {
    if (!runtime.view.webContents.isDestroyed()) runtime.view.webContents.close();
    disposeRuntime(runtime);
  }
}
