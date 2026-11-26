import { z } from 'zod';
import { BOARD_SCOPE } from './agent-message-board';

export const boardIdSchema = z.string().regex(/^[a-f0-9]{8}$/);
const scopeSchema = z.enum(BOARD_SCOPE);
const categorySchema = z.string().trim().min(1).max(64);
const fields = {
  category: categorySchema,
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(16000),
};
export const boardPostSchema = z.strictObject({ ...fields, scope: scopeSchema.optional() });
export const boardListSchema = z.strictObject({
  scope: scopeSchema.optional(),
  category: categorySchema.optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
export const boardGetSchema = z.strictObject({ id: boardIdSchema });
const boardSourceSchema = z.strictObject({
  projectId: z.string().min(1),
  sessionId: z.string().min(1),
  viewId: z.string().min(1).optional(),
});
export const boardRecordSchema = z.strictObject({
  ...fields,
  id: boardIdSchema,
  scope: scopeSchema,
  createdAt: z.iso.datetime(),
  source: boardSourceSchema,
});
export type BoardSource = z.infer<typeof boardSourceSchema>;
export type BoardRecord = z.infer<typeof boardRecordSchema>;
export type BoardSummary = Omit<BoardRecord, 'body'>;
