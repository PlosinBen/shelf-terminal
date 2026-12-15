import { useEffect, useMemo, useRef } from 'react';
import { isAgentProvider } from '@shared/agent-providers';
import { detachedProjectId, getDetachedProjects } from '../project-window-state';
import { getProjectById, getProjectIndexById, getUiSliceSnapshot, setActiveProjectById, setActiveTab, useStore } from '../store';
import { isWorktreeUnavailable } from '@shared/worktree';

export function useSearchRuntime(suspendedProject: string | null) {
  const { projects, activeProjectId, activeProjectIndex } = useStore();
  const lastVisit = useRef('');
  const activeProject = projects[activeProjectIndex];
  const activeTabId = activeProject?.tabs[activeProject.activeTabIndex]?.id;
  const activeOwnerProjectId = activeProjectId && (detachedProjectId || !getDetachedProjects().includes(activeProjectId))
    ? activeProjectId : undefined;

  useEffect(() => {
    const api = window.shelfApi.searchEverywhere;
    const publish = (focused = false) => {
      const owned = projects.filter(project => project.id !== suspendedProject
        && (detachedProjectId ? project.id === detachedProjectId : !getDetachedProjects().includes(project.id)));
      const visit = JSON.stringify([activeProjectId, activeTabId]);
      const active = activeProjectId && activeTabId && (focused || visit !== lastVisit.current)
        ? { projectId: activeProjectId, tabId: activeTabId } : undefined;
      lastVisit.current = visit;
      api.report({
        active,
        projects: owned.map(project => ({
          id: project.id,
          tabs: project.tabs.map(tab => {
            const summary = { id: tab.id, title: tab.label, type: tab.type, url: tab.url };
            if (tab.type !== 'agent') return summary;
            const view = tab.sessionId ? project.agentViews[tab.sessionId] : undefined;
            const provider = view ? view.provider : tab.provider;
            return {
              ...summary,
              provider: isAgentProvider(provider) ? provider : undefined,
              sessionName: view?.name?.trim() || undefined,
            };
          }),
        })),
      });
    };
    publish();
    const focus = () => publish(true);
    window.addEventListener('focus', focus);
    const stop = window.shelfApi.projectWindow.onChanged(() => publish());
    return () => {
      window.removeEventListener('focus', focus);
      stop();
    };
  }, [projects, activeProjectId, activeTabId, suspendedProject]);

  useEffect(() => window.shelfApi.searchEverywhere.onNavigate((request, { projectId, tabId }) => {
    const api = window.shelfApi.searchEverywhere;
    const project = getProjectById(projectId);
    const tabIndex = tabId === undefined ? -1 : project?.tabs.findIndex(tab => tab.id === tabId) ?? -1;
    if (!project || isWorktreeUnavailable(project) || getUiSliceSnapshot().appExitPreparing || projectId === suspendedProject
      || (detachedProjectId ? projectId !== detachedProjectId : getDetachedProjects().includes(projectId))
      || (tabId !== undefined && tabIndex < 0)) {
      api.confirm(request, false);
      return;
    }
    setActiveProjectById(projectId);
    if (tabIndex >= 0) setActiveTab(getProjectIndexById(projectId), tabIndex);
    api.confirm(request, true);
  }), [suspendedProject]);

  return useMemo(() => activeOwnerProjectId ? { projectId: activeOwnerProjectId, tabId: activeTabId } : undefined,
    [activeOwnerProjectId, activeTabId]);
}
