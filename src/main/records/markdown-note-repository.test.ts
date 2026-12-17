import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOARD_SCOPE, RECORD_ORIGIN, type BoardRecord } from '@shared/agent-message-board';
import { MARKDOWN_NOTE_BODY_LIMIT, NOTE_REVISION_CONFLICT, type CreateMarkdownNote } from '@shared/markdown-note';
import { createMarkdownNoteRepository } from './markdown-note-repository';

const input: CreateMarkdownNote = {
  origin: RECORD_ORIGIN.USER, source: { projectId: 'child' }, category: 'note', title: 'Original title', body: 'Body',
};

const legacy: BoardRecord = {
  ...input, origin: RECORD_ORIGIN.USER, scope: BOARD_SCOPE.PROJECT, id: 'legacy-with-dashes', isDone: true,
  createdAt: '', updatedAt: '2025-05-01T00:00:00.000Z', images: ['old.png'],
  body: '![old](./images/old.png)',
};

describe('Markdown note repository', () => {
  let base: string;
  let repo: ReturnType<typeof createMarkdownNoteRepository>;
  let notes: string;

  beforeEach(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'shelf-markdown-notes-'));
    repo = createMarkdownNoteRepository(base);
    notes = path.join(base, 'projects', 'root', 'notes');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(base, { recursive: true, force: true });
  });

  it('round trips YAML and the exact body and keeps the original directory when renamed', async () => {
    const fields = { ...input, title: 'Original title: # "quoted"\n2025-05-01', body: '\n---\nbody\r\n\n' };
    const created = await repo.create('root', fields);
    const dir = `${created.id}-original_title_quoted_2025_05_01`;
    const raw = await fs.readFile(path.join(notes, dir, 'note.md'), 'utf8');
    expect(raw).toMatch(/^---\n/);
    expect(raw.endsWith(fields.body)).toBe(true);
    expect(await createMarkdownNoteRepository(base).get('root', created.id)).toEqual(created);
    expect(await repo.list('other')).toEqual([]);
    expect(await repo.get('other', created.id)).toBeNull();
    await fs.writeFile(path.join(notes, 'legacy.md'), 'old file');
    const renamed = await repo.update('root', created.id, { expectedRevision: 1, title: 'Renamed' });
    expect(renamed).toMatchObject({ ok: true, note: { title: 'Renamed', body: fields.body, rootProjectId: 'root', revision: 2 } });
    expect(await fs.readdir(notes)).toEqual([dir, 'legacy.md'].sort());
  });

  it('serializes competing writes across instances and protects immutable fields', async () => {
    const { id } = await repo.create('root', input);
    const edit = { expectedRevision: 1, body: { kind: 'append', text: ' changed' } as const, origin: RECORD_ORIGIN.AGENT };
    const results = await Promise.all([
      repo.update('root', id, edit),
      createMarkdownNoteRepository(base).update('root', id, edit),
    ]);
    expect(results.filter(result => result?.ok)).toEqual([
      { ok: true, note: expect.objectContaining({ body: 'Body changed', revision: 2, origin: RECORD_ORIGIN.USER }) },
    ]);
    expect(results.filter(result => result?.ok === false)).toEqual([
      { ok: false, code: NOTE_REVISION_CONFLICT, currentRevision: 2 },
    ]);
    await expect(repo.update('root', id, {
      expectedRevision: 2, body: { kind: 'replace', search: 'changed', replacement: 'updated' },
    })).resolves.toMatchObject({ ok: true, note: { body: 'Body updated', revision: 3 } });
    await expect(repo.update('root', id, {
      expectedRevision: 3, body: { kind: 'replace', search: 'd', replacement: '*' },
    })).rejects.toThrow('exactly one');
    await expect(repo.update('root', id, {
      expectedRevision: 3, body: 'x'.repeat(MARKDOWN_NOTE_BODY_LIMIT + 1),
    })).rejects.toThrow('200000');
    expect(await repo.get('root', id)).toMatchObject({ revision: 3, body: 'Body updated' });
  });

  it('stores images per note and retains files when their references are removed', async () => {
    const bytes = Buffer.from('first');
    const first = await repo.create('root', { ...input, body: '![one](./images/one.png)' }, new Map([['one.png', bytes]]));
    const second = await repo.create('root', input);
    await repo.writeImage('root', second.id, 'one.png', Buffer.from('second'));
    await expect(repo.writeImage('root', first.id, 'ONE.png', Buffer.from('overwrite'))).rejects.toThrow('already exists');
    await expect(repo.update('root', first.id, { expectedRevision: 1, images: ['missing.png'] })).rejects.toThrow('Missing');
    await repo.update('root', first.id, { expectedRevision: 1, images: [], body: '' });
    expect(await repo.get('root', first.id)).toMatchObject({ images: [], body: '', revision: 2 });
    expect(await repo.readImage('root', first.id, 'one.png')).toEqual(bytes);
    expect(await repo.readImage('root', second.id, 'one.png')).toEqual(Buffer.from('second'));
  });

  it('imports legacy IDs, metadata and bytes and accepts identical retries after an edit', async () => {
    const bytes = Buffer.from('old image');
    const images = new Map([['old.png', bytes]]);
    await Promise.all([
      repo.importLegacy('root', legacy, images),
      createMarkdownNoteRepository(base).importLegacy('root', legacy, images),
    ]);
    const { scope: _scope, ...fields } = legacy;
    expect(await repo.get('root', legacy.id)).toEqual({ ...fields, rootProjectId: 'root', revision: 1 });
    await repo.update('root', legacy.id, { expectedRevision: 1, body: 'edited', images: [] });
    await createMarkdownNoteRepository(base).importLegacy('root', legacy, images);
    await expect(repo.importLegacy('root', { ...legacy, title: 'Different source content' }, images)).rejects.toThrow('import conflict');
    await expect(repo.importLegacy('root', legacy, new Map([['old.png', Buffer.from('other')]]))).rejects.toThrow('import conflict');
    expect(await repo.get('root', legacy.id)).toMatchObject({ revision: 2, body: 'edited' });
    expect(await repo.readImage('root', legacy.id, 'old.png')).toEqual(bytes);
    const dir = path.join(notes, `${legacy.id}-original_title`);
    await fs.unlink(path.join(dir, 'images', 'old.png'));
    await expect(repo.importLegacy('root', legacy, images)).rejects.toThrow('import conflict');
  });

  it('imports project agent sources with defaults and rejects App scope and unproven ID collisions', async () => {
    const agent: BoardRecord = {
      id: 'agent-id', origin: RECORD_ORIGIN.AGENT, category: 'memo', title: '🤖', body: 'original',
      source: { projectId: 'child', sessionId: 'session', viewId: 'view' },
      scope: BOARD_SCOPE.PROJECT, createdAt: '2025-05-01T00:00:00Z', updatedAt: '2025-05-02T00:00:00Z',
    };
    await expect(repo.importLegacy('root', { ...agent, scope: BOARD_SCOPE.APP }, new Map())).rejects.toThrow('project records');
    await repo.importLegacy('root', agent, new Map());
    expect(await repo.get('root', agent.id)).toMatchObject({
      source: agent.source, origin: agent.origin, category: agent.category, revision: 1, images: [], isDone: false,
    });
    const created = await repo.create('root', input);
    await expect(repo.importLegacy('root', { ...agent, id: created.id }, new Map())).rejects.toThrow('import conflict');
    expect(await repo.get('root', created.id)).toEqual(created);
  });

  it('publishes no partial import when directory publication fails and allows retry', async () => {
    const images = new Map([['old.png', Buffer.from('image')]]);
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('publication failed'));
    await expect(repo.importLegacy('root', legacy, new Map())).rejects.toThrow('match supplied files');
    await expect(repo.importLegacy('root', legacy, images)).rejects.toThrow('publication failed');
    expect(await fs.readdir(notes)).toEqual([]);
    expect(await repo.list('root')).toEqual([]);
    rename.mockRestore();
    await repo.importLegacy('root', legacy, images);
    expect(await repo.readImage('root', legacy.id, 'old.png')).toEqual(images.get('old.png'));
  });

  it('rejects traversal and refuses symlinked storage directories, notes and images', async () => {
    const outside = path.join(base, 'outside');
    await fs.mkdir(outside);
    await expect(repo.create('../outside', input)).rejects.toThrow();
    await expect(repo.create('root', input, new Map([['../escape', Buffer.from('no')]]))).rejects.toThrow();
    const { id } = await repo.create('root', input);
    const dir = path.join(notes, `${id}-original_title`);
    await fs.symlink(outside, path.join(dir, 'images'), 'junction');
    await expect(repo.writeImage('root', id, 'test.png', Buffer.from('no'))).rejects.toThrow('directory');
    await expect(repo.readImage('root', id, 'test.png')).rejects.toThrow('directory');
    await fs.unlink(path.join(dir, 'images'));
    await fs.mkdir(path.join(dir, 'images'));
    const target = path.join(outside, 'private.png');
    await fs.writeFile(target, 'untouched');
    await fs.symlink(target, path.join(dir, 'images', 'test.png'));
    await expect(repo.readImage('root', id, 'test.png')).rejects.toThrow('regular note file');
    await fs.rename(path.join(dir, 'note.md'), path.join(outside, 'note.md'));
    await fs.symlink(path.join(outside, 'note.md'), path.join(dir, 'note.md'));
    await expect(repo.get('root', id)).rejects.toThrow('regular note file');
    await fs.symlink(outside, path.join(base, 'projects', 'other'), 'junction');
    await expect(repo.create('other', input)).rejects.toThrow('directory');
    expect(await fs.readFile(target, 'utf8')).toBe('untouched');
  });
});
