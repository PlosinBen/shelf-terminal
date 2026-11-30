import { useState, useEffect, useCallback, useRef } from 'react';
import { getProjectViews, useStore } from '../store';
import { FolderBrowser } from './FolderBrowser';
import { ConnectionStep } from './folder-picker/ConnectionStep';
import { on, emit, Events } from '../events';
import type { Connection } from '@shared/types';
import type { ProjectCreateInput } from '@shared/projects';
import { sameProjectTarget } from '@shared/project-target';

type Step = 'connection' | 'browse';

function folderSeparator(connection: Connection) {
  return connection.type === 'local' && navigator.platform.startsWith('Win') ? '\\' : '/';
}

function childPath(path: string, name: string, separator: string) {
  return path.endsWith(separator) ? path + name : path + separator + name;
}

function parentPath(path: string, separator: string) {
  if (!path) return path;
  if (separator === '/') return path.replace(/\/[^/]+\/?$/, '') || '/';

  const root = path.match(/^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+(?:\\|$))/)?.[0] ?? '';
  const lastSeparator = path.replace(/\\+$/, '').lastIndexOf('\\');
  return path.slice(0, Math.max(root.length, lastSeparator));
}

export function FolderPicker() {
  const { settings } = useStore();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>('connection');
  const [connection, setConnection] = useState<Connection>({ type: 'local' });

  // SSH form state
  const [sshHost, setSshHost] = useState('');
  const [sshPort, setSshPort] = useState('22');
  const [sshUser, setSshUser] = useState('');
  const [sshPassword, setSshPassword] = useState('');
  const [sshError, setSshError] = useState<string | null>(null);
  const pickerSession = useRef(0);

  // WSL form state
  const [wslDistro, setWslDistro] = useState('Ubuntu');

  // Docker form state
  const [dockerContainer, setDockerContainer] = useState('');

  // Browse state
  const [currentPath, setCurrentPath] = useState('');
  const [entries, setEntries] = useState<string[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const listRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const entriesRef = useRef<string[]>([]);
  entriesRef.current = entries;
  const selectedIndexRef = useRef(selectedIndex);
  selectedIndexRef.current = selectedIndex;
  const currentPathRef = useRef(currentPath);
  currentPathRef.current = currentPath;
  const connectionRef = useRef(connection);
  connectionRef.current = connection;

  // ── Jump-to-match on filter change ──
  useEffect(() => {
    if (!filter) return;
    const lowerFilter = filter.toLowerCase();
    const prefixIndex = entries.findIndex((name) => name.toLowerCase().startsWith(lowerFilter));
    if (prefixIndex !== -1) {
      setSelectedIndex(prefixIndex);
      return;
    }
    const substringIndex = entries.findIndex((name) => name.toLowerCase().includes(lowerFilter));
    if (substringIndex !== -1) {
      setSelectedIndex(substringIndex);
    }
  }, [filter, entries]);

  // ── Folder loading ──
  const requestFolder = useCallback(async (dirPath: string) => {
    const session = pickerSession.current;
    setLoading(true);
    setError(null);
    setFilter('');
    setSelectedIndex(0);

    try {
      const result = await window.shelfApi.connector.listDir(connectionRef.current, dirPath);
      if (session !== pickerSession.current) return;
      setCurrentPath(result.path);
      setEntries(result.entries);
      setError(result.error ?? null);
    } catch {
      if (session === pickerSession.current) setError('Failed to list folders');
    } finally {
      if (session === pickerSession.current) setLoading(false);
    }
  }, []);

  const goUp = useCallback(() => {
    const parent = parentPath(currentPathRef.current, folderSeparator(connectionRef.current));
    if (!loading && parent !== currentPathRef.current) {
      requestFolder(parent);
    }
  }, [loading, requestFolder]);

  const openEntry = useCallback((entry: string) => {
    if (!loading) {
      requestFolder(childPath(currentPathRef.current, entry, folderSeparator(connectionRef.current)));
    }
  }, [loading, requestFolder]);

  // ── Open handler ──
  useEffect(() => {
    const handler = () => {
      pickerSession.current += 1;
      setOpen(true);
      setStep('connection');
      setConnection({ type: 'local' });
      setSshHost('');
      setSshPort('22');
      setSshUser('');
      setSshPassword('');
      setSshError(null);
      setWslDistro('Ubuntu');
      setDockerContainer('');
    };
    const off = on(Events.OPEN_FOLDER_PICKER, handler);
    return () => { off(); };
  }, []);

  // ── Scroll selected into view ──
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const item = list.children[selectedIndex + 1] as HTMLElement | undefined;
    item?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  // ── Proceed from connection step to browse ──
  const proceedToBrowse = async (conn: Connection) => {
    const session = pickerSession.current;
    setSshError(null);
    setConnection(conn);
    connectionRef.current = conn;
    setLoading(true);
    setCurrentPath('');
    setEntries([]);
    setError(null);
    setStep('browse');

    // Establish connection if needed (e.g. SSH with password)
    if (conn.type === 'ssh' && conn.password) {
      try {
        await window.shelfApi.connector.connect(conn, conn.password);
      } catch {
        if (session === pickerSession.current) {
          setSshError('SSH authentication failed');
          setStep('connection');
        }
        return;
      }
      if (session !== pickerSession.current) return;
    }

    try {
      let startPath: string | undefined;
      if (conn.type === 'local' && settings.defaultLocalPath) {
        const result = await window.shelfApi.connector.listDir(conn, settings.defaultLocalPath);
        if (!result.error) startPath = settings.defaultLocalPath;
      }
      if (session !== pickerSession.current) return;
      startPath ||= await window.shelfApi.connector.homePath(conn);
      if (session === pickerSession.current) requestFolder(startPath);
    } catch {
      if (session === pickerSession.current) {
        setError('Failed to open starting folder');
        setLoading(false);
      }
    }
  };

  // ── Select and close ──
  const handleSelect = useCallback((entry?: string) => {
    const path = currentPathRef.current;
    if (loading || error || !path) return;
    const conn = connectionRef.current;
    const separator = folderSeparator(conn);
    const selectedPath = entry ? childPath(path, entry, separator) : path;
    const folderName = selectedPath.split(separator).filter(Boolean).pop() || 'project';

    let displayName = folderName;
    if (conn.type === 'ssh') {
      displayName = `${conn.user}@${conn.host}:${folderName}`;
    } else if (conn.type === 'wsl') {
      displayName = `[WSL] ${folderName}`;
    }

    const config: ProjectCreateInput = {
      name: displayName,
      cwd: selectedPath,
      connection: conn,
      maxTabs: settings.defaultMaxTabs,
    };

    const existing = getProjectViews().find((project) => sameProjectTarget(project, config));
    if (existing) {
      emit(Events.OPEN_EXISTING_PROJECT, existing.id);
    } else {
      emit(Events.ADD_PROJECT, config);
    }
    setOpen(false);
  }, [loading, error, settings.defaultMaxTabs]);

  const handleCancel = () => {
    pickerSession.current += 1;
    setOpen(false);
  };

  const handleBack = () => {
    pickerSession.current += 1;
    setStep('connection');
  };

  // ── Keyboard navigation (browse step only) ──
  useEffect(() => {
    if (!open || step !== 'browse') return;

    const handler = (e: KeyboardEvent) => {
      if ((e.key === 'Enter' || e.key === ' ') && !e.metaKey && !e.ctrlKey
        && e.target instanceof HTMLButtonElement && pickerRef.current?.contains(e.target)) return;

      switch (e.key) {
        case 'ArrowUp':
          e.preventDefault();
          setSelectedIndex((i) => Math.max(-1, i - 1));
          break;
        case 'ArrowDown':
          e.preventDefault();
          setSelectedIndex((i) => Math.min(entriesRef.current.length - 1, i + 1));
          break;
        case 'ArrowRight': {
          e.preventDefault();
          if (selectedIndexRef.current === -1) {
            goUp();
            return;
          }
          const entry = entriesRef.current[selectedIndexRef.current];
          if (entry) openEntry(entry);
          break;
        }
        case 'ArrowLeft':
          e.preventDefault();
          goUp();
          break;
        case 'Enter':
          e.preventDefault();
          if (e.metaKey || e.ctrlKey) {
            // Cmd+Enter (macOS) / Ctrl+Enter (Win/Linux): confirm selection
            handleSelect(entriesRef.current[selectedIndexRef.current]);
          } else if (selectedIndexRef.current === -1) {
            goUp();
          } else {
            // Enter: navigate into selected folder
            const entry = entriesRef.current[selectedIndexRef.current];
            if (entry) openEntry(entry);
          }
          break;
        case 'Escape':
          e.preventDefault();
          handleCancel();
          break;
        case 'Tab': {
          e.preventDefault();
          const buttons = Array.from(pickerRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
          const focused = buttons.findIndex((button) => button === document.activeElement);
          const next = e.shiftKey ? (focused <= 0 ? buttons.length - 1 : focused - 1) : (focused + 1) % buttons.length;
          buttons[next]?.focus();
          break;
        }
        case 'Backspace':
          e.preventDefault();
          setFilter((f) => f.slice(0, -1));
          break;
        default:
          if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
            e.preventDefault();
            setFilter((f) => f + e.key);
          }
          break;
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, step, goUp, openEntry, handleSelect]);

  // Escape on connection step
  useEffect(() => {
    if (!open || step !== 'connection') return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCancel();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, step]);

  if (!open) return null;

  return (
    <div className="folder-picker-overlay" onMouseDown={(e) => {
      if (e.target === e.currentTarget) handleCancel();
    }}>
      <div className="folder-picker" ref={pickerRef}>
        <div className="fp-header">
          {step === 'connection' ? 'New Project — Connection' : 'Open Project'}
        </div>

        {step === 'connection' ? (
          <ConnectionStep
            initialConnectionType={connection.type}
            sshHost={sshHost}
            sshPort={sshPort}
            sshUser={sshUser}
            sshPassword={sshPassword}
            sshError={sshError}
            wslDistro={wslDistro}
            onSshHostChange={setSshHost}
            onSshPortChange={setSshPort}
            onSshUserChange={setSshUser}
            onSshPasswordChange={setSshPassword}
            onWslDistroChange={setWslDistro}
            dockerContainer={dockerContainer}
            onDockerContainerChange={setDockerContainer}
            onSelect={proceedToBrowse}
            onCancel={handleCancel}
          />
        ) : (
          <FolderBrowser
            currentPath={currentPath}
            entries={entries}
            selectedIndex={selectedIndex}
            filter={filter}
            canGoUp={parentPath(currentPath, folderSeparator(connection)) !== currentPath}
            loading={loading}
            error={error}
            listRef={listRef}
            onSelectIndex={setSelectedIndex}
            onOpenEntry={openEntry}
            onGoUp={goUp}
            onBack={handleBack}
            onCancel={handleCancel}
            onSelectCurrent={() => handleSelect()}
          />
        )}
      </div>
    </div>
  );
}
