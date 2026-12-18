import { z } from 'zod';
import { recordIdSchema } from './agent-message-board-schema';

export const noteRevisionSchema = z.object({
  id: recordIdSchema,
  revision: z.number().int().positive(),
}).strict();

export const workNoteFields = {
  workNote: noteRevisionSchema.optional(),
  referenceNotes: z.array(noteRevisionSchema).optional(),
};
export const workNoteSelectionSchema = z.object(workNoteFields);
export type WorkNoteSelection = z.infer<typeof workNoteSelectionSchema>;

const view = z.object({ projectId: z.string().min(1), agentViewId: z.string().min(1) });
export const noteAssignmentSchema = z.object({
  rootId: z.string().min(1), noteId: noteRevisionSchema.shape.id, taskId: z.string().min(1),
  assignmentId: z.string().min(1),
  delegationId: z.string().min(1), parent: view, worker: view.extend({ label: z.string() }),
  acceptingRevision: noteRevisionSchema.shape.revision.optional(),
});
export type NoteAssignment = z.infer<typeof noteAssignmentSchema>;

export type NoteAssignmentView = NoteAssignment & { workId?: string; roundActive: boolean };

export const workNoteRoundSchema = noteAssignmentSchema.omit({ noteId: true, acceptingRevision: true }).extend({
  workId: z.string().min(1), workNote: noteRevisionSchema, referenceNotes: z.array(noteRevisionSchema),
});
export type WorkNoteRound = z.infer<typeof workNoteRoundSchema>;

export const NOTE_ASSIGNMENT = {
  ERROR: { ROUND_ACTIVE: 'Work Note round is still running.', ROUND_CHANGED: 'Work Note round changed. Review the latest work before accepting.' },
  STATUS: { ASSIGNED: 'assigned' },
  ACTION: { RECLAIM: 'reclaim', ACCEPT: 'accept' },
  OP: { CHANGE: 'autopilot.change_note_assignment' },
  TOOL: { CHANGE: 'shelf_change_note_assignment' },
} as const;
export const noteAssignmentActionSchema = noteRevisionSchema.extend({
  delegationId: z.string().min(1),
  assignmentId: noteAssignmentSchema.shape.assignmentId,
  action: z.enum(NOTE_ASSIGNMENT.ACTION),
  expectedWorkId: z.string().min(1).optional(),
});
export type NoteAssignmentAction = z.infer<typeof noteAssignmentActionSchema>;
