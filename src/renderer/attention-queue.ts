import { sameAgentView, type AgentViewRef } from '@shared/agent-delegation';
import { peekAgentTab, subscribeAgentAttention, type AgentTabState } from './agentTabStore';
import { agentReconnectPresentation } from './agent-connection-recovery';
import { getDelegations, subscribeDelegations } from './delegationStore';
import { getDetachedProjects } from './project-window-state';
import { isAgentConnectionDead, subscribeConnectionHealth } from './store-connection-health';
import { subscribeStore } from './store-core';
import { getProjectViews, type ReadonlyProjectRuntime } from './store-projects';

const priority = { permission: 0, picker: 0, worker: 1, reconnect: 2 };

type Destination = { tabId: string } | { parent: AgentViewRef; delegationId: string };
interface Blocker {
  key: string;
  kind: keyof typeof priority;
  projectId: string;
  title: string;
  detail: string;
  destination: Destination;
}

export interface AttentionItem extends Blocker {
  occurrence: number;
}

type AttentionAgent = Pick<AgentTabState, 'pendingPermission' | 'pendingPicker' | 'authRequired'
  | 'initStatus' | 'initPhase' | 'initError' | 'recoveringConnection'>;

export function collectAttention(
  projects: readonly ReadonlyProjectRuntime[],
  detached: readonly string[],
  agent: (id: string) => AttentionAgent | undefined,
  dead: (id: string) => boolean,
  { entries, parents, tasks }: Pick<ReturnType<typeof getDelegations>, 'entries' | 'parents' | 'tasks'>,
): Blocker[] {
  const localProjects = projects.filter(project => !detached.includes(project.id));
  const items: Blocker[] = [];
  for (const project of localProjects) {
    for (const tab of project.tabs) {
      if (tab.type !== 'agent' || !tab.sessionId || !tab.provider) continue;
      const state = agent(tab.id);
      const base = { projectId: project.id, title: project.name + ' / ' + tab.label, destination: { tabId: tab.id } };
      if (!state?.authRequired && state?.pendingPermission) {
        const permission = state.pendingPermission;
        items.push({ ...base, key: JSON.stringify(['permission', tab.id, permission.toolUseId]),
          kind: 'permission', detail: 'Allow ' + permission.toolName + '?' });
      } else if (!state?.authRequired && state?.pendingPicker) {
        const picker = state.pendingPicker;
        items.push({ ...base, key: JSON.stringify(['picker', tab.id, picker.id]),
          kind: 'picker', detail: picker.prompts[0]?.question ?? 'Agent needs an answer' });
      }
      if (agentReconnectPresentation(state, dead(tab.id)) === 'manual') {
        items.push({ ...base, key: JSON.stringify(['reconnect', tab.id]), kind: 'reconnect',
          detail: state?.initError ?? 'Reconnect to the agent' });
      }
    }
  }

  for (const entry of entries) {
    if (!entry.autopilot?.initError || entry.autopilot.ended || detached.includes(entry.spike.projectId)) continue;
    const project = localProjects.find(candidate => candidate.id === entry.spike.projectId);
    const tab = project?.tabs.find(tab => tab.type === 'agent' && tab.provider && tab.sessionId === entry.spike.agentViewId);
    const parent = localProjects.find(candidate => candidate.id === entry.main.projectId);
    const hasParentAction = !!parent?.tabs.length
      && parents.some(owner => sameAgentView(owner.parent, entry.main))
      && tasks.some(task => sameAgentView(task.parent, entry.main)
        && task.workers.some(worker => worker.delegationId === entry.id));
    if (!tab && !hasParentAction) continue;
    items.push({
      key: JSON.stringify(['worker', entry.id]), kind: 'worker',
      projectId: tab ? entry.spike.projectId : entry.main.projectId,
      title: entry.spike.projectName + ' / ' + (tab?.label ?? entry.spike.displayName),
      detail: entry.autopilot.initError,
      destination: tab ? { tabId: tab.id } : { parent: entry.main, delegationId: entry.id },
    });
  }
  return items;
}

export function createAttentionOrder() {
  let nextOccurrence = 0;
  let active = new Map<string, number>();
  return (blockers: readonly Blocker[]): AttentionItem[] => {
    const items = blockers.map(blocker => ({
      ...blocker, occurrence: active.get(blocker.key) ?? ++nextOccurrence,
    }));
    active = new Map(items.map(item => [item.key, item.occurrence]));
    return items.sort((a, b) => priority[a.kind] - priority[b.kind] || a.occurrence - b.occurrence);
  };
}

function destinationKey(destination: Destination) {
  return 'tabId' in destination ? destination.tabId
    : JSON.stringify([destination.parent.projectId, destination.parent.agentViewId, destination.delegationId]);
}

let snapshot: readonly AttentionItem[] = [];
let order = createAttentionOrder();
const listeners = new Set<() => void>();
export const getAttention = () => snapshot;
export function subscribeAttention(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function refreshAttention() {
  const next = order(collectAttention(getProjectViews(), getDetachedProjects(),
    peekAgentTab, isAgentConnectionDead, getDelegations()));
  if (next.length === snapshot.length && next.every((item, index) => {
    const previous = snapshot[index];
    return item.occurrence === previous.occurrence && item.projectId === previous.projectId
      && item.title === previous.title && item.detail === previous.detail
      && destinationKey(item.destination) === destinationKey(previous.destination);
  })) return;
  snapshot = next;
  listeners.forEach(listener => listener());
}

export function bindAttention() {
  const watched = new Map<string, () => void>();
  let previousProjects: ReturnType<typeof getProjectViews> | undefined;
  let previousDetached: ReturnType<typeof getDetachedProjects> | undefined;
  const updateTabs = () => {
    const projects = getProjectViews();
    const detached = getDetachedProjects();
    if (projects === previousProjects && detached === previousDetached) return;
    previousProjects = projects;
    previousDetached = detached;
    const ids = new Set(projects.filter(project => !detached.includes(project.id))
      .flatMap(project => project.tabs.filter(tab => tab.type === 'agent').map(tab => tab.id)));
    for (const [id, unsubscribe] of watched) {
      if (ids.has(id)) continue;
      unsubscribe();
      watched.delete(id);
    }
    for (const id of ids) {
      if (!watched.has(id)) watched.set(id, subscribeAgentAttention(id, refreshAttention));
    }
    refreshAttention();
  };
  const unsubscribe = [subscribeStore(updateTabs), subscribeConnectionHealth(refreshAttention),
    subscribeDelegations(refreshAttention), window.shelfApi.onSystemResume(refreshAttention)];
  window.addEventListener('focus', refreshAttention);
  document.addEventListener('visibilitychange', refreshAttention);
  updateTabs();
  return () => {
    unsubscribe.forEach(off => off());
    watched.forEach(off => off());
    window.removeEventListener('focus', refreshAttention);
    document.removeEventListener('visibilitychange', refreshAttention);
    order = createAttentionOrder();
    snapshot = [];
  };
}

export function moveAttentionSelection(items: readonly AttentionItem[], selected: number | null, step: -1 | 1) {
  const index = items.findIndex(item => item.occurrence === selected);
  return items[index < 0 ? (step === 1 ? 0 : items.length - 1)
    : Math.max(0, Math.min(index + step, items.length - 1))]?.occurrence ?? null;
}
