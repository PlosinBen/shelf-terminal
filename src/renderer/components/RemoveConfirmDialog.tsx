import { useRef, useState } from 'react';
import { type RemoveProjectConfirmation } from '@shared/shelf-modal';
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
    const source = await window.shelfApi.worktree.source(projectId);
    const result = await window.shelfApi.git.worktreeRemove(projectId, source);
    if (!result.ok) throw new Error(result.error ?? 'Could not remove the worktree checkout.');
  }
  emit(Events.REMOVE_PROJECT, projectId, { expectedProjectIds: [projectId, ...children.map(child => child.id)] });
}

export function RemoveProjectDialog({ confirmation, dismiss, confirm }: {
  confirmation: RemoveProjectConfirmation;
  dismiss: () => void;
  confirm: (cleanWorktree: boolean) => Promise<void>;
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
      await confirm(cleanWorktree);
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
    <ShelfModalSurface label="Remove Project" initialFocus=".conn-btn-cancel" dismiss={cancel}>
      <div className="settings-overlay modal-centered" onMouseDown={event => dismissOnBackdrop(event, cancel)}>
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
            {(confirmation.descendantHasLegacyDirectory || (confirmation.retainedCheckoutHasLegacyDirectory && (!worktree || !cleanWorktree))) && (
              <p>Preserve legacy notes and attachments before removing their Shelf records. Rediscovering a retained checkout creates a new record without its saved directory protection.</p>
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
