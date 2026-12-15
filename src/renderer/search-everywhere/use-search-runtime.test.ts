import { afterEach, expect, it, vi } from 'vitest';
import { Events, on } from '../events';
import { __resetStoreForTests, addTab, getActiveProjectId, getProjectById, setProjects } from '../store';
import type { Project } from '@shared/projects';
import { useSearchRuntime } from './use-search-runtime';

vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: (effect: () => void) => effect(),
  useMemo: (factory: () => unknown) => factory(),
  useRef: (current: unknown) => ({ current }),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  __resetStoreForTests();
});

function project(id: string): Project {
  return {
    id,
    name: id,
    cwd: `/repo/${id}`,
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

it('publishes trimmed bound Agent metadata, using the runtime provider for a missing View', () => {
  const alpha = project('alpha');
  const boundView = { provider: 'fake', name: ' Release audit ', prefs: {} };
  setProjects([{ ...alpha, agentViews: { bound: boundView, missing: { ...boundView, name: 'Previous view' } } }]);
  const bound = addTab(0, 'Review', undefined, undefined, 'agent', 'fake', undefined, 'bound');
  const missing = addTab(0, 'Stale View', undefined, undefined, 'agent', 'fake', undefined, 'missing');
  const terminal = addTab(0, 'Console');
  setProjects([{ ...alpha, agentViews: { bound: boundView } }]);
  const report = vi.fn();
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    shelfApi: {
      projectWindow: { onChanged: vi.fn() },
      searchEverywhere: { report, onNavigate: vi.fn() },
    },
  });

  useSearchRuntime(null);
  expect(report.mock.lastCall?.[0].projects).toEqual([{
    id: 'alpha',
    tabs: [
      { id: bound?.id, title: 'Review', type: 'agent', url: undefined, provider: 'fake', sessionName: 'Release audit' },
      { id: missing?.id, title: 'Stale View', type: 'agent', url: undefined, provider: 'fake', sessionName: undefined },
      { id: terminal?.id, title: 'Console', type: 'terminal', url: undefined },
    ],
  }]);
});

it('activates a disconnected project without requesting a connection', () => {
  setProjects(['alpha', 'gamma'].map(project));
  expect(getActiveProjectId()).toBe('alpha');
  const onNavigate = vi.fn();
  const confirm = vi.fn();
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    shelfApi: {
      projectWindow: { onChanged: vi.fn() },
      searchEverywhere: { report: vi.fn(), onNavigate, confirm },
    },
  });
  const connect = vi.fn();
  const stop = on(Events.CONNECT_PROJECT, connect);
  try {
    useSearchRuntime(null);
    const [[navigate]] = onNavigate.mock.calls;
    navigate(1, { projectId: 'gamma' });

    expect(getActiveProjectId()).toBe('gamma');
    expect(confirm).toHaveBeenCalledWith(1, true);
    expect(connect).not.toHaveBeenCalled();
    expect(getProjectById('gamma')?.tabs).toEqual([]);
  } finally {
    stop();
  }
});
