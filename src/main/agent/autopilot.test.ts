import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AUTOPILOT, AUTOPILOT_WORKER_ROLE, developmentGrants, type TaskControl } from '@shared/autopilot';
import { ANTIGRAVITY_PROVIDER, CLAUDE_PROVIDER } from '@shared/agent-providers';
import { type DelegationView } from '@shared/agent-delegation';
import { createDelegationService } from './delegation';

const mocks = vi.hoisted(() => ({
  getPath: vi.fn(), handle: vi.fn(), get: vi.fn(), getAll: vi.fn(), add: vi.fn(), addGit: vi.fn(), migrate: vi.fn(), lifecycle: vi.fn(), merge: vi.fn(), close: vi.fn(),
  isMainWindowFrame: vi.fn(),
}));
vi.mock('electron', () => ({ app: { getPath: mocks.getPath }, ipcMain: { handle: mocks.handle } }));
vi.mock('../ipc/main-frame', () => ({ isMainWindowFrame: mocks.isMainWindowFrame }));
vi.mock('../projects/repository-provider', () => ({ getProjectsRepository: () => ({ get: mocks.get, getAll: mocks.getAll, add: mocks.add }) }));
vi.mock('../worktree/add', () => ({ addGitWorktree: mocks.addGit }));
vi.mock('../worktree/merge-service', () => ({ mergeWorktreeProject: mocks.merge }));
vi.mock('../worktree/autopilot-close', () => ({ closeIntegratedWorker: mocks.close }));
vi.mock('../worktree/note-migration', () => ({ migrateFeatureNotes: mocks.migrate }));
vi.mock('../worktree/feature-notes', () => ({ listFeatureNotes: async () => ({ ok: true, notes: [{ path: 'notes/B.md' }] }) }));
vi.mock('../worktree/reconcile', () => ({ setWorktreeLifecycle: mocks.lifecycle, inspectWorktreeSource: vi.fn() }));
vi.mock('../connector', () => ({ createConnector: () => ({}) }));
import { createAutopilot } from './autopilot';
import { getRootNotes } from '../records/root-notes';

const parent: DelegationView = {
  projectId: 'base', agentViewId: 'parent', tabId: 'parent-tab', displayName: 'Parent', projectName: 'Base',
  cwd: '/base', worktree: false, available: true, provider: CLAUDE_PROVIDER,
};
const worker = { ...parent, projectId: 'first', agentViewId: 'worker', tabId: 'worker-tab', worktree: true };
const project = { id: 'base', name: 'Base', cwd: '/base', featureNoteDir: 'notes', agentViews: { parent: { provider: CLAUDE_PROVIDER } } };
const child = { ...project, id: 'first', parentProjectId: project.id, worktreeBranch: 'first', cwd: '/first',
  defaultTabs: [{ kind: 'agent', sessionId: 'worker' }], agentViews: { worker: { provider: CLAUDE_PROVIDER } } };
let directory: string;

beforeEach(() => {
  vi.resetAllMocks();
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-autopilot-'));
  mocks.getPath.mockReturnValue(directory);
  mocks.get.mockImplementation(id => id === project.id ? project : id === child.id ? child : undefined);
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

function setup(views = () => [parent, worker], retryInitialization?: (view: DelegationView) => Promise<void>) {
  const deliver = vi.fn().mockResolvedValue({ state: 'received' });
  const input = vi.fn().mockResolvedValue(undefined);
  const service = createDelegationService({ views, deliver, changed: () => {}, mintId: () => crypto.randomUUID(),
    recordWork: (ref, id, workId, notes, check) => runtime.recordWork(ref, id, workId, notes, check),
    requireActiveTask: (caller, target): void => runtime.requireActiveTask(caller, target) });
  const runtime = createAutopilot({ views, input, service, window: () => null, retryInitialization });
  return { runtime, input, deliver, service };
}

it('dispatches a manual handoff with a Work Note and no legacy files', async () => {
  mocks.getAll.mockReturnValue([{ ...project, parentProjectId: null }, child]);
  const note = await getRootNotes().createUser(project.id, { title: 'Work', body: 'New Notes' });
  const { runtime, deliver } = setup();
  const workNote = { id: note.id, revision: note.revision };
  await runtime.handoff({ parent, childProjectId: child.id, notePaths: [], workNote, startupText: 'Begin' });
  expect(deliver.mock.calls[0][1].content).toContain(`Work Note: ${note.id}`);
  expect(runtime.noteAssignment(project.id, note.id)?.worker.agentViewId).toBe(worker.agentViewId);
  expect(mocks.migrate).not.toHaveBeenCalled();
});

it('restores the same relationship after the owning parent reconnects', async () => {
  let views = [parent, worker];
  const { runtime, service, deliver } = setup(() => views);
  await runtime.handoff({ parent, childProjectId: child.id, notePaths: ['notes/A.md'], startupText: 'Initial task' });
  const id = runtime.list(parent).tasks[0].workers[0].delegationId;
  expect(service.prepareClose([parent.tabId], false, true)).toBe(true);
  runtime.closed([parent], true);
  views = [worker];
  expect(runtime.list(parent).tasks[0]).toMatchObject({ active: false, workers: [expect.objectContaining({ delegationId: id })] });
  expect(service.snapshots()[0].autopilot?.ended).toBe(true);

  const other = { ...parent, agentViewId: 'other' };
  views = [other, worker];
  await runtime.ready(other);
  expect(runtime.list(parent).tasks[0].active).toBe(false);

  const reconnected = { ...parent, tabId: 'new-parent-tab' };
  views = [reconnected, { ...worker, running: true }];
  await Promise.all([runtime.ready(reconnected), runtime.ready(reconnected)]);
  expect(runtime.list(parent).tasks[0]).toMatchObject({ active: true, workers: [{ delegationId: id, execution: 'running' }] });
  expect(service.snapshots()).toHaveLength(1);
  expect(service.snapshots()[0].autopilot?.ended).toBe(false);
  await expect(service.send(reconnected, id, 'While running')).rejects.toThrow();
  expect(deliver).toHaveBeenCalledTimes(1);
});

for (const action of ['release', 'end'] as const) {
  it(`respects explicit ${action} while the parent is disconnected`, async () => {
    let views = [parent, worker];
    const { runtime, service, deliver } = setup(() => views);
    await runtime.handoff({ parent, childProjectId: child.id, notePaths: ['notes/A.md'], startupText: null });
    const [task] = runtime.list(parent).tasks;
    const id = task.workers[0].delegationId;
    runtime.closed([parent], true);
    views = [worker];
    // The worker project may also disconnect during the parent's absence.
    expect(service.prepareClose([worker.tabId], false, true)).toBe(true);
    runtime.closed([worker], true);
    expect(runtime.list(parent).tasks[0].workers).toHaveLength(1);
    if (action === 'release') {
      runtime.detach(id);
      service.stop(id);
    } else {
      runtime.register();
      const control = mocks.handle.mock.calls.find(([channel]) => channel === AUTOPILOT.IPC.CONTROL)![1];
      await control(null, { kind: AUTOPILOT.CONTROL.END, taskId: task.id });
    }
    views = [{ ...parent, tabId: 'new-parent-tab' }, worker];
    await runtime.ready(views[0]);
    expect(runtime.list(parent).tasks).toEqual(action === 'end' ? [] : [expect.objectContaining({ active: false, workers: [] })]);
    expect(service.snapshots()[0].autopilot?.ended).toBe(true);
    expect(deliver).not.toHaveBeenCalled();
  });
}

for (const resumeDuringConfirmation of [false, true]) {
  it(`releases the confirmed saved binding only (resumed during confirmation=${resumeDuringConfirmation})`, async () => {
    const beforeRestart = setup();
    await beforeRestart.runtime.handoff({
      parent, childProjectId: child.id, notePaths: ['notes/A.md'], startupText: null,
      grants: { ...developmentGrants(), attach: true },
    });
    const [task] = beforeRestart.runtime.list(parent).tasks;
    const [{ delegationId }] = task.workers;
    const { runtime, service, input, deliver } = setup();
    runtime.register();
    const control = mocks.handle.mock.calls.find(([channel]) => channel === AUTOPILOT.IPC.CONTROL)![1];
    const request = { kind: AUTOPILOT.CONTROL.RELEASE_WORKER, parent, taskId: task.id, delegationId } satisfies TaskControl;
    await expect(control(null, request)).rejects.toThrow('Shelf window');
    mocks.isMainWindowFrame.mockReturnValue(true);
    await expect(control(null, { ...request, parent: { ...parent, agentViewId: 'other' } })).rejects.toThrow('owner');
    await expect(control(null, { ...request, delegationId: 'other' })).rejects.toThrow('assignment');
    expect(runtime.list(parent).tasks[0].workers).toEqual(task.workers);

    if (resumeDuringConfirmation) {
      await control(null, { kind: AUTOPILOT.CONTROL.RESUME, taskId: task.id });
      service.submit(worker, delegationId, 'Pending report');
      const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('test rename failure'); });
      try {
        await expect(control(null, request)).rejects.toThrow('test rename failure');
      } finally {
        rename.mockRestore();
      }
      expect(runtime.occupied(worker)).toBe(true);
      expect(service.snapshots()[0].autopilot).toMatchObject({ ended: false, reports: [{ summary: 'Pending report' }] });
      input.mockClear();
      deliver.mockClear();
    }
    await control(null, request);
    expect(runtime.occupied(worker)).toBe(false);
    expect(runtime.needsConsent(parent, task.id, worker)).toBe(true);
    expect(input).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
    if (resumeDuringConfirmation) {
      expect(service.snapshots()[0].autopilot).toMatchObject({ ended: true, reports: [{ summary: 'Pending report' }] });
    } else {
      expect(service.snapshots()).toEqual([]);
      expect(runtime.list(parent).tasks).toEqual([]);
    }
    service.select(parent, worker);
    const replacement = await runtime.attach(parent, resumeDuringConfirmation ? task.id : undefined, worker, 'New assignment', () => true);
    await expect(control(null, request)).rejects.toThrow(/task no longer exists|assignment/);
    expect(runtime.list(parent).tasks.find(t => t.workers.length)?.workers[0].delegationId).toBe(replacement.delegationId);
  });
}

for (const failure of [false, true]) {
  it(`retires the final worker only after full close succeeds (failure=${failure})`, async () => {
    const { runtime, service } = setup();
    const grants = { ...developmentGrants('main'), close: true };
    await runtime.handoff({ parent, childProjectId: child.id, notePaths: ['notes/A.md'], startupText: null, grants });
    const [task] = runtime.list(parent).tasks;
    const id = task.workers[0].delegationId;
    service.submit(worker, id, 'Pending report');
    mocks.close.mockImplementation(async () => {
      runtime.closed([worker]);
      runtime.closed([worker]);
      expect(runtime.list(parent).tasks[0].workers).toHaveLength(1);
      if (failure) throw new Error('branch cleanup failed');
      return { closed: true };
    });
    const result = runtime.integrate(parent, task.id, id, 'close', () => true);
    if (failure) await expect(result).rejects.toThrow('branch cleanup failed');
    else await expect(result).resolves.toEqual({ closed: true });
    expect(runtime.list(parent).tasks).toHaveLength(failure ? 1 : 0);
    expect(setup().runtime.list(parent).tasks).toHaveLength(failure ? 1 : 0);
    expect(runtime.list(parent).grants).toEqual(grants);
    expect(service.listReports(parent).reports).toHaveLength(1);
  });
}

for (const route of ['no task / legacy start adapter', 'task with one-off consent', 'task with attach grant'] as const) {
  for (const role of ['parent', 'worker'] as const) {
    it(`delivers once and queues a report with an Antigravity ${role} through ${route}`, async () => {
      const caller = { ...parent }, target = { ...worker };
      (role === 'parent' ? caller : target).provider = ANTIGRAVITY_PROVIDER;
      const seed = { ...worker, projectId: 'seed', agentViewId: 'seed-view', tabId: 'seed-tab' };
      const seedProject = { ...child, id: seed.projectId, defaultTabs: [{ kind: 'agent', sessionId: seed.agentViewId }],
        agentViews: { [seed.agentViewId]: { provider: CLAUDE_PROVIDER } } };
      mocks.get.mockImplementation(id => id === project.id ? project : id === seed.projectId ? seedProject : child);
      const { runtime, service, deliver } = setup(() => [caller, target, seed]);
      let taskId: string | undefined;
      if (route !== 'no task / legacy start adapter') {
        await runtime.handoff({ parent: caller, childProjectId: seed.projectId, notePaths: ['notes/A.md'], startupText: null,
          grants: { ...developmentGrants(), attach: route === 'task with attach grant' } });
        taskId = runtime.list(caller).tasks[0].id;
      }
      if (route !== 'task with attach grant') {
        await expect(runtime.attach(caller, taskId, target, 'Premature', () => true)).rejects.toThrow('Select this worker');
        service.select(caller, target);
      }
      const result = await runtime.attach(caller, taskId, target, 'First assignment', () => true);
      await Promise.all([service.ready(target), service.ready(target)]);
      expect(deliver.mock.calls.filter(([view]) => view.agentViewId === target.agentViewId)).toHaveLength(1);
      service.submit(target, result.delegationId, 'Finished', result.activeWorkId);
      expect(service.listReports(caller).reports).toHaveLength(1);
    });
  }
}

it('starts a selected worker as Autopilot without a task or global attach grant', async () => {
  const { runtime, service, deliver } = setup();
  await expect(runtime.attach(parent, undefined, worker, 'Do A', () => true)).rejects.toThrow('Select this worker');
  service.select(parent, worker);
  const result = await runtime.attach(parent, undefined, worker, 'Do A', () => true);
  expect(runtime.list(parent)).toMatchObject({ grants: developmentGrants(), tasks: [{ active: true, workers: [{ delegationId: result.delegationId }] }] });
  expect(service.snapshots()[0].autopilot).toBeDefined();
  expect(deliver).toHaveBeenCalledTimes(1);
  await service.ready(worker);
  expect(deliver).toHaveBeenCalledTimes(1);
  service.submit(worker, result.delegationId, 'Done', result.activeWorkId);
  expect(service.listReports(parent).reports).toHaveLength(1);
});

it('resumes a saved Antigravity parent and worker without replaying the assignment', async () => {
  const caller = { ...parent, provider: ANTIGRAVITY_PROVIDER };
  const target = { ...worker, provider: ANTIGRAVITY_PROVIDER };
  const savedParent = { ...project, agentViews: { parent: { provider: ANTIGRAVITY_PROVIDER } } };
  const savedChild = { ...child, agentViews: { worker: { provider: ANTIGRAVITY_PROVIDER } } };
  mocks.get.mockImplementation(id => id === project.id ? savedParent : id === child.id ? savedChild : undefined);
  const beforeRestart = setup(() => [caller, target]);
  await beforeRestart.runtime.handoff({ parent: caller, childProjectId: child.id, notePaths: ['notes/A.md'] });
  expect(beforeRestart.deliver).toHaveBeenCalledTimes(1);
  const [task] = beforeRestart.runtime.list(caller).tasks;

  const { runtime, service, input, deliver } = setup(() => [caller, target]);
  expect(runtime.list(caller).tasks[0].active).toBe(false);
  runtime.register();
  const control = mocks.handle.mock.calls.find(([channel]) => channel === AUTOPILOT.IPC.CONTROL)![1];
  await control(null, { kind: AUTOPILOT.CONTROL.RESUME, taskId: task.id } satisfies TaskControl);
  expect(runtime.list(caller).tasks[0].active).toBe(true);
  expect(service.snapshots()[0]).toMatchObject({ main: caller, spike: target });
  expect(input).toHaveBeenCalledExactlyOnceWith(caller, expect.stringContaining('Task resumed'), {
    label: 'Autopilot', subtitle: `Task resumed — ${task.goal}`, body: { content: task.goal },
  });
  expect(deliver).not.toHaveBeenCalled();
});

it('reserves a taskless worker with failed initialization and delivers its retained assignment once it becomes ready', async () => {
  const target = { ...worker, available: false, initError: 'Child Agent requires authentication' };
  const { runtime, service, deliver } = setup(() => [parent, target]);
  service.select(parent, target);
  const result = await runtime.attach(parent, undefined, target, 'Held first task', () => true);
  expect(result.available).toBe(false);
  service.initFailure(target, target.initError);
  expect(service.listReports(parent).reports).toHaveLength(1);
  expect(deliver.mock.calls.map(([view]) => view.agentViewId)).toEqual([parent.agentViewId]);
  target.available = true;
  await Promise.all([service.ready(target), service.ready(target)]);
  expect(deliver.mock.calls.map(([view]) => view.agentViewId)).toEqual([parent.agentViewId, target.agentViewId]);
  expect(deliver.mock.calls[1][1].content).toContain('Held first task');
});

it('rejects cross-project takeover and requires fresh selection after release', async () => {
  const { runtime, service } = setup();
  service.select(parent, worker);
  const first = await runtime.attach(parent, undefined, worker, 'Do A', () => true);
  runtime.detach(first.delegationId);
  service.stop(first.delegationId);
  await expect(runtime.attach(parent, undefined, worker, 'Do B', () => true)).rejects.toThrow('Select this worker');
  service.select(parent, worker);
  mocks.get.mockImplementation(id => id === project.id ? project : { ...child, parentProjectId: 'another' });
  await expect(runtime.attach(parent, undefined, worker, 'Do B', () => true)).rejects.toThrow('outside this project');
  expect(runtime.list(parent).tasks[0].workers).toEqual([]);
});

it('one-worker consent joins an active task without enabling global attach; recovery restores the task without expanding grants', async () => {
  const second = { ...worker, projectId: 'second', agentViewId: 'second-worker', tabId: 'second-tab' };
  const savedSecond = { ...child, id: second.projectId, defaultTabs: [{ kind: 'agent', sessionId: second.agentViewId }], agentViews: { [second.agentViewId]: { provider: CLAUDE_PROVIDER } } };
  mocks.get.mockImplementation(id => id === project.id ? project : id === child.id ? child : savedSecond);
  const { runtime, service, deliver } = setup(() => [parent, worker, second]);
  await runtime.handoff({ parent, childProjectId: child.id, notePaths: ['notes/A.md'], startupText: null });
  const task = runtime.list(parent).tasks[0];
  await expect(runtime.attach(parent, task.id, second, 'Next', () => true)).rejects.toThrow('Select');
  service.select(parent, second);
  await runtime.attach(parent, task.id, second, 'Next', () => true);
  expect(runtime.list(parent).tasks[0].workers).toHaveLength(2);
  expect(runtime.list(parent).grants.attach).toBe(false);
  expect(deliver).toHaveBeenCalledTimes(1);
  const restarted = setup(() => [parent, worker, second]);
  await expect(restarted.runtime.attach(parent, task.id, second, 'Replay', () => true))
    .resolves.toMatchObject({ available: true, delivery: null, recovered: true, needsDispatch: false });
  expect(restarted.runtime.list(parent).tasks[0].active).toBe(true);
  expect(restarted.runtime.list(parent).grants.attach).toBe(false);
  expect(restarted.deliver).not.toHaveBeenCalled();
});

it('rechecks running state and channel after approval without dispatching', async () => {
  let running = false;
  const { runtime, service, deliver } = setup(() => [parent, { ...worker, running }]);
  service.select(parent, worker);
  running = true;
  await expect(runtime.attach(parent, undefined, worker, 'Next', () => true)).rejects.toThrow('running');
  running = false;
  service.select(parent, worker);
  await expect(runtime.attach(parent, undefined, worker, 'Next', () => false)).rejects.toThrow('channel closed');
  expect(deliver).not.toHaveBeenCalled();
  expect(runtime.list(parent).tasks).toEqual([]);
});

it('retains a registered worktree in the catalog while its open session reports the checkout unavailable', () => {
  mocks.getAll.mockReturnValue([project, child]);
  const { runtime } = setup(() => [parent, { ...worker, worktree: false, available: false }]);
  expect(runtime.catalog()).toMatchObject([{ projectId: child.id, worktree: true, available: false }]);
});

it('identifies a created checkout after migration fails and keeps its worker unassigned', async () => {
  const { runtime, deliver } = setup();
  await runtime.handoff({ parent, childProjectId: child.id, notePaths: ['notes/A.md'], startupText: null,
    grants: developmentGrants() });
  const [task] = runtime.list(parent).tasks;
  await expect(runtime.create(parent, task.id, 'second', 'Read B', [], () => true)).rejects.toThrow('permission required: create');
  expect(mocks.addGit).not.toHaveBeenCalled();
  mocks.get.mockImplementation(id => id === project.id ? { ...project, autopilotCreateWorktrees: true, allowedAgentProviders: [CLAUDE_PROVIDER, ANTIGRAVITY_PROVIDER] } : child);
  mocks.addGit.mockResolvedValue({ ok: true, path: '/base-second', baseBranch: 'main' });
  mocks.add.mockResolvedValue({ ...child, id: 'second', cwd: '/base-second' });
  mocks.migrate.mockRejectedValue(new Error('note copy failed'));
  await expect(runtime.create(parent, task.id, 'second', 'Read B', ['notes/B.md'], () => true))
    .rejects.toThrow(/Created second at \/base-second, but did not assign it.*note copy failed/);
  expect(runtime.list(parent).tasks[0].workers.map(w => w.projectId)).toEqual(['first']);
  expect(deliver).not.toHaveBeenCalled();
  expect(mocks.lifecycle.mock.calls).toEqual([['base', true], ['base', false]]);
});

it('rejects a missing or foreign explicit task without creating a checkout or falling back to a new task', async () => {
  const other = { ...parent, agentViewId: 'other' };
  mocks.get.mockImplementation(id => id === project.id
    ? { ...project, autopilotCreateWorktrees: true, allowedAgentProviders: [CLAUDE_PROVIDER, ANTIGRAVITY_PROVIDER], agentViews: { ...project.agentViews, other: { provider: CLAUDE_PROVIDER } } }
    : child);
  const { runtime, deliver } = setup(() => [parent, other, worker]);
  await runtime.handoff({ parent, childProjectId: child.id, notePaths: ['notes/A.md'], startupText: null });
  const [task] = runtime.list(parent).tasks;
  await expect(runtime.create(parent, 'missing', 'next', 'Continue', [], () => true)).rejects.toThrow('no longer exists');
  await expect(runtime.create(other, task.id, 'next', 'Continue', [], () => true)).rejects.toThrow('requires its active parent');
  expect(runtime.list(other).tasks).toEqual([]);
  expect(mocks.addGit).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
});

it('does not persist an empty task when the first checkout cannot migrate its notes', async () => {
  const { runtime, deliver } = setup();
  mocks.get.mockImplementation(id => id === project.id ? { ...project, autopilotCreateWorktrees: true, allowedAgentProviders: [CLAUDE_PROVIDER, ANTIGRAVITY_PROVIDER] } : child);
  mocks.addGit.mockResolvedValue({ ok: true, path: '/base-new', baseBranch: 'main' });
  mocks.add.mockResolvedValue({ ...child, id: 'new', cwd: '/base-new' });
  mocks.migrate.mockRejectedValue(new Error('note copy failed'));
  await expect(runtime.create(parent, undefined, 'new', 'Read B', ['notes/B.md'], () => true))
    .rejects.toThrow(/Created new at \/base-new, but did not assign it.*note copy failed/);
  expect(runtime.list(parent).tasks).toEqual([]);
  expect(setup().runtime.list(parent).tasks).toEqual([]);
  expect(deliver).not.toHaveBeenCalled();
});

const workerPreferenceCases = [undefined, CLAUDE_PROVIDER, ANTIGRAVITY_PROVIDER].flatMap(provider =>
  ['initial', 'changed'].map(source => ({ provider, source })));
it.each(workerPreferenceCases)('prepares an isolated worker snapshot for provider $provider ($source prefs)', async ({ provider, source }) => {
  const target = { ...worker, provider: provider ?? CLAUDE_PROVIDER };
  const { runtime } = setup(() => [parent, target]);
  mocks.get.mockImplementation(id => id === project.id ? {
    ...project, connection: { type: 'local' }, autopilotCreateWorktrees: true, allowedAgentProviders: [CLAUDE_PROVIDER, ANTIGRAVITY_PROVIDER],
    agentViews: {
      parent: { provider: CLAUDE_PROVIDER, prefs: { model: `parent-${source}`, effort: source === 'initial' ? 'low' : 'high', permissionMode: source === 'initial' ? 'plan' : 'default' } },
      other: { provider: target.provider, prefs: { model: `other-${source}`, effort: source === 'initial' ? 'max' : 'low', nativeMode: source === 'initial' ? 'plan' : 'ask' } },
    },
  } : { ...child, agentViews: { worker: { provider: target.provider } } });
  mocks.addGit.mockResolvedValue({ ok: true, path: child.cwd, baseBranch: 'main' });
  mocks.add.mockResolvedValue({ ...child, agentViews: { worker: { provider: target.provider } } });
  if (provider === ANTIGRAVITY_PROVIDER && process.platform !== 'darwin') return;
  await runtime.create(parent, undefined, 'first', 'Read B', [], () => true, { model: 'dispatch-model' }, provider);
  expect(mocks.add).toHaveBeenCalledWith(expect.objectContaining({
    defaultTabs: [expect.objectContaining({ provider: target.provider })],
  }), { provider: target.provider, role: AUTOPILOT_WORKER_ROLE, prefs: {}, pendingWorktreePrefs: { model: 'dispatch-model' } });
});

it('lists a connection error from automatic creation before the worker opens, without retrying', async () => {
  const retry = vi.fn();
  const { runtime, deliver } = setup(() => [parent], retry);
  mocks.get.mockImplementation(id => id === project.id ? { ...project, autopilotCreateWorktrees: true, allowedAgentProviders: [CLAUDE_PROVIDER, ANTIGRAVITY_PROVIDER] } : child);
  mocks.addGit.mockResolvedValue({ ok: true, path: child.cwd, baseBranch: 'main' });
  mocks.add.mockResolvedValue(child);
  await expect(runtime.create(parent, undefined, 'first', 'Read B', [], () => true)).rejects.toThrow('Shelf desktop is unavailable');
  expect(runtime.list(parent).tasks[0].workers[0]).toMatchObject({
    available: false, hasDispatchedWork: false, deliveryState: null, initError: 'Shelf desktop is unavailable',
  });
  expect(retry).not.toHaveBeenCalled();
  expect(mocks.addGit).toHaveBeenCalledTimes(1);
  expect(deliver.mock.calls.some(([view]) => view.projectId === child.id)).toBe(false);
});

it.each([
  ['unknown-provider', 'Invalid worktree agent provider'],
  [ANTIGRAVITY_PROVIDER, 'requires local macOS'],
])('rejects %s before mutating Git or the project repository', async (provider, reason) => {
  const { runtime, deliver } = setup();
  mocks.get.mockReturnValue({
    ...project, connection: { type: 'ssh' }, autopilotCreateWorktrees: true, allowedAgentProviders: [CLAUDE_PROVIDER, ANTIGRAVITY_PROVIDER],
  });
  await expect(runtime.create(parent, undefined, 'first', 'Read B', [], () => true, {}, provider)).rejects.toThrow(reason);
  expect(mocks.lifecycle).not.toHaveBeenCalled();
  expect(mocks.addGit).not.toHaveBeenCalled();
  expect(mocks.add).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
});

it('retains the new task and exposes uncertain first delivery without sending again on readiness', async () => {
  const { runtime, service, deliver } = setup();
  mocks.get.mockImplementation(id => id === project.id ? { ...project, autopilotCreateWorktrees: true, allowedAgentProviders: [CLAUDE_PROVIDER, ANTIGRAVITY_PROVIDER] } : child);
  mocks.addGit.mockResolvedValue({ ok: true, path: child.cwd, baseBranch: 'main' });
  mocks.add.mockResolvedValue(child);
  deliver.mockResolvedValue({ state: 'unknown' });
  const result = await runtime.create(parent, undefined, 'first', 'Read B', ['notes/B.md'], () => true);
  expect(result).toMatchObject({ taskId: expect.any(String), delivery: { state: 'unknown' } });
  expect(runtime.list(parent)).toMatchObject({ grants: developmentGrants(), tasks: [{ id: result.taskId, workers: [{ delegationId: result.delegationId }] }] });
  await service.ready(worker);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(deliver.mock.calls[0][1].content).toContain('Read B\nnotes/B.md');
  expect(mocks.addGit).toHaveBeenCalledTimes(1);
});

it.each([CLAUDE_PROVIDER, ANTIGRAVITY_PROVIDER])('sends %s standalone startup once and never retries uncertain delivery on reconnect', async provider => {
  const target = { ...worker, provider, available: false };
  mocks.get.mockImplementation(id => id === project.id ? project : id === child.id
    ? { ...child, agentViews: { worker: { provider } } } : undefined);
  const { runtime, input } = setup(() => [parent, target]);
  runtime.register();
  const registerStartup = mocks.handle.mock.calls.find(([name]) => name === AUTOPILOT.IPC.STARTUP)![1];
  input.mockRejectedValue(new Error('Queue confirmation timed out; delivery is unknown.'));
  await registerStartup(null, child.id, 'Read notes', ['notes/A.md', 'notes/B.md']);
  expect(input).not.toHaveBeenCalled();
  target.available = true;
  await Promise.all([runtime.ready(target), runtime.ready(target)]);
  expect(input).toHaveBeenCalledExactlyOnceWith(target, 'Read notes\nnotes/A.md\nnotes/B.md');
  expect(runtime.list(parent)).toEqual({ grants: developmentGrants(), projectAutoCreate: false, projectAutoCreateProviders: [], profiles: [], tasks: [] });
});

it.each([
  { provider: ANTIGRAVITY_PROVIDER, allowedAgentProviders: [CLAUDE_PROVIDER] },
  { provider: undefined, allowedAgentProviders: [ANTIGRAVITY_PROVIDER] },
  { provider: undefined, allowedAgentProviders: [] },
])('blocks automatic creation for provider $provider with allowlist $allowedAgentProviders', async ({ provider, allowedAgentProviders }) => {
  const { runtime } = setup();
  mocks.get.mockReturnValue({
    ...project, autopilotCreateWorktrees: true, allowedAgentProviders,
  });
  expect(runtime.list(parent)).toMatchObject({ projectAutoCreate: true, projectAutoCreateProviders: allowedAgentProviders ?? [] });
  await expect(runtime.create(parent, undefined, 'blocked', 'Continue', [], () => true, {}, provider))
    .rejects.toThrow('Allowed Agent Providers');
  expect(mocks.addGit).not.toHaveBeenCalled();
  expect(mocks.add).not.toHaveBeenCalled();
});

it('rechecks the provider allowlist immediately before Git creation', async () => {
  const { runtime } = setup();
  let allowedAgentProviders = [CLAUDE_PROVIDER];
  mocks.get.mockImplementation(id => id === project.id ? { ...project, autopilotCreateWorktrees: true, allowedAgentProviders } : child);
  mocks.addGit.mockImplementation(async (_request, check) => {
    allowedAgentProviders = [];
    check();
  });
  await expect(runtime.create(parent, undefined, 'blocked', 'Continue', [], () => true))
    .rejects.toThrow('Allowed Agent Providers');
  expect(mocks.add).not.toHaveBeenCalled();
});

it('rechecks parent grants at Git mutation and checks project creation independently of a previous list result', async () => {
  const { runtime, input } = setup();
  runtime.register();
  const update = mocks.handle.mock.calls.find(([channel]) => channel === AUTOPILOT.IPC.CONTROL)![1];
  const grants = { ...developmentGrants('main'), merge: true };
  let enableCreate = true;
  mocks.get.mockImplementation(id => id === project.id ? { ...project, autopilotCreateWorktrees: enableCreate, allowedAgentProviders: [CLAUDE_PROVIDER] } : child);
  const other = { ...parent, agentViewId: 'another' };
  expect(runtime.list(other)).toEqual({ tasks: [], grants: developmentGrants(), projectAutoCreate: true, projectAutoCreateProviders: [CLAUDE_PROVIDER], profiles: [] });
  await runtime.handoff({ parent, childProjectId: child.id, notePaths: ['notes/A.md'], startupText: null, grants });
  const listed = runtime.list(parent);
  const [task] = listed.tasks;
  expect(listed.grants.merge).toBe(true);
  expect(task).not.toHaveProperty('grants');
  expect(runtime.list(other).grants.merge).toBe(false);
  mocks.merge.mockImplementation(async (_id, _target, check) => {
    await update(null, { kind: 'permissions', parent, grants: developmentGrants('main') } satisfies TaskControl);
    check();
  });
  await expect(runtime.integrate(parent, task.id, task.workers[0].delegationId, 'merge', () => true)).rejects.toThrow('permission required: merge');
  mocks.addGit.mockImplementation(async (_request, check) => { enableCreate = false; check(); });
  await expect(runtime.create(parent, task.id, 'next', 'Continue', [], () => true)).rejects.toThrow('permission required: create');
  expect(input).not.toHaveBeenCalled();
});

it.each([undefined, '', '   '])('rejects new attachment with missing or blank content (%j)', async content => {
  mocks.getAll.mockReturnValue([project, child]);
  const { runtime, service } = setup();
  service.select(parent, worker);
  await expect(runtime.attach(parent, undefined, worker, content, () => true))
    .rejects.toThrow('Non-empty content is required for a new worktree attachment');
  expect(runtime.list(parent).tasks).toEqual([]);
  await expect(runtime.attach(parent, undefined, worker, 'Explicit assignment', () => true)).resolves.toMatchObject({ available: true });
});

it('recovers coordination after restart and dispatches the first work only on explicit send', async () => {
  const original = setup();
  await original.runtime.handoff({ parent, childProjectId: child.id, notePaths: ['notes/A.md'], startupText: null });
  const [task] = original.runtime.list(parent).tasks;
  const id = task.workers[0].delegationId;
  const target = { ...worker, running: true };
  const { runtime, service, deliver } = setup(() => [parent, target]);
  expect(runtime.needsConsent(parent, task.id, target)).toBe(false);
  await expect(runtime.attach(parent, task.id, target, undefined, () => true))
    .resolves.toMatchObject({ delegationId: id, available: true, execution: 'running', delivery: null, recovered: true, needsDispatch: true });
  expect(runtime.list(parent).tasks[0].active).toBe(true);
  await expect(service.send(parent, id, 'While running')).rejects.toThrow('busy');
  expect(service.snapshots()).toHaveLength(1);
  expect(deliver).not.toHaveBeenCalled();
  await expect(runtime.attach({ ...parent, agentViewId: 'another' }, task.id, target, 'Do not send', () => true)).rejects.toThrow();
  await expect(runtime.attach(parent, task.id, target, 'Do not send', () => false)).rejects.toThrow('Parent channel closed');
  target.running = false;
  const receipt = await service.send(parent, id, 'First assignment');
  expect(receipt).toMatchObject({ state: 'received', workId: expect.any(String) });
  await expect(runtime.attach(parent, task.id, target, undefined, () => true))
    .resolves.toMatchObject({ activeWorkId: receipt.workId, recovered: true, needsDispatch: false });
  await expect(service.send(parent, id, 'Duplicate assignment')).rejects.toThrow('busy');
  expect(deliver).toHaveBeenCalledTimes(1);
  service.intervene(id, true);
  await expect(runtime.attach(parent, task.id, target, undefined, () => true)).rejects.toThrow('User intervention');
  await expect(service.send(parent, id, 'During intervention')).rejects.toThrow('User intervention');
  service.intervene(id, false);
  runtime.detach(id);
  service.stop(id);
  await expect(runtime.attach(parent, task.id, target, undefined, () => true)).rejects.toThrow('Non-empty content');
  expect(deliver).toHaveBeenCalledTimes(1);
});

it('shares a retry of failed initialization, reports the actual failure and never dispatches the held text', async () => {
  const target = { ...worker, available: false, initError: 'Original initialization error' };
  const retry = vi.fn<(view: DelegationView) => Promise<void>>().mockImplementationOnce(async () => {
    target.initError = 'Retry initialization error';
  }).mockImplementationOnce(async () => {
    target.available = true;
    await service.ready(target);
  });
  const { runtime, service, deliver } = setup(() => [parent, target], retry);
  service.select(parent, target);
  const first = await runtime.attach(parent, undefined, target, 'Held assignment', () => true);
  const [task] = runtime.list(parent).tasks;
  expect(task.workers[0]).toMatchObject({ available: false, hasDispatchedWork: false, deliveryState: null, initError: 'Original initialization error' });
  await expect(runtime.attach(parent, 'other-task', target, 'Other task', () => true)).rejects.toThrow('already has a delegation');

  const attach = () => runtime.attach(parent, task.id, target, 'Do not send', () => true);
  const attempts = await Promise.allSettled([attach(), attach()]);
  expect(attempts).toEqual(Array(2).fill({ status: 'rejected', reason: new Error('Retry initialization error') }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(runtime.list(parent).tasks[0].workers[0].initError).toBe('Retry initialization error');
  await expect(attach()).resolves.toMatchObject({ delegationId: first.delegationId, available: true, delivery: null, recovered: true, needsDispatch: true });
  const recoveredWorker = runtime.list(parent).tasks[0].workers[0];
  expect(recoveredWorker).toMatchObject({ available: true, hasDispatchedWork: false });
  expect(recoveredWorker.initError).toBeUndefined();
  expect(retry).toHaveBeenCalledTimes(2);
  expect(deliver.mock.calls.filter(([view]) => view.agentViewId === target.agentViewId)).toHaveLength(0);
  await expect(service.send(parent, first.delegationId, 'Explicit first assignment')).resolves.toMatchObject({ state: 'received' });
  expect(deliver.mock.calls.filter(([view]) => view.agentViewId === target.agentViewId)).toHaveLength(1);
});

it('preserves the outstanding work ID and uncertain delivery when recovering a connected worker', async () => {
  const target = { ...worker };
  const { runtime, service, deliver } = setup(() => [parent, target]);
  deliver.mockResolvedValue({ state: 'unknown', error: 'Receipt timed out' });
  await runtime.handoff({ parent, childProjectId: child.id, notePaths: ['notes/A.md'] });
  const [task] = runtime.list(parent).tasks;
  const id = task.workers[0].delegationId;
  const [status] = service.status(parent, id);
  expect(status.activeWorkId).toBeDefined();
  expect(status.delivery).toEqual({ state: 'unknown', error: 'Receipt timed out' });
  expect(task.workers[0]).toMatchObject({ hasDispatchedWork: true, deliveryState: 'unknown' });
  target.available = false;
  expect(runtime.list(parent).tasks[0].workers[0]).toMatchObject({ available: false, execution: 'unknown', hasDispatchedWork: true, deliveryState: 'unknown' });
  target.available = true;
  await expect(runtime.attach(parent, task.id, worker, 'Do not resend', () => true))
    .resolves.toEqual({ ...status, recovered: true, needsDispatch: false });
  expect(deliver).toHaveBeenCalledTimes(1);
});

it('discovers worker profiles and resolves a named profile before creating a worktree', async () => {
  const { getSettings, setSettings } = await import('../app-state');
  const settings = getSettings();
  const profiles: NonNullable<ReturnType<typeof getSettings>['agentProfiles']> = [
    { id: 'worker', name: 'Implement', provider: CLAUDE_PROVIDER, model: 'profile-model', effort: 'high', worker: true, consultant: false },
    { id: 'review', name: 'Review', provider: CLAUDE_PROVIDER, worker: false, consultant: true },
    { id: 'other', name: 'Other', provider: ANTIGRAVITY_PROVIDER, worker: true, consultant: false },
  ];
  let enabled = false;
  mocks.get.mockImplementation(id => id === project.id ? {
    ...project, connection: { type: 'local' }, autopilotCreateWorktrees: enabled, allowedAgentProviders: [CLAUDE_PROVIDER],
  } : child);
  const { runtime } = setup();
  setSettings({ ...settings, agentProfiles: profiles });
  try {
    expect(runtime.list(parent).profiles).toEqual([]);
    enabled = true;
    expect(runtime.list(parent).profiles).toEqual([
      { name: 'Implement', provider: CLAUDE_PROVIDER, model: 'profile-model', effort: 'high' },
    ]);
    await expect(runtime.create(parent, undefined, 'first', 'Implement', [], () => true, {}, undefined, 'Review')).rejects.toThrow('worker role');
    await expect(runtime.create(parent, undefined, 'first', 'Implement', [], () => true, {}, ANTIGRAVITY_PROVIDER, 'Implement')).rejects.toThrow('provider does not match');
    await expect(runtime.create(parent, undefined, 'first', 'Implement', [], () => true, {}, undefined, 'Other')).rejects.toThrow('Allowed Agent Providers');
    expect(mocks.addGit).not.toHaveBeenCalled();
    mocks.addGit.mockResolvedValue({ ok: true, path: child.cwd, baseBranch: 'main' });
    mocks.add.mockResolvedValue(child);
    await runtime.create(parent, undefined, 'first', 'Implement', [], () => true, { model: 'override' }, undefined, ' implement ');
    expect(mocks.add).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ pendingWorktreePrefs: { model: 'override' } }));
  } finally {
    setSettings(settings);
  }
});
