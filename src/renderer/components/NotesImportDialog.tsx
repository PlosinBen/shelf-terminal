import { useEffect, useRef, useState } from 'react';
import type { NotesImportMode, NotesImportResult, NotesImportSelection } from '@shared/notes-import';
import { ShelfModalSurface } from './ShelfModalSurface';
import './notes-import-dialog.css';

interface NotesImportDialogProps {
  projectId: string;
  mode: NotesImportMode;
  onClose: () => void;
  onChanged: () => void;
}

type FailedImport = Extract<NotesImportResult, { ok: false }>;

export function NotesImportDialog({ projectId, mode, onClose, onChanged }: NotesImportDialogProps) {
  const api = window.shelfApi.notesImport;
  const title = mode === 'local' ? 'Import local files' : 'Import remote files';
  const [selection, setSelection] = useState<NotesImportSelection | null>(null);
  const [checked, setChecked] = useState(new Set<string>());
  const [errors, setErrors] = useState<FailedImport[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [imported, setImported] = useState(0);
  const [relativeImages, setRelativeImages] = useState<string[]>([]);
  const selectAll = useRef<HTMLInputElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  function showError(reason: unknown) {
    setError(reason instanceof Error ? reason.message : String(reason));
  }

  useEffect(() => {
    let disposed = false;
    let sessionId: string | undefined;
    setBusy(true);
    void api.start(projectId, mode).then(result => {
      sessionId = result?.sessionId;
      if (disposed) {
        if (sessionId) void api.close(projectId, sessionId).catch(() => {});
        return;
      }
      if (!result) {
        close.current();
        return;
      }
      setSelection(result);
      setChecked(new Set(mode === 'local' ? result.files.map(file => file.id) : []));
    }).catch(reason => {
      if (!disposed) showError(reason);
    }).finally(() => {
      if (!disposed) setBusy(false);
    });
    return () => {
      disposed = true;
      if (sessionId) void api.close(projectId, sessionId).catch(() => {});
    };
  }, [api, projectId, mode]);

  const files = selection?.files ?? [];
  const folder = selection?.folder;
  const folderLabel = folder && folder.length > 46 ? `…/${folder.split('/').at(-1)}` : folder;
  const errorsById = new Map(errors.map(item => [item.id, item.error]));
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = checked.size > 0 && checked.size < files.length;
  }, [checked.size, files.length]);

  async function browse(folderId: string) {
    if (!selection) return;
    setBusy(true);
    setError('');
    try {
      setSelection(await api.browse(projectId, selection.sessionId, folderId));
      setChecked(new Set());
      setErrors([]);
    } catch (reason) {
      showError(reason);
    } finally {
      setBusy(false);
    }
  }

  async function importFiles() {
    if (!selection || !checked.size) return;
    setBusy(true);
    setError('');
    try {
      const results = await api.commit(projectId, selection.sessionId, [...checked]);
      const successes = results.filter(result => result.ok);
      const failures = results.filter(result => !result.ok);
      const importedIds = new Set(successes.map(result => result.id));
      setSelection({ ...selection, files: files.filter(file => !importedIds.has(file.id)) });
      setChecked(new Set(failures.map(result => result.id)));
      setErrors(failures);
      setImported(count => count + successes.length);
      setRelativeImages(names => [...names, ...successes.filter(file => file.relativeImages).map(file => file.name)]);
      if (successes.length) onChanged();
    } catch (reason) {
      showError(reason);
    } finally {
      setBusy(false);
    }
  }

  function toggleFile(id: string, selected: boolean) {
    setChecked(previous => {
      const next = new Set(previous);
      if (selected) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return (
    <ShelfModalSurface className="notes-import-surface modal-centered" label={title} initialFocus=".notes-import-title"
      dismiss={() => { if (!busy) onClose(); }}>
      <div className="notes-import-dialog" aria-busy={busy}>
        <h2 className="notes-import-title" tabIndex={-1}>{title}</h2>
        <div className="notes-import-content">
          {selection && folder && (
            <div className="notes-import-folder">
              <span>Folder</span>
              <select aria-label="Change folder" title={folder} disabled={busy} value="" onChange={event => void browse(event.target.value)}>
                <option value="" disabled>{folderLabel}</option>
                {selection.parentId && <option value={selection.parentId}>Parent folder</option>}
                {selection.folders.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
              </select>
            </div>
          )}
          {!!files.length && (
            <>
              {mode === 'remote' && <label className="notes-import-check">
                <input ref={selectAll} type="checkbox" disabled={busy} checked={checked.size === files.length}
                  onChange={event => setChecked(new Set(event.target.checked ? files.map(file => file.id) : []))} />
                Select all files
              </label>}
              <div className="notes-import-files">
                {files.map(file => (
                  <div key={file.id}>
                    <label className="notes-import-check">
                      <input type="checkbox" disabled={busy} checked={checked.has(file.id)}
                        onChange={event => toggleFile(file.id, event.target.checked)} />
                      {file.name}
                    </label>
                    {errorsById.get(file.id) && (
                      <small className="notes-import-warning">{errorsById.get(file.id)}</small>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
          {selection && !files.length && !imported && <p>No Markdown or text files in this folder.</p>}
          {error && <p role="alert" className="notes-import-warning">{error}</p>}
          <div role="status">
            {busy && <p>{selection ? 'Working…' : mode === 'local' ? 'Opening file picker…' : 'Loading folder…'}</p>}
            {!busy && !!imported && (
              <>
                <p>Imported {imported} {imported === 1 ? 'file' : 'files'}.{errors.length > 0 && ` ${errors.length} failed.`}</p>
                {!!relativeImages.length && (
                  <p className="notes-import-warning">Relative-path images were left in their original location and may not display in Notes. {relativeImages.join(', ')}</p>
                )}
              </>
            )}
          </div>
          {!imported && !!errors.length && <p role="alert">Could not import {errors.length} {errors.length === 1 ? 'file' : 'files'}.</p>}
        </div>
        <div className="notes-import-actions">
          <button className="conn-btn conn-btn-cancel" disabled={busy} onClick={onClose}>{imported ? 'Done' : 'Cancel'}</button>
          <button className="primary-action" disabled={busy || !checked.size} onClick={() => void importFiles()}>
            Import selected
          </button>
        </div>
      </div>
    </ShelfModalSurface>
  );
}
