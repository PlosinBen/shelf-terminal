import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WORKTREE_BRANCH_CLEANUP, type WorktreeSource } from '@shared/worktree';
import { WorktreeProbe } from '../connector/worktree-probe';
import { deleteConfirmedBranch } from './delete-confirmed-branch';

describe.skipIf(process.platform === 'win32')('confirmed branch deletion with real Git refs', () => {
  let root: string;
  let source: WorktreeSource;

  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const commit = () => git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture');
  function connect(beforeDelete?: () => void) {
    return new WorktreeProbe({
      exec: async (cwd, command) => {
        if (command.includes("'update-ref' '-d'")) beforeDelete?.();
        return { stdout: execFileSync('sh', ['-c', command], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), stderr: '' };
      },
    }, root, false);
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-confirmed-branch-'));
    git('init', '-qb', 'main');
    commit();
    source = { branch: 'feature', commit: git('rev-parse', 'HEAD'),
      identity: { checkoutPath: root + '-feature', gitDir: '', commonDir: '' } };
    git('branch', 'feature', source.commit);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('preserves a newer tip written immediately before the ref deletion', async () => {
    commit();
    const advanced = git('rev-parse', 'HEAD');
    const probe = connect(() => { git('update-ref', 'refs/heads/feature', advanced, source.commit); });
    await expect(deleteConfirmedBranch(probe, root, source, { kind: WORKTREE_BRANCH_CLEANUP.FINISH, target: 'main' })).rejects.toThrow('A changed tip is preserved');
    expect(git('rev-parse', 'refs/heads/feature')).toBe(advanced);
  });

  it('keeps a branch checked out elsewhere even when the user confirmed discard', async () => {
    git('worktree', 'add', 'existing', 'feature');
    await expect(deleteConfirmedBranch(connect(), root, source, { kind: WORKTREE_BRANCH_CLEANUP.ABANDON, force: true })).rejects.toThrow('checked out');
    expect(git('rev-parse', 'refs/heads/feature')).toBe(source.commit);
  });

  it('requires integration for Finish and ordinary Abandon, and honors explicit discard', async () => {
    git('switch', '-q', 'feature');
    commit();
    source = { ...source, commit: git('rev-parse', 'HEAD') };
    git('switch', '-q', 'main');
    await expect(deleteConfirmedBranch(connect(), root, source, { kind: WORKTREE_BRANCH_CLEANUP.FINISH, target: 'main' })).rejects.toThrow('no longer integrated');
    await expect(deleteConfirmedBranch(connect(), root, source, { kind: WORKTREE_BRANCH_CLEANUP.ABANDON, force: false })).rejects.toThrow('not merged');
    await deleteConfirmedBranch(connect(), root, source, { kind: WORKTREE_BRANCH_CLEANUP.ABANDON, force: true });
    expect(git('branch', '--list', 'feature')).toBe('');
  });
});
