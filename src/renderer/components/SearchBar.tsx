import React, { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { useStore, closeSearch, getProjectSliceSnapshot, getUiSliceSnapshot } from '../store';
import { fitTerminal, focusTerminal, getSearchAddon } from './TerminalView';

export function SearchBar() {
  const { searchVisible, projects, activeProjectIndex } = useStore();
  const [query, setQuery] = useState('');
  const activeProject = projects[activeProjectIndex];
  const activeTab = activeProject?.tabs[activeProject.activeTabIndex];

  if (!searchVisible || !activeTab) return null;

  return (
    <SearchBarSession
      activeTabId={activeTab.id}
      useFindInPage={activeTab.type !== 'terminal'}
      query={query}
      setQuery={setQuery}
    />
  );
}

interface SearchBarSessionProps {
  activeTabId: string;
  useFindInPage: boolean;
  query: string;
  setQuery: (query: string) => void;
}

function SearchBarSession({ activeTabId, useFindInPage, query, setQuery }: SearchBarSessionProps) {
  const [matchInfo, setMatchInfo] = useState<{ active: number; total: number } | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const searchAddon = useFindInPage ? null : getSearchAddon(activeTabId);

  useLayoutEffect(() => {
    const bar = barRef.current;
    const previous = document.activeElement;
    inputRef.current?.focus();
    inputRef.current?.select();

    return () => {
      if (getUiSliceSnapshot().searchVisible || !bar?.contains(document.activeElement)) return;
      const { projects, activeProjectIndex } = getProjectSliceSnapshot();
      const project = projects[activeProjectIndex];
      const tab = project?.tabs[project.activeTabIndex];
      if (tab?.type !== 'terminal') return;
      if (previous instanceof HTMLElement && previous !== document.body && previous.checkVisibility()) {
        previous.focus();
      } else {
        focusTerminal(tab.id);
      }
    };
  }, []);

  useEffect(() => {
    if (!useFindInPage) return;
    setMatchInfo(null);
    const off = window.shelfApi.find.onResult((r) => {
      setMatchInfo({ active: r.activeMatchOrdinal, total: r.matches });
    });
    return () => {
      off();
      window.shelfApi.find.stop();
    };
  }, [useFindInPage, activeTabId]);

  useEffect(() => {
    // A newly visible terminal can still have its previous dimensions.
    // xterm drops the selection on a row resize, so fit before searching.
    if (searchAddon) fitTerminal(activeTabId);
  }, [activeTabId, searchAddon]);

  useEffect(() => {
    if (useFindInPage) return;
    if (!searchAddon || !query) {
      setMatchInfo(null);
      return;
    }
    setMatchInfo(searchAddon.findNext(query) ? null : { active: 0, total: 0 });
    return () => {
      // Searching for an empty string clears the xterm selection as well as decorations.
      if (getSearchAddon(activeTabId) === searchAddon) searchAddon.findNext('');
    };
  }, [searchAddon, activeTabId, query, useFindInPage]);

  const navigate = (forward: boolean) => {
    if (!query || composing.current) return;
    if (useFindInPage) {
      window.shelfApi.find.query(query, { forward, findNext: true });
    } else if (searchAddon) {
      const found = forward ? searchAddon.findNext(query) : searchAddon.findPrevious(query);
      setMatchInfo(found ? null : { active: 0, total: 0 });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (composing.current || e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      navigate(!e.shiftKey);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeSearch();
    }
  };

  const commitQuery = (value: string) => {
    setQuery(value);
    if (!useFindInPage) return;
    if (value) {
      window.shelfApi.find.query(value, { forward: true, findNext: false });
    } else {
      window.shelfApi.find.stop();
      setMatchInfo(null);
    }
  };

  return (
    <div ref={barRef} className="search-bar">
      <input
        ref={inputRef}
        className="search-input" data-field-independent
        type="text"
        defaultValue={query}
        onChange={e => {
          if (!composing.current) commitQuery(e.currentTarget.value);
        }}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={e => {
          composing.current = false;
          commitQuery(e.currentTarget.value);
        }}
        onKeyDown={handleKeyDown}
        placeholder="Search..."
      />
      {query && matchInfo && (
        <span className="search-count">{matchInfo.total > 0 ? `${matchInfo.active}/${matchInfo.total}` : '0/0'}</span>
      )}
      <button className="search-btn" onClick={() => navigate(false)} title="Previous (Shift+Enter)">&#9650;</button>
      <button className="search-btn" onClick={() => navigate(true)} title="Next (Enter)">&#9660;</button>
      <button className="search-btn" onClick={closeSearch} title="Close (Esc)">×</button>
    </div>
  );
}
