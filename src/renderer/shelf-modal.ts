import { SHELF_MODAL, type FolderSelection, type ShelfModalKind } from '@shared/shelf-modal';
import { emit, emitAddProject, Events } from './events';
import { openQuickNote } from './store-ui';

export function acceptFolderSelection(selection: FolderSelection): void {
  if ('projectId' in selection) emit(Events.OPEN_EXISTING_PROJECT, selection.projectId);
  else emitAddProject(selection);
}

export async function openShelfModal(kind: ShelfModalKind, projectId?: string): Promise<void> {
  try {
    if (await window.shelfApi.shelfModal.open(kind, projectId)) return;
    if (kind === SHELF_MODAL.newProject) emit(Events.OPEN_FOLDER_PICKER);
    else if (projectId) openQuickNote(projectId);
  } catch (error) {
    void window.shelfApi.dialog.warn('Could not open Shelf dialog', String(error));
  }
}
