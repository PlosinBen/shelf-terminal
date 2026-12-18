import { z } from 'zod';
import { recordIdSchema } from './agent-message-board-schema';
import { MARKDOWN_NOTE_BODY_LIMIT } from './markdown-note';

const category = z.string().trim().min(1).max(64);
const title = z.string().max(200);
const body = z.string().max(MARKDOWN_NOTE_BODY_LIMIT);
const line = z.number().int().positive();
const edit = z.union([
  body,
  z.strictObject({ kind: z.literal('append'), text: body }),
  z.strictObject({ kind: z.literal('replace'), search: body.min(1), replacement: body }),
]);

export const noteToolArgs = {
  LIST: z.strictObject({
    category: z.union([category, z.array(category).min(1).max(32)]).optional(),
    isDone: z.boolean().optional(),
    limit: z.number().int().min(1).max(100).optional(),
    textContains: z.string().min(1).max(256).regex(/\S/, 'Expected a non-blank search phrase').optional(),
  }),
  GET: z.strictObject({ id: recordIdSchema, startLine: line.optional(), endLine: line.optional() }),
  CREATE: z.strictObject({ category: category.optional(), title, body, isDone: z.boolean().optional() }),
  UPDATE: z.strictObject({
    id: recordIdSchema, expectedRevision: z.number().int().positive(),
    title: title.optional(), body: edit.optional(), isDone: z.boolean().optional(),
  }),
};
