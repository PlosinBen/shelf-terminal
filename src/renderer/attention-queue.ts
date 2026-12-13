import { SOURCE_PANE_TAB_ATTRIBUTE } from '@shared/authorization';
import { sameAgentView } from '@shared/agent-delegation';
import { peekAgentTab, subscribeAgentAttention, type AgentTabState } from './agentTabStore';
import { agentReconnectPresentation } from './agent-connection-recovery';
import { getDelegations, subscribeDelegations } from './delegationStore';
import { detachedProjectId, getDetachedProjects } from './project-window-state';
import { isAgentConnectionDead, subscribeConnectionHealth } from './store-connection-health';
import { subscribeStore } from './store-core';
import { getActiveProjectId, getProjectById, getProjectViews, type ReadonlyProjectRuntime } from './store-projects';

import type { AttentionBlocker, AttentionHandoff, AttentionItem, AttentionWorker } from '@shared/attention';

type AttentionAgent = Pick<AgentTabState, 'pendingPermission' | 'pendingPicker' | 'authRequired'
  | 'initStatus' | 'initPhase' | 'initError' | 'recoveringConnection'>;

export function collectAttention(
  projects: readonly ReadonlyProjectRuntime[],
  detached: readonly string[],
  agent: (id: string) => AttentionAgent | undefined,
  dead: (id: string) => boolean,
  { entries, parents, tasks }: Pick<ReturnType<typeof getDelegations>, 'entries' | 'parents' | 'tasks'>,
): AttentionBlocker[] {
  const localProjects = projects.filter(project => !detached.includes(project.id));
  const items: AttentionBlocker[] = [];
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
    if (!entry.autopilot?.initError || entry.autopilot.ended) continue;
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
      destination: tab ? { tabId: tab.id } : { parent: { projectId: entry.main.projectId, agentViewId: entry.main.agentViewId }, delegationId: entry.id },
    });
  }
  return items;
}

let snapshot: readonly AttentionItem[] = [];
let workers: AttentionWorker[] = [];
let lastReport: string | undefined;
const listeners = new Set<() => void>();
export const getAttention = () => snapshot;
export function subscribeAttention(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function localProjects() {
  const projects = getProjectViews();
  return detachedProjectId ? projects.filter(project => project.id === detachedProjectId) : projects;
}

function collectLocalAttention() {
  const projects = localProjects();
  const items = collectAttention(projects, getDetachedProjects(), peekAgentTab, isAgentConnectionDead, getDelegations());
  for (const worker of workers) {
    const project = projects.find(project => project.id === worker.projectId);
    const tab = project?.tabs.find(tab => tab.type === 'agent' && tab.provider && tab.sessionId === worker.agentViewId);
    if (tab) items.push({
      key: JSON.stringify(['worker', worker.id]), kind: 'worker', projectId: worker.projectId,
      title: project!.name + ' / ' + tab.label, detail: worker.detail, destination: { tabId: tab.id },
    });
  }
  return items;
}

export function localAttentionTarget(item: AttentionItem) {
  if (item.kind === 'authorization') return item;
  return collectLocalAttention().find(candidate => candidate.key === item.key
    && candidate.projectId === item.projectId
    && JSON.stringify(candidate.destination) === JSON.stringify(item.destination));
}

export function refreshAttention(handoff?: AttentionHandoff) {
  const items = collectLocalAttention().map(item => ({
    ...item, title: item.title.slice(0, 512), detail: item.detail.slice(0, 1024),
  }));
  const key = JSON.stringify(items);
  if (lastReport === key && !handoff) return;
  lastReport = key;
  window.shelfApi.attention.report(items, handoff);
}

export function bindAttention() {
  const watched = new Map<string, () => void>();
  let previousProjects: ReturnType<typeof getProjectViews> | undefined;
  let previousDetached: ReturnType<typeof getDetachedProjects> | undefined;
  let lastPane: string | undefined;
  const publishPane = () => {
    const id = getActiveProjectId();
    const project = id && !getDetachedProjects().includes(id) ? getProjectById(id) : null;
    const focused = document.activeElement?.closest(`[${SOURCE_PANE_TAB_ATTRIBUTE}]`);
    const tabId = focused?.getAttribute(SOURCE_PANE_TAB_ATTRIBUTE);
    const visible = tabId && (project?.tabs[project.activeTabIndex]?.id === tabId || project?.splitTabId === tabId);
    const pane = project ? { projectId: project.id, tabIds: visible ? [tabId] : [] } : null;
    const key = JSON.stringify([pane, pane?.tabIds.map(id => peekAgentTab(id)?.initStatus)]);
    if (key === lastPane) return;
    lastPane = key;
    window.shelfApi.authorization.pane(pane);
  };
  const updateTabs = () => {
    publishPane();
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
      if (!watched.has(id)) watched.set(id, subscribeAgentAttention(id, refresh));
    }
    refreshAttention();
  };
  const api = window.shelfApi.attention;
  const refresh = () => { publishPane(); refreshAttention(); };
  const unsubscribe = [
    subscribeStore(updateTabs), subscribeConnectionHealth(refresh), subscribeDelegations(refresh),
    window.shelfApi.onSystemResume(refresh), api.onRefresh(handoff => {
      lastReport = undefined;
      refreshAttention(handoff);
    }),
    api.onUpdate(items => {
      snapshot = items;
      listeners.forEach(listener => listener());
    }),
  ];
  if (detachedProjectId) {
    let current = true;
    unsubscribe.push(api.onWorkers(items => {
      current = false;
      workers = items;
      refresh();
    }), () => { current = false; });
    void api.workers().then(items => {
      if (!current) return;
      workers = items;
      refresh();
    }).catch(error => console.error('[attention] Worker sources unavailable', error));
  }
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', refresh);
  document.addEventListener('focusin', publishPane);
  document.addEventListener('focusout', publishPane);
  updateTabs();
  return () => {
    unsubscribe.forEach(off => off());
    watched.forEach(off => off());
    window.removeEventListener('focus', refresh);
    document.removeEventListener('visibilitychange', refresh);
    document.removeEventListener('focusin', publishPane);
    document.removeEventListener('focusout', publishPane);
    lastReport = undefined;
    workers = [];
    snapshot = [];
  };
}

export function moveAttentionSelection(items: readonly AttentionItem[], selected: number | null, step: -1 | 1) {
  const index = items.findIndex(item => item.occurrence === selected);
  return items[index < 0 ? (step === 1 ? 0 : items.length - 1)
    : Math.max(0, Math.min(index + step, items.length - 1))]?.occurrence ?? null;
}
