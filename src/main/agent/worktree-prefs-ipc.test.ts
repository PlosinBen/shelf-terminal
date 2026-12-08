import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { ANTIGRAVITY_PROVIDER } from '@shared/agent-providers';
import { IPC } from '@shared/ipc-channels';

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  getProject: vi.fn(),
  createRemoteBackend: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => '/fixture/user-data' },
  ipcMain: { handle: mocks.handle, on: vi.fn() },
}));
vi.mock('../projects/repository-provider', () => ({
  getProjectsRepository: () => ({ get: mocks.getProject }),
}));
vi.mock(import('./remote'), async importOriginal => ({
  ...await importOriginal(),
  createRemoteBackend: mocks.createRemoteBackend,
}));

it('returns unavailable for Antigravity without opening a provider executor', async () => {
  const { initAgentManager } = await import('./index');
  mocks.getProject.mockReturnValue({
    id: 'parent', parentProjectId: null, cwd: '/fixture/project', connection: { type: 'local' },
  });
  initAgentManager(() => null, () => false);
  const [, lookup] = mocks.handle.mock.calls.find(([channel]) => channel === IPC.WORKTREE_PREFS_QUERY)!;
  const options = await lookup({ sender: new EventEmitter() }, {
    requestId: 'preview', projectId: 'parent', provider: ANTIGRAVITY_PROVIDER, draft: {},
  });
  expect(options).toMatchObject({ model: { state: 'unavailable' }, effort: { state: 'unavailable' } });
  // Neither the provider factory nor its authenticate/session/prompt methods
  // are reachable from this IPC path.
  expect(mocks.createRemoteBackend).not.toHaveBeenCalled();
});
