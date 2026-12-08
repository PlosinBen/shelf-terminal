import { projectRemovalTargets, type Project } from './projects';
import { isWorktreeUnavailable } from './worktree';
import type { RemoveProjectConfirmation } from './shelf-modal';

export function projectRemovalConfirmation(projects: readonly Project[], projectId: string): RemoveProjectConfirmation | undefined {
  const project = projects.find(candidate => candidate.id === projectId);
  if (!project || project.longTermWorktree) return undefined;
  const parent = projects.find(candidate => candidate.id === project.parentProjectId);
  return {
    projectId,
    name: project.name,
    branch: project.worktreeBranch,
    children: projectRemovalTargets(projects, projectId).filter(child => child.id !== projectId)
      .map(child => ({ id: child.id, label: child.worktreeBranch ?? child.name, cwd: child.cwd }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    worktree: parent && !isWorktreeUnavailable(project)
      ? { cwd: project.cwd, parentCwd: parent.cwd, connection: parent.connection } : undefined,
  };
}
