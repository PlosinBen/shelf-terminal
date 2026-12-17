import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MARKDOWN_NOTE_BODY_LIMIT } from '@shared/markdown-note';
import { createNotesImportSession } from './notes-import';
import { decodeImportText, remoteImportSource } from './notes-import-sources';
import { createMarkdownNoteRepository } from './records/markdown-note-repository';

let temp: string;
beforeEach(async () => {
  temp = await mkdtemp(path.join(os.tmpdir(), 'shelf-import-unit-'));
});
afterEach(async () => {
  await rm(temp, { recursive: true, force: true });
});

it('creates independent user notes, preserves every source byte, and retries only failed files', async () => {
  const source = path.join(temp, 'Source.md');
  const missing = path.join(temp, 'Later.txt');
  const body = '\uFEFF---\r\norigin: agent\r\nsource: a different project\r\n---\r\n![Image][picture]\r\n\r\n[picture]: ./photo.png\r\n';
  await writeFile(source, body);
  const repository = createMarkdownNoteRepository(temp);
  const create = vi.fn(async (_projectId, input) => repository.create('root', input));
  const session = createNotesImportSession('child');
  const [first, second] = session.local([source, missing, source]).files;

  const results = await session.commit([first.id, second.id], create);
  expect(results).toEqual([
    { ...first, ok: true, noteId: expect.any(String), relativeImages: true },
    { ...second, ok: false, error: expect.any(String) },
  ]);
  expect(await repository.list('root')).toEqual([expect.objectContaining({
    title: 'Source.md', origin: 'user', source: { projectId: 'child' }, rootProjectId: 'root',
    body, isDone: false, images: [],
  })]);
  expect(await readFile(source, 'utf8')).toBe(body);
  await expect(session.commit([first.id, second.id], create)).rejects.toThrow('current selection');
  await writeFile(missing, 'Newly available');
  await expect(session.commit([second.id], create)).resolves.toEqual([
    { ...second, ok: true, noteId: expect.any(String), relativeImages: false },
  ]);
  expect(create).toHaveBeenCalledTimes(2);
  expect(await repository.list('root')).toHaveLength(2);
});

it('rejects duplicate, forged, oversized and non-text selections without truncating a valid note', async () => {
  const huge = path.join(temp, 'huge.txt');
  const malformed = path.join(temp, 'binary.md');
  const unsupported = path.join(temp, 'other.png');
  await writeFile(huge, 'a'.repeat(MARKDOWN_NOTE_BODY_LIMIT + 1));
  await writeFile(malformed, Buffer.from([0xc3, 0x28]));
  await writeFile(unsupported, 'hi');
  const create = vi.fn(async () => ({ id: 'note' }));
  const session = createNotesImportSession('root');
  const ids = session.local([huge, malformed, unsupported]).files.map(file => file.id);
  await expect(session.commit([ids[0], '../other.png'], create)).rejects.toThrow('current selection');
  await expect(session.commit([ids[0], ids[0]], create)).rejects.toThrow('current selection');
  expect((await session.commit(ids, create)).map(result => result.ok)).toEqual([false, false, false]);
  expect(create).not.toHaveBeenCalled();
  expect(decodeImportText(Buffer.from('界'.repeat(MARKDOWN_NOTE_BODY_LIMIT)))).toHaveLength(MARKDOWN_NOTE_BODY_LIMIT);
});

describe.skipIf(process.platform === 'win32')('POSIX source filesystem', () => {
  const exec = promisify(execFile);
  const remote = remoteImportSource({
    exec: async (cwd, command) => exec('/bin/sh', ['-c', command], { cwd }),
  });

  it('lists one level, quotes filenames, rejects symlinks and retains successful selection across folder changes', async () => {
    const folder = await mkdtemp(path.join(await realpath(temp), "I'm remote; "));
    await mkdir(path.join(folder, 'sub'));
    await writeFile(path.join(folder, 'sub', 'nested.md'), 'Nested');
    const filename = "-old'; $(echo bad).MD";
    const body = '![remote](https://example.com/photo.png)\r\n';
    await writeFile(path.join(folder, filename), body);
    await writeFile(path.join(folder, 'skip.pdf'), 'Skip');
    await symlink(path.join(folder, filename), path.join(folder, 'link.md'));
    const session = createNotesImportSession('project');
    const listing = await session.remote(remote, folder);
    expect(listing.files.map(file => file.name)).toEqual([filename]);
    expect(listing.folders.map(dir => dir.name)).toEqual(['sub']);
    await expect(session.browse(remote, '../')).rejects.toThrow('current listing');
    const create = vi.fn(async () => ({ id: 'note' }));
    await expect(session.commit([listing.files[0].id], create)).resolves.toEqual([
      { ...listing.files[0], ok: true, noteId: 'note', relativeImages: false },
    ]);
    expect(create).toHaveBeenCalledWith('project', expect.objectContaining({ body, title: filename }));
    const sub = await session.browse(remote, listing.folders[0].id);
    expect(sub.files.map(file => file.name)).toEqual(['nested.md']);
    await expect(session.commit([listing.files[0].id], create)).rejects.toThrow('current selection');
    const back = await session.browse(remote, sub.parentId!);
    expect(back.files).toEqual([]);
    expect(await readFile(path.join(folder, filename), 'utf8')).toBe(body);
  });

  it('rejects a linked source or a replaced remote directory after selection', async () => {
    const folder = path.join(await realpath(temp), 'source');
    await mkdir(folder);
    const file = path.join(folder, 'source.md');
    const original = path.join(temp, 'original.md');
    await writeFile(file, 'source');
    await writeFile(original, 'outside');
    const listed = await remote.list(folder);
    await rm(file);
    await symlink(original, file);
    await expect(remote.read(listed, 'source.md')).rejects.toThrow();
    await expect(remote.read(listed, '../original.md')).rejects.toThrow('Choose');
    const local = createNotesImportSession('project');
    const selected = local.local([file]);
    const create = vi.fn(async () => ({ id: 'note' }));
    await expect(local.commit([selected.files[0].id], create)).resolves.toMatchObject([{ ok: false }]);
    expect(create).not.toHaveBeenCalled();

    await rename(folder, folder + '-old');
    await mkdir(folder);
    await writeFile(file, 'replacement');
    await expect(remote.read(listed, 'source.md')).rejects.toThrow('folder changed');
    await symlink(folder, folder + '-link');
    await expect(remote.list(folder + '-link')).rejects.toThrow();
  });
});
