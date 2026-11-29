import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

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
    const store = new AutopilotTasks(file);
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
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).tasks.map((t: { id: string }) => t.id)).toEqual([retained]);
  });
  it('rejects malformed authority and never publishes a permission change that failed to save', () => {
    const store = new AutopilotTasks(file);
    const id = store.create(parent, 'A', developmentGrants(), worker);
    expect(() => store.edit(parent, { ...developmentGrants(), merge: true })).toThrow();
    fs.mkdirSync(file + '.tmp');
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
    fs.mkdirSync(file + '.tmp');
    expect(() => store.completeClose('second')).toThrow();
    expect(store.require(id, parent).workers).toHaveLength(1);
    fs.rmdirSync(file + '.tmp');
    store.completeClose('second');
    store.completeClose('second');
    expect(store.list()).toEqual([]);
    expect(new AutopilotTasks(file).list()).toEqual([]);
  });
  it('fails visibly when startup cannot persist empty-task retirement', () => {
    const store = new AutopilotTasks(file);
    store.create(parent, 'Released', developmentGrants(), worker);
    store.detach(worker.delegationId, true);
    const before = fs.readFileSync(file, 'utf8');
    fs.mkdirSync(file + '.tmp');
    expect(() => new AutopilotTasks(file)).toThrow();
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });
});
