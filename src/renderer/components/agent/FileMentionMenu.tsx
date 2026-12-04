import { useEffect, useRef } from 'react';

interface Props {
  files: string[];
  selection: number;
  onSelect: (file: string) => void;
}

export function FileMentionMenu({ files, selection, onSelect }: Props) {
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    void selected.current?.scrollIntoView({ block: 'nearest' });
  }, [files, selection]);

  return (
    <div className="agent-slash-menu" role="listbox" aria-label="Project files">
      {files.map((file, index) => (
        <button
          key={file}
          ref={index === selection ? selected : undefined}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={index === selection}
          className={`agent-slash-item${index === selection ? ' agent-slash-item-selected' : ''}`}
          onMouseDown={event => event.preventDefault()}
          onClick={() => onSelect(file)}
        >
          {file}
        </button>
      ))}
    </div>
  );
}
