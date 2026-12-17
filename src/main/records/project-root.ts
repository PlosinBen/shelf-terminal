import type { Project } from '@shared/projects';

export type ProjectIdentity = Readonly<Pick<Project, 'id' | 'parentProjectId'>>;

export class MissingProjectIdentityError extends Error {
  constructor(readonly projectId: string) {
    super(`Missing project identity: ${projectId}`);
  }
}

export function createProjectRootResolver(projects: readonly ProjectIdentity[]) {
  const byId = new Map<string, ProjectIdentity>();
  const storageIds = new Set<string>();
  for (const project of projects) {
    const storageId = project.id.toLowerCase();
    if (storageIds.has(storageId)) throw new Error(`Duplicate project identity: ${project.id}`);
    storageIds.add(storageId);
    byId.set(project.id, project);
  }

  return (projectId: string): string => {
    const visited = new Set<string>();
    let id = projectId;
    while (true) {
      if (!/^[\w-]+$/.test(id)) throw new Error(`Invalid project identity: ${id}`);
      if (visited.has(id)) throw new Error(`Cyclic project ancestry: ${projectId}`);
      visited.add(id);
      const project = byId.get(id);
      if (!project) throw new MissingProjectIdentityError(id);
      if (project.parentProjectId === null) return id;
      id = project.parentProjectId;
    }
  };
}
