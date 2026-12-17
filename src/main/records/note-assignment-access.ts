import { sameAgentView, type AgentViewRef } from '@shared/agent-delegation';
import type { MarkdownNoteUpdate } from '@shared/markdown-note';
import type { NoteAssignment as StoredNoteAssignment } from '@shared/note-assignment';

export type NoteAssignment = Pick<StoredNoteAssignment, 'assignmentId' | 'delegationId' | 'parent' | 'acceptingRevision'>
  & { worker: AgentViewRef & Partial<Pick<StoredNoteAssignment['worker'], 'label'>> };

export interface SubmittedNoteBinding {
  rootId: string;
  noteId: string;
  assignmentId: string;
}

export interface NoteSubmission {
  delegationId: string;
  workId?: string;
  workNoteRevision?: number;
}

export type NotesActor =
  | { kind: 'user' }
  | { kind: 'parent' | 'worker' | 'consultant'; view: AgentViewRef };

export type ResolveNotesActor = () => NotesActor;

export function requireNoteEditor(actor: NotesActor): void {
  if (actor.kind === 'consultant') throw new Error('Consultants have read-only Notes access');
}

export function requireNoteUpdate(actor: NotesActor, assignment: NoteAssignment | undefined, patch: MarkdownNoteUpdate): void {
  requireNoteEditor(actor);
  if (!assignment) return;
  if (assignment.acceptingRevision !== undefined) throw new Error('Work Note acceptance is pending');
  if (patch.isDone === true) throw new Error('Complete assigned notes through assignment acceptance');
  if (actor.kind === 'user') return;
  if (actor.kind === 'worker' && sameAgentView(actor.view, assignment.worker)) return;
  if (actor.kind === 'parent' && sameAgentView(actor.view, assignment.parent)
    && typeof patch.body === 'object' && patch.body?.kind === 'append'
    && Object.keys(patch).every(key => key === 'body' || key === 'expectedRevision')) return;
  throw new Error('Only the assigned Worker may edit this note. The assigned Parent may append text.');
}

export function requireNoteImageWriter(actor: NotesActor, assignment: NoteAssignment | undefined): void {
  requireNoteEditor(actor);
  if (assignment?.acceptingRevision !== undefined) throw new Error('Work Note acceptance is pending');
  if (!assignment || actor.kind === 'user' || (actor.kind === 'worker' && sameAgentView(actor.view, assignment.worker))) return;
  throw new Error('Only the user or assigned Worker may attach images to this note');
}

export function staleNoteSubmission(): never {
  throw new Error('Work Note or assignment changed. Re-read the current Work Note and submit with its revision.');
}
