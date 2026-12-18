export const WorktreeAvailability = { VALID: 'valid', MISSING: 'missing' } as const;
export const WorktreeScanOutcome = { APPLIED: 'applied', ORPHANS: 'orphans', SKIPPED: 'skipped', STALE: 'stale' } as const;
export interface WorktreeIdentity {
  readonly checkoutPath: string;
  readonly gitDir: string;
  readonly commonDir: string;
}
export interface WorktreeState {
  readonly availability: typeof WorktreeAvailability[keyof typeof WorktreeAvailability];
  readonly identity: WorktreeIdentity | null;
}
export function isWorktreeUnavailable(project: { parentProjectId?: string | null; worktreeState?: WorktreeState | null }): boolean {
  return !!project.parentProjectId && project.worktreeState?.availability === WorktreeAvailability.MISSING;
}
export function worktreeLabel(project: { cwd: string; worktreeBranch?: string | null }): string {
  return project.worktreeBranch || `${project.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop()} (detached)`;
}
export type WorktreeScanResult =
  | { outcome: typeof WorktreeScanOutcome.ORPHANS; orphanIds: readonly string[] }
  | { outcome: typeof WorktreeScanOutcome.APPLIED; projects: readonly import('./projects').Project[]; orphanCleanup?: readonly { id: string; result: import('./projects').ProjectDeleteResult }[] }
  | { outcome: typeof WorktreeScanOutcome.SKIPPED | typeof WorktreeScanOutcome.STALE };

export interface WorktreeSource {
  readonly commit: string;
  readonly branch: string | null;
  readonly identity: WorktreeIdentity;
}

export const WORKTREE_BRANCH_CLEANUP = { FINISH: 'finish', ABANDON: 'abandon' } as const;
export type WorktreeBranchCleanup =
  | { kind: typeof WORKTREE_BRANCH_CLEANUP.FINISH; target: string }
  | { kind: typeof WORKTREE_BRANCH_CLEANUP.ABANDON; force: boolean };
