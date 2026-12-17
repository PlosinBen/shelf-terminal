import { beforeEach, expect, it, vi } from 'vitest';
import { NOTES_TRASH_MCP } from '@shared/notes-trash';
import { notesTrashTools } from './notes-trash-tools';

const { caller, hasIncoming, isAutopilotWorker, get, resolveRoot, moveToTrash, restoreFromTrash } = vi.hoisted(() => ({
  caller: vi.fn(), hasIncoming: vi.fn(), isAutopilotWorker: vi.fn(), get: vi.fn(), resolveRoot: vi.fn(), moveToTrash: vi.fn(), restoreFromTrash: vi.fn(),
}));
vi.mock('./delegation-runtime', () => ({ requireDelegationRuntime: () => ({ caller, service: { hasIncoming, isAutopilotWorker } }) }));
vi.mock('../projects/repository-provider', () => ({ getProjectsRepository: () => ({ get }) }));
vi.mock('../records/notes-trash-service', () => ({
  resolveNotesTrashRoot: resolveRoot,
}));

vi.mock('../records/root-notes', () => ({
  getRootNotes: () => ({
    transferTrash: (_projectId: string, target: { id: string; expectedRevision: number }, restore: boolean, authorize: () => void) =>
      (restore ? restoreFromTrash : moveToTrash)('root', target.id, target.expectedRevision, authorize),
  }),
}));

const trusted = { projectId: 'child', agentViewId: 'view' };
const target = { id: 'abcd0123', expectedRevision: 4 };
const move = notesTrashTools[NOTES_TRASH_MCP.move.operation].run;
const restore = notesTrashTools[NOTES_TRASH_MCP.restore.operation].run;

beforeEach(() => {
  vi.resetAllMocks();
  caller.mockReturnValue(trusted);
  get.mockReturnValue({ agentViews: { view: {} } });
  resolveRoot.mockReturnValue('root');
  const forward = (_root: string, _id: string, _revision: number, authorize: () => void) => {
    authorize();
    return { ok: true };
  };
  moveToTrash.mockImplementation(forward);
  restoreFromTrash.mockImplementation(forward);
});

it('takes the root from the trusted View binding and exposes only reversible note mutations', async () => {
  await expect(move(target, trusted)).resolves.toEqual({ ok: true });
  await expect(restore(target, trusted)).resolves.toEqual({ ok: true });
  expect(moveToTrash).toHaveBeenCalledWith('root', target.id, 4, expect.any(Function));
  expect(restoreFromTrash).toHaveBeenCalledWith('root', target.id, 4, expect.any(Function));
  await expect(move({ ...target, rootProjectId: 'other', role: 'parent' }, trusted)).rejects.toThrow();
  expect(Object.keys(notesTrashTools)).toHaveLength(2);
});

it('rejects workers, consultants and stale Views when the repository runs the authorization check', async () => {
  await expect(move(target, { ...trusted, consultationId: 'consult' })).rejects.toThrow('Parent Agent');
  await expect(restore(target, { ...trusted, isActive: () => false })).rejects.toThrow('Parent Agent');
  isAutopilotWorker.mockReturnValueOnce(true);
  await expect(move(target, trusted)).rejects.toThrow('Parent Agent');
  hasIncoming.mockReturnValueOnce(true);
  await expect(restore(target, trusted)).rejects.toThrow('Parent Agent');
  get.mockReturnValueOnce({ agentViews: { view: { role: 'worker' } } });
  await expect(restore(target, trusted)).rejects.toThrow('Parent Agent');
  resolveRoot.mockReturnValueOnce('root').mockReturnValueOnce('other');
  await expect(move(target, trusted)).rejects.toThrow('Parent Agent');
  caller.mockImplementationOnce(() => { throw new Error('Missing or stale trusted Agent View binding'); });
  await expect(restore(target, trusted)).rejects.toThrow('stale trusted Agent');
});
