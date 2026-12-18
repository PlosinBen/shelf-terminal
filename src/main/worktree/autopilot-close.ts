import type { Project } from '@shared/projects';
import { createConnector } from '../connector';
import { shellSingleQuote as quote } from '../connector/file-utils';
import { inspectWorktreeSource, setWorktreeLifecycle } from './reconcile';
import { inspectRegisteredCheckout, requireLegacyCheckoutFilesHandled } from './legacy-checkout-files';
import { getProjectsRepository } from '../projects/repository-provider';

/** Close only an idle, clean checkout already integrated into the granted local target. */
export async function closeIntegratedWorker(project: Project, target: string, authorize: () => void, removeProject: () => Promise<void>) {
  const parent = project.parentProjectId && getProjectsRepository().get(project.parentProjectId);
  if (!parent || parent.parentProjectId) throw new Error('Missing worktree parent');
  setWorktreeLifecycle(parent.id, true);
  try {
    const source = await inspectWorktreeSource(project.id);
    if (source.branch === target) throw new Error('Cannot remove the target branch');
    const git = createConnector(parent.connection);
    await git.exec(parent.cwd, 'git check-ref-format ' + quote('refs/heads/' + target));
    await git.exec(parent.cwd, 'git show-ref --verify ' + quote('refs/heads/' + target));
    const dirty = await git.exec(project.cwd, 'git status --porcelain');
    if (dirty.stdout.trim()) throw new Error('Finish blocked by uncommitted changes in the worker');
    await git.exec(parent.cwd, 'git merge-base --is-ancestor ' + quote(source.commit) + ' ' + quote('refs/heads/' + target));
    const current = await inspectWorktreeSource(project.id);
    if (current.commit !== source.commit || current.branch !== source.branch || current.identity.gitDir !== source.identity.gitDir) {
      throw new Error('Worktree changed during close');
    }
    const fresh = getProjectsRepository().get(project.id);
    if (!fresh || fresh.longTermWorktree || fresh.featureNoteDir !== project.featureNoteDir) throw new Error('Worktree settings changed or it is long-term');
    await requireLegacyCheckoutFilesHandled(fresh);
    const latest = await inspectRegisteredCheckout(project.id);
    if (JSON.stringify(latest.source) !== JSON.stringify(current) || latest.project.longTermWorktree
      || latest.project.featureNoteDir !== fresh.featureNoteDir) throw new Error('Worktree changed during close');
    authorize();
    await latest.probe.git(latest.parent.cwd, 'worktree', 'remove', '--', latest.source.identity.checkoutPath);
    // Compare-and-delete avoids discarding a new tip written after removing the checkout.
    let branchError: unknown;
    if (source.branch) {
      try { await git.exec(parent.cwd, 'git update-ref -d ' + quote('refs/heads/' + source.branch) + ' ' + quote(source.commit)); }
      catch (error) { branchError = error; }
    }
    await removeProject();
    if (branchError) throw new Error('Worktree removed, but its branch could not be removed: ' + String(branchError));
    return { closed: true, sourceCommit: source.commit, targetBranch: target };
  } finally { setWorktreeLifecycle(parent.id, false); }
}
