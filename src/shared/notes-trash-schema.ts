import { z } from 'zod';
import { recordIdSchema } from './agent-message-board-schema';
import type { NoteTrashTarget } from './notes-trash';

export const noteTrashTargetSchema = z.strictObject({
  id: recordIdSchema,
  expectedRevision: z.number().int().positive(),
}) satisfies z.ZodType<NoteTrashTarget>;
