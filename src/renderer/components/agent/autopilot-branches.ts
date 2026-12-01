import { grantsSchema, type AutopilotPermissions } from '@shared/autopilot';
import type { Connection, GitBranchInfo } from '@shared/types';

export type AutopilotBranches =
  | { status: 'loading' }
  | { status: 'ready'; branches: GitBranchInfo[] }
  | { status: 'failed'; error: string };

export async function readAutopilotBranches(project: { connection: Connection; cwd: string }): Promise<AutopilotBranches> {
  try {
    const branches = await window.shelfApi.git.branchList(project.connection, project.cwd);
    // Detached HEAD is displayed by Git as a description containing spaces.
    return { status: 'ready', branches: branches.filter(branch => branch.name && !/\s/.test(branch.name)) };
  } catch (error) {
    return { status: 'failed', error: error instanceof Error ? error.message : String(error) };
  }
}

export function autopilotTargetIssue(value: AutopilotPermissions, lookup: AutopilotBranches): string | undefined {
  if (!value.merge && !value.close) return;
  if (lookup.status === 'loading') return 'Loading local branches…';
  if (lookup.status === 'failed') return 'Could not load local branches. ' + lookup.error;
  if (!lookup.branches.length) return 'No local branches available.';
  if (value.target && !lookup.branches.some(branch => branch.name === value.target)) {
    return 'The target branch "' + value.target + '" is no longer available. Select another local branch.';
  }
  if (!grantsSchema.safeParse(value).success) return 'Select an authorized local target branch.';
}
