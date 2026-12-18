import { AUTOPILOT } from './autopilot';
import { DELEGATION } from './agent-delegation';

export const WORKTREE_PROPOSE_CREATE_OP = 'worktree.propose_create';
export const RETIRED_WORKTREE_FILE_ARGS = ['note', 'notes', 'notePaths'] as const;

export function checksRetiredWorktreeFiles(operation: string): boolean {
  return operation === WORKTREE_PROPOSE_CREATE_OP || operation === AUTOPILOT.OP.CREATE
    || operation === AUTOPILOT.OP.ATTACH || operation === DELEGATION.OP.SEND || operation === DELEGATION.OP.START;
}

export function withoutLegacyWorktreeFiles(input: object): Record<string, unknown> {
  const args: Record<string, unknown> = { ...input };
  for (const key of RETIRED_WORKTREE_FILE_ARGS) {
    const value = args[key];
    if (value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0)) {
      throw new Error('Feature Note files can no longer be assigned. Select a Work Note in root Notes and retry with its ID and revision.');
    }
    delete args[key];
  }
  return args;
}
