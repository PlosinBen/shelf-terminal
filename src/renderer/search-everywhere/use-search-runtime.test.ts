import { afterEach, expect, it, vi } from 'vitest';
import { Events, on } from '../events';
import { __resetStoreForTests, getActiveProjectId, getProjectById, setProjects } from '../store';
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

it('activates a disconnected project without requesting a connection', () => {
  const projects: Project[] = ['alpha', 'gamma'].map(id => ({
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
  }));
  setProjects(projects);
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
