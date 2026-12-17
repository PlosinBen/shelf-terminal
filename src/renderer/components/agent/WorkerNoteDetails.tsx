import { useEffect, useRef, useState } from 'react';
import type { RootMarkdownNoteSummary } from '@shared/markdown-note';
import { PanelActionBar, PanelButton, StatusBadge } from '../PanelContent';
import { acceptanceLabel, assignedLabel, confirmNoteAction } from '../note-assignments';
import { NOTE_ASSIGNMENT, type NoteAssignment, type NoteAssignmentAction, type WorkNoteRound } from '@shared/note-assignment';

export function WorkerNoteDetails({ projectId, assignments, rounds, running, refresh }: {
  projectId: string;
  assignments: NoteAssignment[];
  rounds: WorkNoteRound[];
  running: boolean;
  refresh: () => void;
}) {
  const [notes, setNotes] = useState<RootMarkdownNoteSummary[]>([]);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const changeInFlight = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let request = 0;
    const load = async () => {
      const current = ++request;
      try {
        const rows = await window.shelfApi.notes.listRoot(projectId);
        if (current === request) setNotes(rows);
      } catch (failure) {
        if (current === request) setError(String(failure));
      }
    };
    void load();
    const unsubscribe = window.shelfApi.notes.onChanged(load);
    return () => { ++request; unsubscribe(); };
  }, [projectId]);

  const titleFor = (id: string) => notes.find(note => note.id === id)?.title || id;
  async function change(assignment: NoteAssignment, action: NoteAssignmentAction['action']) {
    if (changeInFlight.current) return;
    changeInFlight.current = true;
    setPending(true);
    setError('');
    try {
      const [note, latest] = await Promise.all([
        window.shelfApi.notes.getRoot(projectId, assignment.noteId),
        window.shelfApi.autopilot.noteAssignments(projectId),
      ]);
      const current = latest?.find(item => item.noteId === assignment.noteId && item.delegationId === assignment.delegationId
        && item.assignmentId === assignment.assignmentId);
      if (!note || !current) throw new Error('Work Note assignment changed. Review its current state.');
      await confirmNoteAction(projectId, note, current, action);
    } catch (failure) {
      setError(String(failure));
    } finally {
      refresh();
      changeInFlight.current = false;
      setPending(false);
      heading.current?.focus();
    }
  }

  const currentRounds = assignments.map(assignment => ({
    assignment,
    latest: rounds.find(round => round.assignmentId === assignment.assignmentId),
    note: notes.find(note => note.id === assignment.noteId),
  }));
  return <>
    <h4 ref={heading} tabIndex={-1} className="autopilot-note-heading">Work Notes</h4>
    {error && <div role="alert">{error}</div>}
    {currentRounds.map(({ assignment, latest, note }) => <div className="autopilot-note-detail" key={assignment.assignmentId}>
      <strong>{titleFor(assignment.noteId)}</strong>
      <StatusBadge className="notes-assigned-badge">{assignedLabel(assignment)}</StatusBadge>
      {!!latest?.referenceNotes?.length && <div>References · {latest.referenceNotes.map(note => titleFor(note.id)).join(' · ')}</div>}
      {assignment.acceptingRevision !== undefined && <small>Acceptance is pending.</small>}
      <PanelActionBar>
        <PanelButton disabled={pending || !note || (running && assignment.acceptingRevision === undefined)}
          onClick={() => change(assignment, NOTE_ASSIGNMENT.ACTION.ACCEPT)}>{acceptanceLabel(assignment)}</PanelButton>
        <PanelButton variant="danger" disabled={pending || !note || note.isDone}
          onClick={() => change(assignment, NOTE_ASSIGNMENT.ACTION.RECLAIM)}>Reclaim assignment</PanelButton>
      </PanelActionBar>
    </div>)}
  </>;
}
