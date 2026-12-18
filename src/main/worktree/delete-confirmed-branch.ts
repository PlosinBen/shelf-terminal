import { WORKTREE_BRANCH_CLEANUP, type WorktreeBranchCleanup, type WorktreeSource } from '@shared/worktree';
import type { WorktreeProbe } from '../connector/worktree-probe';
import { parseWorktreeList } from './inspect';

export async function requireIntegratedSource(
  probe: WorktreeProbe, cwd: string, source: WorktreeSource, target: string,
) {
  const ref = 'refs/heads/' + target;
  await probe.git(cwd, 'check-ref-format', ref);
  try {
    await probe.git(cwd, 'merge-base', '--is-ancestor', source.commit, ref);
  } catch {
    throw new Error('The confirmed worktree commit is no longer integrated into the selected target.');
  }
}

/** Keep the ordinary checked-out and merged checks, then delete only the confirmed tip. */
export async function deleteConfirmedBranch(
  probe: WorktreeProbe, cwd: string, source: WorktreeSource, cleanup: WorktreeBranchCleanup,
) {
  if (!source.branch) return;
  const ref = 'refs/heads/' + source.branch;
  await probe.git(cwd, 'check-ref-format', ref);
  const checkedOut = parseWorktreeList(await probe.git(cwd, 'worktree', 'list', '--porcelain', '-z'));
  if (checkedOut.some(tree => tree.branch === source.branch)) throw new Error('The source branch is checked out in another worktree.');
  if (cleanup.kind === WORKTREE_BRANCH_CLEANUP.FINISH) {
    await requireIntegratedSource(probe, cwd, source, cleanup.target);
  } else if (!cleanup.force) {
    const upstream = (await probe.git(cwd, 'for-each-ref', '--format=%(upstream)', ref)).trim();
    const hasUpstream = !!upstream && (await probe.git(cwd, 'for-each-ref', '--format=%(refname)', upstream)).trim() === upstream;
    const baseline = hasUpstream ? upstream : 'HEAD';
    try {
      await probe.git(cwd, 'merge-base', '--is-ancestor', source.commit, baseline);
    } catch {
      throw new Error('The confirmed branch tip is not merged into its upstream or the parent HEAD.');
    }
  }
  try {
    await probe.git(cwd, 'update-ref', '-d', ref, source.commit);
  } catch (error) {
    throw new Error('The confirmed branch tip could not be deleted. A changed tip is preserved. ' + (error instanceof Error ? error.message : String(error)));
  }
}
