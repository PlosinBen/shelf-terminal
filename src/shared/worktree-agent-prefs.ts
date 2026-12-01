import { CONFIG_EDIT_KEYS } from './config-ack';
import type { AgentPrefs, AgentProvider } from './types';

export const WORKTREE_PREF_KEYS = [CONFIG_EDIT_KEYS.MODEL, CONFIG_EDIT_KEYS.EFFORT] as const;
export const ANTIGRAVITY_WORKTREE_PREFS_UNAVAILABLE = 'Antigravity advertises preferences in an authenticated Agent View session. No cached options are available for the selected View.';
export type WorktreePrefKey = typeof WORKTREE_PREF_KEYS[number];
export type WorktreePrefs = Pick<AgentPrefs, WorktreePrefKey>;
/** Absent inherits. Null clears the source value. A string requires provider confirmation. */
export type WorktreePrefsDraft = Partial<Record<WorktreePrefKey, string | null>>;

export const WORKTREE_PREFS_RPC = {
  QUERY: 'query_worktree_prefs',
  RESULT: 'worktree_prefs_result',
  ACCEPT: 'accept_worktree_prefs',
  TIMEOUT_MS: 15_000,
} as const;

export interface WorktreePrefsContext {
  cwd: string;
  appId?: string;
  signal: AbortSignal;
}

export interface WorktreePrefsQuery {
  requestId: string;
  projectId: string;
  provider: AgentProvider;
  sourceSessionId?: string;
  draft: WorktreePrefsDraft;
}

export interface WorktreePrefOption {
  value: string;
  displayName: string;
}

export type WorktreePrefOptions =
  | { state: 'available'; options: WorktreePrefOption[] }
  | { state: 'unsupported' | 'unavailable' | 'auth-required'; reason: string };

export type WorktreePrefsOptions = Record<WorktreePrefKey, WorktreePrefOptions>;

export function worktreePrefOptions(options: WorktreePrefOption[] | undefined, reason: string): WorktreePrefOptions {
  return options?.length ? { state: 'available', options } : { state: 'unavailable', reason };
}

export function unavailableWorktreePrefs(reason: string, state: 'unavailable' | 'auth-required' = 'unavailable'): WorktreePrefsOptions {
  return { model: { state, reason }, effort: { state, reason } };
}

export function readWorktreePrefsDraft(value: unknown): WorktreePrefsDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid worktree preference draft');
  const draft: WorktreePrefsDraft = {};
  for (const [key, choice] of Object.entries(value)) {
    if (!WORKTREE_PREF_KEYS.some(field => field === key) ||
      (choice !== null && (typeof choice !== 'string' || !choice.trim() || choice.length > 512))) {
      throw new Error('Invalid worktree preference selection');
    }
    draft[key as WorktreePrefKey] = choice;
  }
  return draft;
}

/** Evaluate only app choices against discovery in the worker's initialization context. */
export function resolveChildPreferences(pending: WorktreePrefs, appKeys: readonly WorktreePrefKey[], options: WorktreePrefsOptions) {
  const applied = { ...pending };
  for (const key of WORKTREE_PREF_KEYS) {
    if (!appKeys.includes(key) || !pending[key]) continue;
    const field = options[key];
    if (field.state === 'auth-required') return { applied: pending, authRequired: true };
    if (field.state === 'unavailable') throw new Error(field.reason);
    if (field.state === 'available' && field.options.some(option => option.value === pending[key])) continue;
    if (key === 'model') {
      if (field.state !== 'available') throw new Error(field.reason);
      delete applied.model;
      if (appKeys.includes('effort')) delete applied.effort;
      return { applied, fallback: applied.effort
        ? 'Preferred model unavailable. Using provider default model with the requested effort.'
        : 'Preferred model unavailable. Using provider defaults.' };
    }
    delete applied.effort;
    return { applied, fallback: 'Preferred effort unsupported. Using model default.' };
  }
  return { applied };
}
