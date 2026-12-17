export const NOTES_IMPORT_IPC = {
  start: 'notes-import:start',
  browse: 'notes-import:browse',
  commit: 'notes-import:commit',
  close: 'notes-import:close',
} as const;

export type NotesImportMode = 'local' | 'remote';

export interface NotesImportEntry {
  id: string;
  name: string;
}

export interface NotesImportSelection {
  sessionId: string;
  folder?: string;
  parentId?: string;
  folders: NotesImportEntry[];
  files: NotesImportEntry[];
}

export type NotesImportResult = NotesImportEntry & (
  | { ok: true; noteId: string; relativeImages: boolean }
  | { ok: false; error: string }
);

export interface NotesImportApi {
  start(projectId: string, mode: NotesImportMode): Promise<NotesImportSelection | null>;
  browse(projectId: string, sessionId: string, folderId: string): Promise<NotesImportSelection>;
  commit(projectId: string, sessionId: string, fileIds: string[]): Promise<NotesImportResult[]>;
  close(projectId: string, sessionId: string): Promise<void>;
}
