import type { RootMarkdownNoteSummary } from '@shared/markdown-note';
import { PanelActionBar, PanelButton, PanelEmptyState } from './PanelContent';
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { useStore, closeRightSidebar, registerRightPanelExit } from '../store';
import { NotesList } from './NotesList';
import { NoteEditor, type NoteEditorHandle } from './NoteEditor';
import type { NoteMeta, Filter } from './notes-types';
import { RightPanel } from './RightPanel';
import { AgentBoard } from './AgentBoard';
import { moveMenuFocus } from '../utils/renderer-overlay';
import { tabFieldScope } from '../utils/workspace-tab';

export function NotesView() {
  const { projects, activeProjectIndex } = useStore();
  const project = projects[activeProjectIndex];
  const projectId = project?.id;

  const [notes, setNotes] = useState<NoteMeta[]>([]);
  const [doneNotes, setDoneNotes] = useState<RootMarkdownNoteSummary[]>([]);
  const [filter, setFilter] = useState<Filter>('active');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [boardOpen, setBoardOpen] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);
  // Imperative handle on the active editor so the Back button (and the Done
  // auto-close path) can run editor-side close logic — apply title fallback,
  // delete-if-empty, flush any pending save — before the editor unmounts.
  const editorRef = useRef<NoteEditorHandle | null>(null);

  // Load list when project changes
  useEffect(() => {
    if (!projectId) {
      setNotes([]);
      setDoneNotes([]);
      setActiveId(null);
      return;
    }
    let current = true;
    setNotes([]);
    setDoneNotes([]);
    setNotesError(null);
    setActiveId(null);
    void Promise.all([window.shelfApi.notes.list(projectId), window.shelfApi.notes.listRoot(projectId)]).then(([list, root]) => {
      if (current) {
        setNotes(list);
        setDoneNotes(root.filter(note => note.isDone));
      }
    }).catch(error => {
      if (current) setNotesError(String(error));
    });
    return () => { current = false; };
  }, [projectId]);

  // Refresh list helper
  const refreshList = useCallback(async (clearError = true) => {
    if (!projectId) return;
    try {
      const [list, root] = await Promise.all([window.shelfApi.notes.list(projectId), window.shelfApi.notes.listRoot(projectId)]);
      setNotes(list);
      setDoneNotes(root.filter(note => note.isDone));
      if (clearError) setNotesError(null);
    } catch (error) {
      setNotesError(String(error));
    }
  }, [projectId]);

  useEffect(() => {
    if (!projectId) return;
    return window.shelfApi.notes.onChanged(() => { void refreshList(false); });
  }, [projectId, refreshList]);

  const handleNew = useCallback(async () => {
    if (!projectId) return;
    try {
      const meta = await window.shelfApi.notes.create(projectId);
      await refreshList();
      setActiveId(meta.id);
    } catch (error) {
      setNotesError(String(error));
    }
  }, [projectId, refreshList]);

  const canLeave = useCallback(async () => editorRef.current?.close() ?? true, []);
  useLayoutEffect(() => registerRightPanelExit('notes', canLeave), [canLeave]);

  const handleBack = useCallback(async () => {
    if (!(await canLeave())) return;
    setActiveId(null);
    await refreshList();
  }, [canLeave, refreshList]);

  const handleDelete = useCallback(async (id: string) => {
    if (!projectId) return;
    const note = notes.find(note => note.id === id);
    if (!note) return;
    const confirmed = await window.shelfApi.dialog.confirm(
      'Move note to Trash',
      'Move this note to Trash?',
      'Move to Trash',
    );
    if (!confirmed) return;
    try {
      await window.shelfApi.notes.delete(projectId, id, note.revision);
      setActiveId(current => current === id ? null : current);
      await refreshList();
    } catch (error) {
      setNotesError(String(error));
    }
  }, [projectId, notes, refreshList]);

  // Keep the confirmed revisions even if the list changes while the dialog is open.
  const handleDeleteAllDone = useCallback(async () => {
    if (!projectId) return;
    const targets = doneNotes.map(({ id, revision }) => ({ id, expectedRevision: revision }));
    const preview = doneNotes.map(({ id, title, revision }) => `${title.trim().slice(0, 80) || 'Untitled note'} (${id}, revision ${revision})`).join('\n');
    const doneCount = targets.length;
    if (doneCount === 0) return;
    const ok = await window.shelfApi.dialog.confirm(
      'Move done notes to Trash',
      `Move ${doneCount} done note${doneCount === 1 ? '' : 's'} to Trash?\n\n${preview}`,
      'Move to Trash',
    );
    if (!ok) return;
    try {
      const results = await window.shelfApi.notes.deleteAllDone(projectId, targets);
      await refreshList();
      const failed = results.filter(result => result.status !== 'moved');
      if (failed.length) {
        const failures = failed.map(({ id, status }) => `${id}: ${status.replace(/_/g, ' ')}`).join(', ');
        setNotesError(`Moved ${results.length - failed.length} of ${results.length} notes to Trash. ${failures}`);
      }
    } catch (error) {
      await refreshList();
      setNotesError(String(error));
    }
  }, [projectId, doneNotes, refreshList]);

  const counts = useMemo(() => ({
    active: notes.filter((n) => !n.isDone).length,
    done: notes.filter((n) => n.isDone).length,
    all: notes.length,
  }), [notes]);

  const filtered = useMemo(() => {
    if (filter === 'active') return notes.filter((n) => !n.isDone);
    if (filter === 'done') return notes.filter((n) => n.isDone);
    return notes;
  }, [notes, filter]);

  const inActive = activeId !== null;

  return (
    <RightPanel
      className="notes-view"
      aria-label="Notes"
      {...(inActive ? tabFieldScope : {})}
      onKeyDown={!inActive && !boardOpen ? moveMenuFocus : undefined}
      onRequestClose={() => closeRightSidebar('notes')}
      header={(
        <>
          {boardOpen ? (
            <PanelButton className="notes-back" onClick={() => setBoardOpen(false)}>‹ Notes</PanelButton>
          ) : inActive ? (
            <PanelButton className="notes-back" onClick={handleBack}>‹ Back</PanelButton>
          ) : (
            <span className="right-panel-title notes-title">Notes</span>
          )}
          <PanelActionBar>
            {projectId && !inActive && !boardOpen && (
              <PanelButton className="notes-back" onClick={() => setBoardOpen(true)}>Agent Board</PanelButton>
            )}
            {projectId && !inActive && !boardOpen && (
              <PanelButton variant="icon" className="notes-new-btn" onClick={handleNew} aria-label="New note" title="New note">+</PanelButton>
            )}
          </PanelActionBar>
        </>
      )}
    >
      {notesError && <div className="notes-save-error" role="alert">{notesError}</div>}
      {!projectId ? (
        <PanelEmptyState className="notes-empty">No project selected.</PanelEmptyState>
      ) : boardOpen ? (
        <AgentBoard key={projectId} projectId={projectId} />
      ) : inActive ? (
        <NoteEditor
          key={activeId}
          ref={editorRef}
          projectId={projectId}
          noteId={activeId!}
          onAfterSave={refreshList}
          onDelete={() => handleDelete(activeId!)}
          onRequestBack={handleBack}
        />
      ) : (
        <NotesList
          notes={filtered}
          counts={counts}
          bulkDoneCount={doneNotes.length}
          filter={filter}
          onFilterChange={setFilter}
          onPick={setActiveId}
          onDeleteAllDone={handleDeleteAllDone}
        />
      )}
    </RightPanel>
  );
}
