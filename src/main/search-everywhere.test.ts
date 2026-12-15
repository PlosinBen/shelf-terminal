import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { IPC } from '@shared/ipc-channels';
import type { SearchSnapshot } from '@shared/search-everywhere';
import { createSearchProviders } from '../renderer/search-everywhere/providers';

const electron = vi.hoisted(() => {
  function frame() {
    const webContents = { mainFrame: {}, isDestroyed: () => false, isCrashed: () => false, send: vi.fn() };
    return { webContents, show: vi.fn(), focus: vi.fn(), isMinimized: () => false };
  }

  const main = frame(), detached = frame();
  return {
    main, detached, on: vi.fn(), handle: vi.fn(),
    fromWebContents: (owner: unknown) => [main, detached].find(frame => frame.webContents === owner),
  };
});

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: electron.fromWebContents },
  ipcMain: { on: electron.on, handle: electron.handle },
}));
vi.mock('./app-state', () => ({ getMainWindow: () => electron.main }));
vi.mock('./projects/repository-provider', () => {
  const projects = ['alpha', 'beta', 'gamma'].map(id => ({ id, name: id, cwd: '/repo/' + id, connection: { type: 'local' } }));
  Object.assign(projects[1], { name: 'Archived Worktree', cwd: '/repo/beta-checkout', parentProjectId: 'alpha', worktreeBranch: null });
  return { getProjectsRepository: () => ({ getAll: () => projects, get: (id: string) => projects.find(project => project.id === id) }) };
});

import { registerSearchEverywhereHandlers } from './search-everywhere';
import { bindDetachedProjectFrame, setProjectTabOwner } from './ipc/main-frame';
import { createSearchRecentsStore } from './storage/search-recents-store';

let userData: string;
let recents: ReturnType<typeof createSearchRecentsStore>;
afterEach(() => {
  recents.flush();
  rmSync(userData, { recursive: true, force: true });
});

it('aggregates owner-scoped live tabs and confirms jumps from both windows before focusing', async () => {
  const event = (sender: typeof electron.main.webContents) => ({ sender, senderFrame: sender.mainFrame });
  const main = event(electron.main.webContents);
  const detached = event(electron.detached.webContents);
  bindDetachedProjectFrame('beta', detached.sender as never);
  setProjectTabOwner('beta', detached.sender as never);
  userData = mkdtempSync(join(tmpdir(), 'shelf-search-runtime-'));
  recents = createSearchRecentsStore(userData, id => ['alpha', 'beta', 'gamma'].includes(id));
  registerSearchEverywhereHandlers(recents);

  const handler = (channel: string) => electron.handle.mock.calls.find(call => call[0] === channel)![1];
  const listener = (channel: string) => electron.on.mock.calls.find(call => call[0] === channel)![1];
  const report = listener(IPC.SEARCH_EVERYWHERE_REPORT);
  const snapshot = handler(IPC.SEARCH_EVERYWHERE_SNAPSHOT);
  const jump = handler(IPC.SEARCH_EVERYWHERE_JUMP);
  const confirm = listener(IPC.SEARCH_EVERYWHERE_CONFIRM);

  const tab = (id: string) => ({ id, title: id, type: 'terminal' });
  const agent = (id: string, provider: string, sessionName: string) => ({ id, title: id, type: 'agent', provider, sessionName });
  const alphaTab = agent('a', 'codex', 'Review');
  const betaTab = agent('b', 'fake', 'Test Agent 2');
  report(main, { projects: [{ id: 'alpha', tabs: [alphaTab] }, { id: 'beta', tabs: [tab('stale')] }] });
  report(detached, {
    projects: [{ id: 'beta', tabs: [{ ...betaTab, sessionName: ' Test Agent 2 ' }] }, { id: 'gamma', tabs: [tab('foreign')] }],
    active: { projectId: 'beta', tabId: 'b' },
  });
  report(detached, { projects: [{ id: 'beta', tabs: [agent('invalid', 'unknown', 'Invalid')] }] });

  for (const sender of [main, detached]) {
    expect(snapshot(sender)).toMatchObject({
      projects: [
        { id: 'alpha', detached: false, tabs: [alphaTab] },
        { id: 'beta', detached: true, tabs: [betaTab] },
        { id: 'gamma', detached: false, tabs: [] },
      ],
      recents: [{ projectId: 'beta', tabId: 'b' }, { projectId: 'beta' }],
    });
  }
  const current: SearchSnapshot = snapshot(main);
  const [projects, tabs] = createSearchProviders(current, undefined, async () => {});
  const searchOptions = { signal: new AbortController().signal };
  for (const query of ['(detached)', 'beta-checkout', 'Archived Worktree']) {
    expect(await projects.search(query, searchOptions)).toMatchObject([{ title: 'beta-checkout (detached)' }]);
    expect(await tabs.search(query, searchOptions)).toMatchObject([{ title: 'b', subtitle: 'beta-checkout (detached) · Test Agent 2' }]);
  }
  const subframe = { ...main, senderFrame: {} };
  expect(() => snapshot(subframe)).toThrow('Search requires a Shelf window');
  await expect(jump(main, { projectId: 'beta', tabId: 'stale' })).resolves.toBe(false);
  await expect(jump(main, { projectId: 'unknown' })).resolves.toBe(false);

  vi.stubEnv('SHELF_E2E_NATIVE_FOCUS', '1');
  try {
    const routes = [
      [main, detached, { projectId: 'beta', tabId: 'b' }],
      [detached, main, { projectId: 'alpha', tabId: 'a' }],
      [detached, main, { projectId: 'gamma' }],
    ] as const;
    for (const [source, target, destination] of routes) {
      const win = electron.fromWebContents(target.sender)!;
      win.focus.mockClear();
      const navigation = jump(source, destination);
      const [channel, id, routedDestination] = target.sender.send.mock.lastCall!;
      expect(channel).toBe(IPC.SEARCH_EVERYWHERE_NAVIGATE);
      expect(routedDestination).toEqual(destination);
      confirm(source, id, true);
      expect(win.focus).not.toHaveBeenCalled();
      confirm(target, id, true);
      await expect(navigation).resolves.toBe(true);
      expect(win.focus).toHaveBeenCalledOnce();
    }
    const stale = jump(main, { projectId: 'beta', tabId: 'b' });
    const id = detached.sender.send.mock.lastCall![1];
    setProjectTabOwner('beta', main.sender as never);
    confirm(detached, id, true);
    await expect(stale).resolves.toBe(false);
    expect(electron.detached.focus).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllEnvs();
  }
});
