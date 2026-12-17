import { useEffect, useState } from 'react';

export function NoteImage({
  projectId, filename, onRemove, readImage, showFilename,
}: {
  projectId: string;
  filename: string;
  onRemove?: () => void;
  readImage?: (filename: string) => Promise<ArrayBuffer | null>;
  showFilename?: boolean;
}) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let url = '';
    setSrc('');
    setError(false);
    const read = readImage ? readImage(filename) : window.shelfApi.notes.readImage(projectId, filename);
    read.then(buffer => {
      if (cancelled) return;
      if (!buffer) {
        setError(true);
        return;
      }
      url = URL.createObjectURL(new Blob([buffer]));
      setSrc(url);
    }).catch(() => { if (!cancelled) setError(true); });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [projectId, filename, readImage]);

  return (
    <div className="notes-image-wrap">
      {src && <img src={src} className="notes-image" alt={showFilename ? filename : ''} onError={() => setError(true)} />}
      {error && <span role="status">Image unavailable</span>}
      {showFilename && <span className="notes-image-filename">{filename}</span>}
      {onRemove && <button
        type="button"
        className="notes-image-remove"
        onClick={onRemove}
        title="Remove image"
        aria-label={showFilename ? `Unlink ${filename}` : 'Remove image'}
      >
        ×
      </button>}
    </div>
  );
}
