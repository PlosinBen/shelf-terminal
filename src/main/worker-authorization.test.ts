import { EventEmitter } from 'node:events';
import { beforeEach, expect, test, vi } from 'vitest';
import { IPC } from '@shared/ipc-channels';
import type { AgentViewRef, DelegationPicker } from '@shared/agent-delegation';
import { registerWorkerAuthorization } from './worker-authorization';

const fixtures = vi.hoisted(() => ({
  ipc: undefined as unknown as EventEmitter,
  contents: undefined as unknown as EventEmitter & { send: ReturnType<typeof vi.fn> },
}));

vi.mock('electron', () => ({ get ipcMain() { return fixtures.ipc; } }));
vi.mock('./app-state', () => ({
  getMainWindow: () => ({ webContents: fixtures.contents, isDestroyed: () => false }),
}));
vi.mock('./project-windows', () => ({
  isShelfSender: (event: { sender: unknown; senderFrame: unknown }) =>
    event.sender === fixtures.contents && event.senderFrame === mainFrame,
}));

const mainFrame = {};
const view: AgentViewRef = { projectId: 'worker', agentViewId: 'agent' };
const caller = { ...view, provider: 'claude', cwd: '/fixture', projectName: 'Project', displayName: 'Agent', tabId: 'tab', worktree: true, available: true };

function request(requestId: string): DelegationPicker {
  return {
    requestId, caller,
    candidates: [
      { view: caller, unavailableReason: 'Unavailable' },
      { view: caller, unavailableReason: null },
    ],
  };
}

function dispatch(channel: string, senderFrame: unknown, ...args: unknown[]) {
  fixtures.ipc.emit(channel, { sender: fixtures.contents, senderFrame }, ...args);
}

beforeEach(() => {
  fixtures.ipc = new EventEmitter();
  fixtures.contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() });
});

test('only the Shell main frame can answer the current enabled candidate in FIFO order', () => {
  const present = registerWorkerAuthorization(() => false);
  const first = request('first');
  const second = request('second');
  const selected = vi.fn(() => { present({ requestId: first.requestId }, vi.fn()); });
  const cancelled = vi.fn();
  expect(present(first, selected)).toBe(true);
  expect(present(second, cancelled)).toBe(true);

  dispatch(IPC.WORKER_AUTHORIZATION_SUBSCRIBE, {});
  expect(fixtures.contents.send).not.toHaveBeenCalled();
  dispatch(IPC.WORKER_AUTHORIZATION_SUBSCRIBE, mainFrame);
  expect(fixtures.contents.send).toHaveBeenLastCalledWith(IPC.WORKER_AUTHORIZATION_REQUEST, first);

  dispatch(IPC.WORKER_AUTHORIZATION_RESULT, {}, first.requestId, 1);
  dispatch(IPC.WORKER_AUTHORIZATION_RESULT, mainFrame, second.requestId, 1);
  dispatch(IPC.WORKER_AUTHORIZATION_RESULT, mainFrame, first.requestId, 0);
  expect(selected).not.toHaveBeenCalled();
  expect(cancelled).not.toHaveBeenCalled();

  dispatch(IPC.WORKER_AUTHORIZATION_RESULT, mainFrame, first.requestId, 1);
  expect(selected).toHaveBeenCalledExactlyOnceWith(caller);
  expect(fixtures.contents.send).toHaveBeenLastCalledWith(IPC.WORKER_AUTHORIZATION_REQUEST, second);
  dispatch(IPC.WORKER_AUTHORIZATION_RESULT, mainFrame, first.requestId, null);
  expect(cancelled).not.toHaveBeenCalled();
  dispatch(IPC.WORKER_AUTHORIZATION_RESULT, mainFrame, second.requestId, null);
  expect(cancelled).toHaveBeenCalledExactlyOnceWith(null);
});

test('reload cancels pending authorizations and waits for the new Shell subscription', () => {
  const present = registerWorkerAuthorization(() => false);
  const first = request('first');
  const cancel = vi.fn(() => { present({ requestId: first.requestId }, vi.fn()); });
  dispatch(IPC.WORKER_AUTHORIZATION_SUBSCRIBE, mainFrame);
  present(first, cancel);
  fixtures.contents.emit('did-start-loading');
  expect(cancel).toHaveBeenCalledExactlyOnceWith(null);
  fixtures.contents.send.mockClear();

  const second = request('second');
  present(second, vi.fn());
  expect(fixtures.contents.send).not.toHaveBeenCalled();
  dispatch(IPC.WORKER_AUTHORIZATION_SUBSCRIBE, mainFrame);
  expect(fixtures.contents.send).toHaveBeenCalledExactlyOnceWith(IPC.WORKER_AUTHORIZATION_REQUEST, second);
});
