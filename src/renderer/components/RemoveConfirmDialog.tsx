import { projectRemovalTargets } from '@shared/projects';
import { isWorktreeUnavailable } from '@shared/worktree';
import React, { useState, useEffect, useRef } from 'react';
import { useStore } from '../store';
import { on, emit, Events } from '../events';

interface PendingRemove {
  projectId: string;
  isWorktree: boolean;
  projectName: string;
  branch?: string | null;
}

export const CONFIRM_REMOVE_EVENT = 'confirm-remove-project';

export function RemoveConfirmDialog() {
  const { projects } = useStore();
  const [pending, setPending] = useState<PendingRemove | null>(null);
  const [cleanWorktree, setCleanWorktree] = useState(true);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const off = on(CONFIRM_REMOVE_EVENT, (projectId: string) => {
      const proj = projects.find((p) => p.id === projectId);
      if (!proj || proj.longTermWorktree) return;
      setPending({
        projectId,
        isWorktree: !!proj.parentProjectId && !isWorktreeUnavailable(proj),
        projectName: proj.name,
        branch: proj.worktreeBranch,
      });
      setCleanWorktree(true);
    });
    return () => { off(); };
  }, [projects]);

  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setPending(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [pending]);

  if (!pending) return null;

  const targets = projectRemovalTargets(projects, pending.projectId);
  const children = targets.filter(project => project.id !== pending.projectId);

  const handleConfirm = async () => {
    const proj = projects.find((p) => p.id === pending.projectId);
    if (!proj || proj.longTermWorktree) return;
    if (pending.isWorktree && cleanWorktree && proj && !isWorktreeUnavailable(proj)) {
      const parent = projects.find((p) => p.id === proj.parentProjectId);
      if (parent) {
        await window.shelfApi.git.worktreeRemove(
          parent.connection,
          parent.cwd,
          proj.cwd,
        );
      }
    }
    emit(Events.REMOVE_PROJECT, pending.projectId, { expectedProjectIds: targets.map(project => project.id) });
    setPending(null);
  };

  const displayName = pending.branch
    ? `${pending.projectName} (${pending.branch})`
    : pending.projectName;

  return (
    <div className="settings-overlay" onClick={() => setPending(null)}>
      <div className="worktree-dialog" ref={dialogRef} onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <span>Remove Project</span>
          <button className="settings-close" onClick={() => setPending(null)}>×</button>
        </div>
        <div className="remove-confirm-body">
          <p>Remove <strong>{displayName}</strong>?</p>
          {children.length > 0 && (
            <div>
              <p>Also remove these child projects and their Shelf data (including notes and conversation history):</p>
              <ul>{children.map(child => <li key={child.id}>{child.worktreeBranch ?? child.name} — {child.cwd}</li>)}</ul>
              <p>Git worktree files and branches will be kept.</p>
            </div>
          )}
          {pending.isWorktree && (
            <label className="remove-confirm-checkbox">
              <input
                type="checkbox"
                checked={cleanWorktree}
                onChange={(e) => setCleanWorktree(e.target.checked)}
              />
              Also delete worktree files
            </label>
          )}
        </div>
        <div className="project-edit-footer">
          <button className="conn-btn conn-btn-cancel" onClick={() => setPending(null)}>Cancel</button>
          <button className="conn-btn conn-btn-danger" onClick={handleConfirm}>Remove</button>
        </div>
      </div>
    </div>
  );
}
