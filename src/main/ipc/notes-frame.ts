import type { IpcMainInvokeEvent } from 'electron';
import { getProjectsRepository } from '../projects/repository-provider';
import { projectRemovalTargets } from '@shared/projects';
import type { ProjectIdentity } from '../records/project-root';
import { canAccessProjectFrame, getProjectTabOwner } from './main-frame';

export function requireNotesProjectFrame(event: IpcMainInvokeEvent, projectId: unknown): string {
  if (typeof projectId !== 'string' || !canAccessProjectFrame(event, projectId)) throw new Error('IPC requires the Notes Project owner frame');
  if (!getProjectsRepository().get(projectId)) throw new Error('Unknown Project');
  return projectId;
}

export function rootNotesRecipients(rootId: string, projects: readonly ProjectIdentity[]) {
  const recipients = new Set<NonNullable<ReturnType<typeof getProjectTabOwner>>>();
  for (const project of projectRemovalTargets(projects, rootId)) {
    const owner = getProjectTabOwner(project.id);
    if (owner && !owner.isDestroyed()) recipients.add(owner);
  }
  return recipients;
}
