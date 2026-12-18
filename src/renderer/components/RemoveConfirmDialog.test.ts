import { afterEach, expect, it, vi } from 'vitest';
import { Events } from '../events/bus';
import { confirmProjectRemoval } from './RemoveConfirmDialog';
import type { RemoveProjectConfirmation } from '@shared/shelf-modal';

const { removal, emit } = vi.hoisted(() => ({ removal: vi.fn(), emit: vi.fn() }));
vi.mock('../events/bus', async (importOriginal) => ({
  ...await importOriginal<typeof import('../events/bus')>(),
  emit,
}));
vi.mock('../store-projects', () => ({ getProjectViews: () => [] }));
vi.mock('@shared/project-removal-confirmation', () => ({ projectRemovalConfirmation: removal }));

const project: RemoveProjectConfirmation = {
  projectId: 'child', name: 'Child', branch: 'feature', children: [],
  worktree: { cwd: '/root-child', parentCwd: '/root', connection: { type: 'local' } },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('keeps the Shelf project when Main cannot safely delete its checkout', async () => {
  removal.mockReturnValue(project);
  const worktreeRemove = vi.fn().mockResolvedValue({ ok: false, error: 'Preserve original files and attachments.' });
  const source = { commit: 'a'.repeat(40), branch: 'feature', identity: { checkoutPath: '/root-child', gitDir: '/git/child', commonDir: '/git' } };
  vi.stubGlobal('window', { shelfApi: { git: { worktreeRemove }, worktree: { source: vi.fn().mockResolvedValue(source) } } });
  await expect(confirmProjectRemoval(project, true)).rejects.toThrow('Preserve original files and attachments');
  expect(worktreeRemove).toHaveBeenCalledWith(project.projectId, source);
  expect(emit).not.toHaveBeenCalled();
});

it('removes only the Shelf project when the user chooses to keep the checkout', async () => {
  removal.mockReturnValue(project);
  const worktreeRemove = vi.fn();
  vi.stubGlobal('window', { shelfApi: { git: { worktreeRemove } } });
  await confirmProjectRemoval(project, false);
  expect(worktreeRemove).not.toHaveBeenCalled();
  expect(emit).toHaveBeenCalledWith(Events.REMOVE_PROJECT, project.projectId, { expectedProjectIds: [project.projectId] });
});
