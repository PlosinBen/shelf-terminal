import { ipcMain, WebContentsView, type WebContents } from 'electron';
import { IPC } from '@shared/ipc-channels';
import { log } from '@shared/logger';
import { STOP_DELEGATION_DIALOG_PARAM, STOP_DELEGATION_INTERFACE_FONT_PARAM, STOP_DELEGATION_THEME_PARAM } from '@shared/stop-delegation-dialog';
import { getMainWindow, getSettings } from './app-state';
import { isShelfSender } from './project-windows';

export function registerStopDelegationDialog(preload: string, rendererUrl: () => string) {
  let pending: { contents: WebContents; finish: (confirmed: boolean) => void } | undefined;
  ipcMain.on(IPC.DIALOG_STOP_DELEGATION_RESULT, (event, confirmed: unknown) => {
    const request = pending;
    if (request && event.sender === request.contents && event.senderFrame === request.contents.mainFrame) {
      request.finish(confirmed === true);
    }
  });

  ipcMain.handle(IPC.DIALOG_STOP_DELEGATION, (event, worker: unknown) => {
    const owner = getMainWindow();
    if (!owner || owner.isDestroyed() || !isShelfSender(event) || pending || typeof worker !== 'string' || !worker) return false;

    const view = new WebContentsView({
      webPreferences: { preload, contextIsolation: true, sandbox: true },
    });
    const contents = view.webContents;
    const sender = event.sender;
    const url = new URL(rendererUrl());
    const { themeName, interfaceFontFamily } = getSettings();
    url.searchParams.set(STOP_DELEGATION_DIALOG_PARAM, worker);
    url.searchParams.set(STOP_DELEGATION_THEME_PARAM, themeName);
    url.searchParams.set(STOP_DELEGATION_INTERFACE_FONT_PARAM, interfaceFontFamily);
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', navigation => navigation.preventDefault());

    return new Promise<boolean>((resolve, reject) => {
      const resize = () => {
        const [width, height] = owner.getContentSize();
        view.setBounds({ x: 0, y: 0, width, height });
      };
      const focusPopup = () => {
        if (view.getVisible() && owner.isFocused() && !contents.isDestroyed()) contents.focus();
      };
      const cancel = () => finish(false);
      const finish = (confirmed: boolean, error?: Error) => {
        if (pending?.contents !== contents) return;
        pending = undefined;
        owner.off('resize', resize);
        owner.off('focus', focusPopup);
        owner.off('closed', cancel);
        sender.off('did-start-loading', cancel);
        sender.off('render-process-gone', cancel);
        if (!owner.isDestroyed()) {
          owner.contentView.removeChildView(view);
          if (owner.isFocused() && !sender.isDestroyed()) sender.focus();
        }
        if (!contents.isDestroyed()) contents.close();
        if (error) reject(error);
        else resolve(confirmed);
      };
      pending = { contents, finish };
      owner.on('resize', resize);
      owner.on('focus', focusPopup);
      owner.once('closed', cancel);
      sender.once('did-start-loading', cancel);
      sender.once('render-process-gone', cancel);
      contents.once('destroyed', cancel);
      contents.once('render-process-gone', cancel);
      owner.contentView.addChildView(view);
      resize();
      void contents.loadURL(url.href).then(() => {
        if (pending?.contents !== contents) return;
        view.setVisible(true);
        focusPopup();
      }).catch(error => {
        if (pending?.contents !== contents) return;
        log.warn('agent', 'Could not open Stop delegation confirmation: ' + String(error));
        finish(false, new Error('Could not open Stop delegation confirmation'));
      });
    });
  });
}
