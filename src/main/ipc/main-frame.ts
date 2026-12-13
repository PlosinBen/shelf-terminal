import type { WebContents, WebFrameMain } from 'electron';
import { getMainWindow } from '../app-state';

type FrameSender = { sender: WebContents; senderFrame: WebFrameMain | null };

function isTopFrame(event: FrameSender): boolean {
  return !event.sender.isDestroyed() && event.senderFrame === event.sender.mainFrame;
}

export function isMainWindowFrame(event: FrameSender): boolean {
  return event.sender === getMainWindow()?.webContents && isTopFrame(event);
}

export function requireMainWindowFrame(event: FrameSender): void {
  if (!isMainWindowFrame(event)) throw new Error('IPC requires the Shelf main frame');
}

interface ProjectPresentation {
  detached: WebContents;
  owner: WebContents | null;
}

const detachedProjects = new WeakMap<WebContents, string>();
const presentations = new Map<string, ProjectPresentation>();
const tabOwnersByMain = new WeakMap<WebContents, Map<string, string>>();

function tabOwners(): Map<string, string> | undefined {
  const main = getMainWindow()?.webContents;
  if (!main) return;
  let owners = tabOwnersByMain.get(main);
  if (!owners) {
    owners = new Map();
    tabOwnersByMain.set(main, owners);
  }
  return owners;
}

export function registeredTabProject(tabId: string): string | undefined {
  return tabOwners()?.get(tabId);
}

/** Bind a trusted, main-created BrowserWindow before loading its renderer. */
export function bindDetachedProjectFrame(projectId: string, detached: WebContents): void {
  if (presentations.has(projectId) || detachedProjects.has(detached)) {
    throw new Error('Project window already bound');
  }
  const main = getMainWindow()?.webContents;
  if (!main || main === detached) throw new Error('A separate project window is required');
  presentations.set(projectId, { detached, owner: main });
  detachedProjects.set(detached, projectId);
}

export function setProjectTabOwner(projectId: string, owner: WebContents | null): void {
  const presentation = presentations.get(projectId);
  if (!presentation || (owner && owner !== presentation.detached && owner !== getMainWindow()?.webContents)) {
    throw new Error('Invalid project tab owner');
  }
  presentation.owner = owner;
}

export function releaseDetachedProjectFrame(projectId: string, detached: WebContents): void {
  if (presentations.get(projectId)?.detached !== detached) return;
  presentations.delete(projectId);
  // Keep the frame binding until GC so a late request still has detached scope.
}

export function getProjectTabOwner(projectId: string): WebContents | undefined {
  const presentation = presentations.get(projectId);
  return (presentation ? presentation.owner : getMainWindow()?.webContents) ?? undefined;
}

export function canAccessProjectFrame(event: FrameSender, projectId: string): boolean {
  if (!isTopFrame(event)) return false;
  const presentation = presentations.get(projectId);
  const main = getMainWindow()?.webContents;
  if (!main) return false;
  const owner = presentation ? presentation.owner : main;
  if (event.sender !== owner) return false;
  return event.sender === main || detachedProjects.get(event.sender) === projectId;
}

export function registerTab(event: FrameSender, projectId: string, tabId: string): boolean {
  if (typeof projectId !== 'string' || typeof tabId !== 'string' || !tabId
    || !canAccessProjectFrame(event, projectId)) return false;
  const owners = tabOwners();
  if (!owners) return false;
  const previous = owners.get(tabId);
  if (previous !== undefined) return previous === projectId;
  owners.set(tabId, projectId);
  return true;
}

export function hasRegisteredTab(event: FrameSender, tabId: string): boolean {
  const projectId = registeredTabProject(tabId);
  return projectId !== undefined && canAccessProjectFrame(event, projectId);
}

export function unregisterTab(event: FrameSender, tabId: string): void {
  if (hasRegisteredTab(event, tabId)) tabOwners()?.delete(tabId);
}

export function detachedProjectForFrame(event: FrameSender): string | undefined {
  return isTopFrame(event) ? detachedProjects.get(event.sender) : undefined;
}
