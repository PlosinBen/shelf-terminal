import { randomUUID } from 'node:crypto';
import { loadavg } from 'node:os';
import type { AgentViewRef, DelegationPicker } from '@shared/agent-delegation';
import { log } from '@shared/logger';
import { app, ipcMain, WebContentsView, webContents, type BaseWindow, type WebContents } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { E2E_SHELF_MODAL_STARTUP_TIMEOUT_VAR, SHELF_MODAL, SHELF_MODAL_PARAM, SHELL_MODAL_FRAME_PREFIX, SHELL_PORTAL, type ShellPortalKind, type ShellModalReservation, type FolderSelection, type ShelfModalContent, type ShelfModalRequest, type ShelfModalAction, type ShelfModalActionRequest, type ShelfModalActionResult } from '@shared/shelf-modal';
import { projectRemovalConfirmation } from '@shared/project-removal-confirmation';
import { getMainWindow } from './app-state';
import { getProjectsRepository } from './projects/repository-provider';
import { contentsForProject, hasSelectedInlineProject, isShelfSender, ownerWindowForContents, projectRuntimeSender, usesBackgroundWindows } from './project-windows';
import { STARTUP_CONSOLE_SIGNAL_LIMIT, summarizeStartupConsoleMessage, summarizeStartupPreloadError } from './startup-diagnostics';

const STARTUP_TIMEOUT_MS = 30_000;
const STARTUP_SLOW_MS = 5_000;

function startupTimeoutMs(): number {
  if (process.env.NODE_ENV === 'test') {
    const override = Number(process.env[E2E_SHELF_MODAL_STARTUP_TIMEOUT_VAR]);
    if (Number.isInteger(override) && override > 0 && override <= STARTUP_TIMEOUT_MS) return override;
  }
  return STARTUP_TIMEOUT_MS;
}

type StartupFailure = 'timeout' | 'load-rejected' | 'render-process-gone' | 'presentation-failed';

function observeStartup(contents: WebContents, kind: ShelfModalContent['kind'] | ShellPortalKind, fail: (failure: StartupFailure, error: Error) => void) {
  const webContentsId = contents.id;
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  const milestones: Partial<Record<'didStartLoadingMs' | 'domReadyMs' | 'didFinishLoadMs' | 'contentLoadedMs' | 'readyMs', number>> = {};
  const mark = (milestone: keyof typeof milestones) => { milestones[milestone] ??= elapsed(); };
  const consoleSignals: { level: 'warning' | 'error'; line: number; message: string }[] = [];
  let didFailLoad: { errorCode: number } | undefined;
  let preloadError: { name: string } | undefined;
  let renderProcessGone: Electron.RenderProcessGoneDetails | undefined;

  const onStart = () => mark('didStartLoadingMs');
  const onDomReady = () => mark('domReadyMs');
  const onFinish = () => mark('didFinishLoadMs');
  const onFail = (_event: Electron.Event, errorCode: number, _description: string, _url: string, isMainFrame: boolean) => {
    if (!isMainFrame) return;
    didFailLoad = { errorCode };
    fail('load-rejected', new Error('Could not load Shelf modal'));
  };
  const onPreloadError = (_event: Electron.Event, _path: string, error: Error) => {
    preloadError = summarizeStartupPreloadError(error);
  };
  const onGone = (_event: Electron.Event, { reason, exitCode }: Electron.RenderProcessGoneDetails) => {
    renderProcessGone = { reason, exitCode };
    fail('render-process-gone', new Error('Shelf modal renderer exited during startup'));
  };
  const onConsole = ({ level, lineNumber, message }: Electron.Event<Electron.WebContentsConsoleMessageEventParams>) => {
    if (consoleSignals.length >= STARTUP_CONSOLE_SIGNAL_LIMIT || (level !== 'warning' && level !== 'error')) return;
    consoleSignals.push({ level, line: lineNumber, message: summarizeStartupConsoleMessage(message) });
  };

  contents.on('did-start-loading', onStart);
  contents.on('dom-ready', onDomReady);
  contents.on('did-finish-load', onFinish);
  contents.on('did-fail-load', onFail);
  contents.on('preload-error', onPreloadError);
  contents.on('render-process-gone', onGone);
  contents.on('console-message', onConsole);

  return {
    contentLoaded: () => mark('contentLoadedMs'),
    stop(outcome: 'ready' | StartupFailure | undefined) {
      contents.off('did-start-loading', onStart);
      contents.off('dom-ready', onDomReady);
      contents.off('did-finish-load', onFinish);
      contents.off('did-fail-load', onFail);
      contents.off('preload-error', onPreloadError);
      contents.off('render-process-gone', onGone);
      contents.off('console-message', onConsole);
      if (!contents.isDestroyed()) contents.setBackgroundThrottling(true);
      if (!outcome) return;
      const elapsedMs = elapsed();
      if (outcome === 'ready') milestones.readyMs = elapsedMs;
      const summary = {
        kind, webContentsId, elapsedMs, ...milestones,
        loadAvg1m: Math.round(loadavg()[0] * 100) / 100, consoleSignals,
      };
      if (outcome !== 'ready') {
        log.error('shelf-modal', 'Shelf modal startup failed', {
          ...summary, failure: outcome, didFailLoad, preloadError, renderProcessGone,
        });
      } else if (elapsedMs >= STARTUP_SLOW_MS) {
        log.warn('shelf-modal', 'Shelf modal startup slow', summary);
      }
    },
  };
}

interface Modal {
  owner: BaseWindow;
  view: WebContentsView;
  content?: ShelfModalContent;
  shellModalToken?: string;
  opener: WebContents;
  action?: { id: number; settle: (result: ShelfModalActionResult) => void };
  contentLoaded: () => void;
  ready: () => void;
  finish: (error?: Error, confirmed?: boolean) => void;
}

const modals = new Map<number, Modal>();
const localModals = new Map<BaseWindow, { opener: WebContents; close: () => void }>();
let nextActionId = 0;

const reservedShellWindows = new WeakMap<WebContents, {
  token: string;
  expires: number;
  open: (options: Electron.BrowserWindowConstructorOptions) => WebContents;
}>();

export function openReservedShellWindow(sender: WebContents, details: Electron.HandlerDetails): Electron.WindowOpenHandlerResponse | undefined {
  if (!details.frameName.startsWith(SHELL_MODAL_FRAME_PREFIX)) return undefined;
  const reservation = reservedShellWindows.get(sender);
  if (!reservation || details.url !== 'about:blank' || reservation.expires < Date.now()
    || details.frameName !== SHELL_MODAL_FRAME_PREFIX + reservation.token) return { action: 'deny' };
  reservedShellWindows.delete(sender);
  return {
    action: 'allow',
    overrideBrowserWindowOptions: { webPreferences: { contextIsolation: true, sandbox: true, webviewTag: false } },
    createWindow: reservation.open,
  };
}

function nativeModalFor(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  return [...modals.values()].find(({ view }) => event.sender === view.webContents && event.senderFrame === event.sender.mainFrame);
}

export function isSettingsModalSender(event: Electron.IpcMainInvokeEvent): boolean {
  return nativeModalFor(event)?.content?.kind === SHELF_MODAL.settings;
}

export function shelfModalOwner(contents: WebContents): BaseWindow | undefined {
  return [...modals.values()].find(({ view }) => view.webContents === contents)?.owner;
}

function contains(owner: BaseWindow, contents: WebContents): boolean {
  if (owner.isDestroyed() || contents.isDestroyed()) return false;
  const host = contents.hostWebContents ?? contents;
  const shell = getMainWindow();
  if (owner === shell && host === shell.webContents) return true;
  return owner.contentView.children.some(view => (view as WebContentsView).webContents === host);
}

export function isShelfModalBlocking(contents: WebContents): boolean {
  for (const { owner, view } of modals.values()) {
    if (contents !== view.webContents && contains(owner, contents)) return true;
  }
  for (const [owner, { opener }] of localModals) {
    if (contents !== opener && contains(owner, contents)) return true;
  }
  return false;
}

export function shelfModalContents(): WebContents[] {
  return [...modals.values()].map(({ view }) => view.webContents).filter(contents => !contents.isDestroyed());
}

export function registerShelfModals(preload: string, rendererUrl: () => string, exitPending: () => boolean) {
  const authorizationQueue = new Map<string, {
    request: DelegationPicker;
    resolve: (target: AgentViewRef | null) => void;
  }>();

  function openNextAuthorization() {
    const owner = getMainWindow();
    const next = authorizationQueue.values().next().value;
    if (!next || !owner || owner.isDestroyed() || exitPending() || modals.has(owner.id) || localModals.has(owner)) return;
    const { request, resolve } = next;
    const cancel = () => {
      if (authorizationQueue.has(request.requestId)) resolve(null);
    };
    void present(owner, owner.webContents, { kind: SHELF_MODAL.authorizeWorker, projects: [], authorization: request })
      .then(cancel, error => {
        log.warn('agent', 'Could not present worker authorization: ' + String(error));
        cancel();
      });
  }

  ipcMain.on(IPC.SHELF_MODAL_WORKER_SELECTED, (event, index: unknown) => {
    const picker = nativeModalFor(event)?.content?.authorization;
    if (!picker) return;
    const pending = authorizationQueue.get(picker.requestId);
    if (!pending) return;
    if (index === null) {
      pending.resolve(null);
      return;
    }
    const candidate = typeof index === 'number' && Number.isSafeInteger(index) ? picker.candidates[index] : undefined;
    if (candidate && !candidate.unavailableReason) pending.resolve(candidate.view);
  });

  app.on('web-contents-created', (_event, contents) => {
    const blockBackground = (event: Electron.Event) => {
      if (isShelfModalBlocking(contents)) event.preventDefault();
    };
    contents.on('before-input-event', blockBackground);
    contents.on('before-mouse-event', blockBackground);
  });

  ipcMain.on(IPC.SHELF_MODAL_LOCAL, (event, open: boolean) => {
    if (!projectRuntimeSender(event)) return;
    const opener = event.sender;
    const owner = ownerWindowForContents(opener);
    if (!owner || owner.isDestroyed()) return;
    if (!open) {
      const local = localModals.get(owner);
      if (local?.opener === opener) local.close();
      return;
    }
    if (localModals.has(owner)) return;
    const shell = getMainWindow();
    if (owner === shell) shell.webContents.send(IPC.SHELF_MODAL_SCRIM, true);
    const focus = () => { if (!usesBackgroundWindows() && owner.isFocused() && !opener.isDestroyed()) opener.focus(); };
    const close = () => {
      if (localModals.get(owner)?.opener !== opener) return;
      localModals.delete(owner);
      opener.off('did-start-loading', close);
      opener.off('destroyed', close);
      opener.off('render-process-gone', close);
      owner.off('closed', close);
      owner.off('focus', focus);
      if (owner === shell && !shell.isDestroyed()) shell.webContents.send(IPC.SHELF_MODAL_SCRIM, false);
      queueMicrotask(openNextAuthorization);
    };
    localModals.set(owner, { opener, close });
    opener.once('did-start-loading', close);
    opener.once('destroyed', close);
    opener.once('render-process-gone', close);
    owner.once('closed', close);
    owner.on('focus', focus);
  });

  ipcMain.handle(IPC.SHELF_MODAL_CONTENT, event => {
    const modal = nativeModalFor(event);
    if (!modal?.content) throw new Error('Shelf modal is unavailable');
    modal.contentLoaded();
    if (modal.content.editProject) {
      const project = getProjectsRepository().get(modal.content.editProject.id);
      if (!project) throw new Error('Project is unavailable');
      return { ...modal.content, editProject: project };
    }
    return modal.content;
  });
  ipcMain.handle(IPC.SHELF_MODAL_ACTION, (event, action: ShelfModalAction) => {
    const modal = nativeModalFor(event);
    if (!modal?.content || modal.action || modal.content.kind !== action?.kind || modal.opener.isDestroyed()) throw new Error('Unavailable Shelf modal action');
    const id = ++nextActionId;
    let request: ShelfModalActionRequest;
    if (action.kind === SHELF_MODAL.editProject && modal.content.editProject && Array.isArray(action.edits)) {
      request = { id, kind: action.kind, projectId: modal.content.editProject.id, edits: action.edits };
    } else if (action.kind === SHELF_MODAL.removeProject && modal.content.removal && typeof action.cleanWorktree === 'boolean') {
      const confirmation = modal.content.removal;
      const current = projectRemovalConfirmation(getProjectsRepository().getAll(), confirmation.projectId);
      if (JSON.stringify(current) !== JSON.stringify(confirmation)) {
        return { ok: false, error: 'Project changed. Close this dialog and review the current removal targets.' };
      }
      request = { id, kind: action.kind, confirmation, cleanWorktree: action.cleanWorktree };
    } else if (action.kind === SHELF_MODAL.linkPreview && modal.content.preview?.documentInput) {
      request = { id, kind: action.kind, input: modal.content.preview.documentInput };
    } else throw new Error('Invalid Shelf modal action');
    return new Promise<ShelfModalActionResult>(resolve => {
      modal.action = { id, settle: resolve };
      modal.opener.send(IPC.SHELF_MODAL_ACTION, request);
    });
  });
  ipcMain.on(IPC.SHELF_MODAL_ACTION_RESULT, (event, id: number, result: ShelfModalActionResult) => {
    if (event.senderFrame !== event.sender.mainFrame) return;
    const modal = [...modals.values()].find(candidate => candidate.opener === event.sender && candidate.action?.id === id);
    if (!modal?.action) return;
    const { settle } = modal.action;
    modal.action = undefined;
    settle(result);
  });
  ipcMain.on(IPC.SHELF_MODAL_READY, event => nativeModalFor(event)?.ready());
  ipcMain.on(IPC.SHELF_MODAL_CLOSE, (event, selection?: FolderSelection) => {
    const modal = nativeModalFor(event);
    if (!modal) return;
    const shell = getMainWindow()?.webContents;
    modal.finish();
    if (selection && typeof selection === 'object' && modal.content?.kind === SHELF_MODAL.newProject && shell && !shell.isDestroyed()) {
      const target: FolderSelection = 'projectId' in selection ? { projectId: selection.projectId }
        : { name: selection.name, cwd: selection.cwd, connection: selection.connection, maxTabs: selection.maxTabs };
      shell.send(IPC.SHELF_MODAL_FOLDER_SELECTED, target);
    }
  });

  ipcMain.handle(IPC.SHELL_MODAL_RESERVE, (event, kind: unknown, projectId: unknown): ShellModalReservation => {
    if (!isShelfSender(event) || exitPending() || (kind !== SHELL_PORTAL.worktree && kind !== SHELL_PORTAL.globalRequest)) return 'unavailable';
    const opener = event.sender;
    const origin = typeof projectId === 'string' ? contentsForProject(projectId) : undefined;
    if (kind === SHELL_PORTAL.worktree && typeof projectId === 'string' && !origin
      && !getProjectsRepository().get(projectId)) return 'unavailable';
    const owner = ownerWindowForContents(origin ?? opener);
    if (!owner || owner.isDestroyed() || modals.has(owner.id) || localModals.has(owner)) return 'busy';
    if (!origin && !hasSelectedInlineProject()) return 'local';
    const token = randomUUID();
    reservedShellWindows.set(opener, {
      token, expires: Date.now() + 5_000,
      open: options => {
        const pending = (options as Electron.BrowserWindowConstructorOptions & { webContents?: WebContents }).webContents;
        const view = new WebContentsView({ webContents: pending, webPreferences: options.webPreferences });
        if (owner.isDestroyed() || modals.has(owner.id) || localModals.has(owner) || exitPending()
          || (origin && !contains(owner, origin))) {
          queueMicrotask(() => { if (!view.webContents.isDestroyed()) view.webContents.close(); });
          return view.webContents;
        }
        void mount(owner, opener, view, { kind, shellModalToken: token, origin }).catch(error => {
          log.warn('app', 'Could not present reserved Shelf modal: ' + String(error));
        });
        return view.webContents;
      },
    });
    return { token };
  });
  ipcMain.on(IPC.SHELL_MODAL_READY, (event, token: unknown) => {
    if (!isShelfSender(event) || typeof token !== 'string') return;
    const modal = [...modals.values()].find(candidate => candidate.opener === event.sender && candidate.shellModalToken === token);
    modal?.ready();
  });

  ipcMain.on(IPC.DIALOG_STOP_DELEGATION_RESULT, (event, confirmed: unknown) => {
    const modal = nativeModalFor(event);
    if (modal?.content?.kind === SHELF_MODAL.stopDelegation) modal.finish(undefined, confirmed === true);
  });
  ipcMain.handle(IPC.DIALOG_STOP_DELEGATION, (event, worker: unknown) => {
    if (!isShelfSender(event) || exitPending() || typeof worker !== 'string' || !worker) return false;
    const owner = ownerWindowForContents(event.sender);
    if (!owner || owner.isDestroyed() || modals.has(owner.id) || localModals.has(owner)) return false;
    return present(owner, event.sender, { kind: SHELF_MODAL.stopDelegation, projects: [], worker });
  });

  ipcMain.handle(IPC.SHELF_MODAL_OPEN, async (event, request: ShelfModalRequest): Promise<boolean> => {
    const projectId = projectRuntimeSender(event);
    if (!projectId && !isShelfSender(event)) throw new Error('Untrusted Shelf modal opener');
    if (exitPending()) return true;
    const kind = request?.kind;
    if (!Object.values(SHELF_MODAL).some(value => value !== SHELF_MODAL.stopDelegation && value !== SHELF_MODAL.authorizeWorker && value === kind)) throw new Error('Unknown Shelf modal');
    const owner = ownerWindowForContents(event.sender);
    if (!owner || owner.isDestroyed()) return true;
    if (modals.has(owner.id) || localModals.has(owner)) return true;
    if (kind === SHELF_MODAL.commandPicker || kind === SHELF_MODAL.clearHistory
      || (kind === SHELF_MODAL.linkPreview && projectId)) return false;
    if (kind === SHELF_MODAL.removeProject && !isShelfSender(event)) throw new Error('Untrusted Project removal opener');
    if (kind !== SHELF_MODAL.removeProject && !projectId && !hasSelectedInlineProject()) return false;

    const projects = getProjectsRepository();
    const targetId = 'projectId' in request ? request.projectId : undefined;
    if (kind === SHELF_MODAL.editProject && projectId && projectId !== targetId) throw new Error('Cannot edit another Project');
    const project = kind === SHELF_MODAL.quickNote ? projects.get(projectId ?? targetId ?? '') : undefined;
    const editProject = kind === SHELF_MODAL.editProject ? projects.get(targetId ?? '') : undefined;
    if (kind === SHELF_MODAL.quickNote && !project) return true;
    if (kind === SHELF_MODAL.editProject && !editProject) throw new Error('Project is unavailable');
    const removal = kind === SHELF_MODAL.removeProject && targetId
      ? projectRemovalConfirmation(projects.getAll(), targetId) : undefined;
    if (kind === SHELF_MODAL.removeProject && !removal) return true;
    const content: ShelfModalContent = {
      removal,
      kind,
      projects: kind === SHELF_MODAL.newProject
        ? projects.getAll().map(({ id, cwd, connection }) => ({ id, cwd, connection })) : [],
      noteProject: project ? { id: project.id, name: project.name } : undefined,
      editProject: editProject ?? undefined,
      preview: 'preview' in request ? request.preview : undefined,
    };
    await present(owner, event.sender, content);
    return true;
  });

  function present(owner: BaseWindow, sender: WebContents, content: ShelfModalContent): Promise<boolean> {
    const view = new WebContentsView({ webPreferences: { preload, contextIsolation: true, sandbox: true } });
    const url = new URL(rendererUrl());
    url.searchParams.set(SHELF_MODAL_PARAM, content.kind);
    return mount(owner, sender, view, { kind: content.kind, content, url: url.href });
  }

  function mount(owner: BaseWindow, sender: WebContents, view: WebContentsView, options: {
    kind: ShelfModalContent['kind'] | ShellPortalKind;
    content?: ShelfModalContent;
    shellModalToken?: string;
    url?: string;
    origin?: WebContents;
  }): Promise<boolean> {
    const { content, shellModalToken, url, origin } = options;
    const contents = view.webContents;
    const focused = webContents.getFocusedWebContents();
    const restore = origin ?? (focused && contains(owner, focused) ? focused : sender);
    const ownerId = owner.id;
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const preventNavigation = (navigation: Electron.Event) => navigation.preventDefault();
    contents.on('will-navigate', preventNavigation);

    return new Promise<boolean>((resolve, reject) => {
      const resize = () => {
        const [width, height] = owner.getContentSize();
        view.setBounds({ x: 0, y: 0, width, height });
      };
      const focusModal = () => {
        if (view.getVisible() && owner.isFocused() && !usesBackgroundWindows()) contents.focus();
      };
      const cancel = () => finish();
      const finish = (error?: Error, confirmed = false, failure?: StartupFailure) => {
        const modal = modals.get(ownerId);
        if (modal?.view !== view) return;
        modals.delete(ownerId);
        modal.action?.settle({ ok: false, error: 'Shelf modal closed' });
        stopStartup(failure);
        owner.off('resize', resize);
        owner.off('focus', focusModal);
        owner.off('closed', cancel);
        sender.off('did-start-loading', cancel);
        sender.off('destroyed', cancel);
        sender.off('render-process-gone', cancel);
        origin?.off('did-start-loading', cancel);
        origin?.off('destroyed', cancel);
        origin?.off('render-process-gone', cancel);
        contents.off('destroyed', cancel);
        contents.off('render-process-gone', cancel);
        contents.off('will-navigate', preventNavigation);
        if (!owner.isDestroyed()) {
          owner.contentView.removeChildView(view);
          if (owner.isFocused() && !usesBackgroundWindows()) {
            const restoreVisible = !shellModalToken || restore === sender
              || owner.contentView.children.some(child => (child as WebContentsView).webContents === restore && child.getVisible());
            if (restoreVisible && contains(owner, restore)) restore.focus();
            else if (contains(owner, sender)) sender.focus();
          }
        }
        if (!contents.isDestroyed()) contents.close();
        if (error) reject(error);
        else resolve(confirmed);
        queueMicrotask(openNextAuthorization);
      };
      const fail = (failure: StartupFailure, error: Error) => {
        if (startup) finish(error, false, failure);
      };
      let startup: ReturnType<typeof observeStartup> | undefined = observeStartup(contents, options.kind, fail);
      const timer = setTimeout(() => fail('timeout', new Error('Shelf modal did not become ready')), startupTimeoutMs());
      const stopStartup = (outcome: 'ready' | StartupFailure | undefined) => {
        clearTimeout(timer);
        const active = startup;
        startup = undefined;
        active?.stop(outcome);
      };
      modals.set(ownerId, { owner, view, content, shellModalToken, opener: sender, finish, contentLoaded: () => startup?.contentLoaded(), ready: () => {
        if (!startup) return;
        if (!contains(owner, origin ?? sender)) { finish(); return; }
        stopStartup('ready');
        view.setVisible(true);
        focusModal();
      } });
      owner.on('resize', resize);
      owner.on('focus', focusModal);
      owner.once('closed', cancel);
      sender.once('did-start-loading', cancel);
      sender.once('destroyed', cancel);
      sender.once('render-process-gone', cancel);
      origin?.once('did-start-loading', cancel);
      origin?.once('destroyed', cancel);
      origin?.once('render-process-gone', cancel);
      contents.once('destroyed', cancel);
      contents.once('render-process-gone', cancel);
      try {
        if (!contents.isDestroyed()) contents.setBackgroundThrottling(false);
        owner.contentView.addChildView(view);
        resize();
        if (url) void contents.loadURL(url).catch(error => fail('load-rejected', new Error('Could not load Shelf modal', { cause: error })));
      } catch (error) {
        fail('presentation-failed', new Error('Could not present Shelf modal', { cause: error }));
      }
    });
  }

  return (request: DelegationPicker | { requestId: string }, resolve: (target: AgentViewRef | null) => void): boolean => {
    const owner = getMainWindow();
    if (!('candidates' in request)) {
      authorizationQueue.delete(request.requestId);
      const modal = owner && !owner.isDestroyed() ? modals.get(owner.id) : undefined;
      if (modal?.content?.authorization?.requestId === request.requestId) modal.finish();
      return true;
    }
    if (!owner || owner.isDestroyed() || exitPending()) return false;
    authorizationQueue.set(request.requestId, { request, resolve });
    openNextAuthorization();
    return true;
  };
}
