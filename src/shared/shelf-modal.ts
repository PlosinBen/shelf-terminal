import type { Connection } from './types';

export const SHELF_MODAL_PARAM = 'shelfModal';
export const SHELF_MODAL_SURFACE_CLASS = 'shelf-modal-surface';
export const OPEN_SHELF_MODAL_SURFACE = `.${SHELF_MODAL_SURFACE_CLASS}[open]`;
export const SHELF_MODAL = { newProject: 'newProject', quickNote: 'quickNote' } as const;

export type ShelfModalKind = typeof SHELF_MODAL[keyof typeof SHELF_MODAL];
export type FolderSelection =
  | { projectId: string }
  | { cwd: string; name: string; connection: Connection; maxTabs: number };

export interface ShelfModalContent {
  kind: ShelfModalKind;
  projects: readonly { id: string; cwd: string; connection: Connection }[];
  noteProject?: { id: string; name: string };
}
