import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { BOARD_SCOPE, type BoardRecord } from '@shared/agent-message-board';
import { recordIdSchema } from '@shared/agent-message-board-schema';
import {
  MARKDOWN_NOTE_BODY_LIMIT, NOTE_REVISION_CONFLICT, type CreateMarkdownNote, type MarkdownBodyEdit,
  type MarkdownNote, type MarkdownNoteUpdate, type MarkdownNoteUpdateResult,
} from '@shared/markdown-note';
import { decodeMarkdownNote, encodeMarkdownNote, noteImageNameSchema, noteRootIdSchema } from './markdown-note-codec';
import { writeAtomic } from '../storage/versioned-file';

const NOTE_FILE = 'note.md';
const IMPORT_RECEIPT = '.legacy-import';
const LEGACY_CUTOVER = '.legacy-cutover-v1';
const IMAGES_DIR = 'images';
const folderPattern = /^([A-Za-z0-9_-]{1,128})-[a-z0-9_]{1,48}$/;
const rootWrites = new Map<string, Promise<unknown>>();
const modes = { mode: 0o600, directoryMode: 0o700 };
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

async function statIfPresent(file: string) {
  try { return await fs.lstat(file); }
  catch (error) { if (!isMissing(error)) throw error; }
}

function serialize<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const result = (rootWrites.get(key) ?? Promise.resolve()).then(operation, operation);
  rootWrites.set(key, result);
  return result.finally(() => {
    if (rootWrites.get(key) === result) rootWrites.delete(key);
  });
}

async function directory(dir: string, create = false): Promise<boolean> {
  if (create) {
    try { await fs.mkdir(dir, { mode: modes.directoryMode }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const stat = await statIfPresent(dir);
  if (!stat) return false;
  if (!stat.isDirectory()) throw new Error(`Expected a note storage directory at ${dir}`);
  return true;
}

async function readRegularFile(file: string): Promise<Buffer> {
  const stat = await fs.lstat(file);
  if (!stat.isFile()) throw new Error(`Expected a regular note file at ${file}`);
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`Expected a regular note file at ${file}`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

function folderName(note: MarkdownNote): string {
  const slug = note.title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
  return `${note.id}-${slug || 'note'}`;
}

function applyBodyEdit(body: string, edit: MarkdownBodyEdit): string {
  if (typeof edit === 'string') return edit;
  if (edit.kind === 'append') return body + edit.text;
  const index = body.indexOf(edit.search);
  if (!edit.search || index === -1 || body.indexOf(edit.search, index + 1) !== -1) {
    throw new Error('Markdown note replacement requires exactly one occurrence');
  }
  return body.slice(0, index) + edit.replacement + body.slice(index + edit.search.length);
}

function checkLength(body: string): void {
  if (body.length > MARKDOWN_NOTE_BODY_LIMIT) throw new Error(`Markdown note exceeds ${MARKDOWN_NOTE_BODY_LIMIT} characters`);
}

function checkImageNames(names: string[], images: ReadonlyMap<string, Uint8Array>): void {
  if (new Set(names).size !== names.length || names.length !== images.size || names.some(name => !images.has(name))) {
    throw new Error('Markdown note image references must match supplied files');
  }
}

function importDigest(markdown: string, images: ReadonlyMap<string, Uint8Array>): string {
  const attachments = [...images].sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1)
    .map(([name, bytes]) => [name, createHash('sha256').update(bytes).digest('hex')]);
  return createHash('sha256').update(JSON.stringify([markdown, attachments])).digest('hex');
}

/** userDataDir is Main-owned. The caller supplies an already authorized root project ID. */
export function createMarkdownNoteRepository(userDataDir: string) {
  async function notesDirectory(rootProjectId: string, create = false): Promise<string | undefined> {
    const root = noteRootIdSchema.parse(rootProjectId);
    const base = await fs.realpath(userDataDir);
    let current = base;
    for (const name of ['projects', root, 'notes']) {
      current = path.join(current, name);
      if (!await directory(current, create)) return undefined;
    }
    return current;
  }

  async function write<T>(rootProjectId: string, operation: () => Promise<T>): Promise<T> {
    const root = noteRootIdSchema.parse(rootProjectId);
    const base = await fs.realpath(userDataDir);
    return serialize(path.join(base, 'projects', root.toLowerCase()), operation);
  }

  async function find(rootProjectId: string, id?: string) {
    if (id !== undefined) recordIdSchema.parse(id);
    const notesDir = await notesDirectory(rootProjectId);
    const records = new Map<string, { dir: string; note: MarkdownNote }>();
    if (!notesDir) return records;
    for (const entry of await fs.readdir(notesDir, { withFileTypes: true })) {
      const storedId = folderPattern.exec(entry.name)?.[1];
      if (!storedId || (id !== undefined && id !== storedId)) continue;
      const dir = path.join(notesDir, entry.name);
      if (entry.isFile()) continue;
      if (!await directory(dir)) continue;
      const note = decodeMarkdownNote((await readRegularFile(path.join(dir, NOTE_FILE))).toString('utf8'));
      if (note.id !== storedId || note.rootProjectId !== rootProjectId || records.has(storedId)) {
        throw new Error(`Invalid or ambiguous Markdown note ${rootProjectId}/${storedId}`);
      }
      records.set(storedId, { dir, note });
    }
    return records;
  }

  async function publish(note: MarkdownNote, markdown: string, images: ReadonlyMap<string, Uint8Array>, receipt?: string) {
    const notesDir = await notesDirectory(note.rootProjectId, true);
    if (!notesDir) throw new Error('Markdown note storage directory is missing');
    const dest = path.join(notesDir, folderName(note));
    const stage = await fs.mkdtemp(path.join(notesDir, '.note-'));
    try {
      if (images.size) {
        const imageDir = path.join(stage, IMAGES_DIR);
        await fs.mkdir(imageDir, { mode: modes.directoryMode });
        for (const [name, bytes] of images) {
          await fs.writeFile(path.join(imageDir, noteImageNameSchema.parse(name)), bytes, { flag: 'wx', mode: modes.mode });
        }
      }
      await fs.writeFile(path.join(stage, NOTE_FILE), markdown, { flag: 'wx', mode: modes.mode });
      if (receipt) await fs.writeFile(path.join(stage, IMPORT_RECEIPT), receipt, { flag: 'wx', mode: modes.mode });
      if (await statIfPresent(dest)) throw new Error(`Markdown note destination already exists: ${note.id}`);
      await fs.rename(stage, dest);
    } catch (error) {
      await fs.rm(stage, { recursive: true, force: true });
      throw error;
    }
  }

  async function readImageFile(noteDir: string, filename: string): Promise<Buffer | null> {
    const name = noteImageNameSchema.parse(filename);
    const dir = path.join(noteDir, IMAGES_DIR);
    if (!await directory(dir)) return null;
    try { return await readRegularFile(path.join(dir, name)); }
    catch (error) { if (isMissing(error)) return null; throw error; }
  }

  return {
    async hasLegacyCutover(rootProjectId: string): Promise<boolean> {
      const dir = await notesDirectory(rootProjectId);
      if (!dir) return false;
      const file = path.join(dir, LEGACY_CUTOVER);
      if (!await statIfPresent(file)) return false;
      if ((await readRegularFile(file)).toString('utf8') !== rootProjectId + '\n') {
        throw new Error(`Invalid Notes cutover marker for ${rootProjectId}`);
      }
      return true;
    },

    async finishLegacyCutover(rootProjectId: string): Promise<void> {
      const dir = await notesDirectory(rootProjectId, true);
      if (!dir) throw new Error('Markdown note storage directory is missing');
      const marked = await writeAtomic(path.join(dir, LEGACY_CUTOVER), rootProjectId + '\n', 'replace', modes);
      if (!marked.ok) throw marked.error.cause;
    },

    async list(rootProjectId: string): Promise<MarkdownNote[]> {
      const records = await find(rootProjectId);
      return [...records.values()].map(({ note }) => note)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    },

    async get(rootProjectId: string, id: string): Promise<MarkdownNote | null> {
      return (await find(rootProjectId, id)).get(id)?.note ?? null;
    },

    async create(
      rootProjectId: string, input: CreateMarkdownNote, images: ReadonlyMap<string, Uint8Array> = new Map(),
    ): Promise<MarkdownNote> {
      return write(rootProjectId, async () => {
        const { origin, source, category, title, body, isDone = false } = input;
        checkLength(body);
        const now = new Date().toISOString();
        const id = randomBytes(4).toString('hex');
        if ((await find(rootProjectId, id)).has(id)) throw new Error(`Markdown note ID already exists: ${id}`);
        const note: MarkdownNote = {
          id, rootProjectId, origin, source, category, title, body, isDone,
          images: [...images.keys()], revision: 1, createdAt: now, updatedAt: now,
        };
        await publish(note, encodeMarkdownNote(note), images);
        return note;
      });
    },

    async update(rootProjectId: string, id: string, patch: MarkdownNoteUpdate): Promise<MarkdownNoteUpdateResult | null> {
      return write(rootProjectId, async () => {
        const entry = (await find(rootProjectId, id)).get(id);
        if (!entry) return null;
        const { dir, note } = entry;
        if (patch.expectedRevision !== note.revision) {
          return { ok: false, code: NOTE_REVISION_CONFLICT, currentRevision: note.revision };
        }
        const body = patch.body === undefined ? note.body : applyBodyEdit(note.body, patch.body);
        if (patch.body !== undefined) checkLength(body);
        const next: MarkdownNote = {
          ...note, body, title: patch.title ?? note.title, isDone: patch.isDone ?? note.isDone,
          images: patch.images ?? note.images, updatedAt: new Date().toISOString(), revision: note.revision + 1,
        };
        const markdown = encodeMarkdownNote(next);
        for (const name of next.images) {
          if (!await readImageFile(dir, name)) throw new Error(`Missing Markdown note image: ${name}`);
        }
        const result = await writeAtomic(path.join(dir, NOTE_FILE), markdown, 'replace', modes);
        if (!result.ok) throw result.error.cause;
        return { ok: true, note: next };
      });
    },

    async writeImage(rootProjectId: string, id: string, filename: string, bytes: Uint8Array): Promise<void> {
      const name = noteImageNameSchema.parse(filename);
      return write(rootProjectId, async () => {
        const entry = (await find(rootProjectId, id)).get(id);
        if (!entry) throw new Error(`Markdown note not found: ${id}`);
        const dir = path.join(entry.dir, IMAGES_DIR);
        await directory(dir, true);
        if ((await fs.readdir(dir)).some(existing => existing.toLowerCase() === name.toLowerCase())) {
          throw new Error(`Markdown note image already exists: ${name}`);
        }
        const result = await writeAtomic(path.join(dir, name), bytes, 'create', modes);
        if (!result.ok) throw 'error' in result ? result.error.cause : new Error(`Markdown note image already exists: ${name}`);
      });
    },

    async readImage(rootProjectId: string, id: string, filename: string): Promise<Buffer | null> {
      const entry = (await find(rootProjectId, id)).get(id);
      return entry ? readImageFile(entry.dir, filename) : null;
    },

    async importLegacy(rootProjectId: string, record: BoardRecord, images: ReadonlyMap<string, Uint8Array>): Promise<void> {
      if (record.scope !== BOARD_SCOPE.PROJECT) throw new Error('Only project records can be imported as Markdown notes');
      const { id, origin, source, category, title, body, createdAt, updatedAt } = record;
      const note: MarkdownNote = {
        id, rootProjectId, origin, source, category, title, body, createdAt, updatedAt, revision: 1,
        isDone: 'isDone' in record ? record.isDone ?? false : false,
        images: 'images' in record ? record.images ?? [] : [],
      };
      const markdown = encodeMarkdownNote(note);
      const files = new Map([...images].map(([name, bytes]) => [name, Buffer.from(bytes)]));
      checkImageNames(note.images, files);
      const receipt = importDigest(markdown, files);
      return write(rootProjectId, async () => {
        const entry = (await find(rootProjectId, id)).get(id);
        if (!entry) return publish(note, markdown, files, receipt);
        const conflict = () => new Error(`Legacy Markdown note import conflict: ${rootProjectId}/${id}`);
        const existingReceipt = await readRegularFile(path.join(entry.dir, IMPORT_RECEIPT)).catch(error => {
          if (isMissing(error)) throw conflict();
          throw error;
        });
        if (existingReceipt.toString('utf8') !== receipt) throw conflict();
        for (const [name, bytes] of files) {
          const existing = await readImageFile(entry.dir, name);
          if (!existing?.equals(bytes)) throw conflict();
        }
      });
    },
  };
}
