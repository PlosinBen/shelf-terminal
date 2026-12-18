import type { Connection } from './types';
import type { LinkOpenInput, LinkPreviewResult } from './link-open-intent';

export const GLOBAL_REQUEST_SURFACE_CLASS = 'global-request-surface';
export const SHELF_MODAL_SURFACE_CLASS = 'shelf-modal-surface';
export const OPEN_SHELF_MODAL_SURFACE = `.${SHELF_MODAL_SURFACE_CLASS}[open]`;
export interface ShelfLinkPreview {
  result: LinkPreviewResult;
  documentInput?: LinkOpenInput;
}

export interface RemoveProjectConfirmation {
  readonly projectId: string;
  readonly name: string;
  readonly branch: string | null;
  readonly children: readonly { id: string; label: string; cwd: string }[];
  readonly retainedCheckoutHasLegacyDirectory?: boolean;
  readonly descendantHasLegacyDirectory?: boolean;
  readonly worktree?: { cwd: string; connection: Connection; parentCwd: string };
}
