import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { app } from 'electron';
import { log } from '@shared/logger';
import { projectDir } from '../project-storage';
import {
  BOARD_SCOPE, RECORD_ORIGIN, type AgentRecord, type BoardRecord, type BoardSource, type BoardSummary, type UserRecord,
} from '@shared/agent-message-board';
import { boardGetSchema, boardListSchema, boardPostSchema, recordIdSchema } from '@shared/agent-message-board-schema';
import { decodeLegacyNote, encodeLegacyNote } from './legacy-note-codec';
import { decodeStoredRecord, encodeStoredRecord, shortRecordIdSchema } from './record-codec';

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const isCollision = (error: unknown) => (error as NodeJS.ErrnoException).code === 'EEXIST';
type Origin = BoardRecord['origin'];
type UserFields = Pick<UserRecord, 'title' | 'body' | 'images' | 'isDone'>;
type Located = { record: BoardRecord; file: string; encoding: 'stored' | 'legacy-note' };

export function getRecordRepository() {
  const root = app.getPath('userData');
  return createRecordRepository(path.join(root, 'agent-message-board'), id => path.join(projectDir(id), 'notes'));
}

export function createRecordRepository(
  directory: string,
  legacyNotesDir: (projectId: string) => string,
  makeId = () => randomBytes(4).toString('hex'),
) {
  const storedPath = (id: string) => path.join(directory, `${id}.json`);
  const legacyPath = (projectId: string, id: string) => path.join(legacyNotesDir(projectId), `${id}.md`);
  async function read(file: string): Promise<string | undefined> {
    try { return await fs.readFile(file, 'utf8'); }
    catch (error) { if (!isMissing(error)) throw error; }
  }
  async function names(dir: string, suffix: string) {
    try {
      return (await fs.readdir(dir, { withFileTypes: true }))
        .filter(entry => entry.isFile() && entry.name.endsWith(suffix))
        .map(entry => entry.name.slice(0, -suffix.length));
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }
  const visible = (record: BoardRecord, projectId: string) =>
    record.scope === BOARD_SCOPE.APP || record.source.projectId === projectId;

  async function readStored(id: string): Promise<BoardRecord | undefined> {
    const raw = await read(storedPath(id));
    if (raw === undefined) return undefined;
    try { return decodeStoredRecord(raw, id); }
    catch (error) { throw new Error(`Invalid stored record ${id}`, { cause: error }); }
  }

  async function locate(id: string, projectId: string): Promise<Located | undefined> {
    const validId = recordIdSchema.safeParse(id);
    if (!validId.success) return undefined;
    const record = shortRecordIdSchema.safeParse(id).success ? await readStored(id) : undefined;
    const file = legacyPath(projectId, id);
    const raw = await read(file);
    if (raw !== undefined) {
      if (record && visible(record, projectId)) throw new Error(`Ambiguous record ID ${id}`);
      return { record: decodeLegacyNote(raw, id, projectId), file, encoding: 'legacy-note' };
    }
    return record && visible(record, projectId) ? { record, file: storedPath(id), encoding: 'stored' } : undefined;
  }

  // Write before publishing. A failed write cannot replace an earlier successful record.
  async function write(file: string, content: string, replace: boolean): Promise<void> {
    const temporary = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
      if (replace) await fs.rename(temporary, file);
      else await fs.link(temporary, file);
    } finally {
      await fs.rm(temporary, { force: true }).catch(error =>
        log.warn('record-repository', `Failed to remove temporary record ${path.basename(temporary)}`, error));
    }
  }

  async function publish<T extends BoardRecord>(create: (id: string, timestamp: string) => T): Promise<T> {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 8; attempt++) {
      const id = shortRecordIdSchema.parse(makeId());
      const record = create(id, new Date().toISOString());
      if (await read(legacyPath(record.source.projectId, id)) !== undefined) continue;
      try {
        await write(storedPath(id), encodeStoredRecord(record), false);
        return record;
      } catch (error) {
        if (!isCollision(error)) throw error;
      }
    }
    throw new Error('Could not allocate a unique record ID');
  }

  async function readRecords(projectId: string, scope: BoardRecord['scope'], origin?: Origin): Promise<BoardRecord[]> {
    const rows: BoardRecord[] = [];
    for (const id of await names(directory, '.json')) {
      if (!shortRecordIdSchema.safeParse(id).success) continue;
      const record = await readStored(id);
      if (record?.scope === scope && visible(record, projectId) && (origin === undefined || record.origin === origin)) rows.push(record);
    }
    if (scope === BOARD_SCOPE.PROJECT && origin !== RECORD_ORIGIN.AGENT) {
      const ids = new Set(rows.map(record => record.id));
      for (const id of await names(legacyNotesDir(projectId), '.md')) {
        if (!recordIdSchema.safeParse(id).success) continue;
        const raw = await read(legacyPath(projectId, id));
        if (raw === undefined) continue;
        if (ids.has(id)) throw new Error(`Ambiguous record ID ${id}`);
        rows.push(decodeLegacyNote(raw, id, projectId));
      }
    }
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }

  async function locateUser(projectId: string, id: string) {
    const located = await locate(id, projectId);
    return located?.record.origin === RECORD_ORIGIN.USER ? { ...located, record: located.record } : undefined;
  }

  return {
    async post(input: unknown, source: BoardSource): Promise<{ id: string }> {
      const { scope = BOARD_SCOPE.PROJECT, ...fields } = boardPostSchema.parse(input);
      const record = await publish<AgentRecord>((id, now) => ({
        ...fields, id, scope, source, origin: RECORD_ORIGIN.AGENT, createdAt: now, updatedAt: now,
      }));
      return { id: record.id };
    },
    async get(input: unknown, projectId: string, origin?: Origin): Promise<BoardRecord> {
      const { id } = boardGetSchema.parse(input);
      const result = await locate(id, projectId);
      if (!result || (origin !== undefined && result.record.origin !== origin)) throw new Error('Board message not found');
      return result.record;
    },
    async list(input: unknown, projectId: string, origin?: Origin): Promise<BoardSummary[]> {
      const { scope = BOARD_SCOPE.PROJECT, category, limit = 30 } = boardListSchema.parse(input);
      const records = await readRecords(projectId, scope, origin);
      return records.filter(record => category === undefined || record.category === category).slice(0, limit)
        .map(({ body: _body, ...summary }) => summary);
    },
    createUser(projectId: string, fields: UserFields): Promise<UserRecord> {
      return publish<UserRecord>((id, now) => ({
        ...fields, id, scope: BOARD_SCOPE.PROJECT, origin: RECORD_ORIGIN.USER,
        source: { projectId }, category: 'note', createdAt: now, updatedAt: now,
      }));
    },
    async getUser(projectId: string, id: string): Promise<UserRecord | null> {
      return (await locateUser(projectId, id))?.record ?? null;
    },
    async listUser(projectId: string): Promise<UserRecord[]> {
      return (await readRecords(projectId, BOARD_SCOPE.PROJECT, RECORD_ORIGIN.USER))
        .filter((record): record is UserRecord => record.origin === RECORD_ORIGIN.USER);
    },
    async updateUser(projectId: string, id: string, patch: Partial<UserFields>): Promise<UserRecord | null> {
      const located = await locateUser(projectId, id);
      if (!located) return null;
      const next = { ...located.record, ...patch, updatedAt: new Date().toISOString() };
      const encoded = located.encoding === 'legacy-note' ? encodeLegacyNote(next) : encodeStoredRecord(next);
      await write(located.file, encoded, true);
      return next;
    },
    async deleteUser(projectId: string, id: string): Promise<boolean> {
      const located = await locateUser(projectId, id);
      if (!located) return false;
      await fs.rm(located.file, { force: true });
      return true;
    },
    async removeProject(projectId: string): Promise<void> {
      for (const id of await names(directory, '.json')) {
        if (!shortRecordIdSchema.safeParse(id).success) continue;
        const record = await readStored(id);
        if (record?.scope === BOARD_SCOPE.PROJECT && record.source.projectId === projectId) await fs.rm(storedPath(id), { force: true });
      }
    },
  };
}
