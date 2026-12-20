import { FolderIcon } from './icons';
import { useEffect, useRef, useState } from 'react';
import { isMac } from '../hooks/useKeybindings';
import { formatCombo } from '../utils/format-keybinding';
import { useStore } from '../store';
import { sameProjectTarget } from '@shared/project-target';
import { sshDestination, sshTargetLabel } from '@shared/ssh-target';
import type { Connection, FolderListResult } from '@shared/types';
import type { Project } from '@shared/projects';

export type FolderSelection = { projectId: string } | { cwd: string; name: string; connection: Connection; maxTabs: number };

function childPath(path: string, name: string, separator: string) {
  return path.endsWith(separator) ? path + name : path + separator + name;
}

function breadcrumbs(path: string, separator: string) {
  if (!path) return [];
  const root = separator === '/' ? '/'
    : path.match(/^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+(?:\\|$))/)?.[0] ?? '';
  const segments = path.slice(root.length).split(separator).filter(Boolean);
  const crumbs = root ? [{ label: root, path: root }] : [];
  let prefix = root;
  for (const label of segments) {
    prefix = prefix ? childPath(prefix, label, separator) : label;
    crumbs.push({ label, path: prefix });
  }
  return crumbs;
}

function isDirectPath(value: string, separator: string) {
  return /^(?:\/|~(?:$|[\\/]))/.test(value)
    || (separator === '\\' && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(value));
}

function badge(connection: Connection) {
  switch (connection.type) {
    case 'local': return 'Local';
    case 'ssh': return `SSH · ${sshTargetLabel(connection)}`;
    case 'docker': return `Docker · ${connection.container}`;
    case 'wsl': return `WSL · ${connection.distro}`;
  }
}

interface Props {
  connection: Connection;
  defaultLocalPath?: string | null;
  onChangeConnection: () => void;
  onCancel: () => void;
  projects: readonly Pick<Project, 'id' | 'cwd' | 'connection'>[];
  onSelect: (selection: FolderSelection) => void;
}

export function FolderBrowser({ connection, defaultLocalPath, onChangeConnection, onCancel, projects, onSelect }: Props) {
  const { settings } = useStore();
  const [folder, setFolder] = useState<FolderListResult>({ path: '', entries: [] });
  const [home, setHome] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>();
  const request = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const separator = connection.type === 'local' && navigator.platform.startsWith('Win') ? '\\' : '/';
  const directPath = isDirectPath(query, separator);
  const filter = directPath ? '' : query.toLowerCase();
  const entries = folder.entries.filter(name => name.toLowerCase().includes(filter));
  const target = selected === undefined ? folder.path : childPath(folder.path, selected, separator);
  const existing = (cwd: string) => projects.find(project => sameProjectTarget(project, { cwd, connection }));
  const registered = existing(target);
  const crumbs = breadcrumbs(folder.path, separator);
  const parent = crumbs.at(-2)?.path;
  const canSelect = !loading && Boolean(target) && !directPath && !(filter && !entries.length);
  const displayedTarget = home && (target === home || target.startsWith(home + separator))
    ? '~' + target.slice(home.length) : target;

  useEffect(() => {
    const revision = ++request.current;
    const connector = window.shelfApi.connector;
    const homeRequest = connector.homePath(connection).then(path => {
      if (request.current === revision) setHome(path);
      return path;
    }, () => undefined);
    void (async () => {
      try {
        let result: FolderListResult | undefined;
        if (connection.type === 'local' && defaultLocalPath) {
          result = await connector.listDir(connection, defaultLocalPath);
        }
        if (!result || result.error) {
          const path = await homeRequest;
          if (request.current !== revision) return;
          if (!path) throw new Error('Could not resolve the starting folder.');
          result = await connector.listDir(connection, path);
        }
        if (request.current !== revision) return;
        if (result.error) setError(result.error);
        else setFolder(result);
      } catch (failure) {
        if (request.current === revision) setError(String(failure));
      } finally {
        if (request.current === revision) setLoading(false);
      }
    })();
    return () => { request.current += 1; };
  }, [connection, defaultLocalPath]);

  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  function updateQuery(value: string) {
    setQuery(value);
    const needle = value.toLowerCase();
    setSelected(value && !isDirectPath(value, separator) ? folder.entries.find(name => name.toLowerCase().includes(needle)) : undefined);
  }

  async function openFolder(path: string) {
    if (loading) return;
    input.current?.focus();
    if (path === folder.path) {
      updateQuery('');
      setError(undefined);
      return;
    }
    const revision = ++request.current;
    setLoading(true);
    setError(undefined);
    try {
      const result = await window.shelfApi.connector.listDir(connection, path);
      if (request.current !== revision) return;
      if (result.error) setError(result.error);
      else {
        setFolder(result);
        setQuery('');
        setSelected(undefined);
      }
    } catch (failure) {
      if (request.current === revision) setError(String(failure));
    } finally {
      if (request.current === revision) setLoading(false);
    }
  }

  function confirmTarget() {
    if (!canSelect) return;
    if (registered) onSelect({ projectId: registered.id });
    else {
      const folderName = target.split(separator).filter(Boolean).at(-1) || 'project';
      const name = connection.type === 'ssh' ? `${sshDestination(connection)}:${folderName}`
        : connection.type === 'wsl' ? `[WSL] ${folderName}` : folderName;
      onSelect({ cwd: target, connection, name, maxTabs: settings.defaultMaxTabs });
    }
  }

  return (
    <div className="fp-browser" aria-busy={loading} onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape' && query) {
        event.preventDefault();
        updateQuery('');
        setError(undefined);
        input.current?.focus();
      }
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        confirmTarget();
      }
    }}>
      <div className="fp-browser-header">
        <span className="fp-connection-badge">{badge(connection)}</span>
        <button type="button" className="conn-btn conn-btn-cancel" onClick={onChangeConnection}>Change</button>
      </div>
      <div className="fp-browser-header">
        <button type="button" className="conn-btn conn-btn-cancel" disabled={loading || !parent}
          onClick={() => { if (parent) void openFolder(parent); }}>Up</button>
        <nav className="fp-browser-path" aria-label="Folder path">
          {crumbs.map(({ path, label }, index) => (
            <button type="button" key={path} title={path} aria-current={index === crumbs.length - 1 ? 'location' : undefined}
              onClick={() => void openFolder(path)}>{label}</button>
          ))}
        </nav>
      </div>

      <div className="fp-search">
        <input ref={input} className="conn-input fp-browser-filter field-compact" aria-label="Search folders or enter a path"
          placeholder="Search folders or enter a path" value={query} onChange={event => updateQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
            const index = selected === undefined ? -1 : entries.indexOf(selected);
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const next = event.key === 'ArrowDown' ? Math.min(entries.length - 1, index + 1) : index - 1;
              setSelected(entries[next]);
            }
            if (event.key !== 'Enter') return;
            event.preventDefault();
            if (loading) return;
            if (directPath) {
              if (query.startsWith('~') && !home) {
                setError('Could not resolve the home folder.');
                return;
              }
              const path = query.startsWith('~') ? home + query.slice(1) : query;
              void openFolder(separator === '\\' ? path.replaceAll('/', '\\') : path);
            } else if (selected !== undefined) void openFolder(target);
            else confirmTarget();
          }} />
        {query && <button type="button" className="conn-btn conn-btn-cancel button-compact" aria-label="Clear search"
          onClick={() => { updateQuery(''); setError(undefined); input.current?.focus(); }}>×</button>}
      </div>
      {filter && <div className="fp-match-count" role="status">{entries.length} matches</div>}
      {error && <div className="fp-browser-error" role="alert">{error}</div>}
      {loading && <div className="fp-browser-empty" role="status">Loading…</div>}

      <div className="fp-browser-list" onClick={event => {
        if (!(event.target instanceof Element) || !event.target.closest('.folder-picker-item')) setSelected(undefined);
        input.current?.focus();
      }}>
        {!loading && !entries.length && <div className="fp-browser-empty">{filter ? 'No matching folders' : 'No subdirectories'}</div>}
        {entries.map(name => {
          const path = childPath(folder.path, name, separator);
          const index = filter ? name.toLowerCase().indexOf(filter) : -1;
          return (
            <button type="button" key={name} ref={name === selected ? selectedRow : undefined}
              tabIndex={-1} aria-current={name === selected || undefined}
              onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}
              className={`folder-picker-item${name === selected ? ' selected' : ''}`}
              onClick={() => setSelected(name)} onDoubleClick={() => void openFolder(path)}>
              <span className="folder-picker-item-icon" aria-hidden="true"><FolderIcon /></span>
              <span className="folder-picker-item-name">{index < 0 ? name : <>
                {name.slice(0, index)}<mark>{name.slice(index, index + filter.length)}</mark>{name.slice(index + filter.length)}
              </>}</span>
              {existing(path) && <span className="fp-added">Added</span>}
            </button>
          );
        })}
      </div>

      <div className="fp-browser-footer">
        <div className="fp-browser-hints">
          <span className="fp-hint"><kbd>↑↓</kbd> highlight</span>
          <span className="fp-hint"><kbd>Enter</kbd> open folder</span>
          <span className="fp-hint"><kbd>{formatCombo('mod+Enter', isMac)}</kbd> confirm</span>
          <span className="fp-hint"><kbd>Esc</kbd> {query ? 'clear' : 'cancel'}</span>
        </div>
        <div className="conn-actions fp-browser-actions">
          <span className="fp-target-path truncate" title={target}>{displayedTarget && <><FolderIcon /> {displayedTarget}</>}</span>
          <button type="button" className="conn-btn conn-btn-cancel" onClick={onCancel}>Cancel</button>
          <button type="button" className="conn-btn conn-btn-next" disabled={!canSelect}
            onClick={confirmTarget}>{registered ? 'Open' : 'Select'}</button>
        </div>
      </div>
    </div>
  );
}
