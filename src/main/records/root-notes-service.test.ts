import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { RECORD_ORIGIN } from '@shared/agent-message-board';
import { createRootNotesCleanup } from './root-notes-cleanup';
import { createRootNotesService } from './root-notes-service';

const root = { id: 'root', parentProjectId: null };
const child = { id: 'child', parentProjectId: root.id };
const other = { id: 'other', parentProjectId: null };
const noteId = 'abcdef01';
let data: string;
let projects: typeof identities;
const identities = [root, child, other];

beforeEach(async () => {
  data = await fs.mkdtemp(path.join(os.tmpdir(), 'shelf-root-notes-'));
  projects = identities;
});
afterEach(async () => { await fs.rm(data, { recursive: true, force: true }); });

async function source(body: string) {
  const dir = path.join(data, 'projects', child.id, 'notes');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, noteId + '.md'), body);
}

it('shares a cutover across concurrent callers and never reimports a removed note after restart', async () => {
  await source('Legacy note\n');
  const first = createRootNotesService(data, () => projects);
  const second = createRootNotesService(data, () => projects);
  const [list, created] = await Promise.all([
    first.list(root.id),
    second.createUser(child.id, { title: 'New', body: 'Body' }),
  ]);
  expect(list.map(note => note.id)).toEqual([noteId]);
  expect(created.source.projectId).toBe(child.id);
  expect(await first.list(other.id)).toEqual([]);
  const dir = path.join(data, 'projects', root.id, 'notes');
  const folder = (await fs.readdir(dir)).find(name => name.startsWith(noteId + '-'))!;
  await fs.rm(path.join(dir, folder), { recursive: true });
  const reopened = createRootNotesService(data, () => projects);
  expect(await reopened.get(child.id, noteId)).toBeNull();
  expect(await reopened.get(root.id, created.id)).toEqual(created);
});

it('blocks new writes after failed import, retains the source, and retries while the child still exists', async () => {
  const broken = path.join(data, 'projects', child.id, 'notes', noteId + '.md');
  await fs.mkdir(broken, { recursive: true });
  const service = createRootNotesService(data, () => projects);
  await expect(service.createUser(root.id, { title: 'New', body: 'Body' })).rejects.toThrow('Could not decode legacy record');
  expect((await fs.stat(broken)).isDirectory()).toBe(true);
  await fs.rmdir(broken);
  await source('Recovered body\n');
  await service.prepareRemoval([child], projects);
  projects = [root, other];
  await fs.rm(path.join(data, 'projects', child.id), { recursive: true });
  const reopened = createRootNotesService(data, () => projects);
  expect(await reopened.get(root.id, noteId)).toMatchObject({
    origin: RECORD_ORIGIN.USER, source: { projectId: child.id }, body: 'Recovered body\n',
  });
  await expect(reopened.get(child.id, noteId)).rejects.toThrow('Missing project identity');
});

it('skips import for a complete root removal group', async () => {
  const broken = path.join(data, 'projects', child.id, 'notes', noteId + '.md');
  await fs.mkdir(broken, { recursive: true });
  const service = createRootNotesService(data, () => projects);
  await expect(service.prepareRemoval([root, child], projects)).resolves.toBeUndefined();
  await expect(service.prepareRemoval([root], projects)).rejects.toThrow('Incomplete');
});

it('recovers local cleanup across restart only after canonical removal commits', async () => {
  await source('Legacy note\n');
  const removeStorage = (id: string) => fs.rm(path.join(data, 'projects', id), { recursive: true, force: true });
  const service = createRootNotesService(data, () => projects);
  const cleanup = createRootNotesCleanup(data, service, removeStorage);
  await cleanup.prepareRemoval([child], projects);
  await expect(cleanup.recoverStorage(null)).rejects.toThrow('persisted Project configuration');
  await cleanup.recoverStorage(projects);
  await expect(fs.stat(path.join(data, 'projects', child.id))).resolves.toBeDefined();
  await cleanup.prepareRemoval([child], projects);
  projects = [root, other];
  const reopened = createRootNotesService(data, () => projects);
  const restartedCleanup = createRootNotesCleanup(data, reopened, removeStorage);
  await restartedCleanup.recoverStorage(projects);
  await expect(fs.stat(path.join(data, 'projects', child.id))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await reopened.get(root.id, noteId)).toMatchObject({ body: 'Legacy note\n' });
});

it('retries a pending whole-root cleanup without removing App records or another root', async () => {
  await source('Legacy note\n');
  const service = createRootNotesService(data, () => projects);
  const appDir = path.join(data, 'agent-message-board');
  await fs.mkdir(appDir);
  const appRecord = path.join(appDir, 'abcdef09.json');
  const appData = JSON.stringify({
    id: 'abcdef09', title: 'App', body: 'Fixture', category: 'test', scope: 'app',
    source: { projectId: child.id, sessionId: 'fixture' }, createdAt: '2025-01-01T00:00:00.000Z',
  });
  await fs.writeFile(appRecord, appData);
  const unrelated = await service.createUser(other.id, { title: 'Other root', body: 'Other' });
  const shared = await service.createUser(root.id, { title: 'Shared', body: 'Shared' });
  const remove = (id: string) => fs.rm(path.join(data, 'projects', id), { recursive: true, force: true });
  const cleanup = createRootNotesCleanup(data, service, async id => {
    if (id === child.id) throw new Error('Injected cleanup failure');
    await remove(id);
  });
  await cleanup.prepareRemoval([root, child], projects);
  projects = [other];
  await cleanup.remove(root.id);
  await expect(cleanup.remove(child.id)).rejects.toThrow('Injected cleanup failure');
  const reopened = createRootNotesService(data, () => projects);
  await createRootNotesCleanup(data, reopened, remove).recoverStorage(projects);
  await expect(fs.stat(path.join(data, 'projects', child.id))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(fs.stat(path.join(data, 'projects', root.id))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(reopened.get(root.id, shared.id)).rejects.toThrow('Missing project identity');
  expect(await fs.readFile(appRecord, 'utf8')).toBe(appData);
  expect(await reopened.get(other.id, unrelated.id)).toEqual(unrelated);
});

it('moves only confirmed Done user and agent revisions and keeps rejected targets active', async () => {
  const service = createRootNotesService(data, () => projects);
  const done = { title: 'Done', body: 'Keep body', isDone: true };
  const user = await service.createUser(root.id, done);
  const agent = await service.createAgent({ projectId: child.id, sessionId: 'agent' }, { ...done, category: 'test' });
  const conflict = await service.createUser(root.id, done);
  const active = await service.createUser(root.id, { ...done, isDone: false });
  const unconfirmed = await service.createUser(root.id, done);
  await service.update(root.id, conflict.id, { expectedRevision: 1, title: 'Changed' });
  const results = await service.moveDoneToTrash(root.id, [user, agent, conflict, active]
    .map(({ id, revision }) => ({ id, expectedRevision: revision })));
  expect(results).toEqual([
    { id: user.id, status: 'moved' },
    { id: agent.id, status: 'moved' },
    { id: conflict.id, status: 'revision_conflict', currentRevision: 2 },
    { id: active.id, status: 'not_done' },
  ]);
  expect((await service.list(root.id)).map(note => note.id)).toEqual(expect.arrayContaining([conflict.id, active.id, unconfirmed.id]));
  expect(await service.withProject(child.id, (rootId, store) => store.listTrash(rootId)))
    .toEqual(expect.arrayContaining([expect.objectContaining(user), expect.objectContaining(agent)]));
});

it('stages cleanup for an empty orphan and preserves an orphan with unowned Notes data', async () => {
  const orphan = { id: 'orphan', parentProjectId: 'missing-parent' };
  projects = [...identities, orphan];
  const folder = path.join(data, 'projects', orphan.id);
  await fs.mkdir(folder, { recursive: true });
  const service = createRootNotesService(data, () => projects);
  const cleanup = createRootNotesCleanup(data, service, async id => {
    await fs.rm(path.join(data, 'projects', id), { recursive: true, force: true });
  });
  const legacy = path.join(folder, 'notes', noteId + '.md');
  await fs.mkdir(path.dirname(legacy));
  await fs.writeFile(legacy, 'Unowned legacy source\n');
  await expect(cleanup.prepareRemoval([orphan], projects)).rejects.toThrow(/orphan.*Notes/i);
  expect(await fs.readFile(legacy, 'utf8')).toBe('Unowned legacy source\n');
  await fs.rm(legacy);
  await expect(cleanup.prepareRemoval([orphan], projects)).resolves.toBeUndefined();
  projects = identities;
  await fs.writeFile(legacy, 'Appeared after the cleanup intent was staged');
  await expect(cleanup.recoverStorage(projects)).rejects.toThrow('Project storage cleanup is pending');
  expect(await fs.readFile(legacy, 'utf8')).toContain('Appeared after');
  await fs.rm(legacy);
  await cleanup.recoverStorage(projects);
  await expect(fs.stat(folder)).rejects.toMatchObject({ code: 'ENOENT' });
});
