import { randomUUID } from 'node:crypto';
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IPC } from '@shared/ipc-channels';
import { RECORD_ORIGIN } from '@shared/agent-message-board';
import { noteTrashTargetSchema } from '@shared/notes-trash-schema';
import { MARKDOWN_NOTE_BODY_LIMIT, NOTE_EXCERPT_LIMIT, type MarkdownNote, type QuickNoteImage } from '@shared/markdown-note';
import { requireNotesProjectFrame } from './notes-frame';
import { getRootNotes } from '../records/root-notes';

const patchSchema = z.strictObject({
  expectedRevision: z.number().int().positive(),
  title: z.string().optional(),
  isDone: z.boolean().optional(),
  body: z.string().max(MARKDOWN_NOTE_BODY_LIMIT).optional(),
  images: z.array(z.string()).optional(),
});

function metadata({ id, title, isDone, createdAt, updatedAt, revision }: MarkdownNote) {
  return { id, title, isDone, created: createdAt, updated: updatedAt, revision };
}

function imageName(ext: string): string {
  const clean = ext.toLowerCase().replace(/^\./, '');
  const supported = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'];
  return `${randomUUID()}.${supported.includes(clean) ? clean : 'png'}`;
}

function isUser(note: MarkdownNote) {
  return note.origin === RECORD_ORIGIN.USER;
}

function notesUser(event: Electron.IpcMainInvokeEvent, projectId: string) {
  requireNotesProjectFrame(event, projectId);
  return { kind: 'user' } as const;
}

export function registerNotesHandlers(): void {
  ipcMain.handle(IPC.NOTES_LIST, async (event, projectId: string) =>
    (await getRootNotes().list(requireNotesProjectFrame(event, projectId))).filter(isUser).map(metadata));

  ipcMain.handle(IPC.ROOT_NOTES_LIST, async (event, projectId: string) =>
    (await getRootNotes().list(requireNotesProjectFrame(event, projectId))).map(({ body, ...summary }) => ({
      ...summary, excerpt: body.slice(0, NOTE_EXCERPT_LIMIT).replace(/\s+/g, ' ').trim(),
    })));

  ipcMain.handle(IPC.ROOT_NOTES_GET, async (event, { projectId, noteId }) =>
    getRootNotes().get(requireNotesProjectFrame(event, projectId), noteId));

  ipcMain.handle(IPC.NOTES_GET, async (event, { projectId, noteId }) => {
    const note = await getRootNotes().get(requireNotesProjectFrame(event, projectId), noteId);
    return note && isUser(note) ? { ...metadata(note), body: note.body, images: note.images } : null;
  });

  ipcMain.handle(IPC.NOTES_CREATE, async (event, projectId: string) =>
    metadata(await getRootNotes().createUser(requireNotesProjectFrame(event, projectId), { title: '', body: '' })));

  ipcMain.handle(IPC.NOTES_QUICK_CREATE, async (event, payload: { projectId: string; body: string; images?: QuickNoteImage[] }) => {
    const projectId = requireNotesProjectFrame(event, payload.projectId);
    const { body, images = [] } = payload;
    if (!body.trim() && !images.length) return null;
    const heading = body.match(/^#\s+(.+?)\s*$/m)?.[1].trim();
    const firstLine = body.split('\n').map(line => line.trim()).find(Boolean) ?? '';
    const title = heading || firstLine.replace(/^#+\s+/, '').slice(0, 80);
    const files = new Map(images.map(({ ext, buffer }) => [imageName(ext), new Uint8Array(buffer)]));
    return metadata(await getRootNotes().createUser(projectId, { title, body }, files));
  });

  ipcMain.handle(IPC.NOTES_UPDATE, async (event, { projectId, noteId, patch }) =>
    getRootNotes().update(requireNotesProjectFrame(event, projectId), noteId, patchSchema.parse(patch),
      () => notesUser(event, projectId)));

  ipcMain.handle(IPC.NOTES_DELETE, async (event, { projectId, noteId, expectedRevision }) => {
    const authorize = () => { requireNotesProjectFrame(event, projectId); };
    authorize();
    const target = noteTrashTargetSchema.parse({ id: noteId, expectedRevision });
    const result = await getRootNotes().transferTrash(projectId, target, false, authorize);
    if (!result) throw new Error('Note no longer exists.');
    if (!result.ok) throw new Error('Note changed. Refresh before moving it to Trash.');
  });

  ipcMain.handle(IPC.NOTES_DELETE_ALL_DONE, async (event, { projectId, targets }) => {
    const authorize = () => { requireNotesProjectFrame(event, projectId); };
    authorize();
    const selected = noteTrashTargetSchema.array().parse(targets);
    if (new Set(selected.map(({ id }) => id)).size !== selected.length) throw new Error('Duplicate Done Note target.');
    return getRootNotes().moveDoneToTrash(projectId, selected, authorize);
  });

  ipcMain.handle(IPC.NOTES_SAVE_IMAGE, async (event, payload: { projectId: string; noteId: string; buffer: ArrayBuffer; ext: string }) => {
    const projectId = requireNotesProjectFrame(event, payload.projectId);
    const filename = imageName(payload.ext);
    await getRootNotes().writeImage(projectId, payload.noteId, filename, new Uint8Array(payload.buffer),
      () => notesUser(event, projectId));
    return filename;
  });

  ipcMain.handle(IPC.NOTES_READ_IMAGE, async (event, { projectId, noteId, filename }) => {
    const bytes = await getRootNotes().readImage(requireNotesProjectFrame(event, projectId), noteId, filename);
    return bytes ? Uint8Array.from(bytes).buffer : null;
  });
}
