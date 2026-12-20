import { useId, useState } from 'react';
import { ShelfModalSurface } from '../ShelfModalSurface';

export function HistoryImage({ url, title, thumbnailAlt = '' }: { url: string; title: string; thumbnailAlt?: string }) {
  const headingId = useId();
  const [open, setOpen] = useState(false);
  const [originalSize, setOriginalSize] = useState(false);
  const close = () => {
    setOpen(false);
    setOriginalSize(false);
  };

  return <>
    <button type="button" className="agent-history-image-trigger" data-mouse-focus aria-label={`Preview ${title}`} onClick={event => {
      event.stopPropagation();
      setOpen(true);
    }}>
      <img src={url} className="agent-msg-image" alt={thumbnailAlt} />
    </button>
    {open && <ShelfModalSurface labelledBy={headingId} initialFocus=".link-preview-actions button" dismiss={close}>
      <div className="settings-overlay link-preview-overlay modal-centered" onClick={event => {
        event.stopPropagation();
        if (event.target === event.currentTarget) close();
      }} onWheel={event => event.stopPropagation()}>
        <div className="project-edit-panel link-preview-panel agent-history-image-panel">
          <h2 id={headingId} className="settings-header link-preview-title">{title}</h2>
          <div className={`agent-history-image-body${originalSize ? ' original-size' : ''}`}>
            <button type="button" aria-label={originalSize ? 'Fit image' : 'Show original size'}
              onClick={() => setOriginalSize(!originalSize)}>
              <img src={url} alt={title} draggable={false} />
            </button>
          </div>
          <div className="project-edit-footer link-preview-actions">
            <button type="button" className="conn-btn conn-btn-cancel" onClick={close}>Close</button>
          </div>
        </div>
      </div>
    </ShelfModalSurface>}
  </>;
}
