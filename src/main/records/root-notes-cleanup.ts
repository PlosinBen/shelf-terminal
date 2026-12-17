import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { writeAtomic } from '../storage/versioned-file';
import { noteRootIdSchema } from './markdown-note-codec';
import { createProjectRootResolver, MissingProjectIdentityError, type ProjectIdentity } from './project-root';
import { assertOrphanNotesEmpty } from './legacy-migration';
import type { createRootNotesService } from './root-notes-service';

const intentSchema = z.strictObject({
  id: noteRootIdSchema,
  rootId: noteRootIdSchema,
  orphan: z.literal(true).optional(),
});

export function createRootNotesCleanup(
  userData: string,
  notes: ReturnType<typeof createRootNotesService>,
  removeStorage: (id: string) => Promise<void>,
) {
  const dir = path.join(userData, 'project-storage-cleanup-v1');
  const intentPath = (id: string) => path.join(dir, noteRootIdSchema.parse(id) + '.json');
  const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

  async function remove(id: string): Promise<void> {
    const file = intentPath(id);
    const intent = intentSchema.parse(JSON.parse(await fs.readFile(file, 'utf8')));
    if (intent.id !== id) throw new Error(`Project storage cleanup identity mismatch: ${id}`);
    await notes.withRoot(intent.rootId, async () => {
      if (id === intent.rootId) notes.assertRootRemovable(id);
      if (intent.orphan) await assertOrphanNotesEmpty(userData, id);
      await removeStorage(id);
      await fs.rm(file, { force: true });
    });
  }

  return {
    commitRemoval(removed: readonly ProjectIdentity[], persist: () => Promise<void>) {
      const roots = removed.filter(project => project.parentProjectId === null).map(project => project.id).sort();
      const lock = (index: number): Promise<void> => {
        const rootId = roots[index];
        if (rootId === undefined) return persist();
        return notes.withRoot(rootId, async () => {
          notes.assertRootRemovable(rootId);
          await lock(index + 1);
        });
      };
      return lock(0);
    },
    async prepareRemoval(removed: readonly ProjectIdentity[], projects: readonly ProjectIdentity[]): Promise<void> {
      if (!removed.length) return;
      const resolveRoot = createProjectRootResolver(projects);
      const canonical: ProjectIdentity[] = [];
      const intents: z.infer<typeof intentSchema>[] = [];
      for (const project of removed) {
        const id = noteRootIdSchema.parse(project.id);
        try {
          intents.push(intentSchema.parse({ id, rootId: resolveRoot(id) }));
          canonical.push(project);
        } catch (error) {
          if (!(error instanceof MissingProjectIdentityError) || error.projectId === id) throw error;
          await notes.withRoot(id, () => assertOrphanNotesEmpty(userData, id));
          intents.push({ id, rootId: id, orphan: true });
        }
      }
      await notes.prepareRemoval(canonical, projects);
      for (const intent of intents) {
        const { id } = intent;
        const result = await writeAtomic(intentPath(id), JSON.stringify(intent), 'replace', { mode: 0o600, directoryMode: 0o700 });
        if (!result.ok) throw result.error.cause;
      }
    },
    async remove(id: string): Promise<void> {
      // The outer cleanup can retry after local storage succeeded but remote history failed.
      if (await fs.lstat(intentPath(id)).catch(error => {
        if (isMissing(error)) return undefined;
        throw error;
      })) await remove(id);
    },
    async recoverStorage(projects: readonly ProjectIdentity[] | null): Promise<void> {
      const files = await fs.readdir(dir).catch(error => {
        if (isMissing(error)) return [];
        throw error;
      });
      const intents = files.filter(filename => filename.endsWith('.json'));
      if (!intents.length) return;
      if (!projects) throw new Error('Cannot recover project storage cleanup without a persisted Project configuration');
      const live = new Set(projects.map(({ id }) => id));
      const failures: unknown[] = [];
      for (const filename of intents) {
        const id = filename.slice(0, -'.json'.length);
        try {
          // A crash before config commit leaves a live project. Its storage is still owned.
          if (live.has(id)) await fs.rm(intentPath(id));
        else await remove(id);
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length) throw new AggregateError(failures, 'Project storage cleanup is pending');
    },
  };
}
