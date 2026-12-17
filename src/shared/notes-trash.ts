import type { MarkdownNote } from './markdown-note';

export const DEFAULT_NOTES_TRASH_RETENTION_DAYS = 30;
export const NOTES_TRASH_DAY_MS = 86_400_000;
export const MAX_NOTES_TRASH_RETENTION_DAYS = Math.floor(Number.MAX_SAFE_INTEGER / NOTES_TRASH_DAY_MS);

export function validNotesTrashRetentionDays(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= 1 && value <= MAX_NOTES_TRASH_RETENTION_DAYS;
}

export interface TrashedMarkdownNote extends MarkdownNote {
  trashedAt: string | null;
}

export interface NoteTrashTarget {
  id: string;
  expectedRevision: number;
}

export const NOTES_TRASH_MCP = {
  move: { name: 'shelf_move_note_to_trash', operation: 'notes.move_to_trash' },
  restore: { name: 'shelf_restore_note', operation: 'notes.restore_from_trash' },
} as const;

export const NOTES_TRASH_IPC = {
  list: 'notesTrash:list',
  readImage: 'notesTrash:readImage',
  restore: 'notesTrash:restore',
  purge: 'notesTrash:purge',
} as const;

export type DoneNoteTrashResult = { id: string } & (
  | { status: 'moved' | 'not_found' | 'not_done' | 'failed' }
  | { status: 'revision_conflict'; currentRevision: number }
);

export function isNotesTrashOperation(op: string): boolean {
  return Object.values(NOTES_TRASH_MCP).some(tool => tool.operation === op);
}
