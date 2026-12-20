import { useNoteAssignments } from './note-assignments';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { RootMarkdownNoteSummary } from '@shared/markdown-note';
import type { NoteTrashTarget } from '@shared/notes-trash';
import { NotesTrashView } from './NotesTrashView';
import { NotesImportDialog } from './NotesImportDialog';
import { BOARD_SCOPE, type BoardRecord, type BoardSummary } from '@shared/agent-message-board';
import { useStore, closeRightSidebar, openNotesSidebar, registerRightPanelExit } from '../store';
import { registerNoteNavigation, type NoteDestination } from '../work-note-navigation';
import { NoteDetails, NotesList, NotesRows, type NotesRow } from './NotesList';
import { NoteEditor, type NoteEditorHandle } from './NoteEditor';
import type { Filter } from './notes-types';
import { RightPanel, RightPanelIconButton } from './RightPanel';
import { ArrowLeftIcon, PlusIcon, TrashIcon } from './icons';
import { PanelButton, PanelEmptyState } from './PanelContent';
import { ShelfModalSurface } from './ShelfModalSurface';
import { legacyBoardNote, legacyBoardNotes, noteSourceDetails } from './notes-data';
import { moveMenuFocus } from '../utils/renderer-overlay';
import { tabFieldScope } from '../utils/workspace-tab';
import { RightPanelDetail } from './RightPanelDetail';
import { notePreview } from '../utils/note-preview';
import { renderMarkdown } from '../utils/markdown';

type Selection = { id: string; scope?: BoardRecord['scope']; isNew?: boolean };
type NoteArrival = NoteDestination & { changed: boolean };
type PrepareNavigation = (noteId?: string) => Promise<boolean | null>;

export function NotesView() {
  const { projects, activeProjectIndex, notesVisible } = useStore();
  const [editingProjectId, setEditingProjectId] = useState<string>();
  const [arrival, setArrival] = useState<NoteArrival>();
  const consumeArrival = useCallback((handled: NoteArrival) => {
    setArrival(current => current === handled ? undefined : current);
  }, []);
  const prepare = useRef<PrepareNavigation>(null);
  const navigating = useRef(false);
  const projectId = editingProjectId ?? projects[activeProjectIndex]?.id;
  const project = projects.find(item => item.id === projectId);
  const rootId = project?.parentProjectId ?? projectId;
  useLayoutEffect(() => registerNoteNavigation(async (destination, verify) => {
    if (navigating.current) return;
    navigating.current = true;
    try {
      const sameRoot = rootId === destination.rootId;
      const current = prepare.current;
      const changed = current ? await current(sameRoot ? destination.noteId : undefined) : true;
      if (changed === null) return;
      if (changed && current && verify) await verify();
      flushSync(() => {
        setEditingProjectId(sameRoot && projectId ? projectId : destination.projectId);
        setArrival({ ...destination, changed });
        openNotesSidebar();
      });
    } finally {
      navigating.current = false;
    }
  }), [projectId, rootId]);
  useLayoutEffect(() => {
    if (!notesVisible) {
      setEditingProjectId(undefined);
      setArrival(undefined);
    }
  }, [notesVisible]);
  if (!notesVisible) return null;
  return <ProjectNotes key={projectId} projectId={projectId} remote={!!project && project.connection.type !== 'local'}
    arrival={arrival} onArrivalHandled={consumeArrival} prepare={prepare} onEditingChange={setEditingProjectId} />;
}

function ProjectNotes({
  projectId, remote, onEditingChange, arrival, onArrivalHandled, prepare,
}: { projectId?: string; remote: boolean; onEditingChange: (projectId: string | undefined) => void;
  arrival?: NoteArrival; onArrivalHandled: (arrival: NoteArrival) => void; prepare: RefObject<PrepareNavigation | null> }) {
  const { projects, activeProjectIndex } = useStore();
  const assignmentState = useNoteAssignments(projectId);
  const statusBlocked = assignmentState.pending || !!assignmentState.error;
  const [notes, setNotes] = useState<RootMarkdownNoteSummary[] | null>(null);
  const [legacyApp, setLegacyApp] = useState<BoardSummary[]>([]);
  const [filter, setFilter] = useState<Filter>('active');
  const [source, setSource] = useState('');
  const [category, setCategory] = useState('');
  const [selection, setSelection] = useState<Selection | null>(null);
  const [selectionArrival, setSelectionArrival] = useState<NoteArrival>();
  const [view, setView] = useState<'project' | 'legacy' | 'trash'>('project');
  const [importMode, setImportMode] = useState<'local' | 'remote' | null>(null);
  const [newMenu, setNewMenu] = useState(false);
  const [creating, setCreating] = useState(false);
  const [listError, setListError] = useState('');
  const [legacyError, setLegacyError] = useState('');
  const [movingBatch, setMovingBatch] = useState(false);
  const [batchError, setBatchError] = useState('');
  const [createError, setCreateError] = useState('');
  const [restoreFocus, setRestoreFocus] = useState<string>();
  const backRef = useRef<HTMLButtonElement>(null);
  const editorRef = useRef<NoteEditorHandle>(null);
  const generation = useRef(0);

  const refreshList = useCallback(async () => {
    if (!projectId) return;
    const request = ++generation.current;
    try {
      const next = await window.shelfApi.notes.listRoot(projectId);
      if (request !== generation.current) return;
      setNotes(next);
      setListError('');
    } catch (error) {
      if (request === generation.current) setListError(String(error));
    }
  }, [projectId]);

  useEffect(() => {
    void refreshList();
    // Main only sends root changes to an owning window. A detached child
    // receives the root ID even when its Project snapshot only contains itself.
    const unsubscribe = projectId && window.shelfApi.notes.onChanged(() => { void refreshList(); });
    const invalidate = () => { generation.current += 1; };
    return () => {
      invalidate();
      if (unsubscribe) unsubscribe();
    };
  }, [projectId, refreshList]);

  useEffect(() => {
    if (!projectId) return;
    let active = true;
    legacyBoardNotes(projectId, BOARD_SCOPE.APP).then(
      rows => { if (active) setLegacyApp(rows); },
      error => { if (active) setLegacyError(String(error)); },
    );
    return () => { active = false; };
  }, [projectId]);

  const handleNew = async () => {
    if (!projectId || creating) return;
    setNewMenu(false);
    setCreating(true);
    setCreateError('');
    try {
      const note = await window.shelfApi.notes.create(projectId);
      onEditingChange(projectId);
      setSelection({ id: note.id, isNew: true });
      setFilter('active');
      setSource('');
      setCategory('');
      void refreshList();
    } catch (error) {
      setCreateError(String(error));
    } finally {
      setCreating(false);
    }
  };

  const handleRemoveBatch = async (targets: NoteTrashTarget[]) => {
    if (!projectId || statusBlocked || movingBatch || targets.length === 0) return;
    setMovingBatch(true);
    setBatchError('');
    try {
      const preview = targets.map(({ id, expectedRevision }) => {
        const title = notes?.find(note => note.id === id)?.title.trim().slice(0, 80) || 'Untitled note';
        return `${title} (${id}, revision ${expectedRevision})`;
      }).join('\n');
      const confirmed = await window.shelfApi.dialog.confirm(
        'Move notes to Trash',
        `Move ${targets.length} ${targets.length === 1 ? 'visible Done note' : 'visible Done notes'} to Trash?\n\n${preview}`,
        'Move to Trash',
      );
      if (!confirmed) return;
      const results = await window.shelfApi.notes.deleteAllDone(projectId, targets);
      const failed = results.filter(result => result.status !== 'moved');
      if (failed.length) {
        const details = failed.map(({ id, status }) => {
          const title = notes?.find(note => note.id === id)?.title || 'Untitled note';
          return `${title}: ${status.replaceAll('_', ' ')}`;
        }).join(', ');
        setBatchError(`Moved ${results.length - failed.length} of ${results.length} notes to Trash. ${details}`);
      }
    } catch (error) {
      setBatchError(String(error));
    } finally {
      setMovingBatch(false);
      void refreshList();
    }
  };

  const canLeave = useCallback(async () => editorRef.current?.close() ?? true, []);
  useLayoutEffect(() => registerRightPanelExit('notes', canLeave), [canLeave]);
  useLayoutEffect(() => {
    prepare.current = async noteId => {
      if (creating || movingBatch || importMode || newMenu) return null;
      if (noteId && view === 'project' && selection?.id === noteId && !selection.scope) return false;
      return await canLeave() ? true : null;
    };
    return () => { prepare.current = null; };
  }, [prepare, creating, movingBatch, importMode, newMenu, view, selection, canLeave]);
  useLayoutEffect(() => {
    if (!arrival) return;
    setView('project');
    setSelection(previous => !previous?.scope && previous?.id === arrival.noteId ? previous : { id: arrival.noteId });
    setSelectionArrival(arrival);
    onArrivalHandled(arrival);
  }, [arrival, onArrivalHandled]);

  const handleBack = async () => {
    if (selection) {
      if (!(await canLeave())) return;
      setRestoreFocus(selection.id);
      setSelection(null);
      setSelectionArrival(undefined);
      onEditingChange(undefined);
      void refreshList();
    } else {
      setView('project');
    }
  };

  useLayoutEffect(() => {
    if (selection?.scope) backRef.current?.focus();
  }, [selection]);

  const toRow = (note: Omit<NotesRow, 'author'> & { source?: RootMarkdownNoteSummary['source'] }): NotesRow => ({
    ...note, ...noteSourceDetails(note.source, projects),
  });
  const rows = (notes ?? []).map(note => toRow({
    ...note, assignment: assignmentState.assignments.find(item => item.noteId === note.id),
  }));
  const changed = () => { void refreshList(); };
  const back = selection || view !== 'project';
  const appRecord = selection?.scope === BOARD_SCOPE.APP && legacyApp.find(note => note.id === selection.id);
  const selectedRow = appRecord ? toRow(appRecord) : rows.find(note => note.id === selection?.id);
  const activeProject = projects[activeProjectIndex];
  const noteRoot = projects.find(project => project.id === (selectionArrival?.rootId ?? projectId));
  const crossProjectName = selectionArrival && (activeProject?.parentProjectId ?? activeProject?.id) !== selectionArrival.rootId
    ? noteRoot?.name ?? projects.find(project => project.id === projectId)?.name : undefined;

  return (
    <RightPanel
      className={`notes-view${back ? ' notes-subview' : ''}`}
      aria-label="Notes"
      {...(selection && !selection.scope ? tabFieldScope : {})}
      onKeyDown={event => {
        if (event.key === 'Tab' && (!selection || selection.scope)) {
          // The workspace reserves Tab for editor fields. Lists and dialogs use native focus order.
          event.stopPropagation();
          return;
        }
        if (view !== 'trash' && !newMenu && !importMode) moveMenuFocus(event);
      }}
      onRequestClose={() => closeRightSidebar('notes')}
      header={<>
        {back && view !== 'trash' && <RightPanelIconButton back ref={backRef} className="notes-back"
          label={selection && view === 'legacy' ? 'Back to Legacy App notes' : 'Back to Notes'}
          icon={ArrowLeftIcon} onClick={handleBack} />}
        <span className="right-panel-title notes-title">{view === 'legacy' ? 'Legacy App notes' : 'Notes'}</span>
        {projectId && !back && (
          <>
            <RightPanelIconButton label="Open Trash" icon={TrashIcon} onClick={() => setView('trash')} />
            <RightPanelIconButton label="New note" icon={PlusIcon} className="notes-new-btn"
              disabled={creating} onClick={() => setNewMenu(true)} />
          </>
        )}
      </>}
    >
      {assignmentState.error && <div className="notes-save-error" role="alert">
        Could not load assignments: {assignmentState.error} <PanelButton onClick={assignmentState.refresh}>Retry</PanelButton>
      </div>}
      {!projectId ? <PanelEmptyState className="notes-empty">No project selected.</PanelEmptyState>
        : view === 'trash' ? <NotesTrashView projectId={projectId} onClose={() => setView('project')} onChanged={changed} />
        : selection?.scope ? <ReadOnlyNote key={selection.id} scope={selection.scope} id={selection.id} projectId={projectId} author={selectedRow?.author} sourceProject={selectedRow?.sourceProject} />
        : selection ? (
          <NoteEditor
            key={selection.id}
            ref={editorRef}
            projectId={projectId}
            noteId={selection.id}
            isNew={selection.isNew}
            assignment={assignmentState.assignments.find(item => item.noteId === selection.id)}
            arrival={selectionArrival?.noteId === selection.id ? selectionArrival : undefined}
            workNoteProjectName={crossProjectName}
            statusBlocked={statusBlocked}
            onAssignmentChanged={assignmentState.refresh}
            author={selectedRow?.author}
            sourceProject={selectedRow?.sourceProject}
            onAfterSave={refreshList}
            onRemoved={() => { setSelection(null); setSelectionArrival(undefined); onEditingChange(undefined); changed(); }}
            onRequestBack={handleBack}
          />
        ) : view === 'legacy' ? (
          <div className="notes-body">
            <NotesRows notes={legacyApp.map(toRow)} restoreFocus={restoreFocus} onPick={id => { setRestoreFocus(undefined); setSelection({ id, scope: BOARD_SCOPE.APP }); }} />
          </div>
        ) : (
          <>
            {listError && <div className="notes-save-error" role="alert">{listError} <PanelButton onClick={changed}>Retry</PanelButton></div>}
            {legacyError && <div className="notes-save-error" role="alert">{legacyError}</div>}
            {batchError && <div className="notes-save-error" role="alert">{batchError}</div>}
            {createError && <div className="notes-save-error" role="alert">{createError}</div>}
            {notes !== null || rows.length > 0 ? (
              <NotesList notes={rows} filter={filter} onFilterChange={setFilter} source={source} onSourceChange={setSource}
                category={category} onCategoryChange={setCategory} restoreFocus={restoreFocus}
                movingBatch={movingBatch || statusBlocked} onRemoveBatch={handleRemoveBatch} onPick={id => {
                  setRestoreFocus(undefined);
                  onEditingChange(projectId);
                  setSelection({ id });
                }} />
            ) : !listError && <PanelEmptyState className="notes-empty">Loading…</PanelEmptyState>}
            {legacyApp.length > 0 && <div className="notes-legacy-footer"><PanelButton onClick={() => setView('legacy')}>Legacy App notes</PanelButton></div>}
          </>
        )}
      {newMenu && <ShelfModalSurface innerDialog initialFocus="button" dismiss={() => setNewMenu(false)} className="notes-new-menu-surface modal-centered">
        <section className="notes-new-menu" role="dialog" aria-modal="true" aria-label="New note">
          <h2>New note</h2>
          <PanelButton onClick={handleNew}>Blank note</PanelButton>
          <PanelButton onClick={() => { setNewMenu(false); setImportMode('local'); }}>Import local files</PanelButton>
          {remote && <PanelButton onClick={() => { setNewMenu(false); setImportMode('remote'); }}>Import remote files</PanelButton>}
          <PanelButton className="notes-new-cancel" onClick={() => setNewMenu(false)}>Cancel</PanelButton>
        </section>
      </ShelfModalSurface>}
      {importMode && projectId && <NotesImportDialog projectId={projectId} mode={importMode} onClose={() => setImportMode(null)} onChanged={changed} />}
    </RightPanel>
  );
}

function ReadOnlyNote({ projectId, id, scope, author, sourceProject }: { projectId: string; id: string; scope: BoardRecord['scope']; author?: string; sourceProject?: string }) {
  const [record, setRecord] = useState<BoardRecord | null>(null);
  const [error, setError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  useEffect(() => {
    let active = true;
    legacyBoardNote(projectId, id, scope).then(
      note => { if (active) setRecord(note); },
      failure => { if (active) setError(String(failure)); },
    );
    return () => { active = false; };
  }, [projectId, id, scope]);

  if (error) return <div className="notes-save-error" role="alert">{error}</div>;
  if (!record) return <PanelEmptyState>Loading…</PanelEmptyState>;
  const preview = notePreview(record.title, record.body);
  return (
    <RightPanelDetail title={preview.title} subtitle="Read-only legacy App note"
      metadata={<NoteDetails note={{ ...record, author, sourceProject }} />}
      actions={scope === BOARD_SCOPE.APP && <>
        <PanelButton onClick={async () => {
          try {
            await navigator.clipboard.writeText(record.body);
            setCopyStatus('Copied Markdown.');
          } catch (failure) {
            setCopyStatus(String(failure));
          }
        }}>Copy Markdown</PanelButton>
        {copyStatus && <span role="status">{copyStatus}</span>}
      </>}>
      <div className="notes-preview" dangerouslySetInnerHTML={{ __html: renderMarkdown(preview.body, { breaks: true }) }} />
    </RightPanelDetail>
  );
}
