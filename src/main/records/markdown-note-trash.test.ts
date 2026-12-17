import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RECORD_ORIGIN } from '@shared/agent-message-board';
import { NOTES_TRASH_DAY_MS as DAY } from '@shared/notes-trash';
import type { CreateMarkdownNote } from '@shared/markdown-note';
import { createMarkdownNoteRepository } from './markdown-note-repository';

const start = Date.parse('2026-01-01T00:00:00.000Z');
const input: CreateMarkdownNote = {
  origin: RECORD_ORIGIN.USER, source: { projectId: 'child' }, category: 'note', title: 'Same filename', body: 'Body', isDone: true,
};
let base: string;
let now: number;
let repo: ReturnType<typeof createMarkdownNoteRepository>;

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'shelf-notes-trash-'));
  now = start;
  repo = createMarkdownNoteRepository(base, { now: () => now });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(base, { recursive: true, force: true });
});

it('moves the entire folder and restores the original note, including unlinked and same-named images', async () => {
  const first = await repo.create('root', input, new Map([['same.png', Buffer.from('first')]]));
  const second = await repo.create('root', input, new Map([['same.png', Buffer.from('second')]]));
  await repo.writeImage('root', first.id, 'unlinked.png', Buffer.from('orphan'));
  await repo.moveToTrash('root', first.id, 1);
  expect(await repo.list('root')).toEqual([second]);
  expect(await repo.listTrash('child')).toEqual([]);
  expect(await repo.listTrash('root')).toEqual([{ ...first, trashedAt: new Date(start).toISOString() }]);
  expect(await repo.readTrashImage('root', first.id, 1, 'same.png')).toEqual(Buffer.from('first'));
  expect(await repo.restoreFromTrash('root', first.id, 1)).toEqual({ ok: true, note: { ...first, revision: 2 } });
  expect(await repo.readImage('root', first.id, 'unlinked.png')).toEqual(Buffer.from('orphan'));
  expect(await repo.readImage('root', first.id, 'same.png')).toEqual(Buffer.from('first'));
  expect(await repo.readImage('root', second.id, 'same.png')).toEqual(Buffer.from('second'));
});

it('rechecks stale mutations, batches and restore against the root queue across repository instances', async () => {
  const first = await repo.create('root', input);
  const second = await repo.create('root', input);
  const concurrent = createMarkdownNoteRepository(base, { now: () => now });
  const edited = await repo.update('root', first.id, { expectedRevision: 1, body: 'Updated' });
  const moved = await concurrent.moveBatchToTrash('root', [{ id: first.id, expectedRevision: 1 }, { id: second.id, expectedRevision: 1 }]);
  expect(edited?.ok).toBe(true);
  expect(moved).toMatchObject([{ ok: false, code: 'revision_conflict', currentRevision: 2 }, { ok: true }]);
  await repo.moveToTrash('root', first.id, 2);
  now += 30 * DAY;
  let enterRestore!: () => void;
  const restoreStarted = new Promise<void>(resolve => { enterRestore = resolve; });
  const restore = repo.restoreFromTrash('root', first.id, 2, enterRestore);
  await restoreStarted;
  const [restored, expired] = await Promise.all([
    restore,
    concurrent.expireTrash('root', () => 30),
  ]);
  expect(restored).toMatchObject({ ok: true, note: { body: 'Updated', revision: 3 } });
  expect(expired).toBe(1);
  await repo.moveToTrash('root', first.id, 3);
  await expect(repo.purgeTrash('root', [{ id: first.id, expectedRevision: 2 }])).rejects.toThrow('Trash changed');
  expect(await repo.expireTrash('root', () => 30)).toBe(0);
  now += 30 * DAY - 1;
  expect(await repo.expireTrash('root', () => 30)).toBe(0);
  now++;
  expect(await repo.expireTrash('root', () => 30)).toBe(1);
});

it('preserves active, unrelated, undated and future-dated data under invalid policy or uncertain age', async () => {
  const active = await repo.create('root', input);
  const undated = await repo.create('root', input);
  const eligible = await repo.create('root', input);
  const future = await repo.create('root', input);
  await repo.moveToTrash('root', undated.id, 1);
  await repo.moveToTrash('root', eligible.id, 1);
  now += 60 * DAY;
  await repo.moveToTrash('root', future.id, 1);
  now -= 30 * DAY;
  const trash = path.join(base, 'projects', 'root', 'trash');
  const folder = (await fs.readdir(trash)).find(name => name.includes(undated.id))!;
  await fs.rename(path.join(trash, folder), path.join(trash, folder.slice(15)));
  await fs.mkdir(path.join(trash, 'unrelated'));
  for (const invalid of [undefined, null, '1', 0, -1, 1.5, Infinity]) expect(await repo.expireTrash('root', () => invalid)).toBe(0);
  expect(await repo.expireTrash('root', () => 30)).toBe(1);
  expect(await repo.list('root')).toEqual([active]);
  expect((await repo.listTrash('root')).map(note => [note.id, note.trashedAt])).toEqual([
    [future.id, new Date(start + 60 * DAY).toISOString()], [undated.id, null],
  ]);
  expect(await fs.readdir(trash)).toContain('unrelated');
});

it('fails safely on assigned notes, traversal, destination collisions and restore rename failure', async () => {
  const note = await repo.create('root', input);
  const assigned = createMarkdownNoteRepository(base, { now: () => now, isAssigned: () => true });
  await expect(assigned.moveToTrash('root', note.id, 1)).rejects.toThrow('Assigned');
  await expect(repo.moveToTrash('root', '../root', 1)).rejects.toThrow();
  const notes = path.join(base, 'projects', 'root', 'notes');
  const [folder] = await fs.readdir(notes);
  await repo.moveToTrash('root', note.id, 1);
  await expect(assigned.purgeTrash('root', [{ id: note.id, expectedRevision: 1 }])).rejects.toThrow('Assigned');
  const target = path.join(await fs.realpath(notes), folder);
  await fs.writeFile(target, 'unrelated file');
  await expect(repo.restoreFromTrash('root', note.id, 1)).rejects.toThrow('destination already exists');
  expect(await fs.readFile(target, 'utf8')).toBe('unrelated file');
  await fs.unlink(target);
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, 'rename').mockImplementation((from, to) => {
    if (to === target) return Promise.reject(new Error('rename failed'));
    return rename(from, to);
  });
  await expect(repo.restoreFromTrash('root', note.id, 1)).rejects.toThrow('rename failed');
  expect(await repo.get('root', note.id)).toBeNull();
  expect(await repo.listTrash('root')).toMatchObject([{ id: note.id, revision: 2 }]);
  vi.restoreAllMocks();
  expect(await repo.restoreFromTrash('root', note.id, 2)).toMatchObject({ ok: true });
});

it('retries interrupted purges without exposing partially deleted folders for restore', async () => {
  const note = await repo.create('root', input);
  await repo.moveToTrash('root', note.id, 1);
  const rm = fs.rm.bind(fs);
  vi.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
    if (path.basename(String(target)).startsWith('.purge-')) {
      await fs.unlink(path.join(String(target), 'note.md'));
      throw new Error('purge interrupted');
    }
    return rm(target, options);
  });
  await expect(repo.purgeTrash('root', [{ id: note.id, expectedRevision: 1 }])).rejects.toThrow('purge interrupted');
  expect(await repo.restoreFromTrash('root', note.id, 1)).toBeNull();
  const trash = path.join(base, 'projects', 'root', 'trash');
  expect(await fs.readdir(trash)).toEqual([expect.stringMatching(/^\.purge-/)]);
  vi.restoreAllMocks();
  await repo.expireTrash('root', () => 30);
  expect(await fs.readdir(trash)).toEqual([]);
});

it('rejects a symlink in the managed Trash path without touching its target', async () => {
  const note = await repo.create('root', input);
  const outside = path.join(base, 'outside-root');
  const trash = path.join(base, 'projects', 'root', 'trash');
  await fs.mkdir(outside);
  const file = path.join(outside, 'keep.txt');
  await fs.writeFile(file, 'keep');
  await fs.symlink(outside, trash, 'junction');
  await expect(repo.moveToTrash('root', note.id, 1)).rejects.toThrow('Expected a note storage directory');
  await expect(repo.expireTrash('root', () => 30)).rejects.toThrow('Expected a note storage directory');
  expect(await repo.get('root', note.id)).toEqual(note);
  expect(await fs.readFile(file, 'utf8')).toBe('keep');
});
