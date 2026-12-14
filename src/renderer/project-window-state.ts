import type { AgentAttachment } from '@shared/types';
import type { PendingImageAttachment } from './utils/agent-send-attachments';
import { PROJECT_WINDOW_QUERY } from '@shared/project-window';
import { emitStoreChange } from './store-core';

export const detachedProjectId = new URLSearchParams(globalThis.location?.search).get(PROJECT_WINDOW_QUERY);
export const terminalSetups = new Map<string, Promise<void>>();
export const attachTerminalTabs = new Set<string>();
export const transferredAgentTabs = new Set<string>();
export interface ComposerDraft {
  input: string;
  files: AgentAttachment[];
  images: PendingImageAttachment[];
}

export const emptyComposerDraft: ComposerDraft = { input: '', files: [], images: [] };
export const composerDrafts = new Map<string, ComposerDraft>();
const composerDraftListeners = new Map<string, Set<() => void>>();

export function subscribeComposerDraft(tabId: string, listener: () => void): () => void {
  const listeners = composerDraftListeners.get(tabId) ?? new Set();
  composerDraftListeners.set(tabId, listeners);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) composerDraftListeners.delete(tabId);
  };
}

export function appendComposerText(tabId: string, text: string): void {
  updateComposerDraft(tabId, 'input', current => current ? `${current}\n\n${text}` : text);
}

export function updateComposerDraft<K extends keyof ComposerDraft>(
  tabId: string, key: K, change: ComposerDraft[K] | ((current: ComposerDraft[K]) => ComposerDraft[K]),
): ComposerDraft {
  const current = composerDrafts.get(tabId) ?? emptyComposerDraft;
  const value = typeof change === 'function' ? change(current[key]) : change;
  const draft = { ...current, [key]: value };
  if (draft.input || draft.files.length || draft.images.length) composerDrafts.set(tabId, draft);
  else composerDrafts.delete(tabId);
  for (const listener of composerDraftListeners.get(tabId) ?? []) listener();
  return draft;
}

let detachedProjects: readonly string[] = [];

export function setDetachedProjects(projectIds: string[]): void {
  detachedProjects = projectIds;
  emitStoreChange();
}

export function getDetachedProjects(): readonly string[] {
  return detachedProjects;
}
