import { createConnector } from '../connector';
import { shellSingleQuote } from '../connector/file-utils';
import { normalizeWorktreeStartup, type WorktreeStartupOptions } from '@shared/worktree-child-config';
import type { Connection, WorktreeAddResult } from '@shared/types';

export async function addGitWorktree(payload: {
  connection: Connection; cwd: string; branch: string; newBranch: boolean; startup?: WorktreeStartupOptions;
}, beforeAdd?: () => void): Promise<WorktreeAddResult> {
  try {
    normalizeWorktreeStartup(payload.startup, import.meta.env.DEV);
    const connector = createConnector(payload.connection);
    const parentDir = payload.cwd.replace(/\/+$/, '').replace(/[^/]+$/, '').replace(/\/+$/, '');
    const dirName = `${payload.cwd.replace(/\/+$/, '').split('/').pop()}-${payload.branch.replace(/\//g, '-')}`;
    const worktreePath = `${parentDir}/${dirName}`;

    // Capture the parent's checked-out branch BEFORE creating the worktree —
    // this is the objective divergence point ("从哪里切出去就合并回哪里") that
    // `finish` later uses as its fixed ff merge-back target. Detached HEAD →
    // empty string (finish will fail-loud on merge-back rather than guess).
    const headResult = await connector
      .exec(payload.cwd, 'git rev-parse --abbrev-ref HEAD 2>/dev/null')
      .catch(() => ({ stdout: '', stderr: '' }));
    const rawHead = headResult.stdout.trim();
    const baseBranch = rawHead && rawHead !== 'HEAD' ? rawHead : undefined;

    const branchFlag = payload.newBranch ? '-b' : '';
    const cmd = branchFlag
      ? `git worktree add ${branchFlag} ${shellSingleQuote(payload.branch)} ${shellSingleQuote(worktreePath)}`
      : `git worktree add ${shellSingleQuote(worktreePath)} ${shellSingleQuote(payload.branch)}`;

    beforeAdd?.();
    await connector.exec(payload.cwd, cmd);
    return { ok: true, path: worktreePath, baseBranch };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? String(err) };
  }
}
