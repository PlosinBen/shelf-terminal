import type { BoardRecord, BoardSource } from './agent-message-board';

export const MARKDOWN_NOTE_BODY_LIMIT = 200_000;
export const NOTE_REVISION_CONFLICT = 'revision_conflict';

export interface MarkdownNote {
  id: string;
  rootProjectId: string;
  origin: BoardRecord['origin'];
  source: Pick<BoardSource, 'projectId'> & Partial<Omit<BoardSource, 'projectId'>>;
  category: string;
  title: string;
  body: string;
  isDone: boolean;
  images: string[];
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export type CreateMarkdownNote = Pick<MarkdownNote, 'origin' | 'source' | 'category' | 'title' | 'body'>
  & Partial<Pick<MarkdownNote, 'isDone'>>;

export type MarkdownBodyEdit = string
  | { kind: 'append'; text: string }
  | { kind: 'replace'; search: string; replacement: string };

export interface MarkdownNoteUpdate {
  expectedRevision: number;
  title?: string;
  body?: MarkdownBodyEdit;
  isDone?: boolean;
  images?: string[];
}

export type MarkdownNoteUpdateResult =
  | { ok: true; note: MarkdownNote }
  | { ok: false; code: typeof NOTE_REVISION_CONFLICT; currentRevision: number };
