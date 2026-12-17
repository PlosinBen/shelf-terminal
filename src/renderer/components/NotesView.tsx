import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import { BOARD_SCOPE, type BoardRecord, type BoardSummary } from '@shared/agent-message-board';
import { useStore, closeRightSidebar, registerRightPanelExit } from '../store';
import { NoteDetails, NotesList, NotesRows, type NotesRow } from './NotesList';
import { NoteEditor, type NoteEditorHandle } from './NoteEditor';
import type { Filter } from './notes-types';
import { RightPanel } from './RightPanel';
import { PanelActionBar, PanelButton, PanelEmptyState } from './PanelContent';
import { ShelfModalSurface } from './ShelfModalSurface';
import { compatibleNotes, legacyBoardNote, legacyBoardNotes, type NotesData, type NoteSummary } from './notes-data';
import { moveMenuFocus } from '../utils/renderer-overlay';
import { tabFieldScope } from '../utils/workspace-tab';
import { renderMarkdown } from '../utils/markdown';

interface NotesSubviewProps {
  projectId: string;
  onClose: () => void;
  onChanged: () => void;
}

interface NotesViewProps {
  data?: NotesData;
  TrashView?: ComponentType<NotesSubviewProps>;
  ImportDialog?: ComponentType<NotesSubviewProps & { mode: 'local' | 'remote' }>;
}

type Selection = { id: string; scope?: BoardRecord['scope']; isNew?: boolean };

export function NotesView(props: NotesViewProps = {}) {
  const { projects, activeProjectIndex } = useStore();
  const [editingProjectId, setEditingProjectId] = useState<string>();
  const projectId = editingProjectId ?? projects[activeProjectIndex]?.id;
  const project = projects.find(item => item.id === projectId);
  return <ProjectNotes key={projectId} {...props} projectId={projectId} projectName={project?.name}
    onEditingChange={setEditingProjectId} />;
}

function ProjectNotes({
  data = compatibleNotes, TrashView, ImportDialog, projectId, projectName, onEditingChange,
}: NotesViewProps & { projectId?: string; projectName?: string; onEditingChange: (projectId: string | undefined) => void }) {
  const { projects } = useStore();
  const [notes, setNotes] = useState<NoteSummary[] | null>(null);
  const [legacyProject, setLegacyProject] = useState<BoardSummary[]>([]);
  const [legacyApp, setLegacyApp] = useState<BoardSummary[]>([]);
  const [filter, setFilter] = useState<Filter>('active');
  const [source, setSource] = useState('');
  const [category, setCategory] = useState('');
  const [selection, setSelection] = useState<Selection | null>(null);
  const [view, setView] = useState<'project' | 'legacy' | 'trash'>('project');
  const [importMode, setImportMode] = useState<'local' | 'remote' | null>(null);
  const [newMenu, setNewMenu] = useState(false);
  const [creating, setCreating] = useState(false);
  const [listError, setListError] = useState('');
  const [legacyError, setLegacyError] = useState('');
  const [createError, setCreateError] = useState('');
  const [updates, setUpdates] = useState(false);
  const [restoreFocus, setRestoreFocus] = useState<string>();
  const backRef = useRef<HTMLButtonElement>(null);
  const editorRef = useRef<NoteEditorHandle>(null);
  const generation = useRef(0);
  const previousNoteIds = useRef<Set<string> | null>(null);

  const refreshList = useCallback(async (notify = false) => {
    if (!projectId) return;
    const request = ++generation.current;
    try {
      const next = await data.list(projectId);
      if (request !== generation.current) return;
      if (notify && previousNoteIds.current && next.some(note => !previousNoteIds.current?.has(note.id))) setUpdates(true);
      previousNoteIds.current = new Set(next.map(note => note.id));
      setNotes(next);
      setListError('');
    } catch (error) {
      if (request === generation.current) setListError(String(error));
    }
  }, [data, projectId]);

  useEffect(() => {
    void refreshList();
    const unsubscribe = projectId && data.subscribe?.(projectId, () => { void refreshList(true); });
    const invalidate = () => { generation.current += 1; };
    return () => {
      invalidate();
      if (unsubscribe) unsubscribe();
    };
  }, [data, projectId, refreshList]);

  useEffect(() => {
    if (!projectId) return;
    let active = true;
    legacyBoardNotes(projectId, BOARD_SCOPE.APP).then(
      rows => { if (active) setLegacyApp(rows); },
      error => { if (active) setLegacyError(String(error)); },
    );
    if (data === compatibleNotes) {
      legacyBoardNotes(projectId, BOARD_SCOPE.PROJECT).then(
        rows => { if (active) setLegacyProject(rows); },
        error => { if (active) setLegacyError(String(error)); },
      );
    }
    return () => { active = false; };
  }, [data, projectId]);

  const handleNew = async () => {
    if (!projectId || creating) return;
    setNewMenu(false);
    setCreating(true);
    setCreateError('');
    try {
      const note = await data.create(projectId);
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

  const canLeave = useCallback(async () => editorRef.current?.close() ?? true, []);
  useLayoutEffect(() => registerRightPanelExit('notes', canLeave), [canLeave]);

  const handleBack = async () => {
    if (selection) {
      if (!(await canLeave())) return;
      setRestoreFocus(selection.id);
      setSelection(null);
      onEditingChange(undefined);
      void refreshList();
    } else {
      setView('project');
    }
  };

  useLayoutEffect(() => {
    if (selection?.scope) backRef.current?.focus();
  }, [selection]);

  const toRow = (note: Omit<NotesRow, 'author'> & { source?: NoteSummary['source'] }): NotesRow => {
    const sourceProject = projects.find(project => project.id === note.source?.projectId);
    const view = sourceProject?.tabs.find(tab => tab.type === 'agent' && tab.id === note.source?.viewId);
    const projectLabel = sourceProject?.name ?? note.source?.projectId ?? projectName;
    return { ...note, author: view?.label ?? projectLabel ?? '' };
  };
  const projectNotes = (notes ?? []).map(toRow);
  const projectRecords = legacyProject.filter(record => !projectNotes.some(note => note.id === record.id));
  const rows = [...projectNotes, ...projectRecords.map(toRow)]
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  const changed = () => { void refreshList(); };
  const back = selection || view !== 'project';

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
        {back && <PanelButton ref={backRef} className="notes-back" onClick={handleBack}>‹ Back</PanelButton>}
        <span className="right-panel-title notes-title">{view === 'legacy' ? 'Legacy App notes' : view === 'trash' ? 'Trash' : 'Notes'}</span>
        {projectId && !back && (
          <PanelActionBar>
            {TrashView && <PanelButton onClick={() => setView('trash')}>Trash</PanelButton>}
            <PanelButton variant="primary" className="notes-new-btn" disabled={creating} onClick={() => ImportDialog ? setNewMenu(true) : void handleNew()} aria-label="New note" title="New note">+ New</PanelButton>
          </PanelActionBar>
        )}
      </>}
    >
      {!projectId ? <PanelEmptyState className="notes-empty">No project selected.</PanelEmptyState>
        : view === 'trash' && TrashView ? <TrashView projectId={projectId} onClose={() => setView('project')} onChanged={changed} />
        : selection?.scope ? <ReadOnlyNote key={selection.id} scope={selection.scope} id={selection.id} projectId={projectId} author={rows.find(note => note.id === selection.id)?.author} />
        : selection ? (
          <NoteEditor
            key={selection.id}
            ref={editorRef}
            data={data}
            projectId={projectId}
            noteId={selection.id}
            isNew={selection.isNew}
            author={rows.find(note => note.id === selection.id)?.author ?? projectName}
            onAfterSave={refreshList}
            onRemoved={() => { setSelection(null); onEditingChange(undefined); changed(); }}
            onRequestBack={handleBack}
          />
        ) : view === 'legacy' ? (
          <div className="notes-body">
            <NotesRows notes={legacyApp.map(toRow)} restoreFocus={restoreFocus} onPick={id => { setRestoreFocus(undefined); setSelection({ id, scope: BOARD_SCOPE.APP }); }} />
          </div>
        ) : (
          <>
            <div className="notes-project-name">{projectName}</div>
            {listError && <div className="notes-save-error" role="alert">{listError} <PanelButton onClick={changed}>Retry</PanelButton></div>}
            {legacyError && <div className="notes-save-error" role="alert">{legacyError}</div>}
            {createError && <div className="notes-save-error" role="alert">{createError}</div>}
            {updates && <div className="notes-update-banner" role="status">New notes are available. <PanelButton onClick={() => setUpdates(false)}>Dismiss</PanelButton></div>}
            {notes !== null || rows.length > 0 ? (
              <NotesList notes={rows} filter={filter} onFilterChange={setFilter} source={source} onSourceChange={setSource}
                category={category} onCategoryChange={setCategory} restoreFocus={restoreFocus} onPick={id => {
                  setRestoreFocus(undefined);
                  const scope = projectRecords.some(record => record.id === id) ? BOARD_SCOPE.PROJECT : undefined;
                  if (!scope) onEditingChange(projectId);
                  setSelection({ id, scope });
                }} />
            ) : !listError && <PanelEmptyState className="notes-empty">Loading…</PanelEmptyState>}
            {legacyApp.length > 0 && <div className="notes-legacy-footer"><PanelButton onClick={() => setView('legacy')}>Legacy App notes</PanelButton></div>}
          </>
        )}
      {newMenu && <ShelfModalSurface label="New note" initialFocus="button" dismiss={() => setNewMenu(false)} className="notes-new-menu">
        <PanelButton onClick={handleNew}>Blank note</PanelButton>
        <PanelButton onClick={() => { setNewMenu(false); setImportMode('local'); }}>Import from this computer</PanelButton>
        <PanelButton onClick={() => { setNewMenu(false); setImportMode('remote'); }}>Import from project connection</PanelButton>
        <PanelButton onClick={() => setNewMenu(false)}>Cancel</PanelButton>
      </ShelfModalSurface>}
      {ImportDialog && importMode && projectId && <ImportDialog projectId={projectId} mode={importMode} onClose={() => setImportMode(null)} onChanged={changed} />}
    </RightPanel>
  );
}

function ReadOnlyNote({ projectId, id, scope, author }: { projectId: string; id: string; scope: BoardRecord['scope']; author?: string }) {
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
  return (
    <article className="notes-body notes-readonly">
      <h2>{record.title || 'Untitled note'}</h2>
      <NoteDetails note={{ ...record, author }} />
      {scope === BOARD_SCOPE.APP && <PanelActionBar>
        <PanelButton onClick={async () => {
          try {
            await navigator.clipboard.writeText(record.body);
            setCopyStatus('Copied Markdown.');
          } catch (failure) {
            setCopyStatus(String(failure));
          }
        }}>Copy Markdown</PanelButton>
        {copyStatus && <span role="status">{copyStatus}</span>}
      </PanelActionBar>}
      <p className="notes-list-time">{scope === BOARD_SCOPE.APP ? 'Read-only legacy App note' : 'Read-only project record'}</p>
      <div className="notes-preview" dangerouslySetInnerHTML={{ __html: renderMarkdown(record.body, { breaks: true }) }} />
    </article>
  );
}
