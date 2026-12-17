import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { developmentGrants } from '@shared/autopilot';
import { AutopilotTasks } from './autopilot-tasks';

const parent = { projectId: 'base', agentViewId: 'owner' };
const other = { ...parent, agentViewId: 'other' };
const worker = { projectId: 'child', agentViewId: 'view', delegationId: 'original', label: 'A' };
describe('Autopilot task authority', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-task-'));
    file = path.join(dir, 'tasks.json');
  });
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('starts empty without creating a missing file', () => {
    expect(new AutopilotTasks(file).list()).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('keeps round snapshots and one assignment across restart, then allows a different worker to take over', () => {
    const store = new AutopilotTasks(file);
    const first = store.create(parent, 'A', developmentGrants(), worker);
    const second = { ...worker, projectId: 'second', delegationId: 'second' };
    store.add(first, second);
    const selection = { rootId: 'base', workNote: { id: 'work', revision: 2 }, referenceNotes: [{ id: 'context', revision: 1 }] };
    store.recordWork(worker, worker.delegationId, 'round-1', selection);
    store.recordWork(worker, worker.delegationId, 'round-2', {
      ...selection, workNote: { id: 'work', revision: 3 },
    });
    store.recordWork(worker, worker.delegationId, 'round-3');
    expect(() => store.recordWork(second, second.delegationId, 'exclusive', selection)).toThrow('already assigned');
    expect(store.noteAssignment('base', 'context')).toBeUndefined();

    const reopened = new AutopilotTasks(file);
    expect(reopened.noteAssignment('base', 'work')).toMatchObject({ assignmentId: 'round-1', worker: { agentViewId: worker.agentViewId } });
    expect(reopened.noteRound(worker.delegationId, 'round-1')).toMatchObject(selection);
    expect(reopened.noteRound(worker.delegationId, 'round-2')?.workNote.revision).toBe(3);
    expect(reopened.currentNoteRounds('base').map(round => round.workId)).toEqual(['round-2']);
    reopened.releaseWorker(reopened.get(first), worker.delegationId);
    expect(reopened.noteAssignment('base', 'work')).toBeUndefined();
    reopened.resume(first);
    reopened.recordWork(second, second.delegationId, 'round-4', selection);
    expect(reopened.noteAssignment('base', 'work')).toMatchObject({ assignmentId: 'round-4', worker: { projectId: second.projectId } });
    expect(reopened.noteRound(worker.delegationId, 'round-1')).toMatchObject(selection);
    expect(reopened.currentNoteRounds('base').map(round => round.workId)).toEqual(['round-4']);
  });

  it('preserves a prior assignment on follow-up failure and releases a definitively undelivered first round', () => {
    const store = new AutopilotTasks(file);
    store.create(parent, 'A', developmentGrants(), worker);
    const selection = { rootId: 'base', workNote: { id: 'work', revision: 1 }, referenceNotes: [] };
    store.recordWork(worker, worker.delegationId, 'first', selection);
    store.rollbackUndeliveredNote(worker.delegationId, 'first');
    expect(store.noteAssignment('base', 'work')).toBeUndefined();
    store.recordWork(worker, worker.delegationId, 'retry', selection);
    store.recordWork(worker, worker.delegationId, 'follow-up', selection);
    store.rollbackUndeliveredNote(worker.delegationId, 'first');
    store.rollbackUndeliveredNote(worker.delegationId, 'follow-up');
    expect(store.noteAssignment('base', 'work')).toMatchObject({ assignmentId: 'retry' });
  });

  it('preserves a pending acceptance across restart and rejects release while Done is being reconciled', () => {
    const store = new AutopilotTasks(file);
    const taskId = store.create(parent, 'A', developmentGrants(), worker);
    store.recordWork(worker, worker.delegationId, 'first', {
      rootId: 'base', workNote: { id: 'work', revision: 5 }, referenceNotes: [],
    });
    store.changeNoteAssignment(store.noteAssignment('base', 'work')!, 6);
    const restarted = new AutopilotTasks(file);
    const pending = restarted.noteAssignment('base', 'work')!;
    expect(pending.acceptingRevision).toBe(6);
    expect(() => restarted.end(taskId)).toThrow('pending Work Note acceptance');
    expect(() => restarted.releaseWorker(restarted.get(taskId), worker.delegationId)).toThrow('pending Work Note acceptance');
    restarted.changeNoteAssignment(pending);
    restarted.end(taskId);
    expect(new AutopilotTasks(file).noteAssignments('base')).toEqual([]);
  });

  it('reads an unversioned task state and wraps it only on the next save', () => {
    const grants = developmentGrants();
    const state = {
      version: 2,
      parents: [{ parent, grants }],
      tasks: [{ id: 'a', goal: 'A', parent, workers: [worker] }],
      released: [other],
    };
    const before = JSON.stringify(state, null, 2);
    fs.writeFileSync(file, before);
    const store = new AutopilotTasks(file);
    expect(store.get('a')).toEqual(state.tasks[0]);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);

    store.edit(parent, grants);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ schemaVersion: 2, state });
    expect(new AutopilotTasks(file).list()).toEqual(store.list());
    expect(fs.readdirSync(dir)).toEqual([path.basename(file)]);
  });

  it.each([
    ['future schema', '{"schemaVersion":42,"state":{}}', /unsupported schema version 42/],
    ['malformed JSON', '{', /JSON|property name/i],
  ] as const)('preserves the file on read and write failure for %s', (_label, before, error) => {
    const store = new AutopilotTasks(file);
    const id = store.create(parent, 'A', developmentGrants(), worker);
    fs.writeFileSync(file, before);
    expect(() => new AutopilotTasks(file)).toThrow(error);
    expect(() => store.end(id)).toThrow(error);
    expect(store.get(id).workers).toEqual([worker]);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('keeps grants bound to the parent and requires manual resume on every restart', () => {
    const store = new AutopilotTasks(file);
    const grants = { ...developmentGrants('main'), merge: true };
    const id = store.create(parent, 'Resolve A', grants, worker);
    store.recordWork(worker, worker.delegationId, 'round-2');
    expect(() => store.require(id, other, 'merge')).toThrow();
    expect(() => store.require(id, parent, 'close')).toThrow('permission');
    expect(() => store.create(other, 'Take A', grants, worker)).toThrow();
    const restart = new AutopilotTasks(file);
    expect(restart.worker(worker)?.workers[0].workIds).toEqual(['round-2']);
    expect(() => restart.require(id, parent, 'merge')).toThrow('resume');
    restart.resume(id);
    restart.edit(parent, { ...grants, merge: false, close: true });
    expect(() => restart.require(id, parent, 'merge')).toThrow('permission');
    expect(restart.require(id, parent, 'close').goal).toBe('Resolve A');
    restart.detach(worker.delegationId);
    expect(restart.require(id, parent).workers).toEqual([]);
    restart.end(id);
    expect(new AutopilotTasks(file).list()).toEqual([]);
    expect(new AutopilotTasks(file).permissions(parent)).toEqual({ ...grants, merge: false, close: true });
  });
  it('shares the latest grants across tasks, including after release of the last worker', () => {
    const store = new AutopilotTasks(file);
    const a = store.create(parent, 'A', developmentGrants('main'), worker);
    store.edit(parent, { ...developmentGrants('main'), merge: true });
    const b = store.create(parent, 'B', developmentGrants('other'), { ...worker, projectId: 'b', delegationId: 'b' });
    expect(store.require(b, parent, 'merge').goal).toBe('B');
    expect(store.permissions(other)).toEqual(developmentGrants());
    store.detach(worker.delegationId, true);
    store.detach('b', true);
    expect(store.require(a, parent, 'merge').workers).toEqual([]);
    store.edit(parent, developmentGrants());
    for (const id of [a, b]) expect(() => store.require(id, parent, 'merge')).toThrow('permission');
  });
  it('upgrades legacy assignments and release history without extending task grants to the parent', () => {
    const grants = { ...developmentGrants('main'), merge: true, create: true };
    fs.writeFileSync(file, JSON.stringify({ version: 1, released: [other], tasks: [
      { id: 'a', goal: 'original', parent, grants, workers: [{ ...worker, workIds: ['work'] }] },
      { id: 'b', goal: 'another', parent, grants: { ...grants, close: true }, workers: [] },
    ] }));
    const before = fs.readFileSync(file, 'utf8');
    const store = new AutopilotTasks(file);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(store.list().map(t => [t.id, t.active])).toEqual([['a', false]]);
    expect(store.get('a').workers[0].workIds).toEqual(['work']);
    expect(store.needsSelection(other)).toBe(true);
    expect(store.owners()).toEqual([{ parent, grants: developmentGrants() }]);
    expect(new AutopilotTasks(file).owners()).toEqual(store.owners());
  });
  it('requires fresh selection to reattach a released worker, even to another active task', () => {
    const store = new AutopilotTasks(file);
    const id = store.create(parent, 'A', developmentGrants(), worker);
    const another = store.create(other, 'B', developmentGrants(), { ...worker, projectId: 'second', delegationId: 'second' });
    store.end(id);
    expect(store.needsSelection(worker)).toBe(true);
    expect(() => store.add(another, worker)).toThrow('fresh takeover');
    store.add(another, { ...worker, delegationId: 'new' }, true);
    expect(store.needsSelection(worker)).toBe(false);
    expect(() => store.recordWork(worker, 'original', 'stale')).toThrow('changed');
  });
  it('retires empty saved tasks without losing grants, release consent or resumable workers', () => {
    const store = new AutopilotTasks(file);
    const grants = { ...developmentGrants('main'), close: true };
    const empty = store.create(parent, 'Released', grants, worker);
    store.detach(worker.delegationId, true);
    const retained = store.create(parent, 'Pending', grants, { ...worker, projectId: 'second', delegationId: 'second' });
    expect(store.require(empty, parent).workers).toEqual([]);
    const restarted = new AutopilotTasks(file);
    expect(restarted.list().map(t => [t.id, t.active])).toEqual([[retained, false]]);
    expect(restarted.permissions(parent)).toEqual(grants);
    expect(restarted.needsSelection(worker)).toBe(true);
    restarted.edit(parent, grants);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).state.tasks.map((t: { id: string }) => t.id)).toEqual([retained]);
  });
  it('rejects malformed authority and never publishes a permission change that failed to save', () => {
    const store = new AutopilotTasks(file);
    const id = store.create(parent, 'A', developmentGrants(), worker);
    expect(() => store.edit(parent, { ...developmentGrants(), merge: true })).toThrow();
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('test rename failure'); });
    expect(() => store.edit(parent, { ...developmentGrants('main'), merge: true })).toThrow();
    expect(() => store.require(id, parent, 'merge')).toThrow('permission');
    fs.writeFileSync(file, '{}');
    expect(() => new AutopilotTasks(file)).toThrow();
  });
  it('keeps other workers and retires only the successfully closed final worker, idempotently', () => {
    const store = new AutopilotTasks(file);
    const id = store.create(parent, 'Two workers', developmentGrants(), worker);
    store.add(id, { ...worker, projectId: 'second', delegationId: 'second' });
    store.completeClose(worker.delegationId);
    store.completeClose(worker.delegationId);
    expect(store.require(id, parent).workers.map(w => w.delegationId)).toEqual(['second']);
    const failure = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('test rename failure'); });
    expect(() => store.completeClose('second')).toThrow();
    expect(store.require(id, parent).workers).toHaveLength(1);
    expect(failure).toHaveBeenCalledOnce();
    store.completeClose('second');
    store.completeClose('second');
    expect(store.list()).toEqual([]);
    expect(new AutopilotTasks(file).list()).toEqual([]);
  });
  it('retires empty tasks in memory on restart without writing', () => {
    const store = new AutopilotTasks(file);
    store.create(parent, 'Released', developmentGrants(), worker);
    store.detach(worker.delegationId, true);
    const before = fs.readFileSync(file, 'utf8');
    const rename = vi.spyOn(fs, 'renameSync');
    expect(new AutopilotTasks(file).list()).toEqual([]);
    expect(rename).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });
});
