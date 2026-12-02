import { it, expect, vi, afterEach } from 'vitest';
import { reconcileProjects, addTab, getProjectSliceSnapshot, getTabOpenBlockReason, setEditingProjectById, resetProjectStoreForTests } from './store-projects';
import type { Project } from '@shared/projects';
vi.stubGlobal('window', { shelfApi: { app: { syncState: vi.fn() } } });
afterEach(() => { resetProjectStoreForTests(); });
it('prevents tabs and editing for a restored missing worktree', () => {
  reconcileProjects([{ id: 'child', name: 'repo', cwd: '/child', parentProjectId: 'main', maxTabs: 5, worktreeState: { availability: 'missing', identity: null } } as Project]);
  const { projects } = getProjectSliceSnapshot();
  expect(getTabOpenBlockReason(projects[0])).toBe('Worktree checkout is missing');
  expect(addTab(0)).toBeNull();
  setEditingProjectById('child');
  expect(getProjectSliceSnapshot().editingProjectId).toBeNull();
});
it('reports when the source project is no longer present', () => {
  expect(getTabOpenBlockReason(null)).toBe('Source project is unavailable');
});
it('clears an old folder warning only after validating its worktree', async () => {
  const { setInvalidProjects, clearValidatedWorktreeDirectories } = await import('./store-projects');
  reconcileProjects([{ id: 'child', parentProjectId: 'main', worktreeState: { availability: 'valid', identity: null } } as Project]);
  setInvalidProjects(['child']);
  expect(getProjectSliceSnapshot().projects[0].folderInvalid).toBe(true);
  clearValidatedWorktreeDirectories('main');
  expect(getProjectSliceSnapshot().projects[0].folderInvalid).toBe(false);
});
