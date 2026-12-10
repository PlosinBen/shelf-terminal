import type { WebContents, WebFrameMain } from 'electron';
import { getMainWindow } from '../app-state';

type FrameSender = { sender: WebContents; senderFrame: WebFrameMain | null };

export function isMainWindowFrame(event: FrameSender): boolean {
  const contents = getMainWindow()?.webContents;
  return !!contents && !contents.isDestroyed() && event.sender === contents && event.senderFrame === contents.mainFrame;
}

export function requireMainWindowFrame(event: FrameSender): void {
  if (!isMainWindowFrame(event)) throw new Error('IPC requires the Shelf main frame');
}

const tabProjects = new WeakMap<WebContents, Map<string, string>>();

export function registerTab(event: FrameSender, projectId: string, tabId: string): boolean {
  if (!isMainWindowFrame(event) || typeof projectId !== 'string' || typeof tabId !== 'string' || !tabId) return false;
  let tabs = tabProjects.get(event.sender);
  if (!tabs) {
    tabs = new Map();
    tabProjects.set(event.sender, tabs);
  }
  const previous = tabs.get(tabId);
  if (previous !== undefined) return previous === projectId;
  tabs.set(tabId, projectId);
  return true;
}

export function hasRegisteredTab(event: FrameSender, tabId: string): boolean {
  return isMainWindowFrame(event) && (tabProjects.get(event.sender)?.has(tabId) ?? false);
}

export function unregisterTab(event: FrameSender, tabId: string): void {
  tabProjects.get(event.sender)?.delete(tabId);
}
