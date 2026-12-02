import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@shared/projects';
import {
  __getSnapshotForTests,
  __resetStoreForTests,
  addTab,
  removeTab,
  setActiveProjectById,
  setProjects,
  setSettings,
  toggleRightSidebar,
} from './store';

function config(id: string): Project {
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

describe('store facade slice behavior', () => {
  beforeEach(() => {
    __resetStoreForTests();
    setProjects([config('A')]);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('applies live Settings to existing projects and worktrees with legacy limits', () => {
    setProjects([config('A'), { ...config('child'), parentProjectId: 'A', worktreeBranch: 'feature' }]);
    const settings = __getSnapshotForTests().settings;
    setSettings({ ...settings, defaultMaxTabs: 2 });
    for (const index of [0, 1]) {
      expect(addTab(index)).not.toBeNull();
      expect(addTab(index)).not.toBeNull();
      expect(addTab(index)).toBeNull();
    }
    setSettings({ ...settings, defaultMaxTabs: 1 });
    for (const index of [0, 1]) {
      expect(__getSnapshotForTests().projects[index].tabs).toHaveLength(2);
      removeTab(index, 1);
      expect(addTab(index)).toBeNull();
    }
    setSettings({ ...settings, defaultMaxTabs: 2 });
    for (const index of [0, 1]) expect(addTab(index)).not.toBeNull();
  });

  it('publishes a new facade snapshot without rebuilding projects for UI-only changes', () => {
    const before = __getSnapshotForTests();

    toggleRightSidebar('pm');

    const after = __getSnapshotForTests();
    expect(after).not.toBe(before);
    expect(after.projects).toBe(before.projects);
    expect(after.pmVisible).toBe(true);
  });

  it('keeps right-sidebar features independent', () => {
    toggleRightSidebar('pm');
    toggleRightSidebar('notes');
    toggleRightSidebar('skills');
    toggleRightSidebar('mcp');
    toggleRightSidebar('autopilot');

    expect(__getSnapshotForTests()).toMatchObject({
      pmVisible: true,
      notesVisible: true,
      skillsVisible: true,
      mcpVisible: true,
      autopilotVisible: true,
      backupVisible: false,
      devToolsVisible: false,
    });

    toggleRightSidebar('pm');
    toggleRightSidebar('skills');

    expect(__getSnapshotForTests()).toMatchObject({
      pmVisible: false,
      notesVisible: true,
      skillsVisible: false,
      mcpVisible: true,
      autopilotVisible: true,
    });
  });

  it('syncs PM project state only for project-slice changes', () => {
    vi.useFakeTimers();
    const syncState = vi.fn();
    vi.stubGlobal('window', {
      shelfApi: {
        pm: { syncState },
      },
    });

    setProjects([config('A')]);
    vi.advanceTimersByTime(200);
    syncState.mockClear();

    toggleRightSidebar('pm');
    vi.advanceTimersByTime(200);
    expect(syncState).not.toHaveBeenCalled();

    setActiveProjectById('A');
    vi.advanceTimersByTime(200);
    expect(syncState).toHaveBeenCalledTimes(1);
  });
});
