import path from 'node:path';
import fs from 'node:fs/promises';
import { log } from '@shared/logger';
import type { DoneNoteTrashResult, NoteTrashTarget } from '@shared/notes-trash';
import { NOTE_REVISION_CONFLICT } from '@shared/markdown-note';
import { RECORD_ORIGIN, type BoardSource } from '@shared/agent-message-board';
import { projectRemovalTargets } from '@shared/projects';
import type { CreateMarkdownNote, MarkdownNoteUpdate } from '@shared/markdown-note';
import { createLegacyRecordMigration } from './legacy-migration';
import { createMarkdownNoteRepository } from './markdown-note-repository';
import { createProjectRootResolver, type ProjectIdentity } from './project-root';

const operations = new Map<string, Promise<unknown>>();
type Repository = ReturnType<typeof createMarkdownNoteRepository>;
type UserFields = Pick<CreateMarkdownNote, 'title' | 'body' | 'isDone'>;
type AgentFields = Pick<CreateMarkdownNote, 'category' | 'title' | 'body' | 'isDone'>;

export function createRootNotesService(
  userData: string,
  getProjects: () => readonly ProjectIdentity[],
  notifyChanged: (rootId: string) => void = () => {},
) {
  const repository = createMarkdownNoteRepository(userData);
  const migrate = createLegacyRecordMigration(userData, repository.importLegacy);

  async function withRoot<T>(rootId: string, run: () => Promise<T>): Promise<T> {
    const profile = await fs.realpath(userData);
    const key = path.join(profile, rootId.toLowerCase());
    const result = (operations.get(key) ?? Promise.resolve()).then(run, run);
    operations.set(key, result);
    try {
      return await result;
    } finally {
      if (operations.get(key) === result) operations.delete(key);
    }
  }

  async function ensureImported(rootId: string, projects: readonly ProjectIdentity[]) {
    if (await repository.hasLegacyCutover(rootId)) return;
    await migrate(rootId, projects);
    await repository.finishLegacyCutover(rootId);
  }

  async function withProject<T>(
    projectId: string,
    run: (rootId: string, store: Repository) => Promise<T>,
  ): Promise<T> {
    const rootId = createProjectRootResolver(getProjects())(projectId);
    return withRoot(rootId, async () => {
      const projects = getProjects();
      if (createProjectRootResolver(projects)(projectId) !== rootId) {
        throw new Error('Project Notes root changed');
      }
      await ensureImported(rootId, projects);
      if (createProjectRootResolver(getProjects())(projectId) !== rootId) {
        throw new Error('Project Notes root changed');
      }
      return run(rootId, repository);
    });
  }

  function transferTrash(projectId: string, target: NoteTrashTarget, restore: boolean, authorize?: () => void) {
    authorize?.();
    return withProject(projectId, async rootId => {
      const transfer = restore ? repository.restoreFromTrash : repository.moveToTrash;
      const result = await transfer(rootId, target.id, target.expectedRevision, authorize);
      if (result?.ok) notifyChanged(rootId);
      return result;
    });
  }

  return {
    withProject,
    notifyChanged,
    withRoot,
    transferTrash,
    async expireTrash(rootId: string, policy: () => unknown) {
      return withRoot(rootId, async () => {
        const root = getProjects().find(project => project.id === rootId);
        if (root?.parentProjectId !== null || !await repository.hasLegacyCutover(rootId)) return;
        const removed = await repository.expireTrash(rootId, policy);
        if (removed) notifyChanged(rootId);
      });
    },
    moveDoneToTrash(projectId: string, targets: readonly NoteTrashTarget[], authorize?: () => void) {
      return withProject(projectId, async rootId => {
        const results: DoneNoteTrashResult[] = [];
        for (const { id, expectedRevision } of targets) {
          try {
            authorize?.();
            const note = await repository.get(rootId, id);
            if (!note) results.push({ id, status: 'not_found' });
            else if (note.revision !== expectedRevision) {
              results.push({ id, status: NOTE_REVISION_CONFLICT, currentRevision: note.revision });
            } else if (!note.isDone) results.push({ id, status: 'not_done' });
            else {
              const result = await repository.moveToTrash(rootId, id, expectedRevision, authorize);
              if (!result) results.push({ id, status: 'not_found' });
              else if (result.ok) results.push({ id, status: 'moved' });
              else results.push({ id, status: result.code, currentRevision: result.currentRevision });
            }
          } catch (error) {
            log.warn('root-notes', `Could not move confirmed Done Note ${rootId}/${id}`, error);
            results.push({ id, status: 'failed' });
          }
        }
        if (results.some(result => result.status === 'moved')) notifyChanged(rootId);
        return results;
      });
    },
    async prepareRemoval(removed: readonly ProjectIdentity[], projects: readonly ProjectIdentity[]): Promise<void> {
      const resolveRoot = createProjectRootResolver(projects);
      const ids = new Set(removed.map(project => project.id));
      const roots = new Set(removed.map(project => resolveRoot(project.id)));
      for (const rootId of roots) {
        if (ids.has(rootId)) {
          if (projectRemovalTargets(projects, rootId).some(project => !ids.has(project.id))) {
            throw new Error(`Incomplete Notes root removal: ${rootId}`);
          }
          continue;
        }
        await withRoot(rootId, () => ensureImported(rootId, projects));
      }
    },
    list(projectId: string) {
      return withProject(projectId, rootId => repository.list(rootId));
    },
    get(projectId: string, id: string) {
      return withProject(projectId, rootId => repository.get(rootId, id));
    },
    createUser(projectId: string, input: UserFields, images?: ReadonlyMap<string, Uint8Array>) {
      return withProject(projectId, async rootId => {
        const note = await repository.create(rootId, {
          ...input, origin: RECORD_ORIGIN.USER, category: 'note', source: { projectId },
        }, images);
        notifyChanged(rootId);
        return note;
      });
    },
    createAgent(source: BoardSource, input: AgentFields) {
      return withProject(source.projectId, async rootId => {
        const note = await repository.create(rootId, { ...input, origin: RECORD_ORIGIN.AGENT, source });
        notifyChanged(rootId);
        return note;
      });
    },
    update(projectId: string, id: string, patch: MarkdownNoteUpdate) {
      return withProject(projectId, async rootId => {
        const result = await repository.update(rootId, id, patch);
        if (result?.ok) notifyChanged(rootId);
        return result;
      });
    },
    writeImage(projectId: string, id: string, filename: string, bytes: Uint8Array) {
      return withProject(projectId, rootId => repository.writeImage(rootId, id, filename, bytes));
    },
    readImage(projectId: string, id: string, filename: string) {
      return withProject(projectId, rootId => repository.readImage(rootId, id, filename));
    },
  };
}
