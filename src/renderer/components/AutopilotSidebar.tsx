import { useDelegations } from '../delegationStore';
import type { AutopilotParent } from '@shared/autopilot';
import { closeRightSidebar, useStore } from '../store';
import { AutopilotPanel } from './agent/AutopilotPanel';
import { RightPanel } from './RightPanel';

export function AutopilotSidebar() {
  const { autopilotVisible, projects } = useStore();
  const { parents, tasks, entries } = useDelegations();
  if (!autopilotVisible) return null;
  const count = tasks.reduce((total, task) => total + task.workers.length, 0);
  const groups = new Map<string, AutopilotParent[]>();
  for (const owner of parents) {
    const group = groups.get(owner.parent.projectId);
    if (group) group.push(owner);
    else groups.set(owner.parent.projectId, [owner]);
  }
  return <RightPanel aria-label="Autopilot" onRequestClose={() => closeRightSidebar('autopilot')} header={<>
    <span className="right-panel-title">Autopilot</span>
    <span className="autopilot-worker-total">{count} {count === 1 ? 'worker' : 'workers'}</span>
  </>}>
    <div className="autopilot-sidebar-body">
      {!parents.length && <p className="notes-empty">No Autopilot workers yet.</p>}
      {[...groups].map(([projectId, owners]) => {
        const name = projects.find(project => project.id === projectId)?.name
          ?? entries.find(entry => entry.main.projectId === projectId)?.main.projectName ?? 'Unavailable project';
        return <section key={projectId} aria-label={name} className="autopilot-project">
          <h2>{name}</h2>
          {owners.map(owner => <AutopilotPanel key={owner.parent.agentViewId} owner={owner} />)}
        </section>;
      })}
    </div>
  </RightPanel>;
}
