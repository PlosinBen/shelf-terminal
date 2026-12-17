import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { NOTES_TRASH_IPC } from '@shared/notes-trash';
import { noteTrashTargetSchema } from '@shared/notes-trash-schema';
import { getNotesTrashRepository, resolveNotesTrashRoot } from '../records/notes-trash-service';
import { canAccessProjectFrame } from './main-frame';

function rootForFrame(event: IpcMainInvokeEvent, projectId: string) {
  if (typeof projectId !== 'string' || !canAccessProjectFrame(event, projectId)) {
    throw new Error('Trash requires the project’s Shelf window');
  }
  return resolveNotesTrashRoot(projectId);
}

function verifyRoot(event: IpcMainInvokeEvent, projectId: string, root: string) {
  if (rootForFrame(event, projectId) !== root) throw new Error('Project root changed');
}

export function registerNotesTrashHandlers(): void {
  ipcMain.handle(NOTES_TRASH_IPC.list, (event, projectId: string) =>
    getNotesTrashRepository().listTrash(rootForFrame(event, projectId)));
  ipcMain.handle(NOTES_TRASH_IPC.readImage, async (event, projectId: string, payload: unknown, filename: unknown) => {
    const root = rootForFrame(event, projectId);
    const { id, expectedRevision } = noteTrashTargetSchema.parse(payload);
    const bytes = await getNotesTrashRepository().readTrashImage(root, id, expectedRevision, z.string().parse(filename));
    return bytes ? Uint8Array.from(bytes).buffer : null;
  });
  ipcMain.handle(NOTES_TRASH_IPC.restore, (event, projectId: string, payload: unknown) => {
    const root = rootForFrame(event, projectId);
    const { id, expectedRevision } = noteTrashTargetSchema.parse(payload);
    return getNotesTrashRepository().restoreFromTrash(root, id, expectedRevision, () => verifyRoot(event, projectId, root));
  });
  ipcMain.handle(NOTES_TRASH_IPC.purge, async (event, projectId: string, payload: unknown) => {
    const root = rootForFrame(event, projectId);
    const mode = z.union([z.literal('all'), noteTrashTargetSchema]).parse(payload);
    const repo = getNotesTrashRepository();
    const snapshot = await repo.listTrash(root);
    const targets = mode === 'all'
      ? snapshot.map(({ id, revision }) => ({ id, expectedRevision: revision }))
      : [mode];
    if (!targets.length) return 0;
    const note = mode === 'all' ? undefined : snapshot.find(entry => entry.id === mode.id && entry.revision === mode.expectedRevision);
    if (mode !== 'all' && !note) throw new Error('Trash changed. Review the current list and confirm again.');
    verifyRoot(event, projectId, root);
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed()) throw new Error('Trash confirmation window is unavailable');
    const title = mode === 'all' ? 'Empty Trash' : 'Delete permanently';
    const { response } = await dialog.showMessageBox(window, {
      type: 'question',
      title,
      message: mode === 'all'
        ? `Permanently delete ${targets.length} ${targets.length === 1 ? 'note' : 'notes'} from Trash?`
        : `Permanently delete “${note?.title || 'Untitled note'}” from Trash?`,
      buttons: [title, 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
    });
    if (response !== 0) return 0;
    return repo.purgeTrash(root, targets, () => verifyRoot(event, projectId, root));
  });
}
