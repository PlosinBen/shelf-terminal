import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BOARD_SCOPE, RECORD_ORIGIN, type UserRecord } from '@shared/agent-message-board';
import { buildWorktreeChildConfig } from '@shared/worktree-child-config';
import { createProjectCleanup } from '../projects/project-cleanup';
import { createProjectConfigFileIo } from '../projects/project-config-file-io';
import { createProjectConfigPersistence } from '../projects/project-config-persistence';
import { createMainProjectsRepository, type MainProjectsRepository } from '../projects/projects-repository';
import { createLegacyRecordMigration } from './legacy-migration';
import { encodeLegacyNote } from './legacy-note-codec';
import { createMarkdownNoteRepository } from './markdown-note-repository';
import { recordFile } from './record-codec';
import { createRootNotesCleanup } from './root-notes-cleanup';
import { createRootNotesService } from './root-notes-service';

let userDataDir: string;
vi.mock('electron', () => ({ app: { getPath: () => userDataDir } }));

beforeEach(async () => { userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shelf-notes-import-')); });
afterEach(async () => { await fs.rm(userDataDir, { recursive: true, force: true }); });

async function writeFixture(relativePath: string, content: string | Uint8Array): Promise<string> {
  const file = path.join(userDataDir, relativePath);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
}

it('imports legacy records through project deletion and retries while preserving edited root notes', async () => {
  const notes = createMarkdownNoteRepository(userDataDir);
  const config = createProjectConfigPersistence(path.join(userDataDir, 'projects.json'), createProjectConfigFileIo());
  let projects: MainProjectsRepository;
  const cleanup = createProjectCleanup({
    recordMigration: {
      getProjects: () => projects.getAll(),
      migrate: createLegacyRecordMigration(userDataDir, notes.importLegacy),
    },
    appId: () => 'migration-test',
    createRuntime: () => ({ homePath: async () => userDataDir, exec: vi.fn() }),
    teardownProject: async () => ({ confirmed: true, unconfirmedTabIds: [] }),
    removeTargetHistory: async () => path.join(userDataDir, 'target-history'),
  });
  const ids = ['root', 'child', 'other'];
  const ready = createMainProjectsRepository(config, () => ids.shift()!, cleanup);
  if (!ready.ok) throw new Error(ready.error.message);
  projects = ready.repository;
  const root = await projects.add({ name: 'Root', cwd: path.join(userDataDir, 'checkout'), connection: { type: 'local' }, maxTabs: 5 });
  const child = await projects.add(buildWorktreeChildConfig(root, {
    cwd: path.join(userDataDir, 'worktree'), worktreeBranch: 'child',
  }));
  const other = await projects.add({ name: 'Other', cwd: path.join(userDataDir, 'other'), connection: { type: 'local' }, maxTabs: 5 });

  const imageName = 'paste.png';
  const rootBytes = Buffer.from([0, 255, 13]);
  const childBytes = Buffer.from([0, 10, 42]);
  const rootNote: UserRecord = {
    id: 'abcdef01', origin: RECORD_ORIGIN.USER, scope: BOARD_SCOPE.PROJECT, source: { projectId: root.id },
    title: 'Root note', category: 'note', body: 'Root body\n![root](./images/paste.png)\n',
    images: [imageName], isDone: true, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z',
  };
  const childNote: UserRecord = {
    ...rootNote, id: 'c6fb28a3-4071-47a0-91e3-191b5d0ee7c3', title: '分支筆記', source: { projectId: child.id },
    body: 'Child body\r\n![child](./images/paste.png)\n\r\n', createdAt: '', updatedAt: '', isDone: false,
  };
  const post = {
    id: 'abcdef02', scope: BOARD_SCOPE.PROJECT, source: { projectId: child.id, sessionId: 'session', viewId: 'view' },
    category: 'decision', title: 'Branch decision', body: 'Board body\n', createdAt: rootNote.createdAt,
  };
  const appPost = { ...post, id: 'abcdef03', scope: BOARD_SCOPE.APP };
  const rootImage = await writeFixture(`projects/${root.id}/images/${imageName}`, rootBytes);
  await writeFixture(`agent-message-board/${rootNote.id}.json`, recordFile.encode(rootNote));
  const childFile = await writeFixture(`projects/${child.id}/notes/${childNote.id}.md`, encodeLegacyNote(childNote));
  const boardFile = await writeFixture(`agent-message-board/${post.id}.json`, JSON.stringify(post));
  const appFile = await writeFixture(`agent-message-board/${appPost.id}.json`, JSON.stringify(appPost));
  const otherFile = await writeFixture(`projects/${other.id}/notes/other.md`, 'Unrelated root\n');

  // The Project metadata is removed first, but the missing child image keeps storage cleanup pending.
  await expect(projects.delete(child.id, [child.id])).resolves.toEqual({ cleanupPending: true });
  expect(projects.get(child.id)).toBeNull();
  const persisted = config.load();
  expect(persisted.ok && persisted.value.map(project => project.id)).toEqual([root.id, other.id]);
  expect(await fs.readFile(childFile, 'utf8')).toBe(encodeLegacyNote(childNote));
  expect(await fs.readFile(boardFile, 'utf8')).toBe(JSON.stringify(post));

  const { scope: _rootScope, ...rootFields } = rootNote;
  const { scope: _childScope, ...childFields } = childNote;
  const { scope: _postScope, ...postFields } = post;
  const initialRoot = { ...rootFields, rootProjectId: root.id, revision: 1 };
  const initialChild = { ...childFields, rootProjectId: root.id, revision: 1 };
  const initialPost = {
    ...postFields, rootProjectId: root.id, revision: 1, origin: RECORD_ORIGIN.AGENT,
    updatedAt: post.createdAt, images: [], isDone: false,
  };
  expect(await notes.get(root.id, rootNote.id)).toEqual(initialRoot);
  expect(await notes.get(root.id, post.id)).toEqual(initialPost);
  expect(await notes.get(root.id, childNote.id)).toBeNull();

  const edited = await notes.update(root.id, rootNote.id, { expectedRevision: 1, body: 'Edited body\n' });
  expect(edited).toMatchObject({ ok: true, note: { revision: 2, body: 'Edited body\n' } });
  const childImage = await writeFixture(`projects/${child.id}/images/${imageName}`, childBytes);
  await fs.writeFile(rootImage, Buffer.from([1, 2, 3]));
  await expect(projects.retryCleanup(child.id)).resolves.toEqual({ cleanupPending: true });
  expect(await fs.readFile(childImage)).toEqual(childBytes);
  expect(await fs.readFile(childFile, 'utf8')).toBe(encodeLegacyNote(childNote));
  expect(await notes.get(root.id, childNote.id)).toEqual(initialChild);
  expect(await notes.readImage(root.id, rootNote.id, imageName)).toEqual(rootBytes);

  await fs.writeFile(rootImage, rootBytes);
  await expect(projects.retryCleanup(child.id)).resolves.toEqual({ cleanupPending: false });
  await expect(fs.stat(path.join(userDataDir, 'projects', child.id))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(fs.stat(boardFile)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.readFile(appFile, 'utf8')).toBe(JSON.stringify(appPost));
  expect(await fs.readFile(otherFile, 'utf8')).toBe('Unrelated root\n');

  const reopened = createMarkdownNoteRepository(userDataDir);
  expect(await reopened.get(root.id, childNote.id)).toEqual(initialChild);
  expect(await reopened.get(root.id, post.id)).toEqual(initialPost);
  expect(await reopened.get(root.id, rootNote.id)).toEqual(edited?.ok ? edited.note : undefined);
  expect(await reopened.readImage(root.id, childNote.id, imageName)).toEqual(childBytes);
  expect(await reopened.readImage(root.id, rootNote.id, imageName)).toEqual(rootBytes);
  expect(await reopened.list(root.id)).toHaveLength(3);
  expect(await reopened.list(other.id)).toEqual([]);
  expect(await reopened.list(child.id)).toEqual([]);
});

it('keeps canonical child identity on failed cutover and replays failed local cleanup after restart', async () => {
  const config = createProjectConfigPersistence(path.join(userDataDir, 'projects.json'), createProjectConfigFileIo());
  let projects: MainProjectsRepository;
  const service = createRootNotesService(userDataDir, () => projects.getAll());
  const failingStorage = createRootNotesCleanup(userDataDir, service, async () => { throw new Error('Fixture removal failure'); });
  const ids = ['root', 'child'];
  const cleanup = createProjectCleanup({
    rootStorage: failingStorage,
    appId: () => 'cutover-test',
    createRuntime: () => ({ homePath: async () => userDataDir, exec: vi.fn() }),
    teardownProject: async () => ({ confirmed: true, unconfirmedTabIds: [] }),
    removeTargetHistory: async () => path.join(userDataDir, 'target-history'),
  });
  const ready = createMainProjectsRepository(config, () => ids.shift()!, cleanup);
  if (!ready.ok) throw new Error(ready.error.message);
  projects = ready.repository;
  const root = await projects.add({ name: 'Root', cwd: path.join(userDataDir, 'root'), connection: { type: 'local' }, maxTabs: 5 });
  const child = await projects.add(buildWorktreeChildConfig(root, {
    cwd: path.join(userDataDir, 'child'), worktreeBranch: 'fixture',
  }));

  const noteId = 'abcdef08';
  const legacyPath = `projects/${child.id}/notes/${noteId}.md`;
  await writeFixture(legacyPath, '---\ninvalid metadata\n---\n');
  await expect(projects.delete(child.id, [child.id])).rejects.toThrow('Could not decode legacy record');
  expect(projects.get(child.id)).not.toBeNull();
  expect(config.load()).toMatchObject({ ok: true, value: [expect.objectContaining({ id: root.id }), expect.objectContaining({ id: child.id })] });

  const source = await writeFixture(legacyPath, 'Recovered legacy body\n');
  await expect(projects.delete(child.id, [child.id])).resolves.toEqual({ cleanupPending: true });
  await expect(fs.readFile(source, 'utf8')).resolves.toBe('Recovered legacy body\n');
  const reopened = createMainProjectsRepository(config, () => 'unused', cleanup);
  if (!reopened.ok) throw new Error(reopened.error.message);
  const restarted = createRootNotesService(userDataDir, () => reopened.repository.getAll());
  await createRootNotesCleanup(userDataDir, restarted, id =>
    fs.rm(path.join(userDataDir, 'projects', id), { recursive: true, force: true }),
  ).recoverStorage(reopened.repository.getAll());
  await expect(fs.stat(source)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await restarted.get(root.id, noteId)).toMatchObject({ source: { projectId: child.id }, body: 'Recovered legacy body\n' });
});
