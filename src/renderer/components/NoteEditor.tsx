import { acceptanceIssue, acceptanceLabel, confirmNoteAction } from './note-assignments';
import { NOTE_ASSIGNMENT, type NoteAssignmentView } from '@shared/note-assignment';
import { PanelActionBar, PanelButton, PanelEmptyState } from './PanelContent';
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useId, forwardRef, useImperativeHandle } from 'react';
import { useStore, closeRightSidebar, setChatStage, setActiveTab, getProjectById, getProjectIndexById } from '../store';
import { renderMarkdown } from '../utils/markdown';
import { parseDataTransfer, type PastedItem } from '../utils/parse-data-transfer';
import { NoteImage } from './NoteImage';
import type { Mode } from './notes-types';
import type { MarkdownNote } from '@shared/markdown-note';
import { DetailPopover, RightPanelDetail } from './RightPanelDetail';
import { RightPanelIconButton } from './RightPanel';
import { CheckIcon, EditIcon, MoreIcon, SendIcon } from './icons';
import { notePreview } from '../utils/note-preview';
import { NoteDetails } from './NotesList';
import { noteImageLinks, noteImageReference, unlinkNoteImage } from './note-image-references';
import { linkSourceAttributes } from '@shared/link-open-intent';
import { openAssignedWorker } from '../work-note-navigation';

export interface NoteEditorHandle {
  /** Flush the latest draft or delete an empty note before leaving.
   *  Returns false when persistence fails or an exit is already pending. */
  close: () => Promise<boolean>;
}

interface NoteEditorProps {
  projectId: string;
  noteId: string;
  onAfterSave: () => void;
  onRemoved: () => void;
  isNew?: boolean;
  author?: string;
  sourceProject?: string;
  assignment?: NoteAssignmentView;
  statusBlocked?: boolean;
  arrival?: { changed: boolean };
  workNoteProjectName?: string;
  onAssignmentChanged?: () => void;
  /** Called when the editor wants to navigate back to the list
   *  (e.g. user toggled Done). Parent runs `close()` then unmounts us. */
  onRequestBack: () => void;
}

function NoteAcceptanceButton({ label, reason, onClick }: { label: string; reason?: string; onClick: () => void }) {
  const reasonId = useId();
  return <span className="notes-accept-action">
    <PanelButton aria-disabled={reason ? true : undefined} aria-describedby={reason ? reasonId : undefined}
      onClick={reason ? undefined : onClick}>{label}</PanelButton>
    {reason && <span className="right-panel-tooltip" id={reasonId} role="tooltip">{reason}</span>}
  </span>;
}

export const NoteEditor = forwardRef<NoteEditorHandle, NoteEditorProps>(function NoteEditor({
  projectId, noteId, onAfterSave, onRemoved, onRequestBack, isNew, author, sourceProject, assignment, statusBlocked, onAssignmentChanged,
  arrival, workNoteProjectName,
}, ref) {
  const data = window.shelfApi.notes;
  const acceptIssue = assignment && acceptanceIssue(assignment);
  const trashReasonId = useId();
  const acceptancePending = assignment?.acceptingRevision !== undefined;
  const { projects } = useStore();
  const project = projects.find(project => project.id === projectId);
  // Send to Chat is only enabled when this project has at least one agent
  // tab to consume the staged payload.
  const hasAgentTab = !!project && project.tabs.some((t) => t.type === 'agent');

  const [note, setNote] = useState<MarkdownNote | null>(null);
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

  const [loadVersion, setLoadVersion] = useState(0);
  const [blocked, setBlocked] = useState<'conflict' | 'missing'>();
  const [copyStatus, setCopyStatus] = useState('');
  const managedImages = useRef(new Set<string>());
  const revisionRef = useRef<number | undefined>(undefined);
  const blockedRef = useRef<typeof blocked>(undefined);
  const discardDraftRef = useRef(false);
  const imageInputId = useId();
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const openedFromLink = useRef(!!arrival);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  type SavedSnapshot = { title: string; body: string; images: string[]; isDone: boolean };
  const closingRef = useRef(false);
  const noteLoad = useRef<Promise<MarkdownNote | null> | null>(null);
  const pendingSave = useRef<Promise<void> | null>(null);
  const pendingPastes = useRef(new Set<Promise<void>>());
  const draftRef = useRef<SavedSnapshot>({ title: '', body: '', images: [], isDone: false });
  useLayoutEffect(() => {
    draftRef.current = { title, body, images, isDone };
  }, [title, body, images, isDone]);
  const lastSavedRef = useRef<SavedSnapshot>({ title: '', body: '', images: [], isDone: false });

  useLayoutEffect(() => {
    let cancelled = false;
    noteLoad.current = data.getRoot(projectId, noteId).then((n) => {
      if (cancelled) return null;
      if (!n) throw new Error('The note no longer exists.');
      revisionRef.current = n.revision;
      blockedRef.current = undefined;
      setBlocked(undefined);
      setSaveError(null);
      draftRef.current = { title: n.title, body: n.body, images: n.images, isDone: n.isDone };
      managedImages.current = noteImageLinks(n.body).names;
      if (!isNew) setMode('preview');
      setNote(n);
      setTitle(n.title);
      setBody(n.body);
      setImages(n.images);
      setIsDone(n.isDone);
      setTitleOverridden(n.title.length > 0);
      lastSavedRef.current = { title: n.title, body: n.body, images: n.images, isDone: n.isDone };
      requestAnimationFrame(() => {
        if (cancelled || (openedFromLink.current && loadVersion === 0)) return;
        if (!isNew) editButtonRef.current?.focus();
        else textareaRef.current?.focus();
      });
      return n;
    }).catch(error => {
      if (!cancelled) setSaveError(String(error));
      return null;
    });
    return () => { cancelled = true; };
  }, [data, isNew, projectId, noteId, loadVersion]);

  // Auto-derive title from first H1 until the user overrides.
  useEffect(() => {
    if (!isNew || titleOverridden) return;
    const m = body.match(/^#\s+(.+?)\s*$/m);
    const derived = m ? m[1].trim() : '';
    setTitle(derived);
  }, [body, isNew, titleOverridden]);

  const cancelScheduledSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
  }, []);

  // Autosave and explicit saves share the same write slot. Read the draft only
  // after the previous write settles, so an older acknowledgement cannot win.
  const writeDraft = useCallback(async (purpose: 'save' | 'exit' | 'trash') => {
    const draft = draftRef.current;
    const snapshot = { ...draft };
    const revision = revisionRef.current;
    if (revision === undefined) throw new Error('The note has not loaded.');
    const references = noteImageLinks(snapshot.body).names;
    snapshot.images = snapshot.images.filter(name => !managedImages.current.has(name) || references.has(name));
    if (isNew && purpose !== 'save') {
      snapshot.title = snapshot.title.trim();
      if (purpose === 'exit' && !assignment && !statusBlocked && !snapshot.title && !snapshot.body.trim() && snapshot.images.length === 0) {
        await data.delete(projectId, noteId, revision);
        return;
      }
      const firstLine = snapshot.body.split('\n').map(line => line.trim()).find(Boolean) ?? '';
      snapshot.title ||= firstLine.replace(/^#+\s+/, '').slice(0, 80);
    }
    const saved = lastSavedRef.current;
    if (saved.title === snapshot.title && saved.body === snapshot.body &&
        saved.images === draft.images && saved.isDone === snapshot.isDone) return;
    const { isDone: nextStatus, ...content } = snapshot;
    const updated = await data.update(projectId, noteId, {
      ...content, expectedRevision: revision,
      ...(!assignment && !statusBlocked && saved.isDone !== nextStatus ? { isDone: nextStatus } : {}),
    });
    if (!updated) {
      blockedRef.current = 'missing';
      setBlocked('missing');
      throw new Error('The note no longer exists. Your draft is still here.');
    }
    if (!updated.ok) {
      blockedRef.current = 'conflict';
      setBlocked('conflict');
      throw new Error(`This note changed elsewhere (revision ${updated.currentRevision}). Your draft is still here.`);
    }
    revisionRef.current = updated.note.revision;
    setNote(updated.note);
    lastSavedRef.current = { ...snapshot, isDone: updated.note.isDone, images: draft.images };
    onAfterSave();
  }, [data, isNew, projectId, noteId, onAfterSave, assignment, statusBlocked]);

  const save = useCallback(async (purpose: 'save' | 'exit' | 'trash' = 'save'): Promise<boolean> => {
    if (blockedRef.current || (closingRef.current && purpose === 'save')) return false;
    cancelScheduledSave();
    try {
      while (pendingSave.current || pendingPastes.current.size) {
        if (pendingSave.current) await pendingSave.current;
        else await Promise.all(pendingPastes.current);
      }
      if (blockedRef.current || (closingRef.current && purpose === 'save')) return false;
      const write = writeDraft(purpose);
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
    if (!note || closingRef.current || blocked) return;
    saveTimerRef.current = setTimeout(() => { void save(); }, 600);
    return cancelScheduledSave;
  }, [title, body, images, isDone, note, save, cancelScheduledSave, blocked]);

  const switchMode = useCallback(async (next: Mode) => {
    if (next === mode || closingRef.current) return;
    if (mode === 'edit' && !(await save())) return;
    if (!closingRef.current) {
      setMode(next);
      if (next === 'edit') requestAnimationFrame(() => textareaRef.current?.focus());
    }
  }, [mode, save]);

  const close = useCallback(async () => {
    if (discardDraftRef.current) return true;
    if (closingRef.current) return false;
    closingRef.current = true;
    setClosing(true);
    cancelScheduledSave();
    try {
      if (!(await noteLoad.current)) return true;
      return await save('exit');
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
    if (assignment || statusBlocked) return;
    setIsDone(next);
    draftRef.current.isDone = next;
    if (next) onRequestBack();
  }, [onRequestBack, assignment, statusBlocked]);

  const addImages = useCallback((files: PastedItem[]) => {
    if (!files.length || acceptancePending || closingRef.current || blockedRef.current) return;
    const paste = (async () => {
      await pendingSave.current;
      if (blockedRef.current) return;
      for (const item of files) {
        if (item.kind !== 'file' || !item.isImage) continue;
        const buffer = await item.file.arrayBuffer();
        const filename = await data.saveImage(projectId, noteId, buffer, item.ext);
        const next = [...draftRef.current.images, filename];
        draftRef.current.images = next;
        setImages(next);
        if (revisionRef.current !== undefined) {
          managedImages.current.add(filename);
          const currentBody = draftRef.current.body;
          const nextBody = [currentBody, noteImageReference(filename)].filter(Boolean).join('\n\n');
          draftRef.current.body = nextBody;
          setBody(nextBody);
        }
      }
    })();
    pendingPastes.current.add(paste);
    setStagingImages(true);
    void paste.catch(error => setSaveError(String(error))).finally(() => {
      pendingPastes.current.delete(paste);
      setStagingImages(pendingPastes.current.size > 0);
    });
  }, [data, projectId, noteId, acceptancePending]);

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = parseDataTransfer(event.clipboardData).filter(item => item.kind === 'file' && item.isImage);
    if (!files.length) return;
    event.preventDefault();
    addImages(files);
  };

  const removeImage = (filename: string) => {
    const nextBody = unlinkNoteImage(body, filename);
    if (nextBody === null) {
      setSaveError('Remove this image’s Markdown references before unlinking it.');
      return;
    }
    setBody(nextBody);
    setImages(previous => previous.filter(name => name !== filename));
  };

  const handleRemove = async () => {
    if (closingRef.current || blockedRef.current || assignment || statusBlocked) return;
    closingRef.current = true;
    setClosing(true);
    cancelScheduledSave();
    try {
      if (!(await save('trash'))) return;
      const revision = revisionRef.current;
      if (revision === undefined) return;
      const confirmed = await window.shelfApi.dialog.confirm(
        'Move note to Trash', 'Move this note to Trash?', 'Move to Trash',
      );
      if (!confirmed) return;
      await data.delete(projectId, noteId, revision);
      onRemoved();
    } catch (error) {
      setSaveError(String(error));
    } finally {
      closingRef.current = false;
      setClosing(false);
    }
  };

  const handleAccept = async () => {
    if (!assignment || acceptIssue || statusBlocked || closingRef.current || blockedRef.current) return;
    closingRef.current = true;
    setClosing(true);
    const matchesSavedRevision = async () => {
      const latest = await data.getRoot(projectId, noteId);
      if (latest?.revision === revisionRef.current) return true;
      const reason = latest ? 'conflict' : 'missing';
      blockedRef.current = reason;
      setBlocked(reason);
      return false;
    };
    try {
      if (!(await save('trash'))) return;
      const revision = revisionRef.current;
      if (revision === undefined) return;
      if (!(await matchesSavedRevision())) throw new Error('This Work Note changed elsewhere. Review the latest revision before accepting.');
      const accepted = await confirmNoteAction(projectId,
        { id: noteId, revision, title: lastSavedRef.current.title }, assignment, NOTE_ASSIGNMENT.ACTION.ACCEPT);
      if (accepted) {
        onAssignmentChanged?.();
        onAfterSave();
        setLoadVersion(previous => previous + 1);
      }
    } catch (error) {
      setSaveError(String(error));
      await matchesSavedRevision().catch(() => {});
      onAssignmentChanged?.();
    } finally {
      closingRef.current = false;
      setClosing(false);
    }
  };

  const copyDraft = async () => {
    try {
      await navigator.clipboard.writeText([title && `# ${title}`, body].filter(Boolean).join('\n\n'));
      setCopyStatus('Draft copied.');
    } catch (error) {
      setCopyStatus(String(error));
    }
  };

  const discardMissingDraft = async () => {
    const confirmed = await window.shelfApi.dialog.confirm(
      'Discard draft?', 'Leave the editor and discard the unsaved draft?', 'Discard draft',
    );
    if (!confirmed) return;
    discardDraftRef.current = true;
    onRequestBack();
  };

  const reloadAfterConflict = async () => {
    const confirmed = await window.shelfApi.dialog.confirm(
      'Reload note', 'Discard your draft and open the latest saved version?', 'Reload',
    );
    if (confirmed) {
      setNote(null);
      setLoadVersion(value => value + 1);
    }
  };

  const imageLinks = useMemo(() => noteImageLinks(body), [body]);
  const visibleImages = useMemo(() => images.filter(name =>
    revisionRef.current === undefined || !managedImages.current.has(name) || imageLinks.names.has(name),
  ), [images, imageLinks]);

  const handleSendToChat = useCallback(async () => {
    if (sending) return;
    setSending(true);
    try {
      if (!(await save())) return;
      // Read every attachment into a data URI so the agent IPC pipeline (which
      // expects strings, see AgentView's pendingImages) can carry them through.
      const dataUris = await Promise.all(visibleImages.map(async (filename) => {
        const buf = await data.readImage(projectId, noteId, filename);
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
  }, [data, sending, visibleImages, noteId, projectId, body, save]);

  const preview = useMemo(() => notePreview(title, body), [title, body]);
  const html = useMemo(() => renderMarkdown(preview.body, { breaks: true }), [preview.body]);

  const readImage = useCallback((filename: string) => data.readImage(projectId, noteId, filename), [data, projectId, noteId]);

  if (!note) {
    return saveError
      ? <div className="notes-save-error" role="alert">{saveError}</div>
      : <PanelEmptyState className="notes-empty">Loading…</PanelEmptyState>;
  }

  const assignmentStatus = assignment && (statusBlocked ? 'Status unavailable'
    : acceptancePending ? 'Acceptance pending' : assignment.roundActive ? 'Running'
      : assignment.workId ? 'Pending review' : 'Status unavailable');
  const workerStatus = assignment && <span className="right-detail-assigned" data-running={assignmentStatus === 'Running'}>
    {assignment.worker.label} · {assignmentStatus}
  </span>;
  const subtitle = assignment && !statusBlocked
    ? <span className="right-detail-assigned" data-running={assignmentStatus === 'Running'}>
      <button type="button" className="work-note-link" title={'Open Worker · ' + assignment.worker.label}
        onClick={() => void openAssignedWorker(projectId, assignment)}>{assignment.worker.label} <span aria-hidden="true">↗</span></button>
      {' · '}{assignmentStatus}
    </span>
    : workerStatus || (isDone ? 'Done' : undefined);
  const actionIssue = blocked ? 'Resolve the draft conflict before changing this note.' : statusBlocked
    ? 'Assignment status is unavailable.' : undefined;
  const trashIssue = actionIssue ?? (assignment ? 'Move to Trash becomes available after the assignment ends.' : undefined);
  const send = <RightPanelIconButton icon={SendIcon} label={sending ? 'Sending…' : 'Send to Agent'}
    disabled={!hasAgentTab || sending || stagingImages || (body.trim() === '' && images.length === 0)}
    onClick={handleSendToChat} />;
  const more = <DetailPopover label="More actions" icon={MoreIcon}>{close => <>
    <PanelButton variant="danger" className="notes-delete-btn" aria-disabled={trashIssue ? true : undefined}
      aria-describedby={trashIssue ? trashReasonId : undefined}
      onClick={trashIssue ? undefined : () => { close(); void handleRemove(); }}>Move to Trash</PanelButton>
    {trashIssue && <p className="notes-trash-reason" id={trashReasonId}>{trashIssue}</p>}
  </>}</DetailPopover>;
  const actions = mode === 'edit' ? <>
    <PanelButton onClick={async () => {
      await switchMode('preview');
      requestAnimationFrame(() => editButtonRef.current?.focus());
    }}>Preview</PanelButton>
    <span className="right-detail-spacer" />
    <PanelButton disabled={acceptancePending || stagingImages || !!blocked}
      onClick={() => document.getElementById(imageInputId)?.click()}>Attach image</PanelButton>
    <input hidden id={imageInputId} type="file" accept="image/*" multiple onChange={event => {
      const transfer = new DataTransfer();
      for (const file of Array.from(event.currentTarget.files ?? [])) transfer.items.add(file);
      addImages(parseDataTransfer(transfer).filter(item => item.kind === 'file' && item.isImage));
      event.currentTarget.value = '';
    }} />
    {send}{more}
  </> : <>
    <PanelButton ref={editButtonRef} onClick={() => switchMode('edit')} disabled={acceptancePending}><EditIcon size={14} />Edit</PanelButton>
    <span className="right-detail-spacer" />
    {assignment ? <NoteAcceptanceButton label={acceptanceLabel(assignment)} reason={actionIssue ?? acceptIssue} onClick={handleAccept} />
      : <RightPanelIconButton icon={CheckIcon} label={isDone ? 'Mark active' : 'Mark done'}
        aria-pressed={isDone} disabled={!!blocked || statusBlocked} onClick={() => handleToggleDone(!isDone)} />}
    {send}{more}
  </>;

  return (
    <RightPanelDetail title={preview.title} editing={mode === 'edit'} inert={closing} arrival={arrival}
      metadata={<><NoteDetails note={{ ...note, author, sourceProject, isDone: isDone && !assignment }} />
        {workerStatus && <div className="notes-details-worker">{workerStatus}</div>}
        {preview.title !== title && title && <div>{title}</div>}</>}
      subtitle={workNoteProjectName ? <><div>{workNoteProjectName}</div>{subtitle}</> : subtitle} actions={actions}>
      {mode === 'edit' && <input className="notes-title-input" data-field-independent placeholder="Title" aria-label="Note title"
        readOnly={acceptancePending} maxLength={300} value={title}
        onChange={event => { setTitle(event.target.value); setTitleOverridden(true); }} />}
      {acceptIssue === NOTE_ASSIGNMENT.ERROR.ROUND_CHANGED && <p className="notes-assignment-hint" role="status">{acceptIssue}</p>}
      {acceptancePending && <p className="notes-assignment-hint" role="status">Acceptance is pending. Retry to finish releasing the assignment.</p>}
      {saveError && <div className="notes-save-error" role="alert">{saveError}</div>}
      {blocked && <PanelActionBar className="notes-conflict-actions">
        <PanelButton onClick={copyDraft}>Copy draft</PanelButton>
        {blocked === 'conflict'
          ? <PanelButton onClick={reloadAfterConflict}>Discard draft and reload</PanelButton>
          : <PanelButton onClick={discardMissingDraft}>Discard draft and leave</PanelButton>}
        {copyStatus && <span role="status">{copyStatus}</span>}
      </PanelActionBar>}
      {stagingImages && <div className="notes-image-staging" role="status">Adding images…</div>}
      <div className={mode === 'edit' ? 'right-detail-editor-body' : undefined}>
        {mode === 'edit' ? (
          <textarea
            ref={textareaRef}
            className="notes-textarea" data-field-independent
            value={body}
            readOnly={acceptancePending}
            onChange={(e) => setBody(e.target.value)}
            onPaste={handlePaste}
            placeholder="Write in Markdown…"
            aria-label="Markdown body"
            spellCheck={false}
          />
        ) : body.trim() === '' && images.length === 0 ? (
          <PanelEmptyState className="notes-empty">(empty)</PanelEmptyState>
        ) : (
          <div className="notes-preview markdown-preview-tables" {...linkSourceAttributes(projectId, noteId, true)} dangerouslySetInnerHTML={{ __html: html }} />
        )}
        {(imageLinks.hasExternal || Array.from(imageLinks.names).some(name => !images.includes(name))) &&
          <p className="notes-image-staging" role="status">Preview only loads this note’s available attachments.</p>}
        {visibleImages.length > 0 && (
          <div className="notes-images">
            {visibleImages.map((filename) => (
              <NoteImage
                key={filename}
                filename={filename}
                readImage={readImage}
                onRemove={mode === 'edit' && !acceptancePending ? () => removeImage(filename) : undefined}
                showFilename
              />
            ))}
          </div>
        )}
      </div>
    </RightPanelDetail>
  );
});
