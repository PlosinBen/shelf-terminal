import type { WebContents } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC } from '@shared/ipc-channels';
import { bindDetachedProjectFrame, releaseDetachedProjectFrame, setProjectTabOwner } from './main-frame';
import { registerNotesHandlers } from './notes';
import { rootNotesRecipients } from './notes-frame';
import { registerAgentBoardHandlers } from './agent-board';

const mocks = vi.hoisted(() => ({
  handle: vi.fn(), main: vi.fn(), store: vi.fn(), trash: vi.fn(),
}));
vi.mock('electron', () => ({ ipcMain: { handle: mocks.handle } }));
vi.mock('../app-state', () => ({ getMainWindow: mocks.main }));
vi.mock('../projects/repository-provider', () => ({
  getProjectsRepository: () => ({ get: (id: string) => ['one', 'two'].includes(id) ? { id } : null }),
}));
vi.mock('../records/root-notes', () => ({
  getRootNotes: () => ({
    list: async () => [], get: mocks.store, createUser: mocks.store, update: mocks.store,
    writeImage: mocks.store, readImage: mocks.store, transferTrash: mocks.trash, moveDoneToTrash: mocks.store,
  }),
}));
vi.mock('../records/root-board', () => ({ getBoardRecord: mocks.store, listBoardRecords: mocks.store }));

function contents() {
  return { mainFrame: {}, isDestroyed: vi.fn(() => false) } as unknown as WebContents;
}
let main: WebContents;
let detached: WebContents;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.store.mockResolvedValue({ id: 'note' });
  main = contents();
  detached = contents();
  mocks.main.mockReturnValue({ webContents: main });
  bindDetachedProjectFrame('one', detached);
  setProjectTabOwner('one', detached);
  mocks.trash.mockResolvedValue({ ok: true });
  registerNotesHandlers();
  registerAgentBoardHandlers();
});
afterEach(() => releaseDetachedProjectFrame('one', detached));

function invoke(channel: string, sender: WebContents, args: unknown[], senderFrame = sender.mainFrame) {
  const handler = mocks.handle.mock.calls.find(([name]) => name === channel)?.[1];
  return Promise.resolve().then(() => handler({ sender, senderFrame }, ...args));
}

const payload = (projectId: string) => ({
  projectId, noteId: 'note', filename: 'paste.png', ext: 'png', buffer: new ArrayBuffer(1),
  body: 'Quick', patch: { expectedRevision: 1 }, expectedRevision: 1, targets: [],
});
const cases: Array<[string, (projectId: string) => unknown[]]> = [
  ...[IPC.NOTES_LIST, IPC.ROOT_NOTES_LIST, IPC.NOTES_CREATE].map(channel =>
    [channel, (id: string) => [id]] as [string, (id: string) => unknown[]]),
  ...[IPC.NOTES_GET, IPC.ROOT_NOTES_GET, IPC.NOTES_QUICK_CREATE, IPC.NOTES_UPDATE, IPC.NOTES_DELETE,
    IPC.NOTES_DELETE_ALL_DONE, IPC.NOTES_SAVE_IMAGE, IPC.NOTES_READ_IMAGE].map(channel =>
    [channel, (id: string) => [payload(id)]] as [string, (id: string) => unknown[]]),
  [IPC.AGENT_BOARD_LIST, id => [id, 'project']],
  [IPC.AGENT_BOARD_GET, id => [id, 'note']],
];

it.each(cases)('%s requires the live Project owner top frame', async (channel, args) => {
  await expect(invoke(channel, detached, args('two'))).rejects.toThrow(/owner frame/);
  await expect(invoke(channel, contents(), args('two'))).rejects.toThrow(/owner frame/);
  await expect(invoke(channel, main, args('two'), {} as WebContents['mainFrame'])).rejects.toThrow(/owner frame/);
  await expect(invoke(channel, main, args('missing'))).rejects.toThrow(/Unknown Project/);
  await expect(invoke(channel, main, args('one'))).rejects.toThrow(/owner frame/);
  expect(mocks.store).not.toHaveBeenCalled();
  expect(mocks.trash).not.toHaveBeenCalled();
  await expect(invoke(channel, detached, args('one'))).resolves.not.toBeInstanceOf(Error);
  await expect(invoke(channel, main, args('two'))).resolves.not.toBeInstanceOf(Error);
});

it('limits change recipients to current owners of the affected root', () => {
  const otherWindow = contents();
  bindDetachedProjectFrame('three', otherWindow);
  setProjectTabOwner('three', otherWindow);
  const projects = [
    { id: 'one', parentProjectId: null },
    { id: 'two', parentProjectId: 'one' },
    { id: 'three', parentProjectId: null },
  ];
  try {
    expect(rootNotesRecipients('one', projects)).toEqual(new Set([main, detached]));
    expect(rootNotesRecipients('three', projects)).toEqual(new Set([otherWindow]));
    setProjectTabOwner('one', null);
    expect(rootNotesRecipients('one', projects)).toEqual(new Set([main]));
  } finally {
    releaseDetachedProjectFrame('three', otherWindow);
  }
});
