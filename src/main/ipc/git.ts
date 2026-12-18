import { isDeepStrictEqual } from 'node:util';
import { WORKTREE_BRANCH_CLEANUP, type WorktreeBranchCleanup, type WorktreeSource } from '@shared/worktree';
import { deleteConfirmedBranch, requireIntegratedSource } from '../worktree/delete-confirmed-branch';
import { requireProjectAgentProvider } from '@shared/agent-providers';
import { canAccessProjectFrame } from './main-frame';
import { ipcMain } from 'electron';
import { inspectRegisteredCheckout, legacyCheckoutFiles, registeredCheckout, requireLegacyCheckoutFilesHandled } from '../worktree/legacy-checkout-files';
import { getProjectsRepository } from '../projects/repository-provider';
import { addGitWorktree } from '../worktree/add';
import { IPC } from '@shared/ipc-channels';
import { createConnector } from '../connector';
import { checkBranchMerged } from '../worktree/branch-merged';
import { mergeBackWithLock } from '../worktree/merge-service';
import type {
  Connection, GitBranchInfo, WorktreeRemoveResult,
  FinishMergeBackResult, BranchMergedInfo,
} from '@shared/types';

export function registerGitHandlers(): void {
  ipcMain.handle(IPC.GIT_BRANCH_LIST, async (_event, payload: { connection: Connection; cwd: string }): Promise<GitBranchInfo[]> => {
    try {
      const connector = createConnector(payload.connection);
      const [branchResult, worktreeResult] = await Promise.all([
        connector.exec(payload.cwd, 'git branch --no-color 2>/dev/null'),
        connector.exec(payload.cwd, 'git worktree list --porcelain 2>/dev/null').catch(() => ({ stdout: '', stderr: '' })),
      ]);

      // Parse worktree list to map branch → path
      const worktreeMap = new Map<string, string>();
      let currentPath = '';
      for (const line of worktreeResult.stdout.split('\n')) {
        if (line.startsWith('worktree ')) {
          currentPath = line.slice('worktree '.length);
        } else if (line.startsWith('branch refs/heads/')) {
          worktreeMap.set(line.slice('branch refs/heads/'.length), currentPath);
        }
      }

      return branchResult.stdout.trim().split('\n')
        .filter((line) => line.length > 0)
        .map((line) => {
          const name = line.replace(/^[*+]?\s+/, '');
          const isCurrent = line.startsWith('*');
          const worktreePath = !isCurrent ? worktreeMap.get(name) : undefined;
          return { name, current: isCurrent, worktreePath };
        });
    } catch {
      return [];
    }
  });

  ipcMain.handle(IPC.GIT_CHECK_DIRTY, async (_event, payload: { connection: Connection; cwd: string }): Promise<boolean> => {
    try {
      const connector = createConnector(payload.connection);
      const { stdout } = await connector.exec(payload.cwd, 'git status --porcelain 2>/dev/null');
      return stdout.trim().length > 0;
    } catch {
      return false;
    }
  });

  ipcMain.handle(IPC.GIT_CHECKOUT, async (_event, payload: { connection: Connection; cwd: string; branch: string }): Promise<{ ok: boolean; error?: string }> => {
    try {
      const connector = createConnector(payload.connection);
      await connector.exec(payload.cwd, `git checkout ${JSON.stringify(payload.branch)}`);
      return { ok: true };
    } catch (err: any) {
      const msg = (err?.message ?? String(err)).replace(/^Error:\s*/, '');
      return { ok: false, error: msg };
    }
  });

  ipcMain.handle(IPC.GIT_WORKTREE_ADD, (event, payload: Parameters<typeof addGitWorktree>[0] & { projectId?: string }) => {
    const provider = payload.startup?.startupAgentProvider;
    if (!provider) return addGitWorktree(payload);
    const projectId = payload.projectId;
    const project = projectId && getProjectsRepository().get(projectId);
    if (!project || project.parentProjectId || !canAccessProjectFrame(event, project.id)) {
      return { ok: false, error: 'Worktree Agent requires a registered main project' };
    }
    const check = () => {
      const latest = getProjectsRepository().get(project.id);
      if (!latest || latest.parentProjectId) throw new Error('Worktree parent no longer exists');
      requireProjectAgentProvider(latest, provider, import.meta.env.DEV);
    };
    try {
      check();
    } catch (error) {
      return { ok: false, error: String(error) };
    }
    return addGitWorktree({ ...payload, cwd: project.cwd, connection: project.connection }, check);
  });

  ipcMain.handle(IPC.WORKTREE_LEGACY_CHECKOUT_FILES, (event, projectId: string) => {
    const { project, parent } = registeredCheckout(projectId);
    if (!canAccessProjectFrame(event, parent.id) && !canAccessProjectFrame(event, project.id)) {
      throw new Error('Worktree inspection requires its Shelf project window');
    }
    return legacyCheckoutFiles(project);
  });

  ipcMain.handle(
    IPC.GIT_WORKTREE_REMOVE,
    async (event, projectId: string, expected: WorktreeSource, discardedPaths?: string[], cleanup?: WorktreeBranchCleanup): Promise<WorktreeRemoveResult> => {
      try {
        const { project, parent } = registeredCheckout(projectId);
        const authorized = () => canAccessProjectFrame(event, parent.id) || canAccessProjectFrame(event, project.id);
        if (!authorized()) throw new Error('Worktree deletion requires its Shelf project window');
        if (project.longTermWorktree) throw new Error('Turn off Long-term worktree before removing this checkout.');
        const initial = await inspectRegisteredCheckout(projectId);
        if (!isDeepStrictEqual(initial.source, expected)) throw new Error('Worktree source changed before deletion. Review the checkout and retry.');
        if (cleanup && (cleanup.kind === WORKTREE_BRANCH_CLEANUP.FINISH ? typeof cleanup.target !== 'string' || !cleanup.target || cleanup.target === expected.branch
          : cleanup.kind !== WORKTREE_BRANCH_CLEANUP.ABANDON || typeof cleanup.force !== 'boolean')) throw new Error('Invalid worktree branch cleanup');
        if (cleanup?.kind === WORKTREE_BRANCH_CLEANUP.FINISH) await requireIntegratedSource(initial.probe, parent.cwd, expected, cleanup.target);
        await requireLegacyCheckoutFilesHandled(project, discardedPaths);
        const latest = await inspectRegisteredCheckout(projectId);
        if (!authorized() || latest.project.longTermWorktree
          || latest.project.featureNoteDir !== project.featureNoteDir || latest.project.parentProjectId !== parent.id) {
          throw new Error('Worktree settings or checkout changed before deletion');
        }
        if (!isDeepStrictEqual(latest.source, expected)) throw new Error('Worktree source changed before deletion. Review the checkout and retry.');
        await latest.probe.git(latest.parent.cwd, 'worktree', 'remove', '--', latest.source.identity.checkoutPath);
        if (cleanup) {
          try {
            await deleteConfirmedBranch(latest.probe, latest.parent.cwd, expected, cleanup);
          } catch (error) {
            return { ok: true, branchError: 'Checkout removed. ' + (error instanceof Error ? error.message : String(error)) };
          }
        }
        return { ok: true };
      } catch (err: any) {
        return { ok: false, error: err?.message ?? String(err) };
      }
    },
  );

  ipcMain.handle(
    IPC.GIT_BRANCH_MERGED,
    async (
      _event,
      payload: { connection: Connection; cwd: string; target: string; branch: string },
    ): Promise<BranchMergedInfo> => {
      try {
        const connector = createConnector(payload.connection);
        return await checkBranchMerged(connector, payload.cwd, payload.target, payload.branch);
      } catch {
        // Adaptive-warning input only — a hiccup falls back to the cautious
        // "unmerged" default (loud force-delete warning), never silently "safe".
        return { merged: false, aheadCount: 0 };
      }
    },
  );

  ipcMain.handle(
    IPC.WORKTREE_FINISH_MERGE_BACK,
    async (
      _event,
      payload: { connection: Connection; featureCwd: string; baseCwd: string; baseBranch: string; featureBranch: string; sourceCommit?: string },
    ): Promise<FinishMergeBackResult> => {
      return mergeBackWithLock(payload);
    },
  );
}
