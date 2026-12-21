import { useEffect, useState } from 'react';
import type { RootMarkdownNoteSummary } from '@shared/markdown-note';
import type { NoteAssignmentView } from '@shared/note-assignment';
import { openWorkNote } from '../work-note-navigation';
import { DetailPopover } from './RightPanelDetail';
import { useNoteAssignments } from './note-assignments';
import { FileIcon } from './icons';

export function useWorkNoteSummaries(projectId?: string) {
  const [state, setState] = useState<{ projectId: string; notes: RootMarkdownNoteSummary[]; error?: string }>();
  useEffect(() => {
    if (!projectId) return;
    let generation = 0;
    const load = async () => {
      const request = ++generation;
      try {
        const notes = await window.shelfApi.notes.listRoot(projectId);
        if (generation === request) setState({ projectId, notes });
      } catch (error) {
        if (generation === request) setState({ projectId, notes: [], error: String(error) });
      }
    };
    void load();
    const unsubscribe = window.shelfApi.notes.onChanged(load);
    return () => { ++generation; unsubscribe(); };
  }, [projectId]);
  return state?.projectId === projectId ? state : undefined;
}

export function useWorkerWorkNotes(projectId: string | undefined, delegationIds: readonly string[]) {
  const assignments = useNoteAssignments(projectId);
  const summaries = useWorkNoteSummaries(projectId);
  const error = assignments.error || summaries?.error;
  const notes = error ? [] : assignments.assignments.flatMap(assignment => {
    if (!delegationIds.includes(assignment.delegationId)) return [];
    const note = summaries?.notes.find(row => row.id === assignment.noteId && !row.isDone);
    return note ? [{ assignment, title: note.title || 'Untitled note' }] : [];
  });
  return { notes, error };
}

export function WorkNoteLink({ projectId, assignment, title, showIcon, tabIndex }: {
  projectId: string; assignment: NoteAssignmentView; title: string; showIcon?: boolean; tabIndex?: number;
}) {
  return <button type="button" className="work-note-link" title={title} tabIndex={tabIndex} onClick={() => void openWorkNote(projectId, assignment)}>
    {showIcon && <FileIcon size={13} />}
    <span className="work-note-title truncate">{title}</span><span aria-hidden="true">↗</span>
  </button>;
}

export function DelegationNoteLinks({ projectId, delegationId }: { projectId: string; delegationId: string }) {
  const { notes } = useWorkerWorkNotes(projectId, [delegationId]);
  if (!notes.length) return null;
  const label = notes.length + ' Work Notes';
  return <div className="delegation-note-links">
    {notes.length === 1 ? <WorkNoteLink projectId={projectId} {...notes[0]} showIcon />
      : <DetailPopover label={label} focusFirst trigger={<span className="work-note-link">
        <FileIcon size={13} /><span>{label}</span><span aria-hidden="true">⌄</span>
      </span>}>
        {close => notes.map(({ title, assignment }) => <button type="button" key={assignment.assignmentId} className="work-note-choice"
          onClick={() => { close(); void openWorkNote(projectId, assignment); }}>{title}</button>)}
      </DetailPopover>}
  </div>;
}
