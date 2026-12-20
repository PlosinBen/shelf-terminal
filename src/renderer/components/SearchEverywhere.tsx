import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { SearchSnapshot } from '@shared/search-everywhere';
import type { Destination } from '@shared/search-recents';
import { createSearchCoordinator, type SearchGroup } from '../search-everywhere/coordinator';
import { createSearchProviders } from '../search-everywhere/providers';
import type { SearchEverywhereItem } from '../search-everywhere/types';
import { dismissOnBackdrop } from '../utils/renderer-overlay';
import { ShelfModalSurface } from './ShelfModalSurface';
import { CloseIcon, SearchIcon } from './icons';

function highlighted(text: string, indices?: readonly number[]) {
  return indices?.length ? Array.from(text).map((letter, index) =>
    indices.includes(index) ? <mark key={index}>{letter}</mark> : <Fragment key={index}>{letter}</Fragment>) : text;
}

const EMPTY: SearchSnapshot = { projects: [], recents: [] };

export function SearchEverywhere({ active, dismiss, onError }: {
  active?: Destination;
  dismiss(): void;
  onError(message: string): void;
}) {
  const [scope, setScope] = useState(0);
  const [query, setQuery] = useState('');
  const [groups, setGroups] = useState<SearchGroup[]>([]);
  const [activeId, setActiveId] = useState<string>();
  const [snapshot, setSnapshot] = useState<SearchSnapshot>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const selected = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const activated = useRef(false);
  const pendingEnter = useRef(false);
  const coordinator = useMemo(createSearchCoordinator, []);
  const providers = useMemo(() => createSearchProviders(snapshot, active, async destination => {
    if (!await window.shelfApi.searchEverywhere.jump(destination)) throw new Error('The selected project or tab is unavailable.');
  }), [snapshot, active]);
  const scopes = ['All', ...providers.map(provider => provider.label)];

  useEffect(() => {
    const api = window.shelfApi.searchEverywhere;
    let revision = 0;
    function refresh() {
      const current = ++revision;
      void api.snapshot().then(result => {
        if (current !== revision) return;
        setSnapshot(result);
        setFailed(false);
        setLoading(false);
      }, () => {
        if (current !== revision) return;
        setFailed(true);
        setLoading(false);
      });
    }
    const stop = api.onChanged(refresh);
    refresh();
    return () => { revision++; stop(); };
  }, []);

  const items = groups.flatMap(group => group.items);
  const selectable = items.filter(item => !item.disabled);
  const index = Math.max(0, selectable.findIndex(item => item.id === activeId));
  const current = selectable[index];
  const pending = loading || groups.some(group => group.pending);
  useLayoutEffect(() => {
    void selected.current?.scrollIntoView({ block: 'nearest' });
  }, [current?.id]);

  const choose = useCallback((item: SearchEverywhereItem) => {
    if (activated.current || item.disabled) return;
    activated.current = true;
    dismiss();
    void Promise.resolve().then(item.onSelect).catch((error: unknown) => onError(String(error)));
  }, [dismiss, onError]);

  useLayoutEffect(() => {
    coordinator.search(scope ? [providers[scope - 1]] : providers, query.trim(), result => {
      setGroups(result);
      if (loading || !pendingEnter.current) return;
      pendingEnter.current = false;
      const first = result.flatMap(group => group.items).find(item => !item.disabled);
      if (first) choose(first);
    });
    return coordinator.cancel;
  }, [coordinator, providers, query, scope, loading, choose]);

  function changeScope(next: number) {
    pendingEnter.current = false;
    setScope(next);
    setActiveId(undefined);
    input.current?.focus();
  }

  function handleKey(event: KeyboardEvent) {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === 'Escape' && !composing.current) event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      changeScope((scope + (event.shiftKey ? -1 : 1) + scopes.length) % scopes.length);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      setActiveId(selectable[(index + direction + selectable.length) % selectable.length]?.id);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (event.repeat) return;
      if (current) choose(current);
      else if (loading) pendingEnter.current = true;
    } else if (event.key === 'Escape') {
      event.preventDefault();
      dismiss();
    }
  }

  return <ShelfModalSurface className="search-everywhere-surface" label="Search Everywhere" initialFocus=".search-everywhere-input"
    dismiss={() => { if (!composing.current) dismiss(); }}>
    <div className="search-everywhere-backdrop modal-centered" onMouseDown={event => dismissOnBackdrop(event, dismiss)}>
      <div className="search-everywhere-dialog" onKeyDown={handleKey}>
        <div className="search-everywhere-scopes" role="tablist" aria-label="Search scope">
          {scopes.map((label, position) => <button type="button" role="tab" key={label} aria-selected={scope === position}
            aria-controls="search-everywhere-results" tabIndex={-1} onClick={() => changeScope(position)}>{label}</button>)}
        </div>
        <div className="search-everywhere-field">
          <SearchIcon size={16} />
          <input ref={input} className="search-everywhere-input" data-field-independent type="text" autoComplete="off" spellCheck={false}
            role="combobox" aria-expanded="true" aria-autocomplete="list"
            aria-label="Search projects, worktrees, and tabs" aria-controls="search-everywhere-results"
            aria-activedescendant={current && `search-result-${items.indexOf(current)}`}
            placeholder="Search projects, worktrees, and tabs…" value={query}
            onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
            onChange={event => { pendingEnter.current = false; setQuery(event.target.value); setActiveId(undefined); }} />
          {pending && <span className="search-everywhere-spinner" role="status" aria-label="Searching…" />}
          {query && <button className="search-everywhere-clear" type="button" tabIndex={-1} aria-label="Clear search"
            onClick={() => { pendingEnter.current = false; setQuery(''); setActiveId(undefined); input.current?.focus(); }}><CloseIcon size={14} /></button>}
        </div>
        <div className="search-everywhere-results" id="search-everywhere-results" role="listbox" aria-label="Search results" aria-busy={pending}>
          {failed && <div className="search-everywhere-empty" role="status">Could not load projects and tabs</div>}
          {groups.filter(group => group.items.length || group.failed || group.pending).map(group => (
            <div role="group" aria-label={group.label} key={group.id}>
              <div className="search-everywhere-group">{group.label}
                {group.pending && <span>Searching…</span>}
                {group.failed && <span role="status">Could not load results</span>}
              </div>
              {group.items.map(item => <div id={`search-result-${items.indexOf(item)}`} key={item.id}
                ref={item === current ? selected : undefined} className="search-everywhere-row"
                role="option" aria-selected={item === current} aria-disabled={item.disabled} data-status={item.status}
                onMouseDown={event => event.preventDefault()} onClick={() => choose(item)}>
                <span className="search-everywhere-icon" aria-hidden="true">{item.icon}</span>
                <span className="search-everywhere-title">{highlighted(item.title, item.titleIndices)}</span>
                {item.subtitle && <span className="search-everywhere-subtitle" title={item.subtitle}>
                  {highlighted(item.subtitle, item.subtitleIndices)}
                </span>}
                <span className="search-everywhere-badges">
                  {item.status && <span className="search-everywhere-dot" aria-label={item.status} />}
                  {item.badges?.map(badge => <span key={badge}>{badge}</span>)}
                </span>
              </div>)}
            </div>
          ))}
          {!items.length && !pending && !failed && !groups.some(group => group.failed) && (
            <div className="search-everywhere-empty" role="status">{query.trim() ? 'No matching results' : 'No recent projects or tabs'}</div>
          )}
        </div>
        <div className="search-everywhere-footer">
          <span><kbd>↑</kbd><kbd>↓</kbd> Select</span>
          <span><kbd>↵</kbd> Jump</span>
          <span><kbd>Tab</kbd> Switch scope</span>
          <span><kbd>Esc</kbd> Close</span>
          {query.trim() && !pending && <span className="search-everywhere-count">{items.length} results</span>}
        </div>
      </div>
    </div>
  </ShelfModalSurface>;
}
