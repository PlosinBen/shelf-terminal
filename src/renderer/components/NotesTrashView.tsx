import { useEffect, useRef, useState } from 'react';
import type { TrashedMarkdownNote } from '@shared/notes-trash';
import { RECORD_ORIGIN } from '@shared/agent-message-board';
import { renderMarkdown } from '../utils/markdown';
import { PanelActionBar, PanelButton, PanelEmptyState, PanelList, PanelListRow, StatusBadge } from './PanelContent';

interface NotesTrashViewProps {
  projectId: string;
  onClose: () => void;
  onChanged: () => void;
}

function TrashAttachment({ projectId, note, filename }: { projectId: string; note: TrashedMarkdownNote; filename: string }) {
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  const { id, revision } = note;
  useEffect(() => {
    let current = true;
    let url: string | undefined;
    window.shelfApi.notesTrash.readImage(projectId, { id, expectedRevision: revision }, filename).then(bytes => {
      if (!current) return;
      if (!bytes) { setFailed(true); return; }
      url = URL.createObjectURL(new Blob([bytes]));
      setSrc(url);
    }).catch(() => { if (current) setFailed(true); });
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [projectId, id, revision, filename]);
  return <figure className="notes-image-wrap">
    {src && <img className="notes-image" src={src} alt="" onError={() => setFailed(true)} />}
    <figcaption>{filename}{failed && ' (preview unavailable)'}</figcaption>
  </figure>;
}

function NotesTrashContent({ projectId, onClose, onChanged }: NotesTrashViewProps) {
  const [items, setItems] = useState<TrashedMarkdownNote[]>();
  const [selected, setSelected] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const note = items?.find(item => item.id === selected);

  useEffect(() => { heading.current?.focus(); }, [selected]);
  useEffect(() => {
    let current = true;
    window.shelfApi.notesTrash.list(projectId).then(result => {
      if (!current) return;
      setItems(result);
      setBusy(false);
    }).catch(failure => {
      if (!current) return;
      setError(String(failure));
      setBusy(false);
    });
    return () => { current = false; };
  }, [projectId, reload]);

  async function mutate(operation: 'restore' | 'purge' | 'empty') {
    if (busy || (operation !== 'empty' && !note)) return;
    setBusy(true);
    setError('');
    try {
      if (operation === 'restore' && note) {
        const result = await window.shelfApi.notesTrash.restore(projectId, { id: note.id, expectedRevision: note.revision });
        if (!result?.ok) throw new Error('Trash changed. Review the current list and try again.');
      } else {
        const target = operation === 'empty' || !note ? 'all' : { id: note.id, expectedRevision: note.revision };
        if (!await window.shelfApi.notesTrash.purge(projectId, target)) {
          setBusy(false);
          return;
        }
      }
      setSelected(undefined);
      onChanged();
    } catch (failure) {
      setError(String(failure));
    }
    setReload(value => value + 1);
  }

  return <>
    <PanelActionBar>
      <PanelButton disabled={busy} onClick={() => note ? setSelected(undefined) : onClose()}>Back</PanelButton>
      <h2 className="notes-trash-heading" tabIndex={-1} ref={heading}>Trash</h2>
      {!note && !!items?.length && <PanelButton variant="danger" disabled={busy} onClick={() => void mutate('empty')}>Empty Trash</PanelButton>}
    </PanelActionBar>
    {error && <div className="notes-save-error" role="alert">{error}
      <PanelButton disabled={busy} onClick={() => { setError(''); setReload(value => value + 1); }}>Refresh</PanelButton>
    </div>}
    {note ? <section className="notes-body notes-trash-detail" aria-label="Trashed note">
      <h3>{note.title || 'Untitled note'}</h3>
      <StatusBadge>{note.isDone ? 'Done' : 'Active'}</StatusBadge>
      <StatusBadge>{note.origin === RECORD_ORIGIN.USER ? 'User' : 'Agent'}</StatusBadge>
      <div className="notes-list-time">{note.trashedAt ? new Date(note.trashedAt).toLocaleDateString() : 'Date unavailable'}</div>
      <PanelActionBar className="notes-trash-actions">
        <PanelButton disabled={busy} onClick={() => void mutate('restore')}>Restore</PanelButton>
        <PanelButton variant="danger" disabled={busy} onClick={() => void mutate('purge')}>Delete permanently</PanelButton>
      </PanelActionBar>
      <div className="notes-preview" dangerouslySetInnerHTML={{ __html: renderMarkdown(note.body, { breaks: true }) }} />
      {note.images.map(filename =>
        <TrashAttachment key={`${note.id}/${note.revision}/${filename}`} projectId={projectId} note={note} filename={filename} />)}
    </section> : items?.length ? <PanelList>
      {items.map(item => <li key={item.id}>
        <PanelListRow title={item.title || 'Untitled note'} subtitle={item.body.trim().slice(0, 160) || undefined}
          meta={<>
            <StatusBadge>{item.isDone ? 'Done' : 'Active'}</StatusBadge>
            <StatusBadge>{item.origin === RECORD_ORIGIN.USER ? 'User' : 'Agent'}</StatusBadge>
          </>}
          button={{ disabled: busy, onClick: () => setSelected(item.id) }} />
      </li>)}
    </PanelList> : <PanelEmptyState>{items ? 'Trash is empty.' : error ? 'Trash is unavailable.' : 'Loading…'}</PanelEmptyState>}
  </>;
}

export function NotesTrashView(props: NotesTrashViewProps) {
  return <NotesTrashContent key={props.projectId} {...props} />;
}
