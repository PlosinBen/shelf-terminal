import { useRef, useState } from 'react';
import { type RemoveProjectConfirmation, type ShelfModalActionResult } from '@shared/shelf-modal';
import { projectRemovalConfirmation } from '@shared/project-removal-confirmation';
import { getProjectViews } from '../store-projects';
import { emit, Events } from '../events';
import { dismissOnBackdrop, moveMenuFocus } from '../utils/renderer-overlay';
import { ShelfModalSurface } from './ShelfModalSurface';

export async function confirmProjectRemoval(confirmation: RemoveProjectConfirmation, cleanWorktree: boolean) {
  const { projectId, children, worktree } = confirmation;
  const current = projectRemovalConfirmation(getProjectViews(), projectId);
  if (JSON.stringify(current) !== JSON.stringify(confirmation)) {
    throw new Error('Project changed. Close this dialog and review the current removal targets.');
  }
  if (cleanWorktree && worktree) {
    await window.shelfApi.git.worktreeRemove(worktree.connection, worktree.parentCwd, worktree.cwd);
  }
  emit(Events.REMOVE_PROJECT, projectId, { expectedProjectIds: [projectId, ...children.map(child => child.id)] });
}

export function RemoveProjectDialog({ confirmation, dismiss, ready, confirm }: {
  confirmation: RemoveProjectConfirmation;
  dismiss: () => void;
  ready: () => void;
  confirm: (cleanWorktree: boolean) => Promise<ShelfModalActionResult>;
}) {
  const [cleanWorktree, setCleanWorktree] = useState(true);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const cancel = () => { if (!busy.current) dismiss(); };
  const apply = async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      const result = await confirm(cleanWorktree);
      if (!result.ok) throw new Error('error' in result ? result.error : 'Could not remove Project');
      dismiss();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  const { name, branch, children, worktree } = confirmation;

  return (
    <ShelfModalSurface label="Remove Project" initialFocus=".conn-btn-cancel" dismiss={cancel} ready={ready}>
      <div className="settings-overlay" onMouseDown={event => dismissOnBackdrop(event, cancel)}>
        <div className="worktree-dialog" aria-busy={pending}>
          <div className="settings-header">
            <span>Remove Project</span>
            <button className="settings-close" aria-label="Close Remove Project" onClick={cancel} disabled={pending}>×</button>
          </div>
          <div className="remove-confirm-body">
            <p>Remove <strong>{branch ? `${name} (${branch})` : name}</strong>?</p>
            {children.length > 0 && (
              <div>
                <p>Also remove these child projects and their Shelf data (including notes and conversation history):</p>
                <ul>{children.map(child => <li key={child.id}>{child.label} — {child.cwd}</li>)}</ul>
                <p>Git worktree files and branches will be kept.</p>
              </div>
            )}
            {worktree && (
              <label className="remove-confirm-checkbox">
                <input type="checkbox" checked={cleanWorktree} disabled={pending}
                  onChange={event => setCleanWorktree(event.target.checked)} />
                Also delete worktree files
              </label>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
          <div className="project-edit-footer" onKeyDown={moveMenuFocus}>
            <button className="conn-btn conn-btn-cancel" onClick={cancel} disabled={pending}>Cancel</button>
            <button className="conn-btn conn-btn-danger" onClick={apply} disabled={pending}>Remove</button>
          </div>
        </div>
      </div>
    </ShelfModalSurface>
  );
}
