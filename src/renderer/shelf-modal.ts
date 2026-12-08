import { OPEN_SHELF_MODAL_SURFACE, SHELF_MODAL, type FolderSelection, type ShelfModalKind, type ShelfModalRequest } from '@shared/shelf-modal';
import { emit, emitAddProject, Events } from './events';
import { openQuickNote, toggleCommandPicker, toggleSettings } from './store-ui';
import { setEditingProjectById } from './store-projects';
import { projectWindowId } from './project-window-role';

export function acceptFolderSelection(selection: FolderSelection): void {
  if ('projectId' in selection) emit(Events.OPEN_EXISTING_PROJECT, selection.projectId);
  else emitAddProject(selection);
}

export async function presentShelfModal(request: ShelfModalRequest, local: () => void): Promise<void> {
  if (request.kind === SHELF_MODAL.commandPicker || request.kind === SHELF_MODAL.clearHistory
    || (request.kind === SHELF_MODAL.linkPreview && projectWindowId)) {
    if (!document.querySelector(OPEN_SHELF_MODAL_SURFACE)) local();
    return;
  }
  try {
    if (await window.shelfApi.shelfModal.open(request)) return;
    local();
  } catch (error) {
    void window.shelfApi.dialog.warn('Could not open Shelf dialog', String(error));
  }
}

export function openShelfModal(kind: Exclude<ShelfModalKind, 'linkPreview' | 'clearHistory' | 'stopDelegation' | 'removeProject' | 'authorizeWorker'>, projectId?: string): Promise<void> {
  if ((kind === SHELF_MODAL.quickNote || kind === SHELF_MODAL.editProject) && !projectId) return Promise.resolve();
  const request: ShelfModalRequest = (kind === SHELF_MODAL.quickNote || kind === SHELF_MODAL.editProject)
    ? { kind, projectId: projectId! } : { kind };
  return presentShelfModal(request, () => {
    if (kind === SHELF_MODAL.newProject) emit(Events.OPEN_FOLDER_PICKER);
    if (kind === SHELF_MODAL.quickNote && projectId) openQuickNote(projectId);
    if (kind === SHELF_MODAL.settings) toggleSettings();
    if (kind === SHELF_MODAL.commandPicker) toggleCommandPicker();
    if (kind === SHELF_MODAL.editProject && projectId) setEditingProjectById(projectId);
  });
}
