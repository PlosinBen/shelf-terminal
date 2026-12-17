import { app } from 'electron';
import { log } from '@shared/logger';
import { validNotesTrashRetentionDays } from '@shared/notes-trash';
import { getSettings } from '../app-state';
import { getProjectsRepository } from '../projects/repository-provider';
import { createMarkdownNoteRepository } from './markdown-note-repository';
import { createProjectRootResolver } from './project-root';
import { loadSettings } from '../settings-store';

export function resolveNotesTrashRoot(projectId: string): string {
  return createProjectRootResolver(getProjectsRepository().getAll())(projectId);
}

export function getNotesTrashRepository() {
  return createMarkdownNoteRepository(app.getPath('userData'));
}

export function startNotesTrashRetention(): void {
  let running = false;
  async function sweep() {
    if (running) return;
    running = true;
    try {
      const repo = getNotesTrashRepository();
      for (const project of getProjectsRepository().getAll()) {
        if (project.parentProjectId !== null) continue;
        try {
          // Invalid on-disk policy (including a file edited during this session)
          // must not turn a retention sweep into a default-policy deletion.
          await repo.expireTrash(project.id, () => {
            const activeDays = getSettings().notesTrashRetentionDays;
            if (getProjectsRepository().get(project.id)?.parentProjectId !== null
              || !validNotesTrashRetentionDays(activeDays)) return undefined;
            const loaded = loadSettings();
            return loaded.ok && loaded.value.notesTrashRetentionDays === activeDays ? activeDays : undefined;
          });
        } catch (error) {
          log.warn('notes-trash', `Could not expire trash for ${project.id}: ${String(error)}`);
        }
      }
    } finally {
      running = false;
    }
  }
  void sweep();
  setInterval(() => void sweep(), 60 * 60 * 1000).unref();
}
