import { BOARD_SCOPE, RECORD_ORIGIN, type BoardRecord, type BoardSource } from '@shared/agent-message-board';
import { boardGetSchema, boardListSchema, boardPostSchema } from '@shared/agent-message-board-schema';
import type { MarkdownNote } from '@shared/markdown-note';
import { getRecordRepository } from './repository';
import { getRootNotes } from './root-notes';
import type { ResolveNotesActor } from './note-assignment-access';

function boardRecord(note: MarkdownNote): BoardRecord {
  const { rootProjectId: _root, revision: _revision, ...fields } = note;
  const scope = BOARD_SCOPE.PROJECT;
  if (fields.origin === RECORD_ORIGIN.USER) return { ...fields, origin: fields.origin, scope };
  const { images: _images, isDone: _done, ...agent } = fields;
  const { projectId, sessionId, viewId } = agent.source;
  if (!sessionId) throw new Error('Agent Note is missing its creating session');
  return { ...agent, origin: fields.origin, scope, source: { projectId, sessionId, ...(viewId ? { viewId } : {}) } };
}

export async function postBoardRecord(input: unknown, source: BoardSource, resolveActor: ResolveNotesActor) {
  const { scope, ...fields } = boardPostSchema.parse(input);
  if (scope === BOARD_SCOPE.APP) throw new Error('App Board records are read-only');
  const { id } = await getRootNotes().createAgent(source, fields, resolveActor);
  return { id };
}

export async function listBoardRecords(input: unknown, projectId: string, origin?: BoardRecord['origin']) {
  const { scope = BOARD_SCOPE.PROJECT, category, limit = 30 } = boardListSchema.parse(input);
  if (scope === BOARD_SCOPE.APP) return getRecordRepository().list(input, projectId, origin);
  return (await getRootNotes().list(projectId))
    .filter(note => (category === undefined || category === note.category) && (origin === undefined || origin === note.origin))
    .slice(0, limit).map(note => {
      const { body: _body, ...summary } = boardRecord(note);
      return summary;
    });
}

export async function getBoardRecord(input: unknown, projectId: string, origin?: BoardRecord['origin']) {
  const { id } = boardGetSchema.parse(input);
  const app = await getRecordRepository().getApp(id);
  const note = app ?? await getRootNotes().get(projectId, id);
  if (!note || (origin !== undefined && origin !== note.origin)) throw new Error('Board message not found');
  return 'scope' in note ? note : boardRecord(note);
}
