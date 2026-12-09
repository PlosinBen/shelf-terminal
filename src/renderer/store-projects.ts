import type { ProjectWindowState, ProjectWindowTab } from '@shared/project-windows';
import type { DocumentSource } from '@shared/link-open-intent';
import { projectWindowId } from './project-window-role';
import { isWorktreeUnavailable, worktreeLabel, WorktreeAvailability } from '@shared/worktree';
import type {
  AgentProvider,
  ConnectionHealth,
  ConnectionHealthState,
  TabType,
} from '@shared/types';
import type { Project, ProjectId, ReadonlyDeep } from '@shared/projects';
import { isAgentProvider, providerLabel } from '@shared/agent-providers';
import {
  createProjectNotice,
  dismissProjectNoticeState,
  showProjectNoticeState,
  type ProjectNotice,
  type ProjectNoticeInput,
} from './project-notice';
import { emitStoreChange } from './store-core';
import { getSettings } from './store-ui';

export interface Tab {
  id: string;
  label: string;
  cmd?: string;
  color?: string;
  hasUnread: boolean;
  muted: boolean;
  type: TabType;
  provider?: AgentProvider;
  sessionId?: string;
  url?: string;
  documentPartition?: string;
  documentSource?: DocumentSource;
  returnTabId?: string;
  labelPinned?: boolean;
  activity?: ProjectWindowTab['activity'];
  health?: ConnectionHealth;
}

export interface ProjectRuntimeState {
  tabs: Tab[];
  activeTabIndex: number;
  splitTabId: string | null;
  folderInvalid: boolean;
}

export type ProjectView = Project & ProjectRuntimeState;
export type ProjectRuntime = ProjectView;
export type ReadonlyProjectRuntime = ReadonlyDeep<ProjectView>;

export interface ProjectSliceSnapshot {
  projectWindows: ReadonlyMap<ProjectId, ProjectWindowState>;
  worktreeScans: Record<string, { running: boolean; error: string | null }>;
  projects: readonly ReadonlyProjectRuntime[];
  activeProjectIndex: number;
  activeProjectId: ProjectId | null;
  hideDisconnected: boolean;
  editingProjectIndex: number | null;
  editingProjectId: ProjectId | null;
  connectionHealth: Record<string, ConnectionHealth>;
  projectNotice: ProjectNotice | null;
}

let worktreeScans: ProjectSliceSnapshot['worktreeScans'] = {};
export function setWorktreeScan(id: string, value: { running: boolean; error: string | null }) {
  worktreeScans = { ...worktreeScans, [id]: value };
  emitStoreChange();
}

const projectWindows = new Map<ProjectId, ProjectWindowState>();
let canonicalProjects: readonly Project[] = [];
let runtimeByProjectId = new Map<ProjectId, ProjectRuntimeState>();
let projects: ProjectView[] = [];
let activeProjectId: ProjectId | null = null;
let hideDisconnected = false;
let editingProjectId: ProjectId | null = null;
let connectionHealth: Record<string, ConnectionHealth> = {};
let projectAgentActivity: ReadonlyMap<string, ProjectWindowTab['activity']> = new Map();
let projectNotice: ProjectNotice | null = null;
let projectNoticeCounter = 0;
let syncTimer: ReturnType<typeof setTimeout> | null = null;

function emptyRuntime(): ProjectRuntimeState {
  return { tabs: [], activeTabIndex: 0, splitTabId: null, folderInvalid: false };
}

function rebuildProjectViews() {
  projects = canonicalProjects.map((project) => ({
    ...project,
    ...(runtimeByProjectId.get(project.id) ?? emptyRuntime()),
    ...projectedRuntime(project.id),
  }));
}

function projectedRuntime(projectId: ProjectId): Partial<ProjectRuntimeState> {
  const remote = projectWindows.get(projectId)?.runtime;
  return remote ? {
    activeTabIndex: remote.activeTabIndex,
    splitTabId: remote.splitTabId,
    tabs: remote.tabs.map(tab => ({ ...tab, muted: false })),
  } : {};
}

export function applyProjectWindowState(state: ProjectWindowState) {
  if (!state.runtime) projectWindows.delete(state.projectId);
  else projectWindows.set(state.projectId, state);
  rebuildProjectViews();
  publishProjectSlice();
}

function projectIndexById(projectId: ProjectId | null): number {
  return projectId ? projects.findIndex((project) => project.id === projectId) : -1;
}

function projectIdAtIndex(index: number): ProjectId | null {
  return projects[index]?.id ?? null;
}

function reconcileActiveProject(preferredIndex = 0) {
  if (activeProjectId && canonicalProjects.some((project) => project.id === activeProjectId)) return;
  activeProjectId = canonicalProjects[preferredIndex]?.id
    ?? canonicalProjects[canonicalProjects.length - 1]?.id
    ?? null;
}

function syncToMain() {
  if (typeof window === 'undefined' || !window.shelfApi?.pm?.syncState) return;
  if (syncTimer) return;
  syncTimer = setTimeout(() => {
    syncTimer = null;
    window.shelfApi.pm.syncState(projects.map((project) => ({
      id: project.id,
      name: project.name,
      cwd: project.cwd,
      connectionType: project.connection.type,
      active: project.id === activeProjectId,
      tabs: project.tabs.map((tab, tabIndex) => ({
        id: tab.id,
        label: tab.label,
        active: tabIndex === project.activeTabIndex,
      })),
    })));
  }, 200);
}

function publishProjectSlice() {
  emitStoreChange();
  if (projectWindowId) {
    const runtime = runtimeByProjectId.get(projectWindowId);
    if (runtime && typeof window !== 'undefined') {
      window.shelfApi.projectWindow.publish({
        tabs: runtime.tabs.map(({ id, label, type, hasUnread, sessionId }) => ({
          id, label, type, hasUnread, sessionId, health: connectionHealth[id], activity: projectAgentActivity.get(id),
        })),
        activeTabIndex: runtime.activeTabIndex,
        splitTabId: runtime.splitTabId,
      });
    }
  } else syncToMain();
}

export function publishProjectAgentActivity(ids: readonly string[], activity: string) {
  projectAgentActivity = new Map(ids.map((id, index) => [
    id, activity[index] === 'R' ? 'running' : activity[index] === 'I' ? 'idle' : undefined,
  ]));
  publishProjectSlice();
}

function updateRuntime(projectIndex: number, update: (runtime: ProjectRuntimeState) => ProjectRuntimeState): boolean {
  const project = projects[projectIndex];
  if (!project) return false;
  const runtime = runtimeByProjectId.get(project.id);
  if (!runtime) return false;
  runtimeByProjectId.set(project.id, update(runtime));
  rebuildProjectViews();
  publishProjectSlice();
  return true;
}

export function getProjectSliceSnapshot(): ProjectSliceSnapshot {
  const activeProjectIndex = projectIndexById(activeProjectId);
  const editingProjectIndex = projectIndexById(editingProjectId);
  return {
    projects: projects as readonly ReadonlyProjectRuntime[],
    activeProjectIndex,
    activeProjectId,
    hideDisconnected,
    editingProjectIndex: editingProjectIndex === -1 ? null : editingProjectIndex,
    editingProjectId,
    connectionHealth,
    projectWindows,
    worktreeScans,
    projectNotice,
  };
}

export function projectDisplayLabel(project: Pick<Project, 'name' | 'parentProjectId' | 'worktreeBranch' | 'cwd'>): string {
  return project.parentProjectId ? worktreeLabel(project) : project.name;
}

export function reconcileProjects(nextProjects: readonly Project[]) {
  const nextRuntime = new Map<ProjectId, ProjectRuntimeState>();
  for (const project of nextProjects) {
    nextRuntime.set(project.id, runtimeByProjectId.get(project.id) ?? emptyRuntime());
  }
  canonicalProjects = nextProjects;
  runtimeByProjectId = nextRuntime;
  rebuildProjectViews();
  reconcileActiveProject();
  if (editingProjectId && !nextRuntime.has(editingProjectId)) editingProjectId = null;
  publishProjectSlice();
}

export const setProjects = reconcileProjects;

export function clearValidatedWorktreeDirectories(mainProjectId: string) {
  for (const project of canonicalProjects) {
    if (project.parentProjectId !== mainProjectId || project.worktreeState?.availability !== WorktreeAvailability.VALID) continue;
    const runtime = runtimeByProjectId.get(project.id);
    if (runtime?.folderInvalid) runtimeByProjectId.set(project.id, { ...runtime, folderInvalid: false });
  }
  rebuildProjectViews();
  publishProjectSlice();
}

export function setInvalidProjects(invalidIds: readonly string[]) {
  const invalid = new Set(invalidIds);
  for (const project of canonicalProjects) {
    const runtime = runtimeByProjectId.get(project.id) ?? emptyRuntime();
    runtimeByProjectId.set(project.id, { ...runtime, folderInvalid: invalid.has(project.id) });
  }
  rebuildProjectViews();
  publishProjectSlice();
}

export function setActiveProject(index: number) {
  const projectId = projectIdAtIndex(index);
  if (projectId) setActiveProjectById(projectId);
}

export function setActiveProjectById(projectId: ProjectId) {
  if (!canonicalProjects.some((project) => project.id === projectId)) return;
  activeProjectId = projectId;
  publishProjectSlice();
}

export function getActiveProjectId() {
  return activeProjectId;
}

export function toggleHideDisconnected() {
  hideDisconnected = !hideDisconnected;
  publishProjectSlice();
}

export function getProjectIndexById(projectId: ProjectId) {
  return projectIndexById(projectId);
}

export function getProjectById(projectId: ProjectId): ProjectView | null {
  return projects.find((project) => project.id === projectId) ?? null;
}

export function getProjectViews(): readonly ReadonlyProjectRuntime[] {
  return projects;
}

export function getCanonicalProjectById(projectId: ProjectId): Project | null {
  return canonicalProjects.find((project) => project.id === projectId) ?? null;
}

export function validateAgentProviderForOpen(projectId: ProjectId, candidate: unknown): AgentProvider | null {
  const project = getCanonicalProjectById(projectId);
  if (!project) {
    console.warn(`[agent-provider] cannot resolve provider for unknown project ${projectId}`);
    return null;
  }
  if (isAgentProvider(candidate)) return candidate;
  console.warn(
    `[agent-provider] refusing agent open for project ${projectId}: ${
      candidate === undefined ? 'missing provider' : `invalid provider ${candidate}`
    }`,
  );
  return null;
}

export function showProjectNotice(input: ProjectNoticeInput): ProjectNotice {
  projectNoticeCounter++;
  projectNotice = showProjectNoticeState(
    projectNotice,
    createProjectNotice(input, `project-notice-${Date.now()}-${projectNoticeCounter}`),
  );
  publishProjectSlice();
  return projectNotice;
}

export function dismissProjectNotice(id?: string) {
  const next = dismissProjectNoticeState(projectNotice, id);
  if (next === projectNotice) return;
  projectNotice = next;
  publishProjectSlice();
}

export function expireProjectNotice(id: string) {
  dismissProjectNotice(id);
}

export function getTabOpenBlockReason(project: ReadonlyProjectRuntime | null | undefined): string | undefined {
  if (!project) return 'Source project is unavailable';
  if (isWorktreeUnavailable(project)) return 'Worktree checkout is missing';
  const limit = getSettings().defaultMaxTabs;
  const used = project.tabs.length;
  if (used >= limit) return `Tab limit reached (${used} of ${limit} tabs)`;
}

export function addTab(
  projectIndex: number,
  name?: string,
  cmd?: string,
  color?: string,
  type: TabType = 'terminal',
  provider?: AgentProvider,
  url?: string,
  sessionId?: string,
  document?: Pick<Tab, 'documentPartition' | 'documentSource' | 'returnTabId'>,
): Tab | null {
  const project = projects[projectIndex];
  if (!project || getTabOpenBlockReason(project)) return null;
  if (type === 'agent' && (!sessionId || !provider || project.agentViews[sessionId]?.provider !== provider)) {
    console.warn('[agent-view] refusing unbound runtime tab', { projectId: project.id, sessionId, provider });
    return null;
  }
  if (type === 'agent' && sessionId && project.tabs.some((tab) => tab.type === 'agent' && tab.sessionId === sessionId)) {
    console.warn('[agent-view] refusing duplicate runtime mount', { projectId: project.id, sessionId });
    return null;
  }
  const defaultLabel = type === 'agent'
    ? (sessionId ? project.agentViews[sessionId]?.name : undefined) ?? (provider ? providerLabel(provider) : 'Agent')
    : type === 'web' ? 'Web' : `Terminal ${project.tabs.length + 1}`;
  const tab: Tab = {
    id: `tab-${crypto.randomUUID()}`,
    label: name || defaultLabel,
    cmd,
    color,
    hasUnread: false,
    muted: false,
    type,
    provider,
    ...(sessionId ? { sessionId } : {}),
    ...(type === 'web' ? { url: url || undefined, labelPinned: !!name } : {}),
    ...(type === 'web' && document?.documentPartition ? document : {}),
  };
  updateRuntime(projectIndex, (runtime) => ({
    ...runtime,
    tabs: [...runtime.tabs, tab],
    activeTabIndex: runtime.tabs.length,
  }));
  return tab;
}

/**
 * Open a visible command terminal in the project that owns `sourceTabId`.
 * The source must still be an agent tab; a stale UI event must not fall back
 * to whichever project happens to be active.
 */
export function addTerminalTabForSource(
  sourceTabId: string,
  name: string,
  command: string,
): Tab | null {
  const projectIndex = projects.findIndex((project) =>
    project.tabs.some((tab) => tab.id === sourceTabId && tab.type === 'agent'),
  );
  if (projectIndex === -1) return null;
  return addTab(projectIndex, name, command);
}

export function removeTab(projectIndex: number, tabIndex: number) {
  updateRuntime(projectIndex, (runtime) => {
    const tabs = runtime.tabs.filter((_, index) => index !== tabIndex);
    const returnTabId = tabIndex === runtime.activeTabIndex ? runtime.tabs[tabIndex]?.returnTabId : undefined;
    const returnIndex = returnTabId ? tabs.findIndex(tab => tab.id === returnTabId) : -1;
    return {
      ...runtime,
      tabs,
      activeTabIndex: returnIndex >= 0 ? returnIndex : Math.min(runtime.activeTabIndex, Math.max(0, tabs.length - 1)),
    };
  });
}

export function setActiveTab(projectIndex: number, tabIndex: number) {
  const project = projects[projectIndex];
  if (!project || tabIndex < 0 || tabIndex >= project.tabs.length) return;
  updateRuntime(projectIndex, (runtime) => ({
    ...runtime,
    tabs: runtime.tabs[tabIndex].hasUnread
      ? runtime.tabs.map((tab, index) => index === tabIndex ? { ...tab, hasUnread: false } : tab)
      : runtime.tabs,
    activeTabIndex: tabIndex,
  }));
}

export function renameTab(projectIndex: number, tabIndex: number, name: string) {
  const project = projects[projectIndex];
  if (!project?.tabs[tabIndex]) return;
  updateRuntime(projectIndex, (runtime) => ({
    ...runtime,
    tabs: runtime.tabs.map((tab, index) =>
      index === tabIndex ? { ...tab, label: name, labelPinned: true } : tab),
  }));
}

export function webTabLabelOnNav(tab: Pick<Tab, 'label' | 'labelPinned'>, url: string): string {
  if (tab.labelPinned) return tab.label;
  try { return new URL(url).host || 'Web'; } catch { return 'Web'; }
}

export function setWebTabUrl(tabId: string, url: string) {
  const projectIndex = projects.findIndex((project) => project.tabs.some((tab) => tab.id === tabId && tab.type === 'web'));
  if (projectIndex === -1) return;
  updateRuntime(projectIndex, (runtime) => ({
    ...runtime,
    tabs: runtime.tabs.map((tab) => tab.id === tabId && tab.type === 'web'
      ? { ...tab, url, label: webTabLabelOnNav(tab, url) }
      : tab),
  }));
}

export function reorderTabs(projectIndex: number, fromIndex: number, toIndex: number) {
  const project = projects[projectIndex];
  if (!project || fromIndex === toIndex) return;
  if (fromIndex < 0 || fromIndex >= project.tabs.length || toIndex < 0 || toIndex >= project.tabs.length) return;
  updateRuntime(projectIndex, (runtime) => {
    const tabs = [...runtime.tabs];
    const [moved] = tabs.splice(fromIndex, 1);
    tabs.splice(toIndex, 0, moved);
    let activeTabIndex = runtime.activeTabIndex;
    if (activeTabIndex === fromIndex) activeTabIndex = toIndex;
    else if (fromIndex < activeTabIndex && toIndex >= activeTabIndex) activeTabIndex--;
    else if (fromIndex > activeTabIndex && toIndex <= activeTabIndex) activeTabIndex++;
    return { ...runtime, tabs, activeTabIndex };
  });
}

export function listStableProjectViews(): readonly ReadonlyProjectRuntime[] {
  return [...projects].sort((a, b) => a.id.localeCompare(b.id));
}

export function markUnread(tabId: string) {
  const projectIndex = projects.findIndex((project) => project.tabs.some((tab) => tab.id === tabId));
  if (projectIndex === -1) return;
  const project = projects[projectIndex];
  const tabIndex = project.tabs.findIndex((tab) => tab.id === tabId);
  if (tabIndex === project.activeTabIndex || project.tabs[tabIndex].hasUnread) return;
  updateRuntime(projectIndex, (runtime) => ({
    ...runtime,
    tabs: runtime.tabs.map((tab, index) => index === tabIndex ? { ...tab, hasUnread: true } : tab),
  }));
}

export function setEditingProject(index: number | null) {
  if (index !== null && projects[index] && isWorktreeUnavailable(projects[index])) return;
  editingProjectId = index === null ? null : projectIdAtIndex(index);
  publishProjectSlice();
}

export function setEditingProjectById(projectId: ProjectId | null) {
  const project = projects.find(project => project.id === projectId);
  if (project && isWorktreeUnavailable(project)) return;
  editingProjectId = projectId && canonicalProjects.some((project) => project.id === projectId)
    ? projectId
    : null;
  publishProjectSlice();
}

export function setSplitTab(projectIndex: number, tabId: string | null) {
  updateRuntime(projectIndex, (runtime) => ({ ...runtime, splitTabId: tabId }));
}

export function toggleMuted(projectIndex: number, tabIndex: number) {
  const tab = projects[projectIndex]?.tabs[tabIndex];
  if (!tab) return;
  const muted = !tab.muted;
  updateRuntime(projectIndex, (runtime) => ({
    ...runtime,
    tabs: runtime.tabs.map((candidate, index) => index === tabIndex ? { ...candidate, muted } : candidate),
  }));
  window.shelfApi.pty.mute(tab.id, muted);
}

export function setTabColor(projectIndex: number, tabIndex: number, color: string | undefined) {
  if (!projects[projectIndex]?.tabs[tabIndex]) return;
  updateRuntime(projectIndex, (runtime) => ({
    ...runtime,
    tabs: runtime.tabs.map((tab, index) => index === tabIndex ? { ...tab, color } : tab),
  }));
}

export function isAgentConnectionDead(tabId: string): boolean {
  return connectionHealth[tabId]?.state === 'dead';
}

export function setConnectionHealth(tabId: string, health: ConnectionHealth) {
  if (connectionHealth[tabId]?.state === health.state && connectionHealth[tabId]?.rttMs === health.rttMs) return;
  connectionHealth = { ...connectionHealth, [tabId]: health };
  publishProjectSlice();
}

export function clearConnectionHealth(tabId: string) {
  if (!(tabId in connectionHealth)) return;
  const next = { ...connectionHealth };
  delete next[tabId];
  connectionHealth = next;
  publishProjectSlice();
}

export const HEALTH_RANK: Record<ConnectionHealthState, number> = { healthy: 0, slow: 1, unstable: 2, dead: 3 };

export function projectHealth(
  project: ReadonlyProjectRuntime,
  health: Record<string, ConnectionHealth>,
): ConnectionHealth | null {
  let worst: ConnectionHealth | null = null;
  for (const tab of project.tabs) {
    const current = tab.health ?? health[tab.id];
    if (current && (!worst || HEALTH_RANK[current.state] > HEALTH_RANK[worst.state])) worst = current;
  }
  return worst;
}

export function clearUnread(projectIndex: number, tabIndex: number) {
  if (!projects[projectIndex]?.tabs[tabIndex]?.hasUnread) return;
  updateRuntime(projectIndex, (runtime) => ({
    ...runtime,
    tabs: runtime.tabs.map((tab, index) => index === tabIndex ? { ...tab, hasUnread: false } : tab),
  }));
}

export function resetProjectStoreForTests() {
  worktreeScans = {};
  canonicalProjects = [];
  runtimeByProjectId = new Map();
  projects = [];
  activeProjectId = null;
  hideDisconnected = false;
  editingProjectId = null;
  connectionHealth = {};
  projectAgentActivity = new Map();
  projectNotice = null;
  projectNoticeCounter = 0;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = null;
  publishProjectSlice();
}
