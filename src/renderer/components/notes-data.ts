import { RECORD_ORIGIN, type BoardRecord } from '@shared/agent-message-board';
import type { MarkdownNote, MarkdownNoteUpdate, MarkdownNoteUpdateResult } from '@shared/markdown-note';
import type { Note, NoteMeta } from './notes-types';

export type NoteSummary = Omit<MarkdownNote, 'body'> & { excerpt?: string };
export type NoteRevisionTarget = { id: string; expectedRevision: number };
export type EditorNote = Note | MarkdownNote;
type Draft = Required<Pick<Note, 'title' | 'body' | 'images' | 'isDone'>>;

export interface NotesData {
  list(projectId: string): Promise<NoteSummary[]>;
  get(projectId: string, id: string): Promise<EditorNote | null>;
  create(projectId: string): Promise<{ id: string }>;
  update(projectId: string, id: string, patch: Draft & Partial<Pick<MarkdownNoteUpdate, 'expectedRevision'>>): Promise<NoteMeta | MarkdownNoteUpdateResult | null>;
  remove?(projectId: string, id: string, expectedRevision?: number): Promise<boolean>;
  moveBatchToTrash?(projectId: string, targets: NoteRevisionTarget[]): Promise<void>;
  discardEmpty?(projectId: string, id: string, expectedRevision?: number): Promise<void>;
  readImage(projectId: string, id: string, filename: string): Promise<ArrayBuffer | null>;
  saveImage(projectId: string, id: string, bytes: ArrayBuffer, extension: string): Promise<string>;
  subscribe?(projectId: string, onChange: () => void): () => void;
}

export const compatibleNotes: NotesData = {
  async list(projectId) {
    const rows: (NoteMeta | NoteSummary)[] = await window.shelfApi.notes.list(projectId);
    return rows.map(note => 'revision' in note ? note : ({
      id: note.id, rootProjectId: projectId, origin: RECORD_ORIGIN.USER,
      source: { projectId }, category: 'note', title: note.title, isDone: note.isDone,
      images: [], revision: 0, createdAt: note.created, updatedAt: note.updated,
    }));
  },
  subscribe(_projectId, onChange) {
    window.addEventListener('focus', onChange);
    return () => window.removeEventListener('focus', onChange);
  },
  get: (projectId, id) => window.shelfApi.notes.get(projectId, id),
  create: projectId => window.shelfApi.notes.create(projectId),
  update: (projectId, id, patch) => window.shelfApi.notes.update(projectId, id, patch),
  async discardEmpty(projectId, id, revision) {
    if (revision === undefined) await window.shelfApi.notes.delete(projectId, id);
  },
  async remove(projectId, id, revision) {
    if (revision !== undefined) throw new Error('Move to Trash is unavailable.');
    const confirmed = await window.shelfApi.dialog.confirm(
      'Delete note', 'Permanently delete this note? This cannot be undone.', 'Delete',
    );
    if (!confirmed) return false;
    await window.shelfApi.notes.delete(projectId, id);
    return true;
  },
  readImage: (projectId, _id, filename) => window.shelfApi.notes.readImage(projectId, filename),
  saveImage: (projectId, _id, buffer, ext) => window.shelfApi.notes.saveImage(projectId, buffer, ext),
};

export function legacyBoardNotes(projectId: string, scope: BoardRecord['scope']) {
  return window.shelfApi.agentBoard.list(projectId, scope);
}

export function legacyBoardNote(projectId: string, id: string, scope: BoardRecord['scope']) {
  return window.shelfApi.agentBoard.get(projectId, id).then(record => {
    if (record.scope !== scope) throw new Error('This note is unavailable.');
    return record;
  });
}
