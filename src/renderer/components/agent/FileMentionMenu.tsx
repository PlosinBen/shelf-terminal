import { useCompletionMenuScroll } from './use-completion-menu-scroll';

interface Props {
  files: string[];
  selection: number;
  onSelect: (file: string) => void;
}

export function FileMentionMenu({ files, selection, onSelect }: Props) {
  const menu = useCompletionMenuScroll(selection, files);

  return (
    <div ref={menu} className="agent-slash-menu" role="listbox" aria-label="Project files">
      {files.map((file, index) => {
        const separator = file.lastIndexOf('/');
        const name = file.slice(separator + 1);
        const directory = separator < 0 ? '.' : file.slice(0, separator);
        return (
          <button
            key={file}
            type="button"
            role="option"
            tabIndex={-1}
            aria-label={file}
            aria-selected={index === selection}
            title={file}
            className={`agent-slash-item${index === selection ? ' agent-slash-item-selected' : ''}`}
            onMouseDown={event => event.preventDefault()}
            onClick={() => onSelect(file)}
          >
            <span className="agent-slash-name">{name}</span>
            <span className="agent-slash-desc">{directory}</span>
          </button>
        );
      })}
    </div>
  );
}
