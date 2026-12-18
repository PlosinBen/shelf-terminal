import { useStore } from '../store';
import { noteSourceDetails } from './notes-data';
import { useId, useRef, useState } from 'react';
import type { RootMarkdownNoteSummary } from '@shared/markdown-note';
import { PanelActionBar, PanelButton } from './PanelContent';
import { NoteDetails } from './NotesList';
import { assignedLabel } from './note-assignments';
import type { NoteAssignmentView, WorkNoteSelection } from '@shared/note-assignment';

export function WorkNotePicker({ projectId, notes, assignments, selection, onChange, onAdded, onSavingChange, disabled }: {
  projectId: string;
  notes: RootMarkdownNoteSummary[];
  assignments: NoteAssignmentView[];
  selection: WorkNoteSelection;
  onChange: (selection: WorkNoteSelection) => void;
  onAdded: (note: RootMarkdownNoteSummary) => void;
  disabled: boolean;
  onSavingChange: (saving: boolean) => void;
}) {
  const { projects } = useStore();
  const [open, setOpen] = useState<'work' | 'reference'>();
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const radioGroup = useId();
  const workButton = useRef<HTMLButtonElement>(null);
  const refs = selection.referenceNotes ?? [];
  const work = notes.find(note => note.id === selection.workNote?.id);
  const locked = disabled || saving;

  async function addNote() {
    const value = title.trim();
    if (!value || locked) return;
    setSaving(true);
    onSavingChange(true);
    setError('');
    try {
      const created = await window.shelfApi.notes.quickCreate(projectId, '# ' + value.replace(/[\r\n]+/g, ' '));
      if (!created) throw new Error('Work Note could not be created.');
      const note = await window.shelfApi.notes.getRoot(projectId, created.id);
      if (!note || note.isDone) throw new Error('The new Work Note could not be selected.');
      const { body, ...summary } = note;
      onAdded({ ...summary, excerpt: body });
      onChange({ ...selection, workNote: { id: note.id, revision: note.revision } });
      setAdding(false);
      setTitle('');
      setOpen(undefined);
      workButton.current?.focus();
    } catch (failure) {
      setError(String(failure));
    } finally {
      setSaving(false);
      onSavingChange(false);
    }
  }

  function choices(reference: boolean) {
    return <div className="worktree-note-list">
      {notes.filter(note => reference || !note.isDone).map(note => {
        const assignment = assignments.find(item => item.noteId === note.id);
        const selectedReference = refs.find(ref => ref.id === note.id);
        const selected = reference ? selectedReference : selection.workNote?.id === note.id ? selection.workNote : undefined;
        const reason = reference ? (selection.workNote?.id === note.id ? 'Selected as work Note' : '')
          : assignment ? assignedLabel(assignment) : selectedReference ? 'Selected as a reference' : '';
        return <label key={note.id} className="worktree-note-row">
          <input type={reference ? 'checkbox' : 'radio'} name={reference ? undefined : radioGroup}
            disabled={locked || !!reason} checked={selected?.revision === note.revision}
            onChange={event => {
              const snapshot = { id: note.id, revision: note.revision };
              if (reference) onChange({ ...selection, referenceNotes: event.target.checked
                ? [...refs.filter(ref => ref.id !== note.id), snapshot] : refs.filter(ref => ref.id !== note.id) });
              else onChange({ ...selection, workNote: snapshot });
            }} />
          <span className="worktree-note-row-main">
            <span className="worktree-note-title">{note.title || 'Untitled note'}</span>
            <NoteDetails note={{ ...note, ...noteSourceDetails(note.source, projects), assignment }} />
            {!assignment && !note.isDone && <small>Active</small>}
            {reason && <small>{assignment && !reference ? 'Already assigned to another worker' : reason}</small>}
            {selected && selected.revision !== note.revision && <small>Changed since selection. Select the current revision.</small>}
          </span>
        </label>;
      })}
    </div>;
  }

  return <section className="worktree-note-picker worktree-project-notes" aria-label="Work and reference Notes">
    <PanelActionBar className="worktree-project-note-heading">
      <strong>Work Note · Required</strong>
      <PanelButton ref={workButton} aria-expanded={open === 'work'} disabled={disabled}
        onClick={() => { if (!saving) setOpen(open === 'work' ? undefined : 'work'); }}>{selection.workNote ? 'Change Work Note' : 'Select Work Note'}</PanelButton>
    </PanelActionBar>
    {selection.workNote && <span className="worktree-note-title">{work?.title || (work ? 'Untitled note' : 'Selected Work Note is unavailable')}</span>}
    {work && <NoteDetails note={{ ...work, ...noteSourceDetails(work.source, projects), assignment: assignments.find(item => item.noteId === work.id) }} />}
    {open === 'work' && <>
      <PanelActionBar><PanelButton disabled={locked} onClick={() => setAdding(!adding)}>+ New Work Note</PanelButton></PanelActionBar>
      {adding && <PanelActionBar>
        <input className="worktree-input" aria-label="New Work Note title" maxLength={300} value={title} disabled={locked} onChange={event => setTitle(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void addNote(); } }} />
        <PanelButton disabled={locked || !title.trim()} onClick={addNote}>Create &amp; select</PanelButton>
      </PanelActionBar>}
      {choices(false)}
      {!notes.some(note => !note.isDone) && <span className="worktree-note-empty">No Active Notes</span>}
    </>}
    {error && <div role="alert">{error}</div>}
    <PanelActionBar className="worktree-project-note-heading">
      <strong>Reference Notes · Optional</strong>
      <PanelButton aria-expanded={open === 'reference'} disabled={disabled}
        onClick={() => { if (!saving) setOpen(open === 'reference' ? undefined : 'reference'); }}>Select Reference Notes</PanelButton>
    </PanelActionBar>
    {refs.map(ref => <PanelActionBar key={ref.id}>
      <span className="worktree-note-title">{notes.find(note => note.id === ref.id)?.title || 'Reference Note'}</span>
      <PanelButton disabled={locked} aria-label={'Remove reference: ' + (notes.find(note => note.id === ref.id)?.title || ref.id)}
        onClick={() => onChange({ ...selection, referenceNotes: refs.filter(item => item.id !== ref.id) })}>Remove</PanelButton>
    </PanelActionBar>)}
    {open === 'reference' && choices(true)}
  </section>;
}
