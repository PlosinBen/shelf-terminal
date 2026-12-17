import { PanelActionBar, PanelButton, PanelEmptyState } from './PanelContent';
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react';
import { useStore, closeRightSidebar, setChatStage, setActiveTab, getProjectById, getProjectIndexById } from '../store';
import { renderMarkdown } from '../utils/markdown';
import { parseDataTransfer } from '../utils/parse-data-transfer';
import { NoteImage } from './NoteImage';
import type { Mode, Note } from './notes-types';
import { linkSourceAttributes } from '@shared/link-open-intent';

export interface NoteEditorHandle {
  /** Flush the latest draft or delete an empty note before leaving.
   *  Returns false when persistence fails or an exit is already pending. */
  close: () => Promise<boolean>;
}

interface NoteEditorProps {
  projectId: string;
  noteId: string;
  onAfterSave: () => void;
  onDelete: () => void;
  /** Called when the editor wants to navigate back to the list
   *  (e.g. user toggled Done). Parent runs `close()` then unmounts us. */
  onRequestBack: () => void;
}

export const NoteEditor = forwardRef<NoteEditorHandle, NoteEditorProps>(function NoteEditor({
  projectId, noteId, onAfterSave, onDelete, onRequestBack,
}, ref) {
  const { projects } = useStore();
  const project = projects.find(project => project.id === projectId);
  // Send to Chat is only enabled when this project has at least one agent
  // tab to consume the staged payload.
  const hasAgentTab = !!project && project.tabs.some((t) => t.type === 'agent');

  const [note, setNote] = useState<Note | null>(null);
  const [mode, setMode] = useState<Mode>('edit');
  const [title, setTitle] = useState('');
  const [titleOverridden, setTitleOverridden] = useState(false);
  const [body, setBody] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [isDone, setIsDone] = useState(false);
  const [sending, setSending] = useState(false);
  const [closing, setClosing] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [stagingImages, setStagingImages] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  type SavedSnapshot = { title: string; body: string; images: string[]; isDone: boolean };
  const closingRef = useRef(false);
  const revision = useRef<number | null>(null);
  const noteLoad = useRef<Promise<Note | null> | null>(null);
  const pendingSave = useRef<Promise<void> | null>(null);
  const pendingPastes = useRef(new Set<Promise<void>>());
  const draftRef = useRef<SavedSnapshot>({ title: '', body: '', images: [], isDone: false });
  useLayoutEffect(() => {
    draftRef.current = { title, body, images, isDone };
  }, [title, body, images, isDone]);
  const lastSavedRef = useRef<SavedSnapshot>({ title: '', body: '', images: [], isDone: false });

  useLayoutEffect(() => {
    let cancelled = false;
    noteLoad.current = window.shelfApi.notes.get(projectId, noteId).then((n) => {
      if (cancelled || !n) return null;
      draftRef.current = { title: n.title, body: n.body, images: n.images, isDone: n.isDone };
      revision.current = n.revision;
      setNote(n);
      setTitle(n.title);
      setBody(n.body);
      setImages(n.images);
      setIsDone(n.isDone);
      setTitleOverridden(n.title.length > 0);
      lastSavedRef.current = { title: n.title, body: n.body, images: n.images, isDone: n.isDone };
      requestAnimationFrame(() => textareaRef.current?.focus());
      return n;
    }).catch(error => {
      if (!cancelled) setSaveError(String(error));
      return null;
    });
    return () => { cancelled = true; };
  }, [projectId, noteId]);

  // Auto-derive title from first H1 until the user overrides.
  useEffect(() => {
    if (titleOverridden) return;
    const m = body.match(/^#\s+(.+?)\s*$/m);
    const derived = m ? m[1].trim() : '';
    setTitle(derived);
  }, [body, titleOverridden]);

  const cancelScheduledSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
  }, []);

  // Autosave and explicit saves share the same write slot. Read the draft only
  // after the previous write settles, so an older acknowledgement cannot win.
  const writeDraft = useCallback(async (leaving: boolean) => {
    const snapshot = { ...draftRef.current };
    const expectedRevision = revision.current;
    if (expectedRevision === null) throw new Error('The note is unavailable.');
    if (leaving) {
      snapshot.title = snapshot.title.trim();
      if (!snapshot.title && !snapshot.body.trim() && snapshot.images.length === 0) {
        await window.shelfApi.notes.delete(projectId, noteId, expectedRevision);
        return;
      }
      const firstLine = snapshot.body.split('\n').map(line => line.trim()).find(Boolean) ?? '';
      snapshot.title ||= firstLine.replace(/^#+\s+/, '').slice(0, 80);
    }
    const saved = lastSavedRef.current;
    if (saved.title === snapshot.title && saved.body === snapshot.body &&
        saved.images === snapshot.images && saved.isDone === snapshot.isDone) return;
    const updated = await window.shelfApi.notes.update(projectId, noteId, { ...snapshot, expectedRevision });
    if (!updated) throw new Error('The note no longer exists.');
    if (!updated.ok) throw new Error('This note changed in another view. Your draft is still here.');
    revision.current = updated.note.revision;
    lastSavedRef.current = snapshot;
    onAfterSave();
  }, [projectId, noteId, onAfterSave]);

  const save = useCallback(async (leaving = false): Promise<boolean> => {
    if (closingRef.current && !leaving) return false;
    cancelScheduledSave();
    try {
      while (pendingSave.current || pendingPastes.current.size) {
        if (pendingSave.current) await pendingSave.current;
        else await Promise.all(pendingPastes.current);
      }
      if (closingRef.current && !leaving) return false;
      const write = writeDraft(leaving);
      pendingSave.current = write;
      try {
        await write;
      } finally {
        pendingSave.current = null;
      }
      setSaveError(null);
      return true;
    } catch (error) {
      setSaveError(String(error));
      return false;
    }
  }, [cancelScheduledSave, writeDraft]);

  useEffect(() => {
    if (!note || closingRef.current) return;
    saveTimerRef.current = setTimeout(() => { void save(); }, 600);
    return cancelScheduledSave;
  }, [title, body, images, isDone, note, save, cancelScheduledSave]);

  const switchMode = useCallback(async (next: Mode) => {
    if (next === mode || closingRef.current) return;
    if (mode === 'edit' && !(await save())) return;
    if (!closingRef.current) setMode(next);
  }, [mode, save]);

  const close = useCallback(async () => {
    if (closingRef.current) return false;
    closingRef.current = true;
    setClosing(true);
    cancelScheduledSave();
    try {
      if (!(await noteLoad.current)) return true;
      return await save(true);
    } catch (error) {
      setSaveError(String(error));
      return false;
    } finally {
      closingRef.current = false;
      setClosing(false);
    }
  }, [save, cancelScheduledSave]);

  useImperativeHandle(ref, () => ({ close }), [close]);

  const handleToggleDone = useCallback((next: boolean) => {
    setIsDone(next);
    draftRef.current.isDone = next;
    if (next) onRequestBack();
  }, [onRequestBack]);

  const handlePaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const attachments = parseDataTransfer(e.clipboardData).filter(item => item.isImage);
    if (attachments.length === 0) return;
    e.preventDefault();
    if (closingRef.current) return;
    const paste = (async () => {
      await pendingSave.current?.catch(() => {});
      for (const item of attachments) {
        if (!item.isImage) continue;
        const buffer = await item.file.arrayBuffer();
        const filename = await window.shelfApi.notes.saveImage(projectId, noteId, buffer, item.ext);
        const next = [...draftRef.current.images, filename];
        draftRef.current.images = next;
        setImages(next);
      }
    })();
    pendingPastes.current.add(paste);
    setStagingImages(true);
    void paste.catch(error => setSaveError(String(error))).finally(() => {
      pendingPastes.current.delete(paste);
      setStagingImages(pendingPastes.current.size > 0);
    });
  }, [projectId, noteId]);

  const removeImage = useCallback((filename: string) => {
    setImages((prev) => prev.filter((f) => f !== filename));
  }, []);

  const handleSendToChat = useCallback(async () => {
    if (sending) return;
    setSending(true);
    try {
      // Read every attachment into a data URI so the agent IPC pipeline (which
      // expects strings, see AgentView's pendingImages) can carry them through.
      const dataUris = await Promise.all(images.map(async (filename) => {
        const buf = await window.shelfApi.notes.readImage(projectId, noteId, filename);
        if (!buf) return null;
        const ext = filename.toLowerCase().split('.').pop() ?? 'png';
        const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
        return await new Promise<string | null>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(new Blob([buf], { type: mime }));
        });
      }));
      const cleanImages = dataUris.filter((u): u is string => typeof u === 'string');
      const index = getProjectIndexById(projectId);
      const agentIndex = getProjectById(projectId)?.tabs.findIndex(tab => tab.type === 'agent') ?? -1;
      if (agentIndex < 0) throw new Error('Project Agent is unavailable');
      setChatStage({ projectId, text: body, images: cleanImages });
      // Switch to the agent tab in this project so the consumer effect fires
      // immediately. If multiple agent tabs, we go to the first — the staged
      // payload is single-slot so this is unambiguous.
      setActiveTab(index, agentIndex);
      closeRightSidebar('notes');
    } catch (error) {
      setSaveError(String(error));
    } finally {
      setSending(false);
    }
  }, [sending, images, projectId, noteId, body]);

  const html = useMemo(() => {
    if (!projectId) return '';
    return renderMarkdown(body, { breaks: true });
  }, [body, projectId]);

  if (!note) {
    return saveError
      ? <div className="notes-save-error" role="alert">{saveError}</div>
      : <PanelEmptyState className="notes-empty">Loading…</PanelEmptyState>;
  }

  return (
    <>
      <div className="notes-meta-row" inert={closing}>
        <input
          className="notes-title-input"
          placeholder="Title"
          value={title}
          onChange={(e) => { setTitle(e.target.value); setTitleOverridden(true); }}
        />
        <label className="notes-done-toggle">
          <input
            type="checkbox"
            checked={isDone}
            onChange={(e) => handleToggleDone(e.target.checked)}
          />
          Done
        </label>
      </div>
      <PanelActionBar className="notes-mode-row" inert={closing}>
        <PanelButton
          className={`notes-mode-btn ${mode === 'preview' ? 'active' : ''}`}
          onClick={() => switchMode('preview')}
        >
          Preview
        </PanelButton>
        <PanelButton
          className={`notes-mode-btn ${mode === 'edit' ? 'active' : ''}`}
          onClick={() => switchMode('edit')}
        >
          Edit
        </PanelButton>
        <span className="notes-mode-spacer" />
        <PanelButton variant="primary"
          className="notes-send-btn"
          onClick={handleSendToChat}
          disabled={!hasAgentTab || sending || stagingImages || (body.trim() === '' && images.length === 0)}
          title={hasAgentTab ? 'Send note to agent chat' : 'Open an agent tab in this project first'}
        >
          {sending ? 'Sending…' : 'Send to Chat'}
        </PanelButton>
        <PanelButton variant="danger" className="notes-delete-btn" onClick={onDelete} title="Delete note">Delete</PanelButton>
      </PanelActionBar>
      {saveError && <div className="notes-save-error" role="alert">{saveError}</div>}
      {stagingImages && <div className="notes-image-staging" role="status">Adding images…</div>}
      <div className="notes-body" inert={closing}>
        {mode === 'edit' ? (
          <textarea
            ref={textareaRef}
            className="notes-textarea"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onPaste={handlePaste}
            placeholder="Write notes here. Paste images directly."
            spellCheck={false}
          />
        ) : body.trim() === '' && images.length === 0 ? (
          <PanelEmptyState className="notes-empty">(empty)</PanelEmptyState>
        ) : (
          <div className="notes-preview" {...linkSourceAttributes(projectId, noteId, true)} dangerouslySetInnerHTML={{ __html: html }} />
        )}
        {images.length > 0 && (
          <div className="notes-images">
            {images.map((filename) => (
              <NoteImage
                key={filename}
                projectId={projectId}
                noteId={noteId}
                filename={filename}
                onRemove={() => removeImage(filename)}
              />
            ))}
          </div>
        )}
      </div>
    </>
  );
});
