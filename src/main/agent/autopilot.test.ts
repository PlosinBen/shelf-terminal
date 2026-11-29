import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AUTOPILOT, developmentGrants, type TaskControl } from '@shared/autopilot';
import { CLAUDE_PROVIDER } from '@shared/agent-providers';
import { type DelegationView } from '@shared/agent-delegation';
import { createDelegationService } from './delegation';

const mocks = vi.hoisted(() => ({
  getPath: vi.fn(), handle: vi.fn(), get: vi.fn(), getAll: vi.fn(), add: vi.fn(), addGit: vi.fn(), migrate: vi.fn(), lifecycle: vi.fn(), merge: vi.fn(),
}));
vi.mock('electron', () => ({ app: { getPath: mocks.getPath }, ipcMain: { handle: mocks.handle } }));
vi.mock('../projects/repository-provider', () => ({ getProjectsRepository: () => ({ get: mocks.get, getAll: mocks.getAll, add: mocks.add }) }));
vi.mock('../worktree/add', () => ({ addGitWorktree: mocks.addGit }));
vi.mock('../worktree/merge-service', () => ({ mergeWorktreeProject: mocks.merge }));
vi.mock('../worktree/note-migration', () => ({ migrateFeatureNotes: mocks.migrate }));
vi.mock('../worktree/feature-notes', () => ({ listFeatureNotes: async () => ({ ok: true, notes: [{ path: 'notes/B.md' }] }) }));
vi.mock('../worktree/reconcile', () => ({ setWorktreeLifecycle: mocks.lifecycle }));
vi.mock('../connector', () => ({ createConnector: () => ({}) }));
import { createAutopilot } from './autopilot';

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

function setup(views = () => [parent, worker]) {
  const deliver = vi.fn().mockResolvedValue({ state: 'received' });
  const input = vi.fn().mockResolvedValue(undefined);
  const service = createDelegationService({ views, deliver, changed: () => {}, mintId: () => crypto.randomUUID() });
  const runtime = createAutopilot({ views, input, service, window: () => null });
  return { runtime, input, deliver };
}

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
  mocks.get.mockImplementation(id => id === project.id ? { ...project, autopilotCreateWorktrees: true } : child);
  mocks.addGit.mockResolvedValue({ ok: true, path: '/base-second', baseBranch: 'main' });
  mocks.add.mockResolvedValue({ ...child, id: 'second', cwd: '/base-second' });
  mocks.migrate.mockRejectedValue(new Error('note copy failed'));
  await expect(runtime.create(parent, task.id, 'second', 'Read B', ['notes/B.md'], () => true))
    .rejects.toThrow(/Created second at \/base-second, but did not assign it.*note copy failed/);
  expect(runtime.list(parent).tasks[0].workers.map(w => w.projectId)).toEqual(['first']);
  expect(deliver).not.toHaveBeenCalled();
  expect(mocks.lifecycle.mock.calls).toEqual([['base', true], ['base', false]]);
});

it('sends a standalone startup once after readiness and never retries uncertain delivery on reconnect', async () => {
  const { runtime, input } = setup();
  runtime.register();
  const registerStartup = mocks.handle.mock.calls.find(([name]) => name === AUTOPILOT.IPC.STARTUP)![1];
  input.mockRejectedValue(new Error('Queue confirmation timed out; delivery is unknown.'));
  await registerStartup(null, child.id, 'Read notes', ['notes/A.md', 'notes/B.md']);
  await runtime.ready(worker);
  expect(input).toHaveBeenCalledExactlyOnceWith(worker, 'Read notes\nnotes/A.md\nnotes/B.md');
  expect(runtime.list(parent)).toEqual({ grants: developmentGrants(), projectAutoCreate: false, tasks: [] });
});

it('rechecks parent grants at Git mutation and checks project creation independently of a previous list result', async () => {
  const { runtime, input } = setup();
  runtime.register();
  const update = mocks.handle.mock.calls.find(([channel]) => channel === AUTOPILOT.IPC.CONTROL)![1];
  const grants = { ...developmentGrants('main'), merge: true };
  let enableCreate = true;
  mocks.get.mockImplementation(id => id === project.id ? { ...project, autopilotCreateWorktrees: enableCreate } : child);
  const other = { ...parent, agentViewId: 'another' };
  expect(runtime.list(other)).toEqual({ tasks: [], grants: developmentGrants(), projectAutoCreate: true });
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
