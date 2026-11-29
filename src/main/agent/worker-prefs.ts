import type { AgentProvider, AgentPrefs } from '@shared/types';
import type { Project, AgentViewConfig } from '@shared/projects';
import { WORKTREE_PREFS_RPC, type WorktreePrefsDraft, type WorktreePrefs, readWorktreePrefsDraft } from '@shared/worktree-agent-prefs';
import { getSettings } from '../app-state';

export async function workerView(parent: Project, provider: AgentProvider, source: AgentPrefs | undefined, draft: WorktreePrefsDraft): Promise<AgentViewConfig> {
  const defaults = readWorktreePrefsDraft(getSettings().workerDefaults?.[provider] ?? {});
  const model = draft.model === undefined ? defaults.model : draft.model;
  const effort = draft.effort === undefined && draft.model === undefined ? defaults.effort : draft.effort;
  const pending: WorktreePrefs = {};
  const prefs = { ...source };
  delete prefs.model;
  delete prefs.effort;
  if (model) pending.model = model;
  if (effort) pending.effort = effort;
  let fallback: string | undefined;
  const checkModel = !!model && draft.model === undefined;
  const checkEffort = !!effort && draft.effort === undefined;
  if (checkModel || checkEffort) {
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend(parent.connection, undefined, provider, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, parent.id);
    const options = await backend.queryPreferenceOptions(parent.cwd, pending, AbortSignal.timeout(WORKTREE_PREFS_RPC.TIMEOUT_MS));
    if (checkModel && options.model.state !== 'available') throw new Error(options.model.reason);
    if (checkModel && options.model.state === 'available' && !options.model.options.some(option => option.value === model)) {
      delete pending.model;
      delete pending.effort;
      fallback = 'Preferred model unavailable. Using provider defaults.';
    } else if (checkEffort) {
      if (options.effort.state === 'unavailable' || options.effort.state === 'auth-required') throw new Error(options.effort.reason);
      if (options.effort.state === 'unsupported' || (options.effort.state === 'available' && !options.effort.options.some(option => option.value === effort))) {
        delete pending.effort;
        fallback = 'Preferred effort unsupported. Using model default.';
      }
    }
  }
  return { provider, prefs, ...(fallback ? { workerFallback: fallback } : {}),
    ...(Object.keys(pending).length ? { pendingWorktreePrefs: pending } : {}) };
}
