import { PanelEmptyState, StatusBadge } from './PanelContent';
import { useRef } from 'react';
import { useDelegations } from '../delegationStore';
import { closeRightSidebar, useStore } from '../store';
import { AutopilotPanel } from './agent/AutopilotPanel';
import { RightPanel } from './RightPanel';

export function AutopilotSidebar() {
  const { autopilotVisible, projects } = useStore();
  const { parents, tasks, entries, autopilotError } = useDelegations();
  const closeButton = useRef<HTMLButtonElement>(null);
  if (!autopilotVisible) return null;
  const count = tasks.reduce((total, task) => total + task.workers.length, 0);
  return <RightPanel aria-label="Autopilot" closeButtonRef={closeButton} onRequestClose={() => closeRightSidebar('autopilot')} header={<>
    <span className="right-panel-title">Autopilot</span>
    <StatusBadge className="autopilot-worker-total">{count} {count === 1 ? 'worker' : 'workers'}</StatusBadge>
  </>}>
    <div className="autopilot-sidebar-body">
      {autopilotError && <div className="delegation-error" role="alert">Could not load Autopilot: {autopilotError}</div>}
      {!autopilotError && !parents.length && <PanelEmptyState>No Autopilot workers yet.</PanelEmptyState>}
      {parents.map(owner => {
        const { projectId, agentViewId } = owner.parent;
        const name = projects.find(project => project.id === projectId)?.name
          ?? entries.find(entry => entry.main.projectId === projectId)?.main.projectName ?? 'Unavailable project';
        return <AutopilotPanel key={JSON.stringify([projectId, agentViewId])} owner={owner} projectName={name}
          onConfirmStop={() => closeButton.current?.focus({ preventScroll: true })} />;
      })}
    </div>
  </RightPanel>;
}
