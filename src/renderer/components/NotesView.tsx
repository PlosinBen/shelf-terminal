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
  const [filter, setFilter] = useState<Filter>('active');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [boardOpen, setBoardOpen] = useState(false);
  // Imperative handle on the active editor so the Back button (and the Done
  // auto-close path) can run editor-side close logic — apply title fallback,
  // delete-if-empty, flush any pending save — before the editor unmounts.
  const editorRef = useRef<NoteEditorHandle | null>(null);

  // Load list when project changes
  useEffect(() => {
    if (!projectId) {
      setNotes([]);
      setActiveId(null);
      return;
    }
    window.shelfApi.notes.list(projectId).then(setNotes);
    setActiveId(null);
  }, [projectId]);

  // Refresh list helper
  const refreshList = useCallback(async () => {
    if (!projectId) return;
    const list = await window.shelfApi.notes.list(projectId);
    setNotes(list);
  }, [projectId]);

  const handleNew = useCallback(async () => {
    if (!projectId) return;
    const meta = await window.shelfApi.notes.create(projectId);
    await refreshList();
    setActiveId(meta.id);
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
    const confirmed = await window.shelfApi.dialog.confirm(
      'Delete note',
      'Permanently delete this note? This cannot be undone.',
      'Delete',
    );
    if (!confirmed) return;
    await window.shelfApi.notes.delete(projectId, id);
    setActiveId(current => current === id ? null : current);
    await refreshList();
  }, [projectId, refreshList]);

  // Include the count so the user can review the scope before deleting.
  const handleDeleteAllDone = useCallback(async () => {
    if (!projectId) return;
    const doneCount = notes.filter((n) => n.isDone).length;
    if (doneCount === 0) return;
    const ok = await window.shelfApi.dialog.confirm(
      'Delete done notes',
      `Delete ${doneCount} done note${doneCount === 1 ? '' : 's'}? This cannot be undone.`,
      'Delete',
    );
    if (!ok) return;
    await window.shelfApi.notes.deleteAllDone(projectId);
    await refreshList();
  }, [projectId, notes, refreshList]);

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
          filter={filter}
          onFilterChange={setFilter}
          onPick={setActiveId}
          onDeleteAllDone={handleDeleteAllDone}
        />
      )}
    </RightPanel>
  );
}
