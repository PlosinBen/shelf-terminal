import { WORKTREE_PREF_KEYS } from '@shared/worktree-agent-prefs';
import { readProviderAllowlist, requireProjectAgentProvider } from '@shared/agent-providers';
import { CONFIG_EDIT_KEYS, type ConfigEditKey } from '@shared/config-ack';
import { PROJECT_EDIT_FIELD, PROJECT_EDIT_FIELDS, PROJECT_MUTATION, sameProjectValue, type ProjectMutation, type ProjectMutationResult } from '@shared/project-mutations';
import type { Project } from '@shared/projects';
import { normalizeProjectTerminalShell } from '@shared/terminal-shell';
import { persistedPrefsFromCapabilities } from '@shared/agent-pref-report';
import { materializeAgentDefaults, newAgentView, occupiedViewNames } from './agent-view-config';

function nonempty(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Invalid project mutation ${label}`);
}

/** Called only inside the repository's serialized latest-canonical boundary (projects#13). */
export function applyProjectMutation(current: Project, mutation: ProjectMutation, inheritedAgentProviders = current.inheritedAgentProviders):
  | { ok: true; project: Project; sessionId?: string }
  | Extract<ProjectMutationResult, { ok: false }> {
  if (!mutation || typeof mutation !== 'object') throw new Error('Invalid project mutation');
  if ('provider' in mutation) nonempty(mutation.provider, 'provider');
  if ('sessionId' in mutation) {
    nonempty(mutation.sessionId, 'sessionId');
    if (mutation.kind !== PROJECT_MUTATION.FORGET_AGENT_VIEW && !Object.hasOwn(current.agentViews, mutation.sessionId)) throw new Error(`Unknown Agent session ${mutation.sessionId}`);
  }
  switch (mutation.kind) {
    case PROJECT_MUTATION.FORGET_AGENT_VIEW: {
      if (current.defaultTabs.some(tab => tab.kind === 'agent' && tab.sessionId === mutation.sessionId)) {
        throw new Error(`Cannot forget Default Agent session ${mutation.sessionId}`);
      }
      if (!Object.hasOwn(current.agentViews, mutation.sessionId)) return { ok: true, project: current };
      const agentViews = { ...current.agentViews };
      delete agentViews[mutation.sessionId];
      return { ok: true, project: { ...current, agentViews } };
    }
    case PROJECT_MUTATION.EDIT: {
      if (!Array.isArray(mutation.edits as unknown)) throw new Error('Project edits must be an array');
      const seen = new Set<string>();
      const edits = mutation.edits.map(edit => {
        if (!edit || !PROJECT_EDIT_FIELDS.includes(edit.field) || seen.has(edit.field)
          || !Object.hasOwn(edit, 'before') || !Object.hasOwn(edit, 'value')) {
          throw new Error('Invalid or duplicate project edit field');
        }
        seen.add(edit.field);
        if (edit.field === PROJECT_EDIT_FIELD.AUTOPILOT_CREATE_WORKTREES && (current.parentProjectId || typeof edit.value !== 'boolean')) {
          throw new Error('Automatic worktree creation requires a main project and a boolean setting');
        }
        if (edit.field === PROJECT_EDIT_FIELD.LONG_TERM_WORKTREE && (!current.parentProjectId || typeof edit.value !== 'boolean')) {
          throw new Error('Long-term worktree requires a child project and a boolean setting');
        }
        if (edit.field === PROJECT_EDIT_FIELD.PINNED && typeof edit.value !== 'boolean') {
          throw new Error('Pinned must be a boolean');
        }
        if (edit.field === PROJECT_EDIT_FIELD.ALLOW_CONSULTATION && typeof edit.value !== 'boolean') {
          throw new Error('Allow consultation must be a boolean');
        }
        if (edit.field === PROJECT_EDIT_FIELD.ALLOWED_AGENT_PROVIDERS) {
          const kind = 'agent';
          return { ...edit, before: readProviderAllowlist(edit.before, kind), value: readProviderAllowlist(edit.value, kind) };
        }
        if (edit.field === PROJECT_EDIT_FIELD.TERMINAL_SHELL) {
          return { ...edit, before: normalizeProjectTerminalShell(edit.before), value: normalizeProjectTerminalShell(edit.value) };
        }
        return edit;
      });
      const conflicts = edits.filter(edit =>
        !sameProjectValue(current[edit.field], edit.before)
        && !sameProjectValue(current[edit.field], edit.value)).map(edit => edit.field);
      if (conflicts.length) return { ok: false, conflicts };
      if (current.parentProjectId && mutation.edits.some(edit =>
        edit.field === PROJECT_EDIT_FIELD.FEATURE_NOTE_DIR && !sameProjectValue(edit.value, current.featureNoteDir))) {
        throw new Error('A worktree feature-note directory is read-only');
      }
      const candidate = { ...current, ...Object.fromEntries(edits.map(edit => [edit.field, edit.value])) };
      if (candidate.terminalShell === undefined) delete candidate.terminalShell;
      const layoutChanged = mutation.edits.some(edit => edit.field === PROJECT_EDIT_FIELD.DEFAULT_TABS);
      if (layoutChanged) {
        for (const tab of candidate.defaultTabs) {
          if (tab.kind === 'agent' && !current.defaultTabs.some(saved =>
            saved.kind === 'agent' && saved.sessionId === tab.sessionId && saved.provider === tab.provider && !!tab.sessionId)) {
            requireProjectAgentProvider({ ...candidate, inheritedAgentProviders }, tab.provider, import.meta.env.DEV);
          }
        }
      }
      return { ok: true, project: layoutChanged
        ? { ...candidate, ...materializeAgentDefaults(candidate.defaultTabs, current.agentViews, mutation.openTabNames) } : candidate };
    }
    case PROJECT_MUTATION.AGENT_REPORT: {
      if (!mutation.report || typeof mutation.report !== 'object') throw new Error('Invalid agent preference report');
      const view = current.agentViews[mutation.sessionId];
      if (view.pendingWorktreePrefs) return { ok: true, project: current };
      const partial = persistedPrefsFromCapabilities(mutation.report, view.prefs);
      for (const [key, value] of Object.entries(partial)) {
        if (!Object.values(CONFIG_EDIT_KEYS).includes(key as ConfigEditKey) || typeof value !== 'string') {
          throw new Error(`Invalid agent preference field ${key}`);
        }
      }
      const defaulted = mutation.report.defaultedPrefs ?? [];
      if (!Array.isArray(defaulted) || defaulted.some(key => !Object.values(CONFIG_EDIT_KEYS).includes(key))) {
        throw new Error('Invalid defaulted agent preference');
      }
      if (Object.keys(partial).length === 0 && defaulted.length === 0) return { ok: true, project: current };
      const prefs = { ...view.prefs, ...partial };
      for (const key of defaulted) delete prefs[key];
      return { ok: true, project: { ...current, agentViews: {
        ...current.agentViews,
        [mutation.sessionId]: { ...view, prefs },
      } } };
    }
    case PROJECT_MUTATION.CREATE_AGENT_VIEW: {
      requireProjectAgentProvider({ ...current, inheritedAgentProviders }, mutation.provider, import.meta.env.DEV);
      const names = occupiedViewNames(current.agentViews, current.defaultTabs, mutation.openTabNames);
      const created = newAgentView(current.agentViews, mutation.provider, names);
      return { ok: true, sessionId: created.sessionId, project: { ...current, agentViews: created.views } };
    }
    case PROJECT_MUTATION.APPEND_DEFAULT_TAB: {
      if (!mutation.tab || typeof mutation.tab !== 'object') throw new Error('Invalid default tab');
      const tab = mutation.tab;
      if (tab.kind === 'agent') {
        if (!tab.sessionId || current.agentViews[tab.sessionId]?.provider !== tab.provider) throw new Error('Invalid Agent Default binding');
        if (current.defaultTabs.some(existing => existing.kind === 'agent' && existing.sessionId === tab.sessionId)) {
          return { ok: true, project: current };
        }
      }
      if (tab.kind === 'agent') requireProjectAgentProvider({ ...current, inheritedAgentProviders }, tab.provider, import.meta.env.DEV);
      return { ok: true, project: { ...current, defaultTabs: [...current.defaultTabs, tab] } };
    }
    case PROJECT_MUTATION.CLEAR_AGENT_PREF: {
      if (!Object.values(CONFIG_EDIT_KEYS).includes(mutation.key)) throw new Error('Invalid saved preference key');
      nonempty(mutation.savedValue, 'savedValue');
      const view = current.agentViews[mutation.sessionId];
      const pending = view.pendingWorktreePrefs;
      if (pending && (mutation.key === CONFIG_EDIT_KEYS.MODEL || mutation.key === CONFIG_EDIT_KEYS.EFFORT) && pending[mutation.key] === mutation.savedValue) {
        const next = { ...pending };
        delete next[mutation.key];
        const { pendingWorktreePrefs: _removed, appPreferenceKeys, ...rest } = view;
        const remainingSources = appPreferenceKeys?.filter(key => key !== mutation.key);
        return { ok: true, project: { ...current, agentViews: {
          ...current.agentViews,
          [mutation.sessionId]: { ...rest, ...(remainingSources?.length ? { appPreferenceKeys: remainingSources } : {}), ...(Object.keys(next).length ? { pendingWorktreePrefs: next } : {}) },
        } } };
      }
      if (view.prefs[mutation.key] !== mutation.savedValue) return { ok: true, project: current };
      const prefs = { ...view.prefs };
      delete prefs[mutation.key];
      return { ok: true, project: { ...current, agentViews: { ...current.agentViews, [mutation.sessionId]: { ...view, prefs } } } };
    }
    case PROJECT_MUTATION.CONFIRM_WORKTREE_PREFS: {
      const view = current.agentViews[mutation.sessionId];
      const { pendingWorktreePrefs, appPreferenceKeys, ...rest } = view;
      if (!pendingWorktreePrefs || !sameProjectValue(pendingWorktreePrefs, mutation.prefs)) {
        throw new Error('Pending worktree preferences changed during initialization. Retry before sending input.');
      }
      const applied = mutation.applied ?? pendingWorktreePrefs;
      for (const key of WORKTREE_PREF_KEYS) {
        if (applied[key] !== pendingWorktreePrefs[key] && !(applied[key] === undefined && appPreferenceKeys?.includes(key) && mutation.fallback)) {
          throw new Error('Child confirmation must preserve explicitly selected worktree preferences.');
        }
      }
      return { ok: true, project: { ...current, agentViews: {
        ...current.agentViews,
        [mutation.sessionId]: { ...rest, ...(mutation.fallback ? { workerFallback: mutation.fallback } : {}), prefs: { ...view.prefs, ...applied } },
      } } };
    }
    default:
      throw new Error('Unrecognized project mutation kind');
  }
}
