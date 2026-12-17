import path from 'node:path';
import fs from 'node:fs/promises';
import { log } from '@shared/logger';
import type { DoneNoteTrashResult, NoteTrashTarget } from '@shared/notes-trash';
import { NOTE_REVISION_CONFLICT } from '@shared/markdown-note';
import { RECORD_ORIGIN, type BoardSource } from '@shared/agent-message-board';
import { projectRemovalTargets } from '@shared/projects';
import type { CreateMarkdownNote, MarkdownNote, MarkdownNoteUpdate } from '@shared/markdown-note';
import { sameAgentView, type AgentViewRef } from '@shared/agent-delegation';
import { createLegacyRecordMigration } from './legacy-migration';
import { createMarkdownNoteRepository } from './markdown-note-repository';
import { createProjectRootResolver, type ProjectIdentity } from './project-root';
import {
  requireNoteEditor, requireNoteImageWriter, requireNoteUpdate, staleNoteSubmission,
  type NoteAssignment, type NoteSubmission, type ResolveNotesActor, type SubmittedNoteBinding,
} from './note-assignment-access';

const operations = new Map<string, Promise<unknown>>();
type Repository = ReturnType<typeof createMarkdownNoteRepository>;
type UserFields = Pick<CreateMarkdownNote, 'title' | 'body' | 'isDone'>;
type AgentFields = Pick<CreateMarkdownNote, 'category' | 'title' | 'body' | 'isDone'>;
type TrashReader = Pick<Repository, 'listTrash' | 'readTrashImage'>;

export interface NoteAssignmentQueries {
  current: (rootId: string, noteId: string) => NoteAssignment | undefined;
  hasActiveInRoot: (rootId: string) => boolean;
  // Return undefined only after identifying a submission that uses the legacy flow.
  submittedNote: (caller: AgentViewRef, input: NoteSubmission) => SubmittedNoteBinding | undefined;
}

export function createRootNotesService(
  userData: string,
  getProjects: () => readonly ProjectIdentity[],
  notifyChanged: (rootId: string) => void = () => {},
  assignments?: NoteAssignmentQueries,
) {
  const repository = createMarkdownNoteRepository(userData, {
    isAssigned: (rootId, id) => assignments?.current(rootId, id) !== undefined,
  });
  const trashReader: TrashReader = { listTrash: repository.listTrash, readTrashImage: repository.readTrashImage };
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

  function assertRootRemovable(rootId: string) {
    if (assignments?.hasActiveInRoot(rootId)) throw new Error('Release assigned notes before removing their Project');
  }

  function assertProjectRoot(projectId: string, rootId: string) {
    if (createProjectRootResolver(getProjects())(projectId) !== rootId) {
      throw new Error('Project Notes root changed');
    }
  }

  async function withProject<T>(
    projectId: string,
    run: (rootId: string) => Promise<T>,
  ): Promise<T> {
    const rootId = createProjectRootResolver(getProjects())(projectId);
    return withRoot(rootId, async () => {
      const projects = getProjects();
      if (createProjectRootResolver(projects)(projectId) !== rootId) {
        throw new Error('Project Notes root changed');
      }
      await ensureImported(rootId, projects);
      assertProjectRoot(projectId, rootId);
      return run(rootId);
    });
  }

  function transferTrash(projectId: string, target: NoteTrashTarget, restore: boolean, authorize?: () => void) {
    authorize?.();
    return withProject(projectId, async rootId => {
      const transfer = restore ? repository.restoreFromTrash : repository.moveToTrash;
      const result = await transfer(rootId, target.id, target.expectedRevision, () => {
        assertProjectRoot(projectId, rootId);
        authorize?.();
      });
      if (result?.ok) notifyChanged(rootId);
      return result;
    });
  }

  return {
    withTrash<T>(projectId: string, run: (rootId: string, reader: TrashReader) => Promise<T>) {
      return withProject(projectId, rootId => run(rootId, trashReader));
    },
    withRoot,
    withAssignmentNote<T>(projectId: string, id: string, run: (rootId: string, note: MarkdownNote) => Promise<T>) {
      return withProject(projectId, async rootId => {
        const note = await repository.get(rootId, id);
        assertProjectRoot(projectId, rootId);
        if (!note) throw new Error('Work Note not found');
        return run(rootId, note);
      });
    },
    assertRootRemovable,
    transferTrash,
    purgeTrash(projectId: string, targets: readonly NoteTrashTarget[], authorize: () => void) {
      return withProject(projectId, async rootId => {
        try {
          return await repository.purgeTrash(rootId, targets, () => {
            assertProjectRoot(projectId, rootId);
            authorize();
          });
        } finally {
          notifyChanged(rootId);
        }
      });
    },
    async submitWithNote<T>(resolveCaller: () => AgentViewRef, input: NoteSubmission, submit: (caller: AgentViewRef) => T): Promise<T> {
      const caller = { ...resolveCaller() };
      const selected = assignments?.submittedNote(caller, input);
      if (!selected) return submit(caller);
      const binding = { ...selected };
      if (!input.workId || !Number.isSafeInteger(input.workNoteRevision)) staleNoteSubmission();
      return withProject(caller.projectId, async rootId => {
        if (rootId !== binding.rootId) staleNoteSubmission();
        const note = await repository.get(rootId, binding.noteId);
        const liveCaller = resolveCaller();
        const liveBinding = assignments?.submittedNote(liveCaller, input);
        const assignment = assignments?.current(rootId, binding.noteId);
        if (createProjectRootResolver(getProjects())(caller.projectId) !== rootId
          || !sameAgentView(caller, liveCaller)
          || liveBinding?.rootId !== rootId || liveBinding.noteId !== binding.noteId
          || liveBinding.assignmentId !== binding.assignmentId
          || assignment?.assignmentId !== binding.assignmentId || assignment.delegationId !== input.delegationId
          || !sameAgentView(liveCaller, assignment.worker)
          || !note || note.isDone || note.revision !== input.workNoteRevision) staleNoteSubmission();
        return submit(liveCaller);
      });
    },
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
        const check = () => {
          assertProjectRoot(projectId, rootId);
          authorize?.();
        };
        for (const { id, expectedRevision } of targets) {
          try {
            check();
            const note = await repository.get(rootId, id);
            if (!note) results.push({ id, status: 'not_found' });
            else if (note.revision !== expectedRevision) {
              results.push({ id, status: NOTE_REVISION_CONFLICT, currentRevision: note.revision });
            } else if (!note.isDone) results.push({ id, status: 'not_done' });
            else {
              const result = await repository.moveToTrash(rootId, id, expectedRevision, check);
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
          await withRoot(rootId, async () => assertRootRemovable(rootId));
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
    createAgent(source: BoardSource, input: AgentFields, resolveActor?: ResolveNotesActor) {
      return withProject(source.projectId, async rootId => {
        if (resolveActor) {
          const actor = resolveActor();
          requireNoteEditor(actor);
          if (actor.kind === 'user' || actor.view.projectId !== source.projectId || actor.view.agentViewId !== source.viewId) {
            throw new Error('Notes author changed');
          }
        }
        const note = await repository.create(rootId, { ...input, origin: RECORD_ORIGIN.AGENT, source });
        notifyChanged(rootId);
        return note;
      });
    },
    update(projectId: string, id: string, patch: MarkdownNoteUpdate, resolveActor?: ResolveNotesActor) {
      return withProject(projectId, async rootId => {
        const authorize = () => {
          assertProjectRoot(projectId, rootId);
          const assignment = assignments?.current(rootId, id);
          const actor = resolveActor?.();
          if (!actor) {
            if (assignment) throw new Error('Assigned Note update requires a live caller');
            return;
          }
          if (actor.kind !== 'user' && actor.view.projectId !== projectId) throw new Error('Notes Project changed');
          requireNoteUpdate(actor, assignment, patch);
        };
        const result = await repository.update(rootId, id, patch, authorize);
        if (result?.ok) notifyChanged(rootId);
        return result;
      });
    },
    writeImage(projectId: string, id: string, filename: string, bytes: Uint8Array, resolveActor?: ResolveNotesActor) {
      return withProject(projectId, rootId => repository.writeImage(rootId, id, filename, bytes, () => {
        assertProjectRoot(projectId, rootId);
        const assignment = assignments?.current(rootId, id);
        const actor = resolveActor?.();
        if (!actor) {
          if (assignment) throw new Error('Assigned Note image write requires a live caller');
          return;
        }
        if (actor.kind !== 'user' && actor.view.projectId !== projectId) throw new Error('Notes Project changed');
        requireNoteImageWriter(actor, assignment);
      }));
    },
    readImage(projectId: string, id: string, filename: string) {
      return withProject(projectId, rootId => repository.readImage(rootId, id, filename));
    },
  };
}
