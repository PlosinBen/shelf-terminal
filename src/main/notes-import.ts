import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { marked } from 'marked';
import { RECORD_ORIGIN } from '@shared/agent-message-board';
import type { CreateMarkdownNote } from '@shared/markdown-note';
import type { NotesImportEntry, NotesImportResult, NotesImportSelection } from '@shared/notes-import';
import { isImportFilename, MAX_IMPORT_ENTRIES, readLocalImportFile, type remoteImportSource } from './notes-import-sources';

export type CreateImportedNote = (projectId: string, input: CreateMarkdownNote) => Promise<{ id: string }>;
type RemoteSource = ReturnType<typeof remoteImportSource>;
type ImportFile = NotesImportEntry & { key: string; read(): Promise<string> };

const absoluteReference = /^(?:[a-z][a-z\d+.-]*:|[\\/#])/i;

function hasRelativeImage(body: string): boolean {
  let found = false;
  marked.walkTokens(marked.lexer(body), token => {
    if (token.type === 'image' && token.href && !absoluteReference.test(token.href)) found = true;
  });
  return found;
}

export function createNotesImportSession(projectId: string) {
  const sessionId = randomUUID();
  const files = new Map<string, ImportFile>();
  const completed = new Set<string>();
  const folders = new Map<string, string>();
  let busy = false;

  function addFile(key: string, name: string, read: ImportFile['read']): NotesImportEntry {
    const id = randomUUID();
    files.set(id, { id, name, key, read });
    return { id, name };
  }

  function addFolder(folder: string): string {
    const id = randomUUID();
    folders.set(id, folder);
    return id;
  }

  async function exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (busy) throw new Error('An import operation is already running.');
    busy = true;
    try {
      return await operation();
    } finally {
      busy = false;
    }
  }

  async function list(source: RemoteSource, folder: string): Promise<NotesImportSelection> {
    const listed = await source.list(folder);
    files.clear();
    folders.clear();
    const children = listed.entries.sort((a, b) => a.name.localeCompare(b.name));
    const parent = path.posix.dirname(listed.folder);
    return {
      sessionId,
      folder: listed.folder,
      parentId: parent === listed.folder ? undefined : addFolder(parent),
      folders: children.filter(entry => entry.directory).map(({ name }) => ({
        name, id: addFolder(path.posix.join(listed.folder, name)),
      })),
      files: children.filter(({ directory, name }) => !directory && isImportFilename(name)
        && !completed.has(path.posix.join(listed.folder, name)))
        .map(({ name }) => addFile(path.posix.join(listed.folder, name), name, () => source.read(listed, name))),
    };
  }

  return {
    sessionId,
    get busy() { return busy; },
    local(paths: string[]): NotesImportSelection {
      if (paths.length > MAX_IMPORT_ENTRIES) throw new Error('Too many files selected.');
      return {
        sessionId,
        folders: [],
        files: [...new Set(paths)].map(file => addFile(file, path.basename(file), () => readLocalImportFile(file))),
      };
    },
    remote(source: RemoteSource, folder: string) {
      return exclusive(() => list(source, folder));
    },
    browse(source: RemoteSource, folderId: string) {
      return exclusive(() => {
        const folder = folders.get(folderId);
        if (!folder) throw new Error('Choose a folder from the current listing.');
        return list(source, folder);
      });
    },
    commit(ids: string[], create: CreateImportedNote): Promise<NotesImportResult[]> {
      return exclusive(async () => {
        if (!Array.isArray(ids) || !ids.length || ids.length > files.size || new Set(ids).size !== ids.length) {
          throw new Error('Choose files from the current selection.');
        }
        const selected = ids.map(id => {
          const file = files.get(id);
          if (!file) throw new Error('Choose files from the current selection.');
          return file;
        });
        const results: NotesImportResult[] = [];
        for (const { id, name, key, read } of selected) {
          try {
            const body = await read();
            const relativeImages = hasRelativeImage(body);
            const note = await create(projectId, {
              origin: RECORD_ORIGIN.USER, source: { projectId },
              title: name, category: 'note', body, isDone: false,
            });
            files.delete(id);
            completed.add(key);
            results.push({ id, name, ok: true, noteId: note.id, relativeImages });
          } catch (error) {
            results.push({ id, name, ok: false, error: error instanceof Error ? error.message : String(error) });
          }
        }
        return results;
      });
    },
  };
}
