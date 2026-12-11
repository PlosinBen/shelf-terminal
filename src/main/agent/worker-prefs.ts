import { selectAgentProfile } from '@shared/agent-profiles';
import type { AgentProvider, AgentPrefs, AgentProfile } from '@shared/types';
import type { AgentViewConfig } from '@shared/projects';
import { WORKTREE_PREF_KEYS, type WorktreePrefsDraft, type WorktreePrefs, readWorktreePrefsDraft } from '@shared/worktree-agent-prefs';
import { getSettings } from '../app-state';
import { CODEX_PROVIDER } from '@shared/agent-providers';
import { codexWorkerPermission } from '@shared/codex-worker-permission';

export function workerView(provider: AgentProvider, source: AgentPrefs | undefined, draft: WorktreePrefsDraft, profile?: AgentProfile): AgentViewConfig {
  const settings = getSettings();
  const { model: defaultModel, effort: defaultEffort } = profile ?? selectAgentProfile(settings.agentProfiles, 'worker', provider) ?? {};
  const defaults = readWorktreePrefsDraft({
    ...(defaultModel === undefined ? {} : { model: defaultModel }),
    ...(defaultEffort === undefined ? {} : { effort: defaultEffort }),
  });
  const model = draft.model === undefined ? defaults.model : draft.model;
  const effort = draft.effort === undefined && draft.model === undefined ? defaults.effort : draft.effort;
  const pending: WorktreePrefs = {};
  const prefs = { ...source };
  delete prefs.model;
  delete prefs.effort;
  if (provider === CODEX_PROVIDER) {
    prefs.nativePermission = codexWorkerPermission(settings.codexWorkerPermission);
    prefs.nativeApproval = 'never';
  }
  if (model) pending.model = model;
  if (effort) pending.effort = effort;
  const appPreferenceKeys = WORKTREE_PREF_KEYS.filter(key => pending[key] && draft[key] === undefined);
  return { provider, prefs, ...(appPreferenceKeys.length ? { appPreferenceKeys } : {}),
    ...(Object.keys(pending).length ? { pendingWorktreePrefs: pending } : {}) };
}
