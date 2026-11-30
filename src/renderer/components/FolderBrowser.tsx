import React from 'react';
import { isMac } from '../hooks/useKeybindings';
import { formatCombo } from '../utils/format-keybinding';

interface Props {
  currentPath: string;
  entries: string[];
  selectedIndex: number;
  filter: string;
  canGoUp: boolean;
  loading: boolean;
  error: string | null;
  listRef: React.RefObject<HTMLDivElement | null>;
  onSelectIndex: (index: number) => void;
  onOpenEntry: (name: string) => void;
  onGoUp: () => void;
  onBack: () => void;
  onCancel: () => void;
  onSelectCurrent: () => void;
}

export function FolderBrowser({
  currentPath, entries, selectedIndex, filter, canGoUp, loading, error,
  listRef, onSelectIndex, onOpenEntry, onGoUp, onBack, onCancel, onSelectCurrent,
}: Props) {
  return (
    <div className="fp-browser">
      {loading && <div className="fp-browser-loading-overlay">Loading...</div>}

      <div className="fp-browser-header">
        <button type="button" className="conn-btn conn-btn-cancel" disabled={loading || !canGoUp}
          title="Go to parent folder (←)" onClick={onGoUp}>Up</button>
        <div className="fp-browser-path">{currentPath}</div>
      </div>

      <div className="fp-browser-filter">
        {filter || <span className="fp-browser-filter-placeholder">Type to search...</span>}
      </div>

      {error && <div className="fp-browser-error">{error}</div>}

      <div className="fp-browser-list" ref={listRef}>
        <div
          className={`folder-picker-item${selectedIndex === -1 ? ' selected' : ''}`}
          onClick={() => onSelectIndex(-1)}
          onDoubleClick={onGoUp}
        >
          <span className="folder-picker-item-icon">{'\u2190'}</span>
          <span className="folder-picker-item-name">..</span>
        </div>

        {entries.length === 0 ? (
          <div className="fp-browser-empty">No subdirectories</div>
        ) : (
          entries.map((name, i) => (
            <div
              key={name}
              className={`folder-picker-item${i === selectedIndex ? ' selected' : ''}`}
              onClick={() => onSelectIndex(i)}
              onDoubleClick={() => onOpenEntry(name)}
            >
              <span className="folder-picker-item-icon">{'\uD83D\uDCC1'}</span>
              <span className="folder-picker-item-name">{name}</span>
            </div>
          ))
        )}
      </div>

      <div className="fp-browser-footer">
        <div className="fp-browser-hints">
          <span className="fp-hint"><kbd>↑↓</kbd> highlight</span>
          <span className="fp-hint"><kbd>→</kbd> / <kbd>Enter</kbd> open</span>
          <span className="fp-hint"><kbd>←</kbd> up</span>
          <span className="fp-hint"><kbd>{formatCombo('mod+Enter', isMac)}</kbd> select highlighted folder</span>
          <span className="fp-hint"><kbd>Esc</kbd> cancel</span>
        </div>
        <div className="conn-actions fp-browser-actions">
          <button type="button" className="conn-btn conn-btn-cancel" title="Back to connection setup" onClick={onBack}>Back</button>
          <button type="button" className="conn-btn conn-btn-cancel" onClick={onCancel}>Cancel</button>
          <button type="button" className="conn-btn conn-btn-next" disabled={loading || !currentPath || Boolean(error)}
            onClick={onSelectCurrent}>Select Current Folder</button>
        </div>
      </div>
    </div>
  );
}
