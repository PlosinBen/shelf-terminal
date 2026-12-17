import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOARD_SCOPE, RECORD_ORIGIN, type BoardRecord, type UserRecord } from '@shared/agent-message-board';
import { createProjectCleanup } from '../projects/project-cleanup';
import type { Project } from '@shared/projects';
import { createLegacyRecordMigration } from './legacy-migration';
import { decodeLegacyNote, encodeLegacyNote } from './legacy-note-codec';
import { recordFile } from './record-codec';
import { createProjectRootResolver } from './project-root';

const root = { id: 'root', parentProjectId: null };
const child = { id: 'child', parentProjectId: root.id };
const other = { id: 'other', parentProjectId: null };
const projects = [root, child, other];
const uuid = 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6';
const createdAt = '2026-11-26T00:00:00.000Z';
const updatedAt = '2026-11-27T00:00:00.000Z';

function user(id: string, projectId: string, images: string[] = []): UserRecord {
  return {
    id, source: { projectId }, images, scope: BOARD_SCOPE.PROJECT, origin: RECORD_ORIGIN.USER,
    title: '筆記', body: '# body\n\nLast line\n', category: 'note', isDone: true, createdAt, updatedAt,
  };
}

describe('project root resolution', () => {
  it('follows canonical identities across multiple levels and keeps roots separate', () => {
    const resolve = createProjectRootResolver([...projects, { id: 'grandchild', parentProjectId: child.id }]);
    expect(resolve('grandchild')).toBe(root.id);
    expect(resolve(other.id)).toBe(other.id);
  });

  it('rejects duplicate identities, unknown IDs, broken chains, cycles and unsafe IDs', () => {
    expect(() => createProjectRootResolver([root, root])).toThrow('Duplicate project identity');
    expect(() => createProjectRootResolver([root, { ...root, id: 'ROOT' }])).toThrow('Duplicate project identity');
    const resolve = createProjectRootResolver([
      { id: 'x', parentProjectId: 'y' }, { id: 'y', parentProjectId: 'x' },
      { id: 'orphan', parentProjectId: 'missing' }, { id: '../escape', parentProjectId: null },
    ]);
    expect(() => resolve('x')).toThrow('Cyclic project ancestry');
    expect(() => resolve('orphan')).toThrow('Missing project identity: missing');
    expect(() => resolve('caller-supplied')).toThrow('Missing project identity');
    expect(() => resolve('../escape')).toThrow('Invalid project identity');
  });
});

describe('legacy record migration', () => {
  let data: string;
  beforeEach(async () => { data = await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-records-')); });
  afterEach(async () => { await fs.rm(data, { recursive: true, force: true }); });

  async function write(relativePath: string, content: string | Uint8Array) {
    const file = path.join(data, relativePath);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    return file;
  }

  function childCleanup(
    importLegacy: Parameters<typeof createLegacyRecordMigration>[1],
    removeStorage: (id: string) => Promise<void>,
  ) {
    let current = projects;
    const cleanup = createProjectCleanup({
      recordMigration: { getProjects: () => current, migrate: createLegacyRecordMigration(data, importLegacy) },
      appId: () => 'fixture',
      createRuntime: () => ({ homePath: async () => '/tmp', exec: vi.fn() }),
      teardownProject: async () => ({ confirmed: true, unconfirmedTabIds: [] }),
      removeTargetHistory: async () => '/tmp/history',
      removeStorage,
    });
    cleanup.capture?.({ ...child, connection: { type: 'local' }, agentViews: {} } as Project);
    current = [root, other];
    return () => cleanup.cleanup(child.id);
  }

  it('retains source identities, formats, and root and child images while isolating app and other roots', async () => {
    const note = user(uuid, child.id, ['paste.png']);
    const current = user('ffff0000', root.id, ['paste.png']);
    const previous = {
      id: 'abcdef00', category: 'decision', title: 'Old post', body: 'body\n', createdAt,
      scope: BOARD_SCOPE.PROJECT, source: { projectId: child.id, sessionId: 'session', viewId: 'view' },
    };
    const raw = encodeLegacyNote(note);
    const legacyFile = await write(`projects/child/notes/${uuid}.md`, raw);
    await write('projects/child/images/paste.png', Uint8Array.of(1, 2));
    await write('projects/root/images/paste.png', Uint8Array.of(5, 6));
    await write('projects/root/notes/defaults.md', 'No frontmatter\n');
    await write('agent-message-board/ffff0000.json', recordFile.encode(current));
    await write('agent-message-board/abcdef00.json', JSON.stringify(previous));
    await write('agent-message-board/abcdef01.json', JSON.stringify({ ...previous, id: 'abcdef01', scope: BOARD_SCOPE.APP }));
    await write('agent-message-board/abcdef02.json', recordFile.encode(user('abcdef02', other.id)));
    await write('checkout/.agent/features/feature.md', '# Feature Note');
    const importLegacy = vi.fn(async (_rootId: string, _record: BoardRecord, _images: ReadonlyMap<string, Uint8Array>) => {});

    await createLegacyRecordMigration(data, importLegacy)(child.id, projects);

    expect(importLegacy).toHaveBeenCalledTimes(4);
    expect(importLegacy).toHaveBeenCalledWith(root.id, note, new Map([['paste.png', Buffer.from([1, 2])]]));
    expect(importLegacy).toHaveBeenCalledWith(root.id, current, new Map([['paste.png', Buffer.from([5, 6])]]));
    expect(importLegacy).toHaveBeenCalledWith(root.id, { ...previous, origin: RECORD_ORIGIN.AGENT, updatedAt: createdAt }, new Map());
    expect(importLegacy).toHaveBeenCalledWith(root.id, expect.objectContaining({
      id: 'defaults', body: 'No frontmatter\n', images: [], isDone: false,
    }), new Map());
    expect(await fs.readFile(legacyFile, 'utf8')).toBe(raw);
    await createLegacyRecordMigration(data, importLegacy)(other.id, projects);
    expect(importLegacy).toHaveBeenLastCalledWith(other.id, user('abcdef02', other.id), new Map());
  });

  it('detects ID collisions before importing either source while allowing reuse across roots', async () => {
    await write('projects/root/notes/same.md', 'root');
    await write('projects/child/notes/SAME.md', 'child');
    await write('projects/other/notes/same.md', 'other');
    const importLegacy = vi.fn();
    const migrate = createLegacyRecordMigration(data, importLegacy);
    await expect(migrate(child.id, projects)).rejects.toThrow('Ambiguous legacy record ID');
    expect(importLegacy).not.toHaveBeenCalled();
    await migrate(other.id, projects);
    expect(importLegacy).toHaveBeenCalledExactlyOnceWith(other.id, expect.objectContaining({ id: 'same', body: 'other' }), new Map());
  });

  it('fails discovery when a member of the selected root has an unsafe directory ID', async () => {
    const importLegacy = vi.fn();
    const migrate = createLegacyRecordMigration(data, importLegacy);
    const catalog = [...projects, { id: '../outside', parentProjectId: root.id }];
    await expect(migrate(root.id, catalog)).rejects.toThrow('Invalid project identity');
    expect(importLegacy).not.toHaveBeenCalled();
    await expect(migrate(other.id, catalog)).resolves.toBeUndefined();
  });

  it.each(['../outside.png', 'nested/path.png', '.', 'two\\paths.png'])('rejects unsafe legacy image reference %s', async filename => {
    const file = await write(`projects/child/notes/${uuid}.md`, encodeLegacyNote(user(uuid, child.id, [filename])));
    const importLegacy = vi.fn();
    await expect(createLegacyRecordMigration(data, importLegacy)(child.id, projects)).rejects.toMatchObject({
      message: expect.stringContaining('Could not decode legacy record'),
      cause: expect.objectContaining({ message: 'Invalid legacy note images' }),
    });
    expect(importLegacy).not.toHaveBeenCalled();
    expect(await fs.stat(file)).toBeDefined();
  });

  it.each(['file', 'directory'])('blocks attachment %s symlinks', async kind => {
    const external = await write('outside/paste.png', 'outside');
    await write(`projects/child/notes/${uuid}.md`, encodeLegacyNote(user(uuid, child.id, ['paste.png'])));
    const imageDir = path.join(data, 'projects/child/images');
    if (kind === 'directory') {
      await fs.symlink(path.dirname(external), imageDir, 'junction');
    } else {
      await fs.mkdir(imageDir);
      await fs.symlink(external, path.join(imageDir, 'paste.png'));
    }
    const importLegacy = vi.fn();
    await expect(createLegacyRecordMigration(data, importLegacy)(child.id, projects)).rejects.toThrow('migration incomplete');
    expect(importLegacy).not.toHaveBeenCalled();
  });

  it('can retry partial failures and surfaces an importer conflict without modifying the target or sources', async () => {
    const rootFile = await write('agent-message-board/ffff0000.json', recordFile.encode(user('ffff0000', root.id)));
    const noteFile = await write(`projects/child/notes/${uuid}.md`, encodeLegacyNote(user(uuid, child.id, ['later.png'])));
    const target = new Map<string, BoardRecord>();
    const importLegacy = vi.fn(async (_rootId: string, record: BoardRecord) => {
      const existing = target.get(record.id);
      if (existing) {
        if (existing.body !== record.body) throw new Error('Importer cannot confirm legacy identity');
        return;
      }
      target.set(record.id, record);
    });
    const migrate = createLegacyRecordMigration(data, importLegacy);
    await expect(migrate(child.id, projects)).rejects.toThrow('migration incomplete');
    expect([...target.keys()]).toEqual(['ffff0000']);
    const edited = { ...target.get('ffff0000')!, body: 'Edited destination' };
    target.set(edited.id, edited);
    const image = await write('projects/child/images/later.png', 'image');

    await expect(migrate(root.id, projects)).rejects.toMatchObject({
      errors: [expect.objectContaining({ cause: expect.objectContaining({ message: 'Importer cannot confirm legacy identity' }) })],
    });
    expect(target.get(edited.id)).toBe(edited);
    expect(target.get(uuid)?.source.projectId).toBe(child.id);
    expect(await fs.readFile(image, 'utf8')).toBe('image');
    expect(await fs.readFile(rootFile, 'utf8')).toBe(recordFile.encode(user('ffff0000', root.id)));
    expect(await fs.readFile(noteFile, 'utf8')).toBe(encodeLegacyNote(user(uuid, child.id, ['later.png'])));

    target.set(edited.id, user('ffff0000', root.id));
    await expect(migrate(root.id, projects)).resolves.toBeUndefined();
    expect(target.size).toBe(2);
  });

  it.each([
    ['LF', '', '\n'],
    ['CRLF', '', '\r\n'],
    ['BOM with LF', '\uFEFF', '\n'],
    ['BOM with CRLF', '\uFEFF', '\r\n'],
  ])('preserves %s note bodies and attachments through child cleanup', async (_format, bom, newline) => {
    const note = { ...user(uuid, child.id, ['paste.png']), body: '# Body\r\n\r\nmixed LF\nfinal line\r\n' };
    const header = encodeLegacyNote({ ...note, body: '' }).replaceAll('\n', newline);
    const raw = bom + header + note.body;
    const source = await write(`projects/child/notes/${uuid}.md`, raw);
    const importLegacy = vi.fn(async (rootId: string, record: BoardRecord, images: ReadonlyMap<string, Uint8Array>) => {
      await write(`target/${rootId}/${record.id}.json`, JSON.stringify(record));
      for (const [name, bytes] of images) await write(`target/${rootId}/${record.id}/${name}`, bytes);
    });
    const removeStorage = vi.fn(async (id: string) => { await fs.rm(path.join(data, 'projects', id), { recursive: true }); });
    const cleanup = childCleanup(importLegacy, removeStorage);

    await expect(cleanup()).rejects.toThrow('cleanup failed');
    expect(removeStorage).not.toHaveBeenCalled();
    expect(await fs.readFile(source, 'utf8')).toBe(raw);
    const bytes = Uint8Array.of(21, 22);
    await write('projects/child/images/paste.png', bytes);
    await cleanup();
    expect(removeStorage).toHaveBeenCalledExactlyOnceWith(child.id);
    expect(JSON.parse(await fs.readFile(path.join(data, 'target/root', `${uuid}.json`), 'utf8'))).toEqual(note);
    expect(await fs.readFile(path.join(data, 'target/root', uuid, 'paste.png'))).toEqual(Buffer.from(bytes));
  });

  it('preserves the ordinary reader’s handling of legacy frontmatter', () => {
    const withBom = '\uFEFF---\r\nimages: ["paste.png"]\r\n---\r\nBody\r\n';
    expect(decodeLegacyNote(withBom, uuid, child.id)).toMatchObject({ body: withBom, images: [] });
    const malformed = '---\n images: ["paste.png"]\n---\nBody\n';
    expect(decodeLegacyNote(malformed, uuid, child.id)).toMatchObject({ body: 'Body\n', images: [] });
  });

  it.each([
    'images ["paste.png"]',
    ' images: ["paste.png"]',
    '"images": ["paste.png"]',
    'images : ["paste.png"]',
    'Images: ["paste.png"]',
    'images: ["paste.png"',
  ])('protects child storage when frontmatter contains %s', async line => {
    const raw = `---\n${line}\n---\nBody\n`;
    const source = await write(`projects/child/notes/${uuid}.md`, raw);
    const image = await write('projects/child/images/paste.png', Uint8Array.of(3, 4));
    const importLegacy = vi.fn();
    const removeStorage = vi.fn();
    await expect(childCleanup(importLegacy, removeStorage)()).rejects.toMatchObject({
      errors: [expect.objectContaining({ message: expect.stringContaining('Could not decode legacy record') })],
    });
    expect(importLegacy).not.toHaveBeenCalled();
    expect(removeStorage).not.toHaveBeenCalled();
    expect(await fs.readFile(source, 'utf8')).toBe(raw);
    expect(await fs.readFile(image)).toEqual(Buffer.from([3, 4]));
  });

  it('revalidates sources before retrying a failed storage removal', async () => {
    await write(`projects/child/notes/${uuid}.md`, encodeLegacyNote(user(uuid, child.id)));
    const importLegacy = vi.fn();
    const removeStorage = vi.fn().mockRejectedValueOnce(new Error('remove failed'));
    const cleanup = childCleanup(importLegacy, removeStorage);
    await expect(cleanup()).rejects.toMatchObject({
      errors: [expect.objectContaining({ message: 'remove failed' })],
    });
    expect(importLegacy).toHaveBeenCalledOnce();

    const changed = encodeLegacyNote(user(uuid, child.id, ['new.png']));
    const source = await write(`projects/child/notes/${uuid}.md`, changed);
    await expect(cleanup()).rejects.toMatchObject({
      errors: [expect.objectContaining({ message: 'Legacy record migration incomplete for root root' })],
    });
    expect(removeStorage).toHaveBeenCalledOnce();
    expect(await fs.readFile(source, 'utf8')).toBe(changed);

    const bytes = Buffer.from([7, 8]);
    await write('projects/child/images/new.png', bytes);
    await cleanup();
    expect(importLegacy).toHaveBeenLastCalledWith(root.id, user(uuid, child.id, ['new.png']), new Map([['new.png', bytes]]));
    expect(removeStorage).toHaveBeenCalledTimes(2);
  });
});
