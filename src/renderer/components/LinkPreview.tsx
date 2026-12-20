import React, { useEffect, useId, useRef, useState } from 'react';
import type { LinkPreviewResult } from '@shared/link-open-intent';
import { CopyIcon } from './CopyIcon';
import { ShelfModalSurface } from './ShelfModalSurface';

function suppressPointerReturnOutline(anchor: HTMLAnchorElement) {
  const listeners = new AbortController();
  const clear = () => {
    anchor.classList.remove('link-preview-pointer-return');
    listeners.abort();
  };
  anchor.classList.add('link-preview-pointer-return');
  anchor.addEventListener('blur', clear, { signal: listeners.signal });
  // Escape has already passed window capture. The next interaction can show
  // the regular focus indicator without moving focus off the restored anchor.
  const options = { capture: true, signal: listeners.signal };
  window.addEventListener('keydown', clear, options);
  window.addEventListener('pointerdown', clear, options);
}

export function LinkPreview({ result, close, openDocument, pointerOrigin }: {
  result: LinkPreviewResult;
  close: () => void;
  openDocument?: () => Promise<void>;
  pointerOrigin?: HTMLAnchorElement;
}) {
  const selected = useRef<HTMLSpanElement>(null);
  const originalId = useId();
  const copyAttempt = useRef(0);
  const [copyFeedback, setCopyFeedback] = useState<{ result: LinkPreviewResult; status: 'success' | 'error' }>();
  const copyStatus = copyFeedback?.result === result ? copyFeedback.status : undefined;
  const [documentAction, setDocumentAction] = useState<{ result: LinkPreviewResult; error?: string }>();
  const currentAction = documentAction?.result === result ? documentAction : undefined;
  const open = async (button: HTMLButtonElement) => {
    if (!openDocument || (currentAction && !currentAction.error)) return;
    button.focus({ preventScroll: true });
    setDocumentAction({ result });
    try {
      await openDocument();
    } catch (error) {
      setDocumentAction(current => current?.result === result
        ? { result, error: error instanceof Error ? error.message : 'Could not open local document' } : current);
    }
  };
  const copyLink = async (button: HTMLButtonElement) => {
    button.focus({ preventScroll: true });
    const attempt = ++copyAttempt.current;
    setCopyFeedback(undefined);
    try {
      await navigator.clipboard.writeText(result.url);
      if (attempt === copyAttempt.current) setCopyFeedback({ result, status: 'success' });
    } catch {
      if (attempt === copyAttempt.current) setCopyFeedback({ result, status: 'error' });
    }
  };
  useEffect(() => {
    const line = selected.current;
    const content = line?.parentElement;
    if (line && content) {
      content.scrollTop = line.offsetTop - (content.clientHeight - line.offsetHeight) / 2;
    }
  }, [result]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // Chromium restores the anchor on dialog.close() with Escape's keyboard modality.
      if (pointerOrigin?.isConnected) suppressPointerReturnOutline(pointerOrigin);
      close();
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [close, pointerOrigin]);
  // Worker paths are POSIX even on Windows. Local Windows paths are drive-rooted or UNC.
  const title = result.kind === 'message' ? result.title
    : result.path.slice(result.path.lastIndexOf(result.path.startsWith('/') ? '/' : '\\') + 1);
  const titleIsOriginal = title === result.url;
  const copyButton = <button type="button" className="link-preview-copy" aria-label="Copy link"
    aria-describedby={originalId} title="Copy link" onClick={event => { void copyLink(event.currentTarget); }}>
    <span id={originalId} className="link-preview-original">{result.url}</span>
    <CopyIcon />
  </button>;

  return <ShelfModalSurface label="Link preview" initialFocus=".link-preview-actions .conn-btn-cancel" dismiss={close}>
  <div className="settings-overlay link-preview-overlay modal-centered">
    <div className="project-edit-panel link-preview-panel">
      <h2 className="settings-header link-preview-title" aria-label={titleIsOriginal ? title : undefined}>
        {titleIsOriginal ? copyButton : title}
      </h2>
      <div className="project-edit-body link-preview-body">
        {!titleIsOriginal && copyButton}
        {result.kind === 'file' && <pre className="link-preview-content" tabIndex={0} aria-label="File contents">{result.content.split('\n').map((line, index) => (
          <span key={index} ref={index + 1 === result.line ? selected : undefined} className={`link-preview-line${index + 1 === result.line ? ' link-preview-selected' : ''}`}>
            <span className="link-preview-number" aria-hidden="true">{index + 1}</span>{line}
          </span>
        ))}</pre>}
      </div>
      <div className="link-preview-feedback">
        <p className="link-preview-copy-success" role="status">{copyStatus === 'success' ? 'Link copied' : ''}</p>
        {copyStatus === 'error' && <p className="link-preview-copy-error" role="alert">Could not copy link</p>}
        {currentAction?.error && <p className="link-preview-copy-error" role="alert">{currentAction.error}</p>}
      </div>
      <div className="project-edit-footer link-preview-actions">
        <button type="button" className="conn-btn conn-btn-cancel" autoFocus onClick={close}>Close</button>
        {openDocument && <button type="button" className="conn-btn conn-btn-next" aria-disabled={!!currentAction && !currentAction.error}
          onClick={event => { void open(event.currentTarget); }}>Open in Web tab</button>}
      </div>
    </div>
  </div>
  </ShelfModalSurface>;
}
