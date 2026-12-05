import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { FolderBrowser } from './FolderBrowser';
import { ConnectionStep } from './folder-picker/ConnectionStep';
import { ConnectionTypeButtons } from './folder-picker/ConnectionTypeButtons';
import { on, Events } from '../events';
import type { Connection } from '@shared/types';

export function FolderPicker() {
  const [session, setSession] = useState<number | null>(null);
  useEffect(() => {
    const unsubscribe = on(Events.OPEN_FOLDER_PICKER, () => setSession(session => (session ?? 0) + 1));
    return () => { unsubscribe(); };
  }, []);
  return session === null ? null : <PickerDialog key={session} onCancel={() => setSession(null)} />;
}

function PickerDialog({ onCancel }: { onCancel: () => void }) {
  const { settings } = useStore();
  const [type, setType] = useState<Connection['type']>('local');
  const [connection, setConnection] = useState<Connection>({ type: 'local' });
  const [browsing, setBrowsing] = useState(true);
  const [availableTypes, setAvailableTypes] = useState<string[]>(['local']);
  const [discoveryError, setDiscoveryError] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const drafts = useRef<Partial<Record<Connection['type'], Connection>>>({});
  const remember = useCallback((draft: Connection) => {
    drafts.current[draft.type] = draft;
  }, []);

  useLayoutEffect(() => {
    if (!dialog.current?.contains(document.activeElement)) dialog.current?.focus();
  }, [browsing, type]);

  useEffect(() => {
    window.shelfApi.connector.availableTypes().then(setAvailableTypes, () => setDiscoveryError(true));
  }, []);

  return (
    <div className="folder-picker-overlay" onMouseDown={event => {
      if (event.target === event.currentTarget) onCancel();
    }}>
      <div className={`folder-picker${browsing ? ' folder-picker-browsing' : ''}`} role="dialog"
        aria-modal="true" aria-labelledby="folder-picker-heading" ref={dialog} tabIndex={-1}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape' && !event.defaultPrevented) {
            event.preventDefault();
            onCancel();
          }
          if (event.defaultPrevented) event.stopPropagation();
          if (event.key !== 'Tab') return;
          const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled)',
          )];
          const boundary = event.shiftKey ? focusable.at(0) : focusable.at(-1);
          if (event.target === boundary || event.target === event.currentTarget) {
            event.preventDefault();
            (event.shiftKey ? focusable.at(-1) : focusable.at(0))?.focus();
          }
        }}>
        <div className="fp-header" id="folder-picker-heading">New Project</div>
        <ConnectionTypeButtons connType={type} availableTypes={availableTypes} onTypeChange={next => {
          if (next === type) return;
          setType(next);
          setBrowsing(next === 'local');
          if (next === 'local') setConnection({ type: 'local' });
        }} />
        {discoveryError && <div className="conn-form-error" role="alert">Could not list connection types.</div>}
        {browsing ? (
          <FolderBrowser connection={connection} defaultLocalPath={settings.defaultLocalPath}
            onChangeConnection={() => {
              if (type !== 'local') setBrowsing(false);
              else document.getElementById('folder-picker-types')?.querySelector<HTMLButtonElement>('button:not([aria-pressed="true"])')?.focus();
            }} onCancel={onCancel} />
        ) : (
          <ConnectionStep key={type} type={type} previous={drafts.current[type]} onDraftChange={remember}
            onCancel={onCancel} onBrowse={next => {
              setConnection(next);
              setBrowsing(true);
            }} />
        )}
      </div>
    </div>
  );
}
