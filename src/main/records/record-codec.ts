import { SCHEMA_VERSION_KEY, VersionedDocumentError, VersionedFile } from '../storage/versioned-file';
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
const recordSchema = z.discriminatedUnion('origin', [user, agent]);
const current = z.strictObject({ [SCHEMA_VERSION_KEY]: z.literal(VERSION), record: recordSchema });

function checkId(record: BoardRecord, id: string): BoardRecord {
  if (record.id !== id) throw new VersionedDocumentError('schema', 'Record ID does not match its filename', 'record.id');
  return record;
}

export const recordFile = new VersionedFile<BoardRecord, BoardRecord, string>({
  version: VERSION,
  payloadKey: 'record',
  decode(envelope, _version, id) {
    const parsed = current.safeParse(envelope);
    if (!parsed.success) throw new VersionedDocumentError('schema', parsed.error.message);
    return checkId(parsed.data.record, id);
  },
  migrateUnversioned(value, id) {
    const parsed = legacyBoard.safeParse(value);
    if (!parsed.success) throw new VersionedDocumentError('schema', parsed.error.message);
    const previous = parsed.data;
    return checkId({ ...previous, origin: RECORD_ORIGIN.AGENT, updatedAt: previous.createdAt }, id);
  },
  encode: record => recordSchema.parse(record),
});
