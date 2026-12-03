import { closeRemovedProjectWindows, notifyProjectConfigChanged, isShelfSender, projectRuntimeSender, requireProjectOrShell, requireShell } from '../project-windows';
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

export function registerProjectHandlers(): void {
  const snapshots = new WeakMap<Electron.WebContents, { id: string; projectId: string; view: AgentViewConfig; saving?: boolean }>();
  ipcMain.handle(IPC.WORKTREE_SOURCE, (_event, projectId: string) => inspectWorktreeSource(projectId));
  ipcMain.handle(IPC.WORKTREE_RECONCILE, async (event, projectId: string, stagedOrphans?: readonly import('../../shared/projects').StagedOrphan[]) => {
    requireProjectOrShell(event, projectId);
    if (stagedOrphans?.length) requireShell(event);
    const result = await reconcileWorktrees(projectId, stagedOrphans);
    closeRemovedProjectWindows();
    return result;
  });
  ipcMain.handle(IPC.WORKTREE_LIFECYCLE, (event, projectId: string, active: boolean) => {
    requireProjectOrShell(event, projectId);
    const { sender } = event;
    if (!active && snapshots.get(sender)?.projectId === projectId) snapshots.delete(sender);
    return setWorktreeLifecycle(projectId, active);
  });
  ipcMain.handle(IPC.WORKTREE_PREFS_SNAPSHOT, async ({ sender }, projectId: string, providerValue: unknown, sourceId: string | undefined, draftValue: unknown, worker = false) => {
    const parent = getProjectsRepository().get(projectId);
    const provider = validateWorktreeAgent(providerValue, import.meta.env.DEV);
    if (!parent || parent.parentProjectId || !provider) throw new Error(WORKTREE_AGENT_SOURCE_INVALID);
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
    const id = projectRuntimeSender(event);
    const projects = getProjectsRepository().getAll();
    if (!id && !isShelfSender(event)) throw new Error('Untrusted project reader');
    return id ? projects.filter(project => project.id === id) : projects;
  });
  ipcMain.handle(IPC.PROJECT_ADD, async (event, input: ProjectCreateInput) => {
    requireShell(event);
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
    const scope = projectRuntimeSender(event);
    if (scope ? scope !== projectId : !isShelfSender(event)) throw new Error('Cannot change another Project');
    if (mutation?.kind === PROJECT_MUTATION.CONFIRM_WORKTREE_PREFS) throw new Error('Worktree preferences require provider confirmation');
    const result = await getProjectsRepository().mutate(projectId, mutation);
    if (result.ok) notifyProjectConfigChanged(projectId, event.sender);
    return result;
  });
  ipcMain.handle(IPC.PROJECT_DELETE, async (event, projectId: string, expectedProjectIds?: readonly string[]) => {
    requireShell(event);
    const result = await getProjectsRepository().delete(projectId, expectedProjectIds);
    closeRemovedProjectWindows();
    return result;
  });
  ipcMain.handle(IPC.PROJECT_RETRY_CLEANUP, (event, projectId: string) => {
    requireShell(event);
    return getProjectsRepository().retryCleanup(projectId);
  });
  ipcMain.handle(IPC.PROJECT_REORDER, (event, sourceId: string, targetId: string) => {
    requireShell(event);
    return getProjectsRepository().reorder(sourceId, targetId);
  });

  ipcMain.handle(IPC.PROJECT_VALIDATE_DIRS, (event): string[] => {
    const scope = projectRuntimeSender(event);
    if (!scope) requireShell(event);
    const invalid: string[] = [];
    for (const project of getProjectsRepository().getAll()) {
      if (scope && project.id !== scope) continue;
      if (project.connection.type === 'local' && !fs.existsSync(project.cwd)) invalid.push(project.id);
    }
    return invalid;
  });
}
