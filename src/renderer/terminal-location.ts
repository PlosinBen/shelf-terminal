import { useSyncExternalStore } from 'react';
import type { ProjectView } from './store-projects';
import type { ReadonlyDeep } from '@shared/projects';

const directories = new Map<string, string>();
const listeners = new Set<() => void>();
let focusedTabId: string | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish() {
  for (const listener of listeners) listener();
}

export function setTerminalDirectory(tabId: string, cwd?: string) {
  if (directories.get(tabId) === cwd) return;
  if (cwd) directories.set(tabId, cwd);
  else directories.delete(tabId);
  publish();
}

export function focusLocationPane(tabId: string) {
  if (focusedTabId === tabId) return;
  focusedTabId = tabId;
  publish();
}

export function useTerminalDirectory(project?: ReadonlyDeep<ProjectView> | null): string | undefined {
  return useSyncExternalStore(subscribe, () => {
    if (!project) return undefined;
    const active = project.tabs[project.activeTabIndex];
    const pane = focusedTabId === project.splitTabId ? project.tabs.find(tab => tab.id === focusedTabId) : active;
    return (pane?.type === 'terminal' && directories.get(pane.id)) || project.cwd;
  });
}
