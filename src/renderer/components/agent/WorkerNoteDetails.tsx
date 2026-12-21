import { useRef, useState } from 'react';
import type { RootMarkdownNoteSummary } from '@shared/markdown-note';
import { PanelActionBar, PanelButton } from '../PanelContent';
import { acceptanceIssue, acceptanceLabel, confirmNoteAction } from '../note-assignments';
import { NOTE_ASSIGNMENT, type NoteAssignmentView, type NoteAssignmentAction } from '@shared/note-assignment';
import { WorkNoteLink } from '../WorkNoteLinks';

export function WorkerNoteDetails({ projectId, assignments, notes, refresh }: {
  projectId: string;
  assignments: NoteAssignmentView[];
  notes: readonly RootMarkdownNoteSummary[];
  refresh: () => void;
}) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const changeInFlight = useRef(false);
  const group = useRef<HTMLDivElement>(null);
  async function change(assignment: NoteAssignmentView, action: NoteAssignmentAction['action']) {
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
      group.current?.focus({ preventScroll: true });
    }
  }

  const currentRounds = assignments.map(assignment => ({
    assignment,
    note: notes.find(note => note.id === assignment.noteId),
    issue: acceptanceIssue(assignment),
  }));
  return <div ref={group} tabIndex={-1}>
    {error && <div role="alert">{error}</div>}
    {currentRounds.map(({ assignment, note, issue }) => <div className="autopilot-note-detail" key={assignment.assignmentId}>
      {note && !note.isDone ? <WorkNoteLink projectId={projectId} assignment={assignment} title={note.title || 'Untitled note'} tabIndex={-1} />
        : <strong>{note?.title || assignment.noteId}</strong>}
      {assignment.acceptingRevision !== undefined && <small>Acceptance is pending.</small>}
      {issue && <small id={'work-note-issue-' + assignment.assignmentId} role="status">{issue}</small>}
      <PanelActionBar>
        <PanelButton variant="secondary" disabled={pending || !note || !!issue} aria-describedby={issue ? 'work-note-issue-' + assignment.assignmentId : undefined}
          onClick={() => change(assignment, NOTE_ASSIGNMENT.ACTION.ACCEPT)}>{acceptanceLabel(assignment)}</PanelButton>
        <PanelButton disabled={pending || !note || note.isDone}
          onClick={() => change(assignment, NOTE_ASSIGNMENT.ACTION.RECLAIM)}>Reclaim assignment</PanelButton>
      </PanelActionBar>
    </div>)}
  </div>;
}
