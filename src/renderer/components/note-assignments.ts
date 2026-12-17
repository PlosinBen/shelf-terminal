// Renderer projection of the Autopilot Notes IPC. Main owns validation and authorization.
import { useCallback, useEffect, useState } from 'react';
import type { WorktreeCreatePrefill } from '@shared/worktree-child-config';

export type NoteRevision = { id: string; revision: number };
export type WorkNoteSelection = { workNote?: NoteRevision; referenceNotes?: NoteRevision[] };
export type NoteAssignment = {
  noteId: string;
  assignmentId: string;
  delegationId: string;
  worker: { label: string };
  acceptingRevision?: number;
};
export type WorkNoteRound = WorkNoteSelection & {
  assignmentId: string;
  delegationId: string;
  workId: string;
  workNote: NoteRevision;
};
export const NOTE_ACTION = { ACCEPT: 'accept', RECLAIM: 'reclaim' } as const;
type NoteAction = typeof NOTE_ACTION[keyof typeof NOTE_ACTION];
type NoteAssignmentApi = {
  noteAssignments?: (projectId: string) => Promise<NoteAssignment[]>;
  noteRounds?: (projectId: string) => Promise<WorkNoteRound[]>;
  changeNoteAssignment?: (projectId: string, input: NoteRevision & Pick<NoteAssignment, 'assignmentId' | 'delegationId'> & { action: NoteAction }) => Promise<{ ok: true }>;
};

const unavailableApi: NoteAssignmentApi = {};

export function noteAssignmentApi(): NoteAssignmentApi {
  // Older preloads (and renderer-only hosts) do not expose the assignment surface.
  return (globalThis.window?.shelfApi?.autopilot as NoteAssignmentApi | undefined) ?? unavailableApi;
}

export function workNotePrefill(prefill?: WorktreeCreatePrefill): WorkNoteSelection {
  const { workNote, referenceNotes } = (prefill ?? {}) as WorktreeCreatePrefill & WorkNoteSelection;
  return { workNote, referenceNotes };
}

export const assignedLabel = (assignment: NoteAssignment) => 'Assigned · ' + assignment.worker.label;

export function useNoteAssignments(projectId?: string, includeRounds = false) {
  const api = noteAssignmentApi();
  const enabled = Boolean(api.noteAssignments && projectId);
  const [state, setState] = useState<{ projectId: string; assignments: NoteAssignment[]; rounds: WorkNoteRound[]; error: string }>();
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload(value => value + 1), []);
  useEffect(() => {
    const list = api.noteAssignments;
    if (!enabled || !projectId || !list) return;
    let request = 0;
    const load = async () => {
      const current = ++request;
      try {
        const assignments = await list(projectId);
        const rounds = includeRounds ? await api.noteRounds?.(projectId) ?? [] : [];
        if (current === request) setState({ projectId, assignments, rounds, error: '' });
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

export async function confirmNoteAction(projectId: string, note: NoteRevision & { title: string }, assignment: NoteAssignment, action: NoteAction) {
  const change = noteAssignmentApi().changeNoteAssignment;
  if (!change) throw new Error('Work Note assignment controls are unavailable.');
  const accepting = action === NOTE_ACTION.ACCEPT;
  const label = accepting ? 'Accept & mark done' : 'Reclaim assignment';
  const prompt = accepting
    ? 'Confirm the work has been integrated. Acceptance marks this Note Done and releases its assignment.'
    : 'The Note stays Active and the worktree is kept. Reclaiming does not guarantee that the current round stops. Check the worktree before assigning it again.';
  const confirmed = await window.shelfApi.dialog.confirm(label, `${note.title || 'Untitled note'}\n${assignedLabel(assignment)}\n\n${prompt}`, label);
  if (!confirmed) return false;
  const result = await change(projectId, { id: note.id, revision: note.revision, assignmentId: assignment.assignmentId, delegationId: assignment.delegationId, action });
  if (result?.ok !== true) throw new Error('Work Note assignment change could not be confirmed.');
  return true;
}
