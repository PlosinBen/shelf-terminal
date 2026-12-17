import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { NOTES_TRASH_IPC } from '@shared/notes-trash';
import { noteTrashTargetSchema } from '@shared/notes-trash-schema';
import { resolveNotesTrashRoot } from '../records/notes-trash-service';
import { getRootNotes } from '../records/root-notes';
import { requireNotesProjectFrame } from './notes-frame';

function rootForFrame(event: IpcMainInvokeEvent, projectId: string) {
  return resolveNotesTrashRoot(requireNotesProjectFrame(event, projectId));
}

function verifyRoot(event: IpcMainInvokeEvent, projectId: string, root: string) {
  if (rootForFrame(event, projectId) !== root) throw new Error('Project root changed');
}

export function registerNotesTrashHandlers(): void {
  ipcMain.handle(NOTES_TRASH_IPC.list, (event, projectId: string) =>
    getRootNotes().withProject(requireNotesProjectFrame(event, projectId), (root, store) => store.listTrash(root)));
  ipcMain.handle(NOTES_TRASH_IPC.readImage, async (event, projectId: string, payload: unknown, filename: unknown) => {
    const root = rootForFrame(event, projectId);
    const { id, expectedRevision } = noteTrashTargetSchema.parse(payload);
    const bytes = await getRootNotes().withProject(projectId, (current, store) => {
      verifyRoot(event, projectId, root);
      return store.readTrashImage(current, id, expectedRevision, z.string().parse(filename));
    });
    return bytes ? Uint8Array.from(bytes).buffer : null;
  });
  ipcMain.handle(NOTES_TRASH_IPC.restore, (event, projectId: string, payload: unknown) => {
    const root = rootForFrame(event, projectId);
    const { id, expectedRevision } = noteTrashTargetSchema.parse(payload);
    return getRootNotes().transferTrash(projectId, { id, expectedRevision }, true, () => verifyRoot(event, projectId, root));
  });
  ipcMain.handle(NOTES_TRASH_IPC.purge, async (event, projectId: string, payload: unknown) => {
    const root = rootForFrame(event, projectId);
    const mode = z.union([z.literal('all'), noteTrashTargetSchema]).parse(payload);
    const notes = getRootNotes();
    const snapshot = await notes.withProject(projectId, (current, store) => store.listTrash(current));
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
    return notes.withProject(projectId, async (current, store) => {
      try {
        return await store.purgeTrash(current, targets, () => verifyRoot(event, projectId, root));
      } finally {
        notes.notifyChanged(current);
      }
    });
  });
}
