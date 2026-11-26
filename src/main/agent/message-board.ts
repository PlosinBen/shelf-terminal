import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { app } from 'electron';
import { log } from '@shared/logger';
import { BOARD_SCOPE, type BoardSource, type BoardRecord, type BoardSummary } from '@shared/agent-message-board';
import {
  boardGetSchema, boardIdSchema, boardListSchema, boardPostSchema, boardRecordSchema,
} from '@shared/agent-message-board-schema';

export function getMessageBoard() {
  return createMessageBoard(path.join(app.getPath('userData'), 'agent-message-board'));
}

/** Each post is a separate immutable record. Publish a complete file without overwriting an existing ID. */
export function createMessageBoard(directory: string, makeId = () => randomBytes(4).toString('hex')) {
  const fileFor = (id: string) => path.join(directory, `${id}.json`);
  async function read(id: string): Promise<BoardRecord | undefined> {
    let content: string;
    try {
      content = await fs.readFile(fileFor(id), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    try {
      const record = boardRecordSchema.parse(JSON.parse(content));
      if (record.id !== id) throw new Error('Mismatched ID');
      return record;
    } catch {
      throw new Error(`Invalid board record ${id}`);
    }
  }

  return {
    async post(input: unknown, source: BoardSource): Promise<{ id: string }> {
      const { scope = BOARD_SCOPE.PROJECT, ...fields } = boardPostSchema.parse(input);
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      for (let attempt = 0; attempt < 8; attempt++) {
        const id = boardIdSchema.parse(makeId());
        const record = boardRecordSchema.parse({ ...fields, id, scope, source, createdAt: new Date().toISOString() });
        const temporary = path.join(directory, `.${randomUUID()}.tmp`);
        try {
          await fs.writeFile(temporary, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
          await fs.link(temporary, fileFor(id));
          return { id };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        } finally {
          await fs.rm(temporary, { force: true }).catch(error => {
            log.warn('agent-board', `Could not remove temporary file for id=${id}: ${String(error)}`);
          });
        }
      }
      throw new Error('Could not allocate a unique board message ID');
    },
    async get(input: unknown, projectId: string): Promise<BoardRecord> {
      const { id } = boardGetSchema.parse(input);
      const record = await read(id);
      if (!record || (record.scope === BOARD_SCOPE.PROJECT && record.source.projectId !== projectId)) {
        throw new Error('Board message not found');
      }
      return record;
    },
    async list(input: unknown, projectId: string): Promise<BoardSummary[]> {
      const { scope = BOARD_SCOPE.PROJECT, category, limit = 30 } = boardListSchema.parse(input);
      let names: string[];
      try {
        names = await fs.readdir(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      const matches: BoardSummary[] = [];
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const id = name.slice(0, -5);
        if (!boardIdSchema.safeParse(id).success) continue;
        const record = await read(id);
        if (!record || record.scope !== scope) continue;
        if (scope === BOARD_SCOPE.PROJECT && record.source.projectId !== projectId) continue;
        if (category !== undefined && record.category !== category) continue;
        const { body: _body, ...summary } = record;
        matches.push(summary);
      }
      return matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)).slice(0, limit);
    },
  };
}
