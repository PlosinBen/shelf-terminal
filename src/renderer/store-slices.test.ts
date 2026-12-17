import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@shared/projects';
import {
  __getSnapshotForTests,
  __resetStoreForTests,
  addTab,
  getProjectById,
  removeTab,
  renameTab,
  setActiveProjectById,
  setProjects,
  setSettings,
  setWebTabTitle,
  setWebTabUrl,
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

  it('updates an unpinned Web tab with a trimmed HTML title and ignores empty titles', () => {
    const tab = addTab(0, undefined, undefined, undefined, 'web')!;
    setWebTabTitle(tab.id, '  ArgoCD Dashboard  ');
    expect(getProjectById('A')?.tabs[0].label).toBe('ArgoCD Dashboard');
    for (const title of ['', '  ', ' about:blank ']) {
      setWebTabTitle(tab.id, title);
      expect(getProjectById('A')?.tabs[0].label).toBe('ArgoCD Dashboard');
    }
  });

  it('keeps manually renamed Web tabs and document preview filenames pinned', () => {
    const web = addTab(0, undefined, undefined, undefined, 'web')!;
    const document = addTab(0, 'guide.html', undefined, undefined, 'web', undefined, undefined, undefined, {
      documentPartition: 'shelf-document-test',
    })!;
    renameTab(0, 0, 'Deployment console');
    setWebTabTitle(web.id, 'ArgoCD Dashboard');
    setWebTabTitle(document.id, 'A guide');
    expect(getProjectById('A')?.tabs.map(tab => tab.label)).toEqual(['Deployment console', 'guide.html']);
  });

  it('preserves the HTML title on same-document navigation and resets it on full navigation', () => {
    const tab = addTab(0, undefined, undefined, undefined, 'web')!;
    setWebTabTitle(tab.id, 'ArgoCD Dashboard');
    const url = 'https://argocd.example.com/dashboard#details';
    setWebTabUrl(tab.id, url, { inPage: true });
    expect(getProjectById('A')?.tabs[0]).toMatchObject({ url, label: 'ArgoCD Dashboard' });
    const nextUrl = 'https://argocd.example.com/settings';
    setWebTabUrl(tab.id, nextUrl);
    expect(getProjectById('A')?.tabs[0]).toMatchObject({ url: nextUrl, label: 'argocd.example.com' });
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

    toggleRightSidebar('notes');

    const after = __getSnapshotForTests();
    expect(after).not.toBe(before);
    expect(after.projects).toBe(before.projects);
    expect(after.notesVisible).toBe(true);
  });

  it('keeps right-sidebar features independent', () => {
    toggleRightSidebar('notes');
    toggleRightSidebar('skills');
    toggleRightSidebar('mcp');
    toggleRightSidebar('autopilot');

    expect(__getSnapshotForTests()).toMatchObject({
      notesVisible: true,
      skillsVisible: true,
      mcpVisible: true,
      autopilotVisible: true,
      backupVisible: false,
      devToolsVisible: false,
    });

    toggleRightSidebar('skills');

    expect(__getSnapshotForTests()).toMatchObject({
      notesVisible: true,
      skillsVisible: false,
      mcpVisible: true,
      autopilotVisible: true,
    });
  });
});
