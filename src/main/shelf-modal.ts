import { app, ipcMain, WebContentsView, webContents, type BaseWindow, type WebContents } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { SHELF_MODAL, SHELF_MODAL_PARAM, type FolderSelection, type ShelfModalContent, type ShelfModalRequest, type ShelfModalAction, type ShelfModalActionRequest, type ShelfModalActionResult } from '@shared/shelf-modal';
import { getMainWindow } from './app-state';
import { getProjectsRepository } from './projects/repository-provider';
import { hasSelectedInlineProject, isShelfSender, ownerWindowForContents, projectRuntimeSender, usesBackgroundWindows } from './project-windows';

interface Modal {
  owner: BaseWindow;
  view: WebContentsView;
  content: ShelfModalContent;
  opener: WebContents;
  action?: { id: number; settle: (result: ShelfModalActionResult) => void };
  ready: () => void;
  finish: (error?: Error) => void;
}

const modals = new Map<number, Modal>();
const localModals = new Map<BaseWindow, { opener: WebContents; close: () => void }>();
let nextActionId = 0;

function nativeModalFor(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  return [...modals.values()].find(({ view }) => event.sender === view.webContents && event.senderFrame === event.sender.mainFrame);
}

export function isSettingsModalSender(event: Electron.IpcMainInvokeEvent): boolean {
  return nativeModalFor(event)?.content.kind === SHELF_MODAL.settings;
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
    if (!modal) throw new Error('Shelf modal is unavailable');
    if (modal.content.editProject) {
      const project = getProjectsRepository().get(modal.content.editProject.id);
      if (!project) throw new Error('Project is unavailable');
      return { ...modal.content, editProject: project };
    }
    return modal.content;
  });
  ipcMain.handle(IPC.SHELF_MODAL_ACTION, (event, action: ShelfModalAction) => {
    const modal = nativeModalFor(event);
    if (!modal || modal.action || modal.content.kind !== action?.kind || modal.opener.isDestroyed()) throw new Error('Unavailable Shelf modal action');
    const id = ++nextActionId;
    let request: ShelfModalActionRequest;
    if (action.kind === SHELF_MODAL.editProject && modal.content.editProject && Array.isArray(action.edits)) {
      request = { id, kind: action.kind, projectId: modal.content.editProject.id, edits: action.edits };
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
    if (selection && typeof selection === 'object' && modal.content.kind === SHELF_MODAL.newProject && shell && !shell.isDestroyed()) {
      const target: FolderSelection = 'projectId' in selection ? { projectId: selection.projectId }
        : { name: selection.name, cwd: selection.cwd, connection: selection.connection, maxTabs: selection.maxTabs };
      shell.send(IPC.SHELF_MODAL_FOLDER_SELECTED, target);
    }
  });

  ipcMain.handle(IPC.SHELF_MODAL_OPEN, async (event, request: ShelfModalRequest): Promise<boolean> => {
    const projectId = projectRuntimeSender(event);
    if (!projectId && !isShelfSender(event)) throw new Error('Untrusted Shelf modal opener');
    if (exitPending()) return true;
    const kind = request?.kind;
    if (!Object.values(SHELF_MODAL).includes(kind)) throw new Error('Unknown Shelf modal');
    const owner = ownerWindowForContents(event.sender);
    if (!owner || owner.isDestroyed()) return true;
    if (modals.has(owner.id) || localModals.has(owner)) return true;
    if (kind === SHELF_MODAL.commandPicker || kind === SHELF_MODAL.clearHistory
      || (kind === SHELF_MODAL.linkPreview && projectId)) return false;
    if (!projectId && !hasSelectedInlineProject()) return false;

    const projects = getProjectsRepository();
    const targetId = 'projectId' in request ? request.projectId : undefined;
    if (kind === SHELF_MODAL.editProject && projectId && projectId !== targetId) throw new Error('Cannot edit another Project');
    const project = kind === SHELF_MODAL.quickNote ? projects.get(projectId ?? targetId ?? '') : undefined;
    const editProject = kind === SHELF_MODAL.editProject ? projects.get(targetId ?? '') : undefined;
    if (kind === SHELF_MODAL.quickNote && !project) return true;
    if (kind === SHELF_MODAL.editProject && !editProject) throw new Error('Project is unavailable');
    const content: ShelfModalContent = {
      kind,
      projects: kind === SHELF_MODAL.newProject
        ? projects.getAll().map(({ id, cwd, connection }) => ({ id, cwd, connection })) : [],
      noteProject: project ? { id: project.id, name: project.name } : undefined,
      editProject: editProject ?? undefined,
      preview: 'preview' in request ? request.preview : undefined,
    };
    const view = new WebContentsView({ webPreferences: { preload, contextIsolation: true, sandbox: true } });
    const contents = view.webContents;
    const sender = event.sender;
    const focused = webContents.getFocusedWebContents();
    const restore = focused && contains(owner, focused) ? focused : sender;
    const ownerId = owner.id;
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', navigation => navigation.preventDefault());
    const url = new URL(rendererUrl());
    url.searchParams.set(SHELF_MODAL_PARAM, kind);

    await new Promise<void>((resolve, reject) => {
      const resize = () => {
        const [width, height] = owner.getContentSize();
        view.setBounds({ x: 0, y: 0, width, height });
      };
      const focusModal = () => {
        if (view.getVisible() && owner.isFocused() && !usesBackgroundWindows()) contents.focus();
      };
      const cancel = () => finish();
      const finish = (error?: Error) => {
        const modal = modals.get(ownerId);
        if (modal?.view !== view) return;
        modals.delete(ownerId);
        modal.action?.settle({ ok: false, error: 'Shelf modal closed' });
        clearTimeout(timer);
        owner.off('resize', resize);
        owner.off('focus', focusModal);
        owner.off('closed', cancel);
        sender.off('did-start-loading', cancel);
        sender.off('destroyed', cancel);
        sender.off('render-process-gone', cancel);
        if (!owner.isDestroyed()) {
          owner.contentView.removeChildView(view);
          if (owner.isFocused() && !usesBackgroundWindows()) {
            if (contains(owner, restore)) restore.focus();
            else if (contains(owner, sender)) sender.focus();
          }
        }
        if (!contents.isDestroyed()) contents.close();
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => finish(new Error('Shelf modal did not become ready')), 10_000);
      modals.set(ownerId, { owner, view, content, opener: sender, finish, ready: () => {
        if (!contains(owner, sender)) { finish(); return; }
        clearTimeout(timer);
        view.setVisible(true);
        focusModal();
      } });
      owner.on('resize', resize);
      owner.on('focus', focusModal);
      owner.once('closed', cancel);
      sender.once('did-start-loading', cancel);
      sender.once('destroyed', cancel);
      sender.once('render-process-gone', cancel);
      contents.once('destroyed', cancel);
      contents.once('render-process-gone', cancel);
      try {
        owner.contentView.addChildView(view);
        resize();
        void contents.loadURL(url.href).catch(error => finish(new Error('Could not load Shelf modal', { cause: error })));
      } catch (error) {
        finish(new Error('Could not present Shelf modal', { cause: error }));
      }
    });
    return true;
  });
}
