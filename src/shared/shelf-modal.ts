import type { Connection } from './types';
import type { Project } from './projects';
import type { LinkOpenInput, LinkPreviewResult } from './link-open-intent';
import type { ProjectFieldEdit, ProjectMutationResult } from './project-mutations';

export const SHELF_MODAL_PARAM = 'shelfModal';
export const SHELF_MODAL_SURFACE_CLASS = 'shelf-modal-surface';
export const OPEN_SHELF_MODAL_SURFACE = `.${SHELF_MODAL_SURFACE_CLASS}[open]`;
export const SHELF_MODAL = {
  newProject: 'newProject', quickNote: 'quickNote', settings: 'settings', editProject: 'editProject',
  linkPreview: 'linkPreview', commandPicker: 'commandPicker', clearHistory: 'clearHistory',
} as const;

export interface ShelfLinkPreview {
  result: LinkPreviewResult;
  documentInput?: LinkOpenInput;
}

export type ShelfModalRequest =
  | { kind: 'newProject' | 'settings' | 'commandPicker' | 'clearHistory' }
  | { kind: 'quickNote' | 'editProject'; projectId: string }
  | { kind: 'linkPreview'; preview: ShelfLinkPreview };

export type ShelfModalAction = { kind: 'editProject'; edits: readonly ProjectFieldEdit[] } | { kind: 'linkPreview' };
export type ShelfModalActionRequest = { id: number } & (
  | { kind: 'editProject'; projectId: string; edits: readonly ProjectFieldEdit[] }
  | { kind: 'linkPreview'; input: LinkOpenInput }
);
export type ShelfModalActionResult = ProjectMutationResult | { ok: false; error: string };

export type ShelfModalKind = typeof SHELF_MODAL[keyof typeof SHELF_MODAL];
export type FolderSelection =
  | { projectId: string }
  | { cwd: string; name: string; connection: Connection; maxTabs: number };

export interface ShelfModalContent {
  kind: ShelfModalKind;
  projects: readonly { id: string; cwd: string; connection: Connection }[];
  noteProject?: { id: string; name: string };
  editProject?: Project;
  preview?: ShelfLinkPreview;
}
