import { PanelEmptyState, StatusBadge } from './PanelContent';
import { useRef } from 'react';
import { useDelegations } from '../delegationStore';
import { closeRightSidebar, useStore } from '../store';
import { AutopilotPanel } from './agent/AutopilotPanel';
import { RightPanel } from './RightPanel';

export function AutopilotSidebar() {
  const { autopilotVisible, projects } = useStore();
  const { parents, tasks, autopilotError } = useDelegations();
  const closeButton = useRef<HTMLButtonElement>(null);
  if (!autopilotVisible) return null;
  const connectedProjects = new Map(projects.filter(project => project.tabs.length > 0)
    .map(project => [project.id, project.name]));
  const visibleParents = parents.filter(owner => connectedProjects.has(owner.parent.projectId));
  const count = tasks.filter(task => connectedProjects.has(task.parent.projectId))
    .reduce((total, task) => total + task.workers.length, 0);
  return <RightPanel className="autopilot-sidebar" aria-label="Autopilot" closeButtonRef={closeButton} onRequestClose={() => closeRightSidebar('autopilot')} header={<>
    <span className="right-panel-title">Autopilot</span>
    <StatusBadge className="autopilot-worker-total">{count} {count === 1 ? 'worker' : 'workers'}</StatusBadge>
  </>}>
    <div className="autopilot-sidebar-body">
      {autopilotError && <div className="delegation-error" role="alert">Could not load Autopilot: {autopilotError}</div>}
      {!autopilotError && !visibleParents.length && <PanelEmptyState>No Autopilot workers yet.</PanelEmptyState>}
      {visibleParents.map(owner => {
        const { projectId, agentViewId } = owner.parent;
        return <AutopilotPanel key={JSON.stringify([projectId, agentViewId])} owner={owner} projectName={connectedProjects.get(projectId)!}
          onConfirmStop={() => closeButton.current?.focus({ preventScroll: true })} />;
      })}
    </div>
  </RightPanel>;
}
