import { z } from 'zod';
import { BOARD_SCOPE, RECORD_ORIGIN, type BoardRecord } from '@shared/agent-message-board';
import { isSafeFilename } from './legacy-note-codec';

const VERSION = 1;
export const shortRecordIdSchema = z.string().regex(/^[a-f0-9]{8}$/);
const sourceFields = { projectId: z.string().min(1) };
const agentSource = z.strictObject({
  ...sourceFields,
  sessionId: z.string().min(1),
  viewId: z.string().min(1).optional(),
});
const base = {
  id: shortRecordIdSchema,
  category: z.string(),
  title: z.string(),
  body: z.string(),
  createdAt: z.iso.datetime(),
};
const legacyBoard = z.strictObject({ ...base, scope: z.enum(BOARD_SCOPE), source: agentSource });
const agent = legacyBoard.extend({ origin: z.literal(RECORD_ORIGIN.AGENT), updatedAt: z.iso.datetime() });
const user = z.strictObject({
  ...base, updatedAt: z.iso.datetime(), origin: z.literal(RECORD_ORIGIN.USER), scope: z.literal(BOARD_SCOPE.PROJECT),
  source: z.strictObject(sourceFields), isDone: z.boolean(), images: z.array(z.string().refine(isSafeFilename)),
});
const current = z.strictObject({ schemaVersion: z.literal(VERSION), record: z.discriminatedUnion('origin', [user, agent]) });

export function decodeStoredRecord(raw: string, id: string): BoardRecord {
  const data: unknown = JSON.parse(raw);
  let record: BoardRecord;
  if (data && typeof data === 'object' && 'schemaVersion' in data) {
    if (data.schemaVersion !== VERSION) throw new Error('Unsupported record schema version');
    record = current.parse(data).record;
  } else {
    const previous = legacyBoard.parse(data);
    record = { ...previous, origin: RECORD_ORIGIN.AGENT, updatedAt: previous.createdAt };
  }
  if (record.id !== id) throw new Error('Record ID does not match its filename');
  return record;
}

export function encodeStoredRecord(record: BoardRecord): string {
  return JSON.stringify(current.parse({ schemaVersion: VERSION, record }));
}
