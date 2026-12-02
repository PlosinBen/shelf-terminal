import { randomUUID } from 'node:crypto';
import type { AgentViewConfig } from '@shared/projects';
import type { TabTemplate } from '@shared/types';
import { isAgentProvider, providerLabel } from '@shared/agent-providers';

function baseName(provider: string): string {
  return isAgentProvider(provider) ? providerLabel(provider) : provider;
}

export function occupiedViewNames(
  views: Readonly<Record<string, AgentViewConfig>>,
  tabs: readonly TabTemplate[],
  openTabNames: readonly string[] = [],
): Set<string> {
  if (!Array.isArray(openTabNames) || openTabNames.some(name => typeof name !== 'string')) {
    throw new Error('Invalid open tab names');
  }
  const names = new Set(openTabNames);
  const namedSessions = new Set<string>();
  for (const tab of tabs) {
    if (tab.name) names.add(tab.name);
    if (tab.kind === 'agent' && tab.name && tab.sessionId && views[tab.sessionId]?.provider === tab.provider) {
      namedSessions.add(tab.sessionId);
    }
  }
  for (const [sessionId, view] of Object.entries(views)) {
    if (!namedSessions.has(sessionId)) names.add(view.name ?? baseName(view.provider));
  }
  return names;
}

export function newAgentView(views: Readonly<Record<string, AgentViewConfig>>, provider: string, names: Set<string>, customName?: string) {
  if (typeof provider !== 'string' || !provider.trim()) throw new Error('Invalid Agent provider');
  const sessionId = randomUUID();
  if (Object.hasOwn(views, sessionId)) throw new Error(`Duplicate generated Agent session ${sessionId}`);
  const base = baseName(provider);
  let name = customName || base;
  if (!customName) {
    for (let suffix = 2; names.has(name); suffix++) name = `${base} ${suffix}`;
  }
  names.add(name);
  return { sessionId, name, views: { ...views, [sessionId]: { provider, name, prefs: {} } } };
}

/** Editor/create drafts materialize atomically, never by mutating background prefs. */
export function materializeAgentDefaults(tabs: readonly TabTemplate[], initial: Readonly<Record<string, AgentViewConfig>>, openTabNames?: readonly string[]) {
  const names = occupiedViewNames(initial, tabs, openTabNames);
  let views = { ...initial };
  const seen = new Set<string>();
  const defaults = tabs.map(tab => {
    if (tab.kind !== 'agent') return tab;
    let sessionId = tab.sessionId;
    if (sessionId && !Object.hasOwn(views, sessionId)) throw new Error(`Unknown Agent session ${sessionId}`);
    if (!sessionId || views[sessionId].provider !== tab.provider) {
      const created = newAgentView(views, tab.provider, names, tab.name);
      views = created.views;
      sessionId = created.sessionId;
      tab = { ...tab, name: created.name };
    }
    if (seen.has(sessionId)) throw new Error(`Duplicate Agent Default session ${sessionId}`);
    seen.add(sessionId);
    return { ...tab, sessionId };
  });
  return { defaultTabs: defaults, agentViews: views };
}
