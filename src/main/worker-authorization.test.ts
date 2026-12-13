import { expect, it, vi } from 'vitest';
import { IPC } from '@shared/ipc-channels';
import type { DelegationPicker } from '@shared/agent-delegation';

const { on, begin, find, decide } = vi.hoisted(() => ({ on: vi.fn(), begin: vi.fn(), find: vi.fn(), decide: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: { on } }));
vi.mock('./authorization', () => ({ beginAuthorization: begin, findAuthorization: find, decideAuthorization: decide }));
import { registerWorkerAuthorization } from './worker-authorization';

it('routes the exact eligible candidate through main authorization instead of the queue head', () => {
  const view = { projectId: 'project', agentViewId: 'agent', provider: 'claude', cwd: '/fixture',
    projectName: 'Project', displayName: 'Agent', tabId: 'tab', worktree: true, available: true };
  const picker: DelegationPicker = { requestId: 'second', caller: view,
    candidates: [{ view, unavailableReason: 'Unavailable' }, { view, unavailableReason: null }] };
  const selected = vi.fn();
  begin.mockReturnValue(true);
  const present = registerWorkerAuthorization(() => false);
  expect(present(picker, selected)).toBe(true);
  find.mockReturnValue({ kind: 'worker-authorization', picker });
  const decision = on.mock.calls.find(([channel]) => channel === IPC.WORKER_AUTHORIZATION_RESULT)![1];
  decision({}, 'second', 0);
  expect(decide).not.toHaveBeenCalled();
  decision({}, 'second', 1);
  expect(decide).toHaveBeenCalledExactlyOnceWith({}, 'second', 'worker-authorization', 1);
  begin.mock.calls[0][1](1);
  expect(selected).toHaveBeenCalledExactlyOnceWith(view);
});
