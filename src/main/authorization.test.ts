import { expect, it, vi } from 'vitest';
import { AUTHORIZATION_IPC, AUTHORIZATION_TIMEOUT_MS, type AuthorizationRequest } from '@shared/authorization';

const electron = vi.hoisted(() => {
  function renderer() {
    return { mainFrame: {}, isDestroyed: () => false, isCrashed: () => false, send: vi.fn() };
  }
  const main = { webContents: renderer(), isDestroyed: () => false };
  const detached = { webContents: renderer() };
  return { main, detached, focus: vi.fn(), on: vi.fn(), handle: vi.fn() };
});
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: electron.focus },
  ipcMain: { on: electron.on, handle: electron.handle },
}));
vi.mock('./app-state', () => ({ getMainWindow: () => electron.main }));
vi.mock('./projects/repository-provider', () => ({ getProjectsRepository: () => ({ get: () => ({ name: 'Project' }) }) }));

import {
  authorizationAttention, beginAuthorization, cancelTabAuthorizations, decideAuthorization,
  registerAuthorizationHandlers, resetAuthorizationFrame, revealAuthorization,
} from './authorization';
import { bindDetachedProjectFrame, registerTab, setProjectTabOwner } from './ipc/main-frame';

function request(requestId: string): AuthorizationRequest {
  return { kind: 'browser-open', requestId, projectId: 'project', tabId: 'agent',
    expiresAt: Date.now() + AUTHORIZATION_TIMEOUT_MS,
    meta: { projectId: 'project', origin: 'https://example.test', url: 'https://example.test/login', registrableDomain: null } };
}

it('rehydrates only the authorized presentation after reload and rejects foreign or moving-frame decisions', () => {
  const main = { sender: electron.main.webContents, senderFrame: electron.main.webContents.mainFrame };
  const detached = { sender: electron.detached.webContents, senderFrame: electron.detached.webContents.mainFrame };
  bindDetachedProjectFrame('project', detached.sender as never);
  registerTab(main as never, 'project', 'agent');
  setProjectTabOwner('project', detached.sender as never);
  let moving = false;
  registerAuthorizationHandlers(vi.fn(), () => moving);
  const current = electron.handle.mock.calls.find(([channel]) => channel === AUTHORIZATION_IPC.current)![1];
  const pane = electron.on.mock.calls.find(([channel]) => channel === AUTHORIZATION_IPC.pane)![1];
  electron.focus.mockReturnValue(electron.detached);

  pane(detached, { projectId: 'project', tabIds: ['agent'] });
  const foreground = request('foreground'), settle = vi.fn();
  expect(beginAuthorization(foreground, settle)).toBe(true);
  expect(current(main)).toEqual([]);
  expect(current({ ...detached, senderFrame: {} })).toEqual([]);
  expect(current(detached)).toEqual([foreground]);
  resetAuthorizationFrame(detached.sender as never, false);
  expect(current(detached)).toEqual([foreground]);
  expect(decideAuthorization(main as never, foreground.requestId, 'browser-open', 'open')).toBe(false);

  moving = true;
  const buffered = request('moving'), bufferedResult = vi.fn();
  pane(detached, { projectId: 'project', tabIds: ['agent'] });
  expect(beginAuthorization(buffered, bufferedResult)).toBe(true);
  expect(authorizationAttention()).toMatchObject([{ kind: 'authorization', key: buffered.requestId }]);
  expect(decideAuthorization(detached as never, foreground.requestId, 'browser-open', 'open')).toBe(false);
  moving = false;
  expect(revealAuthorization(buffered.requestId, detached.sender as never)).toBe(true);
  expect(decideAuthorization(detached as never, buffered.requestId, 'browser-open', 'open')).toBe(true);
  expect(bufferedResult).toHaveBeenCalledExactlyOnceWith('open');

  cancelTabAuthorizations('agent');
  expect(settle).toHaveBeenCalledExactlyOnceWith(null);
  expect(current(detached)).toEqual([]);
});
