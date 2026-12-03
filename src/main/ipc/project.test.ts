import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import { IPC } from '@shared/ipc-channels';
import type { Project, ProjectCreateInput } from '@shared/projects';
import type { MainProjectsRepository } from '../projects/projects-repository';
import { PROJECT_MUTATION } from '@shared/project-mutations';

type Handler = (event: unknown, ...args: any[]) => unknown;
const handlers = new Map<string, Handler>();
const mainFrame = {};
const shellContents = { mainFrame, isDestroyed: () => false };
const shellEvent = { sender: shellContents, senderFrame: mainFrame };
vi.mock('../app-state', () => ({ getMainWindow: () => ({ webContents: shellContents }) }));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
  },
}));

const repository: MainProjectsRepository = {
  reconcileWorktrees: vi.fn(),
  getAll: vi.fn(),
  get: vi.fn(),
  add: vi.fn(),
  save: vi.fn(),
  mutate: vi.fn(),
  delete: vi.fn(),
  retryCleanup: vi.fn(),
  reorder: vi.fn(),
};

vi.mock('../projects/repository-provider', () => ({
  getProjectsRepository: () => repository,
}));

const { registerProjectHandlers } = await import('./project');

function project(id: string, cwd = `/repo/${id}`): Project {
  return {
    id,
    name: id,
    cwd,
    connection: { type: 'local' },
    maxTabs: 5,
    initScript: null,
    envPlain: {},
    defaultTabs: [{ name: 'Terminal' }],
    quickCommands: [],
    featureNoteDir: null,
    parentProjectId: null,
    worktreeBranch: null,
    baseBranch: null,
    agentViews: {},
  };
}

describe('project IPC repository mapping', () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    registerProjectHandlers();
  });

  it('maps canonical queries and mutations directly to repository operations', async () => {
    const input: ProjectCreateInput = {
      name: 'A', cwd: '/repo/a', connection: { type: 'local' }, maxTabs: 5,
    };
    const canonical = project('a');

    vi.mocked(repository.mutate).mockResolvedValueOnce({ ok: true });
    await handlers.get(IPC.PROJECT_GET_ALL)?.(shellEvent);
    await handlers.get(IPC.PROJECT_ADD)?.(shellEvent, input);
    const mutation = { kind: PROJECT_MUTATION.EDIT, edits: [{ field: 'name' as const, before: 'a', value: 'A' }] };
    await handlers.get(IPC.PROJECT_UPDATE)?.(shellEvent, canonical.id, mutation);
    await handlers.get(IPC.PROJECT_DELETE)?.(shellEvent, 'a', ['a', 'child']);
    await handlers.get(IPC.PROJECT_RETRY_CLEANUP)?.(shellEvent, 'a');
    await handlers.get(IPC.PROJECT_REORDER)?.(shellEvent, 'a', 'b');

    expect(repository.getAll).toHaveBeenCalledOnce();
    expect(repository.add).toHaveBeenCalledWith(input);
    expect(repository.mutate).toHaveBeenCalledWith(canonical.id, mutation);
    expect(repository.save).not.toHaveBeenCalled();
    expect(repository.delete).toHaveBeenCalledWith('a', ['a', 'child']);
    expect(repository.retryCleanup).toHaveBeenCalledWith('a');
    expect(repository.reorder).toHaveBeenCalledWith('a', 'b');
  });

  it('validates local directories from repository state without a renderer snapshot', () => {
    vi.mocked(repository.getAll).mockReturnValue([
      project('valid', '/exists'),
      project('missing', '/missing'),
      { ...project('remote'), connection: { type: 'ssh', host: 'host', port: 22, user: 'ben' } },
    ]);
    vi.spyOn(fs, 'existsSync').mockImplementation((filePath) => filePath === '/exists');

    const result = handlers.get(IPC.PROJECT_VALIDATE_DIRS)?.(shellEvent);

    expect(result).toEqual(['missing']);
    expect(repository.getAll).toHaveBeenCalledOnce();
  });

  it('retries an uncommitted child save using the original frozen preference snapshot', async () => {
    const sender = shellEvent;
    const source = { provider: 'codex', prefs: { model: 'parent-model', effort: 'low', nativeApproval: 'never' } };
    vi.mocked(repository.get).mockReturnValue({ ...project('parent'), agentViews: { source } });
    const snapshot = await handlers.get(IPC.WORKTREE_PREFS_SNAPSHOT)!(sender, 'parent', 'codex', 'source', { model: 'chosen', effort: null });
    source.prefs.nativeApproval = 'on-request';
    const child = { ...project('child'), parentProjectId: 'parent' };
    const input = { ...child, worktreeAgentSnapshotId: snapshot };
    vi.mocked(repository.add).mockRejectedValueOnce(new Error('Save temporarily failed')).mockResolvedValueOnce(child);
    const add = () => Promise.resolve().then(() => handlers.get(IPC.PROJECT_ADD)!(sender, input));
    await expect(add()).rejects.toThrow('Save temporarily failed');
    await expect(add()).resolves.toBe(child);
    const frozenView = { provider: 'codex', prefs: { nativeApproval: 'never' }, pendingWorktreePrefs: { model: 'chosen' } };
    expect(vi.mocked(repository.add).mock.calls).toEqual([[input, frozenView], [input, frozenView]]);
    await expect(add()).rejects.toThrow('Invalid worktree Agent preference source');
  });

  it('does not expose the retired project secret operations', () => {
    for (const channel of ['project:secrets-list', 'project:secret-set', 'project:secret-delete', 'project:secrets-copy', 'secret:key-tier']) {
      expect(handlers.has(channel), channel).toBe(false);
    }
  });
});
