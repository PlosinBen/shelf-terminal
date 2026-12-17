import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { NOTES_IMPORT_IPC } from '@shared/notes-import';
import { registerNotesImportHandlers } from './notes-import';

const fixture = vi.hoisted(() => ({
  handle: vi.fn(),
  showOpenDialog: vi.fn(),
  getProject: vi.fn(),
  canAccess: vi.fn(),
  createConnector: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: fixture.handle },
  dialog: { showOpenDialog: fixture.showOpenDialog },
  BrowserWindow: { fromWebContents: () => ({}) },
}));
vi.mock('../projects/repository-provider', () => ({ getProjectsRepository: () => ({ get: fixture.getProject }) }));
vi.mock('./main-frame', () => ({ canAccessProjectFrame: fixture.canAccess }));
vi.mock('../connector', () => ({ createConnector: fixture.createConnector }));

it('uses native local selection for a remote project and binds selection to the owner and project target', async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'shelf-import-ipc-'));
  try {
    const source = path.join(profile, 'Selected.md');
    await writeFile(source, 'User selection\n');
    const project = { cwd: '/work', connection: { type: 'docker', container: 'fixture' } };
    fixture.getProject.mockReturnValue(project);
    fixture.canAccess.mockReturnValue(false);
    fixture.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [source] });
    const create = vi.fn(async () => ({ id: 'created' }));
    registerNotesImportHandlers(create);

    const handlers = Object.fromEntries(fixture.handle.mock.calls);
    const event = { sender: {}, senderFrame: {} };
    const start = handlers[NOTES_IMPORT_IPC.start];
    const commit = handlers[NOTES_IMPORT_IPC.commit];
    await expect(start(event, 'project', 'local')).rejects.toThrow('owning Shelf project window');
    expect(fixture.showOpenDialog).not.toHaveBeenCalled();

    fixture.canAccess.mockReturnValue(true);
    const picked = await start(event, 'project', 'local');
    const [file] = picked.files;
    expect(file).toEqual({ id: expect.any(String), name: 'Selected.md' });
    expect(fixture.showOpenDialog).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      properties: expect.arrayContaining(['openFile', 'multiSelections']),
    }));
    expect(fixture.createConnector).not.toHaveBeenCalled();
    const args = ['project', picked.sessionId, [file.id]] as const;
    expect(() => commit({ ...event, senderFrame: {} }, ...args)).toThrow('expired');
    expect(() => commit(event, 'other', picked.sessionId, [file.id])).toThrow('expired');
    project.cwd = '/changed';
    expect(() => commit(event, ...args)).toThrow('expired');
    project.cwd = '/work';
    await expect(commit(event, ...args)).resolves.toMatchObject([{ ok: true, noteId: 'created' }]);
    expect(create).toHaveBeenCalledExactlyOnceWith('project', expect.objectContaining({
      origin: 'user', source: { projectId: 'project' }, body: 'User selection\n',
    }));

    await handlers[NOTES_IMPORT_IPC.close](event, 'project', picked.sessionId);
    expect(() => commit(event, ...args)).toThrow('expired');
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
