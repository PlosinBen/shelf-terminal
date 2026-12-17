import { resetConnectionHealthForTests } from './store-connection-health';
import type { DocumentSource } from '@shared/link-open-intent';
import { isWorktreeUnavailable, worktreeLabel, WorktreeAvailability } from '@shared/worktree';
import type {
  AgentProvider,
  ConnectionHealth,
  ConnectionHealthState,
  TabType,
} from '@shared/types';
import type { Project, ProjectId, ReadonlyDeep } from '@shared/projects';
import { isAgentProvider, projectAgentProviderEntries, providerLabel } from '@shared/agent-providers';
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
  worktreeScans: Record<string, { running: boolean; error: string | null }>;
  projects: readonly ReadonlyProjectRuntime[];
  activeProjectIndex: number;
  activeProjectId: ProjectId | null;
  hideDisconnected: boolean;
  editingProjectIndex: number | null;
  editingProjectId: ProjectId | null;
  projectNotice: ProjectNotice | null;
}

let worktreeScans: ProjectSliceSnapshot['worktreeScans'] = {};
export function setWorktreeScan(id: string, value: { running: boolean; error: string | null }) {
  worktreeScans = { ...worktreeScans, [id]: value };
  emitStoreChange();
}

let canonicalProjects: readonly Project[] = [];
let runtimeByProjectId = new Map<ProjectId, ProjectRuntimeState>();
let projects: ProjectView[] = [];
let activeProjectId: ProjectId | null = null;
let hideDisconnected = false;
let editingProjectId: ProjectId | null = null;
let projectNotice: ProjectNotice | null = null;
let projectNoticeCounter = 0;

function emptyRuntime(): ProjectRuntimeState {
  return { tabs: [], activeTabIndex: 0, splitTabId: null, folderInvalid: false };
}

function rebuildProjectViews() {
  projects = canonicalProjects.map((project) => ({
    ...project,
    ...(runtimeByProjectId.get(project.id) ?? emptyRuntime()),
  }));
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

function updateRuntime(projectIndex: number, update: (runtime: ProjectRuntimeState) => ProjectRuntimeState): boolean {
  const project = projects[projectIndex];
  if (!project) return false;
  const runtime = runtimeByProjectId.get(project.id);
  if (!runtime) return false;
  runtimeByProjectId.set(project.id, update(runtime));
  rebuildProjectViews();
  emitStoreChange();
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
  emitStoreChange();
}

export const setProjects = reconcileProjects;

export function clearValidatedWorktreeDirectories(mainProjectId: string) {
  for (const project of canonicalProjects) {
    if (project.parentProjectId !== mainProjectId || project.worktreeState?.availability !== WorktreeAvailability.VALID) continue;
    const runtime = runtimeByProjectId.get(project.id);
    if (runtime?.folderInvalid) runtimeByProjectId.set(project.id, { ...runtime, folderInvalid: false });
  }
  rebuildProjectViews();
  emitStoreChange();
}

export function setInvalidProjects(invalidIds: readonly string[]) {
  const invalid = new Set(invalidIds);
  for (const project of canonicalProjects) {
    const runtime = runtimeByProjectId.get(project.id) ?? emptyRuntime();
    runtimeByProjectId.set(project.id, { ...runtime, folderInvalid: invalid.has(project.id) });
  }
  rebuildProjectViews();
  emitStoreChange();
}

export function setActiveProject(index: number) {
  const projectId = projectIdAtIndex(index);
  if (projectId) setActiveProjectById(projectId);
}

export function setActiveProjectById(projectId: ProjectId) {
  if (!canonicalProjects.some((project) => project.id === projectId)) return;
  activeProjectId = projectId;
  emitStoreChange();
}

export function getActiveProjectId() {
  return activeProjectId;
}

export function toggleHideDisconnected() {
  hideDisconnected = !hideDisconnected;
  emitStoreChange();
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
  if (isAgentProvider(candidate)) {
    if (projectAgentProviderEntries(project, import.meta.env.DEV).some(([id]) => id === candidate)) return candidate;
    showProjectNotice({ projectId, severity: 'warning', message: `Agent tab skipped. ${providerLabel(candidate)} is unavailable under Allowed Agent Providers.` });
    return null;
  }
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
  emitStoreChange();
  return projectNotice;
}

export function dismissProjectNotice(id?: string) {
  const next = dismissProjectNoticeState(projectNotice, id);
  if (next === projectNotice) return;
  projectNotice = next;
  emitStoreChange();
}

export function expireProjectNotice(id: string) {
  dismissProjectNotice(id);
}

export function getTabOpenBlockReason(project: ReadonlyProjectRuntime | null | undefined, replacingTab = false): string | undefined {
  if (!project) return 'Source project is unavailable';
  if (isWorktreeUnavailable(project)) return 'Worktree checkout is missing';
  const limit = getSettings().defaultMaxTabs;
  const used = project.tabs.length;
  if (!replacingTab && used >= limit) return `Tab limit reached (${used} of ${limit} tabs)`;
}

export interface WebTabPlacement {
  sourceTabId: string;
  replaceBlank: boolean;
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
  placement?: WebTabPlacement,
): Tab | null {
  const project = projects[projectIndex];
  const sourceIndex = placement ? project?.tabs.findIndex(tab => tab.id === placement.sourceTabId) ?? -1 : -1;
  if (placement && sourceIndex < 0) return null;
  const sourceTab = project?.tabs[sourceIndex];
  const replace = !!(placement?.replaceBlank && sourceTab?.type === 'web' && !sourceTab.documentPartition
    && (!sourceTab.url || sourceTab.url === 'about:blank'));
  if (!project || getTabOpenBlockReason(project, replace)) return null;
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
  updateRuntime(projectIndex, (runtime) => {
    const activeTabIndex = sourceIndex < 0 ? runtime.tabs.length : sourceIndex + (replace ? 0 : 1);
    const tabs = [...runtime.tabs];
    tabs.splice(activeTabIndex, replace ? 1 : 0, tab);
    return {
      ...runtime,
      tabs,
      activeTabIndex,
      splitTabId: replace && runtime.splitTabId === sourceTab?.id ? null : runtime.splitTabId,
    };
  });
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

function updateWebTab(tabId: string, update: (tab: Tab) => Tab) {
  const matches = (tab: Tab) => tab.id === tabId && tab.type === 'web';
  const projectIndex = projects.findIndex((project) => project.tabs.some(matches));
  if (projectIndex === -1) return;
  const tab = projects[projectIndex].tabs.find(matches)!;
  const nextTab = update(tab);
  if (nextTab === tab) return;
  updateRuntime(projectIndex, (runtime) => ({
    ...runtime,
    tabs: runtime.tabs.map((tab) => matches(tab) ? nextTab : tab),
  }));
}

export function setWebTabUrl(tabId: string, url: string, { inPage = false } = {}) {
  updateWebTab(tabId, tab => ({
    ...tab,
    url,
    label: inPage ? tab.label : webTabLabelOnNav(tab, url),
  }));
}

export function setWebTabTitle(tabId: string, title: string) {
  const label = title.trim();
  if (!label || label === 'about:blank') return;
  updateWebTab(tabId, tab => tab.labelPinned || tab.label === label ? tab : { ...tab, label });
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
  emitStoreChange();
}

export function setEditingProjectById(projectId: ProjectId | null) {
  const project = projects.find(project => project.id === projectId);
  if (project && isWorktreeUnavailable(project)) return;
  editingProjectId = projectId && canonicalProjects.some((project) => project.id === projectId)
    ? projectId
    : null;
  emitStoreChange();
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

export { isAgentConnectionDead, setConnectionHealth, clearConnectionHealth } from './store-connection-health';

export const HEALTH_RANK: Record<ConnectionHealthState, number> = { healthy: 0, slow: 1, unstable: 2, dead: 3 };

export function projectHealth(
  project: ReadonlyProjectRuntime,
  health: Readonly<Record<string, ConnectionHealth>>,
): ConnectionHealth | null {
  let worst: ConnectionHealth | null = null;
  for (const tab of project.tabs) {
    const current = health[tab.id];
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
  resetConnectionHealthForTests();
  projectNotice = null;
  projectNoticeCounter = 0;
  emitStoreChange();
}

export function restoreProjectRuntime(projectId: string, runtime: ProjectRuntimeState) {
  const index = getProjectIndexById(projectId);
  if (index < 0) return;
  updateRuntime(index, () => runtime);
}
