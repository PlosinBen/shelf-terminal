import { app, ipcMain, WebContentsView, webContents, type BaseWindow, type WebContents } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { SHELF_MODAL, SHELF_MODAL_PARAM, type FolderSelection, type ShelfModalContent } from '@shared/shelf-modal';
import { getMainWindow } from './app-state';
import { getProjectsRepository } from './projects/repository-provider';
import { hasSelectedInlineProject, isShelfSender, ownerWindowForContents, projectRuntimeSender, usesBackgroundWindows } from './project-windows';

interface Modal {
  owner: BaseWindow;
  view: WebContentsView;
  content: ShelfModalContent;
  ready: () => void;
  finish: (error?: Error) => void;
}

const modals = new Map<number, Modal>();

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

  const modalFor = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    [...modals.values()].find(({ view }) => event.sender === view.webContents && event.senderFrame === event.sender.mainFrame);

  ipcMain.handle(IPC.SHELF_MODAL_CONTENT, event => {
    const modal = modalFor(event);
    if (!modal) throw new Error('Shelf modal is unavailable');
    return modal.content;
  });
  ipcMain.on(IPC.SHELF_MODAL_READY, event => modalFor(event)?.ready());
  ipcMain.on(IPC.SHELF_MODAL_CLOSE, (event, selection?: FolderSelection) => {
    const modal = modalFor(event);
    if (!modal) return;
    const shell = getMainWindow()?.webContents;
    modal.finish();
    if (selection && typeof selection === 'object' && modal.content.kind === SHELF_MODAL.newProject && shell && !shell.isDestroyed()) {
      const target: FolderSelection = 'projectId' in selection ? { projectId: selection.projectId }
        : { name: selection.name, cwd: selection.cwd, connection: selection.connection, maxTabs: selection.maxTabs };
      shell.send(IPC.SHELF_MODAL_FOLDER_SELECTED, target);
    }
  });

  ipcMain.handle(IPC.SHELF_MODAL_OPEN, async (event, kind: unknown, activeProjectId?: string): Promise<boolean> => {
    const projectId = projectRuntimeSender(event);
    if (!projectId && !isShelfSender(event)) throw new Error('Untrusted Shelf modal opener');
    if (exitPending()) return true;
    if (kind !== SHELF_MODAL.newProject && kind !== SHELF_MODAL.quickNote) throw new Error('Unknown Shelf modal');
    const owner = ownerWindowForContents(event.sender);
    if (!owner || owner.isDestroyed()) return true;
    if (modals.has(owner.id)) return true;
    if (!projectId && !hasSelectedInlineProject()) return false;

    const projects = getProjectsRepository();
    const project = kind === SHELF_MODAL.quickNote ? projects.get(projectId ?? activeProjectId ?? '') : undefined;
    if (kind === SHELF_MODAL.quickNote && !project) return true;
    const content: ShelfModalContent = {
      kind,
      projects: kind === SHELF_MODAL.newProject
        ? projects.getAll().map(({ id, cwd, connection }) => ({ id, cwd, connection })) : [],
      noteProject: project ? { id: project.id, name: project.name } : undefined,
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
        if (modals.get(ownerId)?.view !== view) return;
        modals.delete(ownerId);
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
      modals.set(ownerId, { owner, view, content, finish, ready: () => {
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
