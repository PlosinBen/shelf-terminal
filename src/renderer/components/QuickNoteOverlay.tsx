import React, { useState, useRef, useLayoutEffect, useCallback } from 'react';
import { IPC } from '../../shared/ipc-channels';
import { useStore, closeQuickNote } from '../store';
import { parseDataTransfer } from '../utils/parse-data-transfer';
import { NoteImage } from './NoteImage';
import { dismissOnBackdrop, dismissOnEscape, useDialogFocus } from '../utils/renderer-overlay';
import { ShelfModalSurface } from './ShelfModalSurface';

export const QUICK_NOTE_HEADING_ID = 'quick-note-heading';

export function QuickNoteOverlay() {
  const { quickNoteProjectId, projects } = useStore();
  const project = projects.find(candidate => candidate.id === quickNoteProjectId);
  if (!project) return null;
  return <ShelfModalSurface labelledBy={QUICK_NOTE_HEADING_ID} initialFocus=".quick-note-textarea" dismiss={closeQuickNote}>
    <QuickNoteDialog project={project} close={closeQuickNote} focusOnMount={false} />
  </ShelfModalSurface>;
}

/**
 * Floating overlay for jotting a note without opening the Notes sidebar.
 *
 * - Enter submits (Shift+Enter inserts a newline).
 * - Esc cancels — the draft is discarded.
 * - Closes silently on success; the new note is appended to the active
 *   project's notes via `quickCreateNote` (atomic create + body + auto-title).
 * - Disabled when there is no active project (the keybinding short-circuits
 *   before opening, but we double-check here as a safety net).
 *
 * Image paste mirrors NotesView: pasted images are uploaded via
 * `notes.saveImage`, the textarea stays pure text, and thumbnails render
 * below the textarea. On submit, `quickCreate` receives `body` and `images`
 * separately — they live in the note's frontmatter `images` array, not
 * inline in the body, so the same note can be opened and edited later in
 * NotesView without any format surprises. Submit is allowed whenever
 * `body` OR `images` is non-empty.
 */
export function QuickNoteDialog({ project, close, focusOnMount = true }: {
  project: { id: string; name: string }; close: () => void; focusOnMount?: boolean;
}) {
  const [body, setBody] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [stagingImages, setStagingImages] = useState(false);
  const [imageError, setImageError] = useState(false);
  const draftRef = useRef<{ pendingPastes: number } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const dialogRef = useDialogFocus('.quick-note-textarea', focusOnMount);

  useLayoutEffect(() => {
    draftRef.current = { pendingPastes: 0 };
    return () => { draftRef.current = null; };
  }, []);

  useLayoutEffect(() => {
    if (saveError) textareaRef.current?.focus();
  }, [saveError]);

  const handlePaste = useCallback(async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const draft = draftRef.current;
    if (!draft || submitting) return;
    const items = parseDataTransfer(e.clipboardData);
    const pastedImages = items.filter((i) => i.isImage);
    if (pastedImages.length === 0) return; // pure text → textarea handles
    e.preventDefault();
    if (draft.pendingPastes === 0) setImageError(false);
    draft.pendingPastes += 1;
    setStagingImages(true);
    try {
      for (const item of pastedImages) {
        if (!item.isImage || draftRef.current !== draft) continue;
        try {
          const buffer = await item.file.arrayBuffer();
          if (draftRef.current !== draft) return;
          const filename = await window.shelfApi.notes.saveImage(project.id, buffer, item.ext);
          if (draftRef.current === draft) setImages((prev) => [...prev, filename]);
        } catch (err) {
          if (draftRef.current === draft) setImageError(true);
          // eslint-disable-next-line no-console
          console.error('quick-note: image paste failed', err);
        }
      }
    } finally {
      draft.pendingPastes -= 1;
      if (draftRef.current === draft) setStagingImages(draft.pendingPastes > 0);
    }
  }, [project, submitting]);

  const removeImage = useCallback((filename: string) => {
    setImages((prev) => prev.filter((f) => f !== filename));
  }, []);

  const submit = useCallback(async () => {
    const draft = draftRef.current;
    if (!draft || submitting || stagingImages || draft.pendingPastes) return;
    const trimmed = body.trim();
    // Allow submission when either text or at least one image is present.
    // Pure-image notes are legitimate quick captures (a screenshot with no
    // commentary still has value).
    if (!trimmed && images.length === 0) {
      close();
      return;
    }
    setSaveError(null);
    setSubmitting(true);
    try {
      await window.shelfApi.notes.quickCreate(project.id, body, images);
    } catch (err) {
      if (draftRef.current !== draft) return;
      const message = err instanceof Error ? err.message : String(err);
      const reason = message.replace(`Error invoking remote method '${IPC.NOTES_QUICK_CREATE}': `, '').replace(/^Error: /, '');
      setSaveError(reason || 'Unknown error');
      setSubmitting(false);
      return;
    }
    if (draftRef.current === draft) close();
  }, [body, images, project, stagingImages, submitting, close]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter submits; Shift+Enter inserts a newline (default behavior).
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div className="quick-note-overlay" onMouseDown={e => dismissOnBackdrop(e, close)}>
      <div className="quick-note-panel" ref={dialogRef} tabIndex={-1}
        onKeyDown={event => dismissOnEscape(event, close)}>
        <div className="quick-note-header">
          <span className="quick-note-title" id={QUICK_NOTE_HEADING_ID}>Quick Note</span>
          <span className="quick-note-project">{project.name}</span>
        </div>
        <textarea
          ref={textareaRef}
          className="quick-note-textarea"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder="Jot a note… Enter to save, Shift+Enter for newline, Esc to cancel. Paste images to attach."
          rows={6}
          disabled={submitting}
        />
        {stagingImages && <div className="notes-image-staging" role="status">Adding images…</div>}
        {imageError && <div className="notes-save-error" role="alert">Could not add the pasted image. Paste it again to retry.</div>}
        {saveError && <div className="notes-save-error quick-note-save-error" role="alert">
          Could not save note. {saveError} Press Enter to retry.
        </div>}
        {images.length > 0 && (
          <div className="quick-note-images">
            {images.map((filename) => (
              <NoteImage
                key={filename}
                projectId={project.id}
                filename={filename}
                onRemove={() => removeImage(filename)}
              />
            ))}
          </div>
        )}
        <div className="quick-note-hint">
          <span>Enter <span className="quick-note-kbd">⏎</span> save · Shift+Enter newline · Esc cancel</span>
        </div>
      </div>
    </div>
  );
}
