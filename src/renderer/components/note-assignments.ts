// Renderer projection of the Autopilot Notes IPC. Main owns validation and authorization.
import { useCallback, useEffect, useState } from 'react';
import { NOTE_ASSIGNMENT, type NoteAssignment, type NoteAssignmentAction, type NoteAssignmentView, type WorkNoteRound } from '@shared/note-assignment';

export const assignedLabel = (assignment: NoteAssignment) => 'Assigned · ' + assignment.worker.label;

export function useNoteAssignments(projectId?: string, includeRounds = false) {
  const api = globalThis.window?.shelfApi?.autopilot;
  const enabled = typeof api?.noteAssignments === 'function' && Boolean(projectId);
  const [state, setState] = useState<{ projectId: string; assignments: NoteAssignmentView[]; rounds: WorkNoteRound[]; error: string }>();
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload(value => value + 1), []);
  useEffect(() => {
    if (!api || !enabled || !projectId) return;
    const bridge = api;
    let request = 0;
    const load = async () => {
      const current = ++request;
      try {
        const [assignments, rounds] = await Promise.all([
          bridge.noteAssignments(projectId),
          includeRounds ? bridge.noteRounds(projectId) : [],
        ]);
        const currentRounds = rounds.filter(round => assignments.some(assignment =>
          assignment.assignmentId === round.assignmentId && assignment.noteId === round.workNote.id
          && assignment.delegationId === round.delegationId && assignment.rootId === round.rootId));
        if (current === request) setState({ projectId, assignments, rounds: currentRounds, error: '' });
      } catch (failure) {
        if (current === request) setState(previous => ({
          projectId, assignments: previous?.projectId === projectId ? previous.assignments : [],
          rounds: previous?.projectId === projectId ? previous.rounds : [], error: String(failure),
        }));
      }
    };
    void load();
    const unsubscribe = window.shelfApi.notes.onChanged(load);
    return () => { ++request; unsubscribe(); };
  }, [api, enabled, projectId, includeRounds, reload]);
  const current = state?.projectId === projectId ? state : undefined;
  return { enabled, assignments: current?.assignments ?? [], rounds: current?.rounds ?? [],
    pending: enabled && !current, error: current?.error ?? '', refresh };
}

export function acceptanceIssue(assignment: NoteAssignmentView) {
  if (assignment.acceptingRevision !== undefined) return;
  if (assignment.roundActive) return NOTE_ASSIGNMENT.ERROR.ROUND_ACTIVE;
  if (!assignment.workId) return NOTE_ASSIGNMENT.ERROR.ROUND_CHANGED;
}

export function acceptanceLabel(assignment: NoteAssignment) {
  return assignment.acceptingRevision === undefined ? 'Accept & mark done' : 'Retry acceptance';
}

export async function confirmNoteAction(projectId: string, note: Pick<NoteAssignmentAction, 'id' | 'revision'> & { title: string }, assignment: NoteAssignmentView, action: NoteAssignmentAction['action']) {
  const accepting = action === NOTE_ASSIGNMENT.ACTION.ACCEPT;
  const issue = accepting && acceptanceIssue(assignment);
  if (issue) throw new Error(issue);
  const label = accepting ? acceptanceLabel(assignment) : 'Reclaim assignment';
  const prompt = accepting
    ? 'Confirm the work has been integrated. Acceptance marks this Note Done and releases its assignment.'
    : 'The Note stays Active and the worktree is kept. Reclaiming does not guarantee that the current round stops. Check the worktree before assigning it again.';
  const confirmed = await window.shelfApi.dialog.confirm(label, `${note.title || 'Untitled note'}\n${assignedLabel(assignment)}\n\n${prompt}`, label);
  if (!confirmed) return false;
  const result = await window.shelfApi.autopilot.changeNoteAssignment(projectId, { id: note.id, revision: note.revision, assignmentId: assignment.assignmentId, delegationId: assignment.delegationId, action,
    ...(accepting && assignment.workId ? { expectedWorkId: assignment.workId } : {}) });
  if (result?.ok !== true) throw new Error('Work Note assignment change could not be confirmed.');
  return true;
}
