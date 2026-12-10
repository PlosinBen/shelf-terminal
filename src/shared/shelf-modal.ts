import type { DelegationPicker } from './agent-delegation';
import type { Connection } from './types';
import type { Project } from './projects';
import type { LinkOpenInput, LinkPreviewResult } from './link-open-intent';
import type { ProjectFieldEdit, ProjectMutationResult } from './project-mutations';

export const SHELF_MODAL_PARAM = 'shelfModal';
export const E2E_SHELF_MODAL_STARTUP_TIMEOUT_VAR = 'SHELF_E2E_MODAL_STARTUP_TIMEOUT_MS';
export const SHELL_MODAL_FRAME_PREFIX = 'shelf-modal-portal:';
export const SHELL_PORTAL = { worktree: 'worktree', globalRequest: 'globalRequest' } as const;
export type ShellPortalKind = typeof SHELL_PORTAL[keyof typeof SHELL_PORTAL];
export type ShellModalReservation = 'local' | 'busy' | 'unavailable' | { token: string };
export const SHELF_MODAL_SURFACE_CLASS = 'shelf-modal-surface';
export const OPEN_SHELF_MODAL_SURFACE = `.${SHELF_MODAL_SURFACE_CLASS}[open]`;
export const SHELF_MODAL = {
  newProject: 'newProject', quickNote: 'quickNote', settings: 'settings', editProject: 'editProject',
  linkPreview: 'linkPreview', commandPicker: 'commandPicker', clearHistory: 'clearHistory', stopDelegation: 'stopDelegation', removeProject: 'removeProject', authorizeWorker: 'authorizeWorker',
} as const;

export interface ShelfLinkPreview {
  result: LinkPreviewResult;
  documentInput?: LinkOpenInput;
}

export type ShelfModalRequest =
  | { kind: 'newProject' | 'settings' | 'commandPicker' | 'clearHistory' }
  | { kind: 'quickNote' | 'editProject' | 'removeProject'; projectId: string }
  | { kind: 'linkPreview'; preview: ShelfLinkPreview };

export interface RemoveProjectConfirmation {
  readonly projectId: string;
  readonly name: string;
  readonly branch: string | null;
  readonly children: readonly { id: string; label: string; cwd: string }[];
  readonly worktree?: { cwd: string; connection: Connection; parentCwd: string };
}

export type ShelfModalAction = { kind: 'removeProject'; cleanWorktree: boolean } | { kind: 'editProject'; edits: readonly ProjectFieldEdit[] } | { kind: 'linkPreview' };
export type ShelfModalActionRequest = { id: number } & (
  | { kind: 'editProject'; projectId: string; edits: readonly ProjectFieldEdit[] }
  | { kind: 'linkPreview'; input: LinkOpenInput }
  | { kind: 'removeProject'; confirmation: RemoveProjectConfirmation; cleanWorktree: boolean }
);
export type ShelfModalActionResult = ProjectMutationResult | { ok: false; error: string };

export type ShelfModalKind = typeof SHELF_MODAL[keyof typeof SHELF_MODAL];
export type FolderSelection =
  | { projectId: string }
  | { cwd: string; name: string; connection: Connection; maxTabs: number };

export interface ShelfModalContent {
  kind: ShelfModalKind;
  projects: readonly { id: string; cwd: string; connection: Connection }[];
  worker?: string;
  authorization?: DelegationPicker;
  removal?: RemoveProjectConfirmation;
  noteProject?: { id: string; name: string };
  editProject?: Project;
  preview?: ShelfLinkPreview;
}
