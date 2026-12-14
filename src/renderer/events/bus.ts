import type { AgentProvider } from '@shared/types';
import type { Project, ProjectCreateInput, ProjectId } from '@shared/projects';
import type { ProjectMutation, ProjectMutationResult } from '@shared/project-mutations';

// Legacy string-named events and typed wrappers share one renderer bus
// and the same listener cleanup path.

type Handler = (...args: any[]) => void;

const handlers = new Map<string, Set<Handler>>();

export function on(event: string, handler: Handler) {
  if (!handlers.has(event)) handlers.set(event, new Set());
  handlers.get(event)!.add(handler);
  return () => handlers.get(event)?.delete(handler);
}

export function emit(event: string, ...args: any[]) {
  handlers.get(event)?.forEach((h) => h(...args));
}

// Legacy event-name registry. Kept for the user-action events that
// existed before the typed agent group. New events should go through
// AgentEventMap in ./types.ts and use onAgent/emitAgent helpers.
export const Events = {
  OPEN_PROJECT_WINDOW: 'open-project-window', // (projectId)
  CLOSE_TAB: 'close-tab',           // (projectId, tabIndex)
  CONFIRM_REMOVE_PROJECT: 'confirm-remove-project', // (projectId)
  REMOVE_PROJECT: 'remove-project',  // (projectId, options?: { focusProjectId?: string; expectedProjectIds?: readonly string[] })
  NEW_TAB: 'new-tab',               // (projectId)
  CONNECT_PROJECT: 'connect-project',       // (projectId, retryPassword?)
  AUTO_CONNECT_PROJECT: 'auto-connect-project', // (projectId) — connect a just-added project once it's in the store
  DISCONNECT_PROJECT: 'disconnect-project', // (projectId)
  OPEN_FOLDER_PICKER: 'open-folder-picker',
  OPEN_EXISTING_PROJECT: 'open-existing-project', // (projectId)
  ADD_PROJECT: 'add-project',       // use onAddProject / emitAddProject
  REORDER_PROJECTS: 'reorder-projects', // (sourceId, targetId)
  TOGGLE_SPLIT: 'toggle-split',     // (projectId)
  CREATE_WORKTREE: 'create-worktree', // (projectId, prefill?: WorktreeCreatePrefill { branch?, notePaths?, agent?, sourceAgentSessionId? })
  WORKTREE_RESCAN: 'worktree-rescan',
  WORKTREE_CLOSE: 'worktree-close',   // (projectId, kind: 'finish' | 'abandon')
  WORKTREE_FINISH_COMPLETED: 'worktree-finish-completed', // ({ subProjectId, parentProjectId, sourceLabel, targetBranch, worktreeRemoved })
  NEW_AGENT_TAB: 'new-agent-tab',     // (projectId, provider, savedSessionId?)
  NEW_WEB_TAB: 'new-web-tab',         // (projectId, url?) — url pre-navigates the tab
  EXTERNAL_URL_INTENT_DECIDE: 'external-url-intent-decide', // (requestId, decision)
  EXTERNAL_URL_INTENT_REQUEST: 'external-url-intent-request', // (input)
} as const;

export function onNewAgentTab(handler: (projectId: string, provider: AgentProvider, savedSessionId?: string) => void) {
  return on(Events.NEW_AGENT_TAB, handler);
}

export function emitNewAgentTab(projectId: string, provider: AgentProvider, savedSessionId?: string) {
  emit(Events.NEW_AGENT_TAB, projectId, provider, savedSessionId);
}

type CloseTabArgs = [projectId: string, tabIndex: number];

export function onCloseTab(handler: (...args: CloseTabArgs) => void) {
  return on(Events.CLOSE_TAB, handler);
}

export function emitCloseTab(...args: CloseTabArgs) {
  emit(Events.CLOSE_TAB, ...args);
}

type AddProjectResult = { ok: true; project: Project } | { ok: false; error: unknown };
type AddProjectArgs = [
  input: ProjectCreateInput,
  onSettled?: (result: AddProjectResult) => void,
  keepParentFocus?: boolean,
];

export function onAddProject(handler: (...args: AddProjectArgs) => void) {
  return on(Events.ADD_PROJECT, handler);
}

export function emitAddProject(...args: AddProjectArgs) {
  emit(Events.ADD_PROJECT, ...args);
}

const UPDATE_PROJECT = 'update-project';
export type UpdateProjectResult = ProjectMutationResult | { ok: false; error: string };
type UpdateProjectArgs = [
  projectId: ProjectId,
  mutation: ProjectMutation,
  onSettled?: (result: UpdateProjectResult) => void,
];

export function onUpdateProject(handler: (...args: UpdateProjectArgs) => void) {
  return on(UPDATE_PROJECT, handler);
}

export function emitUpdateProject(...args: UpdateProjectArgs) {
  emit(UPDATE_PROJECT, ...args);
}

// Test helper — clears every registered handler. Tests run in shared
// module state (Vitest hoists imports), so a failure mid-test can leak
// listeners into the next test's bus. Production code must never call.
export function __resetBusForTests() {
  handlers.clear();
}
