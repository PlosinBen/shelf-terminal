import { requireProjectAgentProvider } from '@shared/agent-providers';
import { canAccessProjectFrame } from './main-frame';
import { ipcMain } from 'electron';
import { sameProjectTarget } from '@shared/project-target';
import { getProjectsRepository } from '../projects/repository-provider';
import { addGitWorktree } from '../worktree/add';
import { IPC } from '@shared/ipc-channels';
import { createConnector } from '../connector';
import { migrateFeatureNotes, restoreFeatureNotes } from '../worktree/note-migration';
import { listFeatureNotes } from '../worktree/feature-notes';
import { checkBranchMerged } from '../worktree/branch-merged';
import { mergeBackWithLock } from '../worktree/merge-service';
import { shellSingleQuote } from '../connector/file-utils';
import type {
  Connection, GitBranchInfo, MigrateNoteResult, WorktreeRemoveResult,
  DeleteBranchResult, FinishMergeBackResult, FeatureNoteListResult, BranchMergedInfo,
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

  ipcMain.handle(
    IPC.GIT_WORKTREE_REMOVE,
    async (_event, payload: { connection: Connection; cwd: string; worktreePath: string }): Promise<WorktreeRemoveResult> => {
      try {
        if (process.env.SHELF_TEST_MODE === '1' && process.env.SHELF_TEST_GIT_WORKTREE_REMOVE_ERROR) {
          return { ok: false, error: process.env.SHELF_TEST_GIT_WORKTREE_REMOVE_ERROR };
        }
        const connector = createConnector(payload.connection);
        const target = { connection: payload.connection, cwd: payload.worktreePath };
        if (getProjectsRepository().getAll().some(project => project.longTermWorktree && sameProjectTarget(project, target))) {
          return { ok: false, error: 'Turn off Long-term worktree before removing this checkout.' };
        }
        await connector.exec(payload.cwd, `git worktree remove ${JSON.stringify(payload.worktreePath)}`);
        return { ok: true };
      } catch (err: any) {
        return { ok: false, error: err?.message ?? String(err) };
      }
    },
  );

  ipcMain.handle(
    IPC.GIT_MIGRATE_NOTE,
    async (
      _event,
      payload: { connection: Connection; baseCwd: string; worktreeCwd: string; notePaths: string[] },
    ): Promise<MigrateNoteResult> => {
      try {
        if (process.env.SHELF_TEST_MODE === '1' && process.env.SHELF_TEST_GIT_MIGRATE_NOTE_ERROR) {
          return { ok: false, error: process.env.SHELF_TEST_GIT_MIGRATE_NOTE_ERROR };
        }
        const connector = createConnector(payload.connection);
        const res = await migrateFeatureNotes(connector, payload.baseCwd, payload.worktreeCwd, payload.notePaths);
        return { ok: true, migrated: res.migrated };
      } catch (err: any) {
        // Fail-loud: given-but-missing / copy-failed surface to the caller, which
        // rolls back the just-created worktree rather than booting a broken one.
        return { ok: false, error: err?.message ?? String(err) };
      }
    },
  );

  ipcMain.handle(
    IPC.GIT_RESTORE_NOTES,
    async (
      _event,
      payload: { connection: Connection; baseCwd: string; worktreeCwd: string; featureNoteDir: string },
    ): Promise<MigrateNoteResult> => {
      try {
        const connector = createConnector(payload.connection);
        const res = await restoreFeatureNotes(
          connector,
          payload.baseCwd,
          payload.worktreeCwd,
          payload.featureNoteDir,
        );
        return { ok: true, migrated: res.migrated };
      } catch (err: any) {
        // Fail-loud: close must not remove the worktree if any carried transient
        // note cannot be restored to the base checkout first.
        return { ok: false, error: err?.message ?? String(err) };
      }
    },
  );

  ipcMain.handle(
    IPC.GIT_LIST_FEATURE_NOTES,
    async (
      _event,
      payload: { connection: Connection; cwd: string; featureNoteDir: string },
    ): Promise<FeatureNoteListResult> => {
      const connector = createConnector(payload.connection);
      return listFeatureNotes(connector, payload.cwd, payload.featureNoteDir);
    },
  );

  ipcMain.handle(
    IPC.GIT_DELETE_BRANCH,
    async (
      _event,
      payload: { connection: Connection; cwd: string; branch: string; force?: boolean },
    ): Promise<DeleteBranchResult> => {
      try {
        const connector = createConnector(payload.connection);
        const flag = payload.force ? '-D' : '-d';
        await connector.exec(payload.cwd, `git branch ${flag} ${shellSingleQuote(payload.branch)}`);
        return { ok: true };
      } catch (err: any) {
        const msg = (err?.message ?? String(err)).replace(/^Error:\s*/, '');
        return { ok: false, error: msg };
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
