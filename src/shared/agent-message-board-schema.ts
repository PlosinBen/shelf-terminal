import { z } from 'zod';
import { BOARD_SCOPE } from './agent-message-board';

export const recordIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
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
export const boardGetSchema = z.strictObject({ id: recordIdSchema });
