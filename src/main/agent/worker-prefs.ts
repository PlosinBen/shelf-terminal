import type { AgentProvider, AgentPrefs } from '@shared/types';
import type { AgentViewConfig } from '@shared/projects';
import { WORKTREE_PREF_KEYS, type WorktreePrefsDraft, type WorktreePrefs, readWorktreePrefsDraft } from '@shared/worktree-agent-prefs';
import { getSettings } from '../app-state';

export function workerView(provider: AgentProvider, source: AgentPrefs | undefined, draft: WorktreePrefsDraft): AgentViewConfig {
  const defaults = readWorktreePrefsDraft(getSettings().workerDefaults?.[provider] ?? {});
  const model = draft.model === undefined ? defaults.model : draft.model;
  const effort = draft.effort === undefined && draft.model === undefined ? defaults.effort : draft.effort;
  const pending: WorktreePrefs = {};
  const prefs = { ...source };
  delete prefs.model;
  delete prefs.effort;
  if (model) pending.model = model;
  if (effort) pending.effort = effort;
  const appPreferenceKeys = WORKTREE_PREF_KEYS.filter(key => pending[key] && draft[key] === undefined);
  return { provider, prefs, ...(appPreferenceKeys.length ? { appPreferenceKeys } : {}),
    ...(Object.keys(pending).length ? { pendingWorktreePrefs: pending } : {}) };
}
