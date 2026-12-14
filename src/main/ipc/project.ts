import { getMainWindow } from '../app-state';
import { detachedWindowContents } from '../detached-project-windows';
import { requireProjectAgentProvider } from '@shared/agent-providers';
import { canAccessProjectFrame, detachedProjectForFrame, requireMainWindowFrame } from './main-frame';
import { workerView } from "../agent/worker-prefs";
import { inspectWorktreeSource, reconcileWorktrees, setWorktreeLifecycle } from '../worktree/reconcile';
import { ipcMain } from 'electron';
import fs from 'fs';
import { randomUUID } from 'node:crypto';
import { IPC } from '@shared/ipc-channels';
import type { AgentViewConfig, ProjectCreateInput } from '@shared/projects';
import { PROJECT_MUTATION, type ProjectMutation } from '@shared/project-mutations';
import { getProjectsRepository } from '../projects/repository-provider';
import { validateWorktreeAgent, WORKTREE_AGENT_SOURCE_INVALID, WORKTREE_AGENT_SOURCE_REQUIRED } from '@shared/worktree-child-config';
import { readWorktreePrefsDraft, WORKTREE_PREF_KEYS, type WorktreePrefs } from '@shared/worktree-agent-prefs';
import { removeSavedViewConsultations } from '../agent';

export function registerProjectHandlers(): void {
  const snapshots = new WeakMap<Electron.WebContents, { id: string; projectId: string; view: AgentViewConfig; saving?: boolean }>();
  ipcMain.handle(IPC.WORKTREE_SOURCE, (event, projectId: string) => {
    requireMainWindowFrame(event);
    return inspectWorktreeSource(projectId);
  });
  ipcMain.handle(IPC.WORKTREE_RECONCILE, (event, projectId: string, stagedOrphans?: readonly import('../../shared/projects').StagedOrphan[]) => {
    requireMainWindowFrame(event);
    return reconcileWorktrees(projectId, stagedOrphans);
  });
  ipcMain.handle(IPC.WORKTREE_LIFECYCLE, (event, projectId: string, active: boolean) => {
    requireMainWindowFrame(event);
    const { sender } = event;
    if (!active && snapshots.get(sender)?.projectId === projectId) snapshots.delete(sender);
    return setWorktreeLifecycle(projectId, active);
  });
  ipcMain.handle(IPC.WORKTREE_PREFS_SNAPSHOT, async (event, projectId: string, providerValue: unknown, sourceId: string | undefined, draftValue: unknown, worker = false) => {
    requireMainWindowFrame(event);
    const { sender } = event;
    const parent = getProjectsRepository().get(projectId);
    const provider = validateWorktreeAgent(providerValue, import.meta.env.DEV);
    if (!parent || parent.parentProjectId || !provider) throw new Error(WORKTREE_AGENT_SOURCE_INVALID);
    requireProjectAgentProvider(parent, provider, import.meta.env.DEV);
    const source = sourceId && parent.agentViews[sourceId];
    if (sourceId !== undefined && (!source || source.provider !== provider)) throw new Error(WORKTREE_AGENT_SOURCE_INVALID);
    if (!source && Object.values(parent.agentViews).some(view => view.provider === provider)) {
      throw new Error(WORKTREE_AGENT_SOURCE_REQUIRED);
    }
    const prefs = { ...(source ? source.prefs : {}) };
    const pendingWorktreePrefs: WorktreePrefs = {};
    const draft = readWorktreePrefsDraft(draftValue);
    for (const key of WORKTREE_PREF_KEYS) {
      const value = draft[key];
      if (value === undefined) continue;
      delete prefs[key];
      if (value !== null) pendingWorktreePrefs[key] = value;
    }
    const id = randomUUID();
    snapshots.set(sender, { id, projectId, view: worker ? workerView(provider, prefs, draft) : {
      provider, prefs, ...(Object.keys(pendingWorktreePrefs).length ? { pendingWorktreePrefs } : {}),
    } });
    return id;
  });
  ipcMain.handle(IPC.PROJECT_GET_ALL, event => {
    const detached = detachedProjectForFrame(event);
    if (detached) return getProjectsRepository().getAll().filter(project => project.id === detached);
    requireMainWindowFrame(event);
    return getProjectsRepository().getAll();
  });
  ipcMain.handle(IPC.PROJECT_ADD, async (event, input: ProjectCreateInput) => {
    requireMainWindowFrame(event);
    const { sender } = event;
    if (input.worktreeAgentSnapshotId === undefined) return getProjectsRepository().add(input);
    const snapshot = snapshots.get(sender);
    if (!snapshot || snapshot.id !== input.worktreeAgentSnapshotId || snapshot.projectId !== input.parentProjectId) {
      throw new Error(WORKTREE_AGENT_SOURCE_INVALID);
    }
    if (snapshot.saving) throw new Error('The worktree project is already being saved');
    snapshot.saving = true;
    try {
      const created = await getProjectsRepository().add(input, snapshot.view);
      if (snapshots.get(sender) === snapshot) snapshots.delete(sender);
      return created;
    } finally {
      snapshot.saving = false;
    }
  });
  ipcMain.handle(IPC.PROJECT_UPDATE, async (event, projectId: string, mutation: ProjectMutation) => {
    if (!canAccessProjectFrame(event, projectId)) throw new Error('Project belongs to another renderer');
    if (mutation?.kind === PROJECT_MUTATION.CONFIRM_WORKTREE_PREFS) throw new Error('Worktree preferences require provider confirmation');
    const result = await getProjectsRepository().mutate(projectId, mutation);
    if (result.ok && mutation.kind === PROJECT_MUTATION.FORGET_AGENT_VIEW) {
      await removeSavedViewConsultations(projectId, mutation.sessionId);
    }
    if (result.ok && mutation.kind === PROJECT_MUTATION.EDIT) {
      const main = getMainWindow()?.webContents;
      if (main && main !== event.sender && !main.isDestroyed()) main.send(IPC.PROJECT_CHANGED);
      for (const contents of detachedWindowContents()) {
        if (contents !== event.sender) contents.send(IPC.PROJECT_CHANGED);
      }
    }
    return result;
  });
  ipcMain.handle(IPC.PROJECT_DELETE, (event, projectId: string, expectedProjectIds?: readonly string[]) => {
    requireMainWindowFrame(event);
    return getProjectsRepository().delete(projectId, expectedProjectIds);
  });
  ipcMain.handle(IPC.PROJECT_RETRY_CLEANUP, (event, projectId: string) => {
    requireMainWindowFrame(event);
    return getProjectsRepository().retryCleanup(projectId);
  });
  ipcMain.handle(IPC.PROJECT_REORDER, (event, sourceId: string, targetId: string) => {
    requireMainWindowFrame(event);
    return getProjectsRepository().reorder(sourceId, targetId);
  });

  ipcMain.handle(IPC.PROJECT_VALIDATE_DIRS, (event): string[] => {
    requireMainWindowFrame(event);
    const invalid: string[] = [];
    for (const project of getProjectsRepository().getAll()) {
      if (project.connection.type === 'local' && !fs.existsSync(project.cwd)) invalid.push(project.id);
    }
    return invalid;
  });
}
