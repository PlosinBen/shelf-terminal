import React, { useEffect, useRef, useState } from 'react';
import type { LinkPreviewResult } from '@shared/link-open-intent';

export function LinkPreview({ result, close, openDocument }: {
  result: LinkPreviewResult;
  close: () => void;
  openDocument?: () => Promise<void>;
}) {
  const selected = useRef<HTMLDivElement>(null);
  const copyAttempt = useRef(0);
  const [copyFeedback, setCopyFeedback] = useState<{ result: LinkPreviewResult; status: 'success' | 'error' }>();
  const copyStatus = copyFeedback?.result === result ? copyFeedback.status : undefined;
  const [documentAction, setDocumentAction] = useState<{ result: LinkPreviewResult; error?: string }>();
  const currentAction = documentAction?.result === result ? documentAction : undefined;
  const open = async () => {
    if (!openDocument || (currentAction && !currentAction.error)) return;
    setDocumentAction({ result });
    try {
      await openDocument();
    } catch (error) {
      setDocumentAction(current => current?.result === result
        ? { result, error: error instanceof Error ? error.message : 'Could not open local document' } : current);
    }
  };
  const copyLink = async () => {
    const attempt = ++copyAttempt.current;
    setCopyFeedback(undefined);
    try {
      await navigator.clipboard.writeText(result.url);
      if (attempt === copyAttempt.current) setCopyFeedback({ result, status: 'success' });
    } catch {
      if (attempt === copyAttempt.current) setCopyFeedback({ result, status: 'error' });
    }
  };
  useEffect(() => { selected.current?.scrollIntoView({ block: 'center' }); }, [result]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); } };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [close]);
  return <div className="link-preview-overlay" role="dialog" aria-modal="true" aria-label="Link preview">
    <div className="link-preview-panel">
      <h2>{result.kind === 'message' ? result.title : result.path}</h2>
      <pre className="link-preview-original">{result.url}</pre>
      <button onClick={() => { void copyLink(); }}>Copy</button>
      {openDocument && <button disabled={!!currentAction && !currentAction.error} onClick={() => { void open(); }}>Open in Web tab</button>}
      <button autoFocus onClick={close}>Close</button>
      <div className="link-preview-copy-success" role="status">{copyStatus === 'success' ? 'Link copied' : ''}</div>
      {copyStatus === 'error' && <p className="link-preview-copy-error" role="alert">Could not copy link</p>}
      {currentAction?.error && <p className="link-preview-copy-error" role="alert">{currentAction.error}</p>}
      {result.kind === 'file' && <pre className="link-preview-content">{result.content.split('\n').map((line, index) => (
        <div key={index} ref={index + 1 === result.line ? selected : undefined} className={index + 1 === result.line ? 'link-preview-selected' : undefined}>
          <span className="link-preview-number">{index + 1}</span>{line || '\n'}
        </div>
      ))}</pre>}
    </div>
  </div>;
}
