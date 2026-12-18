import { PanelActionBar, PanelButton, PanelEmptyState, PanelList, PanelListRow } from './PanelContent';
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef, forwardRef, useImperativeHandle } from 'react';
import { closeRightSidebar, registerRightPanelExit } from '../store';
import { renderMarkdown } from '../utils/markdown';
import { dismissOnEscape, hasRendererOverlay, moveMenuFocus } from '../utils/renderer-overlay';
import { LockIcon, UnlockIcon, PowerIcon } from './icons';
import { RightPanel } from './RightPanel';
import { SKILL_MAIN_FILE as SKILL_MD } from '@shared/skill-files';
import { LINK_OPEN } from '@shared/link-open-intent';
import type { GitHubSkillPreview } from '@shared/skill-github-import';

interface SkillMeta {
  name: string;
  description?: string;
  locked?: boolean;
  disabled?: boolean;
  commandError?: string;
}

/**
 * App-level Agent Skills manager (right sidebar). Master-detail like NotesView:
 * a list of skills, and a raw-markdown editor for the selected SKILL.md. The
 * skill identity is its folder name, derived from the frontmatter `name` on
 * save (rename moves the folder — collisions / invalid names are reported). See
 * skills#8 for bundled files.
 */
export function SkillsView() {
  const [skills, setSkills] = useState<SkillMeta[]>([]);
  const [activeName, setActiveName] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const importButton = useRef<HTMLButtonElement>(null);
  const restoreImportFocus = useRef(false);
  const editorRef = useRef<SkillEditorHandle | null>(null);

  useLayoutEffect(() => {
    if (!importing && restoreImportFocus.current) {
      restoreImportFocus.current = false;
      importButton.current?.focus();
    }
  }, [importing]);

  const refreshList = useCallback(async () => {
    setSkills(await window.shelfApi.skills.list());
  }, []);

  useEffect(() => { void refreshList(); }, [refreshList]);

  // Keep the list live when a skill changes outside this view — e.g. the agent
  // creates/updates one through the app-skill bridge. Refetch only refreshes the
  // list; an open editor keeps its own (possibly dirty) content untouched.
  useEffect(() => window.shelfApi.skills.onChanged(() => { void refreshList(); }), [refreshList]);

  const handleNew = useCallback(async () => {
    const meta = await window.shelfApi.skills.create();
    await refreshList();
    setActiveName(meta.name);
  }, [refreshList]);

  const canLeave = useCallback(async () => editorRef.current?.flush() ?? true, []);
  useLayoutEffect(() => registerRightPanelExit('skills', canLeave), [canLeave]);

  const handleBack = useCallback(async () => {
    if (!(await canLeave())) return;
    setActiveName(null);
    await refreshList();
  }, [canLeave, refreshList]);

  const inEditor = activeName !== null;

  return (
    <RightPanel
      className="skills-view"
      aria-label="Skills"
      onKeyDown={!inEditor && !importing ? moveMenuFocus : undefined}
      onRequestClose={() => closeRightSidebar('skills')}
      header={(
        <>
          {inEditor ? (
            <PanelButton className="notes-back" onClick={handleBack}>‹ Back</PanelButton>
          ) : importing ? (
            <span className="right-panel-title">Import from GitHub</span>
          ) : (
            <span className="right-panel-title">Skills</span>
          )}
          <PanelActionBar>
            {!inEditor && !importing && (
              <>
                <PanelButton ref={importButton} onClick={() => setImporting(true)}>Import from GitHub</PanelButton>
                <PanelButton variant="icon" className="notes-new-btn" onClick={handleNew} title="New skill">+</PanelButton>
              </>
            )}
          </PanelActionBar>
        </>
      )}
    >
      {inEditor ? (
        <SkillEditor
          ref={editorRef}
          name={activeName!}
          locked={skills.find((s) => s.name === activeName)?.locked ?? false}
          disabled={skills.find((s) => s.name === activeName)?.disabled ?? false}
          onRenamed={(newName) => setActiveName(newName)}
          onDeleted={() => { setActiveName(null); void refreshList(); }}
        />
      ) : importing ? (
        <GitHubSkillImport
          onCancel={() => {
            restoreImportFocus.current = true;
            setImporting(false);
          }}
          onImported={(name) => {
            setImporting(false);
            setActiveName(name);
          }}
        />
      ) : (
        <SkillsList skills={skills} onPick={setActiveName} />
      )}
    </RightPanel>
  );
}

function GitHubSkillImport({ onCancel, onImported }: { onCancel: () => void; onImported: (name: string) => void }) {
  const [url, setUrl] = useState('');
  const [preview, setPreview] = useState<GitHubSkillPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const urlInput = useRef<HTMLInputElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { urlInput.current?.focus(); }, []);
  useLayoutEffect(() => {
    if (preview && !busy && !hasRendererOverlay()) confirmButton.current?.focus();
  }, [preview, busy]);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (preview) onImported(await window.shelfApi.skills.importGitHub(preview.id));
      else setPreview(await window.shelfApi.skills.previewGitHub(url));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="skills-github-import" onSubmit={event => { event.preventDefault(); void submit(); }}
      onKeyDown={event => { if (!busy && !hasRendererOverlay()) dismissOnEscape(event, onCancel); }}>
      <div className="skills-github-import-body">
        <div className="skills-github-import-url">
          <label htmlFor="github-skill-url">Public GitHub directory URL</label>
          <input
            ref={urlInput}
            id="github-skill-url"
            type="url"
            required
            disabled={busy}
            value={url}
            onChange={event => {
              setUrl(event.target.value);
              setPreview(null);
              setError('');
            }}
          />
        </div>
        {preview && (
          <>
            <div>
              <strong className="skills-list-name">{preview.name}</strong>
              {preview.description && <p className="skills-github-import-description">{preview.description}</p>}
            </div>
            <ul className="skills-github-import-files" aria-label="Files to import">
              {preview.files.map(file => <li key={file}>{file}</li>)}
            </ul>
          </>
        )}
      </div>
      {busy && <div role="status">{preview ? 'Importing…' : 'Loading preview…'}</div>}
      {error && <div className="skills-error" role="alert">{error}</div>}
      <PanelActionBar>
        <PanelButton type="button" disabled={busy} onClick={onCancel}>Cancel</PanelButton>
        {preview ? (
          <PanelButton variant="primary" ref={confirmButton} type="submit" disabled={busy}>Import skill</PanelButton>
        ) : (
          <PanelButton variant="primary" type="submit" disabled={busy || !url.trim()}>Preview</PanelButton>
        )}
      </PanelActionBar>
    </form>
  );
}

function SkillsList({ skills, onPick }: { skills: SkillMeta[]; onPick: (name: string) => void }) {
  if (skills.length === 0) {
    return <PanelEmptyState className="notes-empty">No skills yet. Click + to create one.</PanelEmptyState>;
  }
  return (
    <PanelList className="skills-list">
      {skills.map((s) => (
        <li key={s.name}>
          <PanelListRow
            className={`skills-list-item ${s.disabled ? 'disabled' : ''}`}
            title={<span className="skills-list-name">{s.name}</span>}
            subtitle={s.commandError || s.description ? <>
              {s.commandError && <span className="skills-error">{s.commandError}</span>}
              {s.description && <span className="skills-list-desc">{s.description}</span>}
            </> : undefined}
            button={{ className: 'skills-list-main', onClick: () => onPick(s.name) }}
            actions={<>
              <PanelButton variant="icon"
                className={`skills-enable-toggle ${s.disabled ? 'disabled' : ''}`}
                title={s.disabled ? 'Disabled — not loaded by agents. Click to enable' : 'Enabled — click to disable (removes it from agent context)'}
                onClick={() => void window.shelfApi.skills.setDisabled(s.name, !s.disabled)}
              >
                <PowerIcon size={14} />
              </PanelButton>
              <PanelButton variant="icon"
                className={`skills-lock-toggle ${s.locked ? 'locked' : ''}`}
                title={s.locked ? 'Locked against agent edits — click to unlock' : 'Lock against agent edits'}
                onClick={() => void window.shelfApi.skills.setLocked(s.name, !s.locked)}
              >
                {s.locked ? <LockIcon size={14} /> : <UnlockIcon size={14} />}
              </PanelButton>
            </>}
          />
        </li>
      ))}
    </PanelList>
  );
}

interface SkillEditorHandle {
  /** Save if dirty. Returns true if it's safe to leave (saved ok or unchanged),
   *  false if the save was rejected (invalid name / collision) and the user
   *  should stay. */
  flush: () => Promise<boolean>;
}

const isMarkdownFile = (file: string) => file === SKILL_MD || file.toLowerCase().endsWith('.md');

const SkillEditor = forwardRef<SkillEditorHandle, {
  name: string;
  locked: boolean;
  disabled: boolean;
  onRenamed: (newName: string) => void;
  onDeleted: () => void;
}>(function SkillEditor({ name, locked, disabled, onRenamed, onDeleted }, ref) {
  // Which file the editor body is currently showing. SKILL.md is the privileged
  // default (its own save path: frontmatter validation + rename); aux files
  // (scripts/reference docs) use the generic file IPC. See skills#8.
  const [activeFile, setActiveFile] = useState<string>(SKILL_MD);
  const [files, setFiles] = useState<string[]>([]);
  const [content, setContent] = useState<string | null>(null);
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newPath, setNewPath] = useState('');
  const savedRef = useRef<string>('');
  const contentRef = useRef<string>('');
  const activeFileRef = useRef<string>(SKILL_MD);
  const actualNameRef = useRef(name);
  const saveInFlight = useRef<Promise<boolean> | null>(null);
  const leaving = useRef(false);
  const uncertainDraft = useRef<string | null>(null);
  activeFileRef.current = activeFile;

  const refreshFiles = useCallback(async () => {
    setFiles(await window.shelfApi.skills.listFiles(actualNameRef.current));
  }, []);

  useEffect(() => { void refreshFiles(); }, [name, refreshFiles]);
  // An agent (or external edit) can add/remove aux files while the panel is open.
  useEffect(() => window.shelfApi.skills.onChanged(() => { void refreshFiles(); }), [refreshFiles]);

  // Load the active file's content whenever the file (or skill) changes.
  useEffect(() => {
    let cancelled = false;
    const load = activeFile === SKILL_MD
      ? window.shelfApi.skills.get(actualNameRef.current)
      : window.shelfApi.skills.readFile(actualNameRef.current, activeFile);
    setContent(null);
    load.then((raw) => {
      if (cancelled) return;
      const c = raw ?? '';
      setContent(c);
      savedRef.current = c;
      contentRef.current = c;
      if (!isMarkdownFile(activeFile)) setMode('edit'); // no markdown preview for scripts
    });
    return () => { cancelled = true; };
  }, [activeFile]);

  const dirty = content !== null && content !== savedRef.current;
  const canPreview = isMarkdownFile(activeFile);

  // A leave request joins the Save already in progress, including a rename.
  const save = useCallback((): Promise<boolean> => {
    if (saveInFlight.current) return saveInFlight.current;
    if (content === null) return Promise.resolve(true);
    const draft = contentRef.current;
    if (uncertainDraft.current === null && draft === savedRef.current) {
      setError(null);
      return Promise.resolve(true);
    }

    setSaving(true);
    const write = async () => {
      const target = actualNameRef.current;
      const file = activeFileRef.current;
      try {
        // Read back the acknowledged location before retrying an uncertain
        // write. An unacknowledged rename has no safe target if it moved.
        if (uncertainDraft.current !== null) {
          const persisted = file === SKILL_MD
            ? await window.shelfApi.skills.get(target)
            : await window.shelfApi.skills.readFile(target, file);
          if (persisted !== savedRef.current && persisted !== uncertainDraft.current) {
            throw new Error('Cannot confirm the saved skill at its last known location. The draft is still open.');
          }
          savedRef.current = persisted;
          uncertainDraft.current = null;
          if (persisted === draft) {
            setError(null);
            return true;
          }
        }

        uncertainDraft.current = draft;
        const res = await window.shelfApi.skills.saveEditor({ name: target, activeFile: file, content: draft });
        uncertainDraft.current = res.uncertain ? draft : null;
        actualNameRef.current = res.name;
        if (res.name !== name) onRenamed(res.name);
        if (res.saved.content) savedRef.current = draft;
        if (!res.ok) { setError(res.error ?? 'Save failed'); return false; }
        setError(null);
        return true;
      } catch (error) {
        setError(String(error));
        return false;
      } finally {
        saveInFlight.current = null;
        setSaving(false);
      }
    };
    saveInFlight.current = write();
    return saveInFlight.current;
  }, [name, onRenamed, content]);

  const flush = useCallback(async () => {
    if (leaving.current) return false;
    leaving.current = true;
    try {
      do {
        if (!(await save())) return false;
      } while (contentRef.current !== savedRef.current);
      return true;
    } finally {
      leaving.current = false;
    }
  }, [save]);

  useImperativeHandle(ref, () => ({ flush }), [flush]);

  // Switch files — flush (save) the current one first; a rejected save keeps you put.
  const switchFile = useCallback(async (target: string) => {
    if (target === activeFileRef.current || leaving.current) return;
    if (!(await flush())) return;
    setError(null);
    setActiveFile(target);
  }, [flush]);

  const submitNewFile = useCallback(async () => {
    const p = newPath.trim();
    if (!p || leaving.current) return;
    if (!(await flush())) return;
    const res = await window.shelfApi.skills.writeFile(actualNameRef.current, p, '');
    if (!res.ok) { setError(res.error ?? 'Could not create file'); return; }
    setError(null);
    setAdding(false);
    setNewPath('');
    await refreshFiles();
    setActiveFile(p);
  }, [newPath, flush, refreshFiles]);

  const deleteFile = useCallback(async (file: string) => {
    const ok = await window.shelfApi.dialog.confirm('Delete file', `Delete "${file}" from skill "${name}"?`, 'Delete');
    if (!ok) return;
    const res = await window.shelfApi.skills.deleteFile(actualNameRef.current, file);
    if (!res.ok) { setError(res.error ?? 'Delete failed'); return; }
    await refreshFiles();
    if (activeFileRef.current === file) setActiveFile(SKILL_MD);
  }, [name, refreshFiles]);

  const previewHtml = useMemo(() => {
    if (content === null || !canPreview) return '';
    // SKILL.md hides its frontmatter in preview; an aux .md renders whole.
    const body = activeFile === SKILL_MD
      ? content.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
      : content;
    return renderMarkdown(body, { breaks: true });
  }, [content, canPreview, activeFile]);

  // Lock only fences the AGENT out (enforced main-side) — the manager UI here
  // can always toggle it. The list refresh that reflects the new icon arrives
  // via the SKILLS_CHANGED subscription in the parent.
  const toggleLock = useCallback(async () => {
    await window.shelfApi.skills.setLocked(actualNameRef.current, !locked);
  }, [locked]);

  // Enable/disable is a MOUNT toggle (not an edit gate): disabling removes the
  // skill from the projected tree so agents stop loading it. The list refresh
  // reflecting the new state arrives via the SKILLS_CHANGED subscription.
  const toggleDisabled = useCallback(async () => {
    await window.shelfApi.skills.setDisabled(actualNameRef.current, !disabled);
  }, [disabled]);

  const handleDelete = useCallback(async () => {
    const ok = await window.shelfApi.dialog.confirm('Delete skill', `Delete skill "${name}"? This cannot be undone.`, 'Delete');
    if (!ok) return;
    await window.shelfApi.skills.delete(actualNameRef.current);
    onDeleted();
  }, [name, onDeleted]);

  const showFilesBox = files.length > 0 || adding;

  return (
    <>
      <PanelActionBar className="skills-editor-actions notes-mode-row">
        <PanelButton className="notes-mode-btn" aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>Edit</PanelButton>
        {canPreview && (
          <PanelButton className="notes-mode-btn" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>Preview</PanelButton>
        )}
        <PanelButton
          className="skills-addfile-btn"
          onClick={() => { setAdding(true); setNewPath(''); }}
          title="Add a file (script / reference) to this skill"
        >+ File</PanelButton>
        <span className="skills-editor-action-spacer" />
        <PanelButton
          variant="primary"
          className="notes-send-btn"
          onClick={() => void save()}
          disabled={saving || (!dirty && !error)}
          title={activeFile === SKILL_MD ? 'Save (renames the folder if the frontmatter name changed)' : `Save ${activeFile}`}
        >
          {saving ? 'Saving…' : 'Save'}
        </PanelButton>
        <PanelButton
          className={`skills-enable-btn ${disabled ? 'disabled' : ''}`}
          onClick={() => void toggleDisabled()}
          title={disabled ? 'Disabled — not loaded by agents. Click to enable' : 'Enabled — click to disable (removes it from agent context)'}
        >
          <PowerIcon size={13} />
          {disabled ? 'Disabled' : 'Enabled'}
        </PanelButton>
        <PanelButton
          className="skills-lock-btn"
          onClick={() => void toggleLock()}
          title={locked ? 'Locked against agent edits — click to unlock' : 'Lock against agent edits'}
        >
          {locked ? <LockIcon size={13} /> : <UnlockIcon size={13} />}
          {locked ? 'Locked' : 'Lock'}
        </PanelButton>
        <PanelButton variant="danger" onClick={handleDelete} title="Delete this skill">Delete</PanelButton>
      </PanelActionBar>

      {showFilesBox && (
        <div className="skills-files" onKeyDown={moveMenuFocus}>
          <div
            className={`skills-file-item ${activeFile === SKILL_MD ? 'active' : ''}`}
          >
            <button type="button" className="skills-file-name" onClick={() => void switchFile(SKILL_MD)}>
              {SKILL_MD}
            </button>
          </div>
          {files.map((f) => (
            <div
              key={f}
              className={`skills-file-item ${activeFile === f ? 'active' : ''}`}
            >
              <button type="button" className="skills-file-name" onClick={() => void switchFile(f)}>
                {f}
              </button>
              <button
                type="button"
                className="skills-file-del"
                aria-label={`Delete ${f}`}
                title={`Delete ${f}`}
                onClick={() => void deleteFile(f)}
              >×</button>
            </div>
          ))}
          {adding && (
            <div className="skills-file-add">
              <input
                className="skills-file-add-input"
                autoFocus
                value={newPath}
                placeholder="scripts/build.sh"
                spellCheck={false}
                onChange={(e) => setNewPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submitNewFile();
                  else if (e.key === 'Escape') { setAdding(false); setNewPath(''); }
                }}
              />
              <button className="skills-file-add-cancel" onClick={() => { setAdding(false); setNewPath(''); }}>Cancel</button>
              <button className="skills-file-add-ok" onClick={() => void submitNewFile()} disabled={!newPath.trim()}>Add</button>
            </div>
          )}
        </div>
      )}

      {error && <div className="skills-error" role="alert">{error}</div>}
      <div className="notes-body">
        {content === null ? (
          <PanelEmptyState>Loading…</PanelEmptyState>
        ) : mode === 'edit' || !canPreview ? (
          <textarea
            className="notes-textarea"
            value={content}
            onChange={(e) => { setContent(e.target.value); contentRef.current = e.target.value; }}
            placeholder={activeFile === SKILL_MD ? 'SKILL.md — paste a skill, or fill in the template.' : activeFile}
            spellCheck={false}
            disabled={saving}
          />
        ) : (
          <div className="notes-preview markdown-preview-tables" {...{ [LINK_OPEN.skillAttribute]: actualNameRef.current, [LINK_OPEN.skillFileAttribute]: activeFile }} dangerouslySetInnerHTML={{ __html: previewHtml }} />
        )}
      </div>
    </>
  );
});
