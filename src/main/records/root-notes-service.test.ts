import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RECORD_ORIGIN } from '@shared/agent-message-board';
import { createRootNotesCleanup } from './root-notes-cleanup';
import { createRootNotesService } from './root-notes-service';
import { AutopilotTasks } from '../agent/autopilot-tasks';
import { developmentGrants } from '@shared/autopilot';

const root = { id: 'root', parentProjectId: null };
const child = { id: 'child', parentProjectId: root.id };
const other = { id: 'other', parentProjectId: null };
const noteId = 'abcdef01';
let data: string;
let projects: typeof identities;
const identities = [root, child, other];
const parent = { projectId: root.id, agentViewId: 'parent' };
const worker = { projectId: child.id, agentViewId: 'worker' };
const replacement = { ...worker, agentViewId: 'replacement' };
const user = () => ({ kind: 'user' } as const);
const asParent = () => ({ kind: 'parent', view: parent } as const);
const asWorker = () => ({ kind: 'worker', view: worker } as const);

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

async function assignedNote() {
  let active = { assignmentId: 'assignment', delegationId: 'delegation', parent, worker };
  let enabled = false;
  const notes = createRootNotesService(data, () => projects, undefined, {
    current: (rootId, id) => enabled && rootId === root.id && id === note.id ? active : undefined,
    hasActiveInRoot: rootId => enabled && rootId === root.id,
    submittedNote: (_caller, { delegationId, workId }) => {
      if (delegationId === 'legacy') return undefined;
      if (delegationId !== 'delegation' || !['first', 'next'].includes(workId ?? '')) throw new Error('Unknown work ID');
      return { rootId: root.id, noteId: note.id, assignmentId: 'assignment' };
    },
  });
  const note = await notes.createUser(root.id, { title: 'Work', body: 'Original' });
  enabled = true;
  return {
    notes, note,
    release: () => { enabled = false; },
    handoff: () => { active = { ...active, assignmentId: 'handoff', worker: replacement }; },
  };
}

it('limits assigned agents by live View and permits only a standalone append from the Parent', async () => {
  const { notes, note, handoff, release } = await assignedNote();
  const append = { expectedRevision: 1, body: { kind: 'append' as const, text: 'Follow-up' } };
  await expect(notes.update(root.id, note.id, { ...append, title: 'Smuggled' }, asParent)).rejects.toThrow('may append');
  await expect(notes.update(root.id, note.id, { ...append, images: [] }, asParent)).rejects.toThrow('may append');
  await expect(notes.update(root.id, note.id, append, () => ({ kind: 'parent', view: { ...parent, agentViewId: 'other' } })))
    .rejects.toThrow('may append');
  await expect(notes.update(child.id, note.id, append, () => ({ kind: 'consultant', view: worker })))
    .rejects.toThrow('read-only');
  await expect(notes.update(other.id, note.id, append, asWorker)).rejects.toThrow('Project changed');
  await expect(notes.update(root.id, note.id, append, asParent)).resolves.toMatchObject({ ok: true, note: { revision: 2 } });
  await expect(notes.update(child.id, note.id, { expectedRevision: 1, title: 'Stale' }, asWorker))
    .resolves.toMatchObject({ ok: false, code: 'revision_conflict', currentRevision: 2 });
  await expect(notes.update(child.id, note.id, { expectedRevision: 2, title: 'Worker edit' }, asWorker))
    .resolves.toMatchObject({ ok: true, note: { title: 'Worker edit', revision: 3 } });
  handoff();
  await expect(notes.update(child.id, note.id, { ...append, expectedRevision: 3 }, asWorker)).rejects.toThrow('assigned Worker');
  await expect(notes.update(root.id, note.id, { expectedRevision: 3, body: 'User edit' }, user))
    .resolves.toMatchObject({ ok: true, note: { body: 'User edit', revision: 4 } });
  release();
  await expect(notes.update(root.id, note.id, { expectedRevision: 4, isDone: true }, asParent)).resolves.toMatchObject({ ok: true });
});

it.each(['intent', 'markdown', 'release'] as const)('retries acceptance after %s write failure and restart', async stage => {
  const file = path.join(data, 'autopilot-tasks.json');
  let tasks = new AutopilotTasks(file);
  const workerRef = { ...worker, delegationId: 'delegation', label: 'Worker' };
  const queries = {
    current: (rootId: string, id: string) => tasks.noteAssignment(rootId, id),
    hasActiveInRoot: (rootId: string) => tasks.noteAssignments(rootId).length > 0,
    submittedNote: () => undefined,
  };
  let notes = createRootNotesService(data, () => projects, undefined, queries);
  const note = await notes.createUser(root.id, { title: 'Accept', body: 'Body' });
  tasks.create(parent, 'Accept', developmentGrants(), workerRef);
  tasks.recordWork(worker, 'delegation', 'round', {
    rootId: root.id, workNote: { id: note.id, revision: note.revision }, referenceNotes: [],
  });
  const authorize = (rootId: string) => tasks.noteAssignment(rootId, note.id)!;
  const accept = () => notes.acceptAssignment(root.id, note.id, note.revision, authorize,
    (rootId, revision) => tasks.changeNoteAssignment(authorize(rootId), revision),
    rootId => tasks.changeNoteAssignment(authorize(rootId)));
  const write = tasks.changeNoteAssignment.bind(tasks);
  const restore = stage === 'markdown'
    ? vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('simulated persistence failure'))
    : vi.spyOn(tasks, 'changeNoteAssignment').mockImplementation((assignment, revision) => {
      if ((revision === undefined) === (stage === 'release')) throw new Error('simulated persistence failure');
      return write(assignment, revision);
    });
  try { await expect(accept()).rejects.toThrow('simulated persistence failure'); }
  finally { restore.mockRestore(); }
  tasks = new AutopilotTasks(file);
  notes = createRootNotesService(data, () => projects, undefined, queries);
  expect(authorize(root.id)?.acceptingRevision).toBe(stage === 'intent' ? undefined : note.revision);
  expect((await notes.get(root.id, note.id))?.isDone).toBe(stage === 'release');
  if (stage !== 'intent') {
    await expect(notes.update(root.id, note.id, { expectedRevision: note.revision, body: 'Blocked' }, user)).rejects.toThrow('acceptance is pending');
  }
  await accept();
  expect(await notes.get(root.id, note.id)).toMatchObject({ isDone: true, revision: note.revision + 1, body: 'Body' });
  expect(authorize(root.id)).toBeUndefined();
});

it('keeps assigned notes Active and protects Trash, project deletion and staged images', async () => {
  const { notes, note } = await assignedNote();
  await expect(notes.update(root.id, note.id, { expectedRevision: 1, isDone: true }, user)).rejects.toThrow('acceptance');
  await expect(notes.transferTrash(root.id, { id: note.id, expectedRevision: 1 }, false)).rejects.toThrow('Assigned');
  await expect(notes.moveDoneToTrash(root.id, [{ id: note.id, expectedRevision: 1 }]))
    .resolves.toEqual([{ id: note.id, status: 'not_done' }]);
  await expect(notes.prepareRemoval([root, child], projects)).rejects.toThrow('Release assigned');
  await expect(notes.writeImage(root.id, note.id, 'image.png', new Uint8Array([1]), asParent)).rejects.toThrow('attach images');
  await notes.writeImage(child.id, note.id, 'image.png', new Uint8Array([1]), asWorker);
  await expect(notes.update(child.id, note.id, { expectedRevision: 1, images: ['image.png'] }, asWorker))
    .resolves.toMatchObject({ ok: true, note: { images: ['image.png'], revision: 2 } });
});

it('checks the latest revision and real delegation across rounds, including an append queued ahead of submit', async () => {
  const { notes, note, release } = await assignedNote();
  const input = { delegationId: 'delegation', workId: 'first', workNoteRevision: 1 };
  const replies: string[] = [];
  const submit = (caller = worker, request = input) => notes.submitWithNote(() => caller, request, () => replies.push(request.workId));
  await expect(submit(worker, { ...input, workId: 'unknown' })).rejects.toThrow('Unknown work');
  await expect(notes.submitWithNote(() => worker, { delegationId: 'delegation', workId: 'first' }, () => replies.push('missing')))
    .rejects.toThrow('Re-read');
  await expect(submit({ ...worker, projectId: other.id })).rejects.toThrow('Re-read');
  await expect(submit(replacement)).rejects.toThrow('Re-read');
  await expect(submit()).resolves.toBe(1);
  let authorize!: () => void;
  const entered = new Promise<void>(resolve => { authorize = resolve; });
  const append = notes.update(root.id, note.id, { expectedRevision: 1, body: { kind: 'append', text: 'Idle follow-up' } },
    () => { authorize(); return asParent(); });
  await entered;
  await expect(submit(worker, { ...input, workId: 'next' })).rejects.toThrow('Re-read');
  await append;
  await expect(submit(worker, { ...input, workId: 'next', workNoteRevision: 2 })).resolves.toBe(2);
  release();
  await expect(submit(worker, { ...input, workNoteRevision: 2 })).rejects.toThrow('Re-read');
  await expect(submit(worker, { ...input, delegationId: 'legacy' })).resolves.toBe(3);
  expect(replies).toEqual(['first', 'next', 'first']);
});

it('rechecks a queued report after a handoff and keeps the existing report on hold', async () => {
  const { notes, handoff } = await assignedNote();
  let start!: () => void;
  let unblock!: () => void;
  const entered = new Promise<void>(resolve => { start = resolve; });
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  const change = notes.assignmentChange(root.id, async () => {
    start();
    await gate;
    handoff();
  });
  await entered;
  const replies: string[] = [];
  const queued = notes.submitWithNote(() => worker, { delegationId: 'delegation', workId: 'first', workNoteRevision: 1 },
    () => replies.push('stale'));
  unblock();
  await expect(queued).rejects.toThrow('Re-read');
  await change;
  expect(replies).toEqual([]);
});

it('rechecks assigned Notes before committing whole-root removal', async () => {
  let assigned = false;
  const notes = createRootNotesService(data, () => projects, undefined, {
    current: () => undefined, hasActiveInRoot: id => id === root.id && assigned, submittedNote: () => undefined,
  });
  const cleanup = createRootNotesCleanup(data, notes, async () => {});
  await cleanup.prepareRemoval([root, child], projects);
  assigned = true;
  const commit = vi.fn();
  await expect(cleanup.commitRemoval([root, child], commit)).rejects.toThrow('Release assigned notes');
  expect(commit).not.toHaveBeenCalled();
  assigned = false;
  await cleanup.commitRemoval([root, child], commit);
  expect(commit).toHaveBeenCalledOnce();
});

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
  expect(await service.withTrash(child.id, (rootId, store) => store.listTrash(rootId)))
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
