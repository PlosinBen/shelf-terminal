import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRecordRepository } from './repository';
import { RECORD_ORIGIN } from '@shared/agent-message-board';

const source = { projectId: 'project-a', sessionId: 'session-a' };
const fields = { category: 'improvement', title: 'Tighten the flow', body: 'Re-use the existing verification step.' };
let directory: string;
const legacyDir = (projectId: string) => path.join(directory, 'legacy', projectId);
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-board-')); });
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

describe('message board', () => {
  it('reads UUID notes and earlier board posts without rewriting either format', async () => {
    const uuid = '6c725e9e-0fdb-4f7a-87a5-79559520d3f0';
    const file = path.join(legacyDir('project-a'), `${uuid}.md`);
    const raw = '---\ntitle: Existing note\nis_done: true\nimages: ["shot.png"]\n---\nExisting body';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, raw);
    const oldPost = { ...fields, id: 'abcdef00', scope: 'project', source, createdAt: '2026-11-26T00:00:00.000Z' };
    const oldPostPath = path.join(directory, 'abcdef00.json');
    fs.writeFileSync(oldPostPath, JSON.stringify(oldPost));
    const repo = createRecordRepository(directory, legacyDir);
    await expect(repo.get({ id: uuid }, 'project-a')).resolves.toMatchObject({
      id: uuid, origin: 'user', scope: 'project', body: 'Existing body', isDone: true, images: ['shot.png'],
    });
    await expect(repo.get({ id: uuid }, 'project-b')).rejects.toThrow('not found');
    await expect(repo.get({ id: uuid }, 'project-a', RECORD_ORIGIN.AGENT)).rejects.toThrow('not found');
    await expect(repo.get({ id: oldPost.id }, 'project-a')).resolves.toMatchObject({ origin: 'agent', updatedAt: oldPost.createdAt });
    expect(fs.readFileSync(file, 'utf8')).toBe(raw);
    expect(fs.readFileSync(oldPostPath, 'utf8')).toBe(JSON.stringify(oldPost));
    await repo.updateUser('project-a', uuid, { body: 'Edited in place' });
    expect(fs.readFileSync(file, 'utf8')).toMatch(/^---\n[\s\S]*\n---\nEdited in place/);
    expect(fs.readdirSync(legacyDir('project-a'))).toEqual([`${uuid}.md`]);
  });

  it.each([0, 1])('rejects a v%i record whose ID differs from its filename', async version => {
    const legacy = { ...fields, id: 'abcdef00', scope: 'project', source, createdAt: '2026-11-26T00:00:00.000Z' };
    const raw = JSON.stringify(version === 0 ? legacy : {
      schemaVersion: 1, record: { ...legacy, origin: 'agent', updatedAt: legacy.createdAt },
    });
    const file = path.join(directory, 'abcdef01.json');
    fs.writeFileSync(file, raw);
    const repo = createRecordRepository(directory, legacyDir);
    await expect(repo.get({ id: 'abcdef01' }, source.projectId)).rejects.toThrow('Invalid stored record');
    expect(fs.readFileSync(file, 'utf8')).toBe(raw);
  });

  it('rejects extra fields in the v1 envelope', async () => {
    const repo = createRecordRepository(directory, legacyDir);
    const post = await repo.post(fields, source);
    const file = path.join(directory, `${post.id}.json`);
    const stored = fs.readFileSync(file, 'utf8');
    expect(stored).not.toContain('\n');
    const invalid = JSON.stringify({ ...JSON.parse(stored), extra: true });
    fs.writeFileSync(file, invalid);
    await expect(repo.get(post, source.projectId)).rejects.toThrow('Invalid stored record');
    expect(fs.readFileSync(file, 'utf8')).toBe(invalid);
  });

  it('uses one persisted version for both origins and refuses unknown versions', async () => {
    const repo = createRecordRepository(directory, legacyDir);
    const note = await repo.createUser('project-a', { title: 'New Note', body: 'Text', images: [], isDone: false });
    const post = await repo.post(fields, source);
    const read = (id: string) => fs.readFileSync(path.join(directory, `${id}.json`), 'utf8');
    const noteDisk = JSON.parse(read(note.id));
    expect(noteDisk.schemaVersion).toBe(JSON.parse(read(post.id)).schemaVersion);
    expect(noteDisk.record).toMatchObject({ origin: 'user', scope: 'project' });
    expect(await repo.list({}, 'project-a')).toEqual(expect.arrayContaining([
      expect.objectContaining({ origin: 'user', id: note.id }),
      expect.objectContaining({ origin: 'agent', id: post.id }),
    ]));
    const invalid = JSON.stringify({ ...noteDisk, schemaVersion: 999 });
    fs.writeFileSync(path.join(directory, `${note.id}.json`), invalid);
    await expect(repo.updateUser('project-a', note.id, { body: 'Must not overwrite' })).rejects.toThrow('Invalid stored record');
    expect(read(note.id)).toBe(invalid);
  });

  it('removes a deleted project’s private records and retains its app posts', async () => {
    const repo = createRecordRepository(directory, legacyDir);
    const privatePost = await repo.post(fields, source);
    const appPost = await repo.post({ ...fields, scope: 'app' }, source);
    const otherProject = await repo.post(fields, { projectId: 'project-b', sessionId: 'other' });
    await repo.removeProject('project-a');
    await expect(repo.get(privatePost, 'project-a')).rejects.toThrow('not found');
    await expect(repo.get(appPost, 'project-b')).resolves.toMatchObject(fields);
    await expect(repo.get(otherProject, 'project-b')).resolves.toMatchObject(fields);
  });
  it('keeps project records private and app records readable across projects and restarts', async () => {
    const board = createRecordRepository(directory, legacyDir);
    const local = await board.post(fields, source);
    const shared = await board.post({ ...fields, scope: 'app' }, source);
    const reopened = createRecordRepository(directory, legacyDir);
    const summaries = await reopened.list({}, 'project-a');
    expect(summaries).toEqual([expect.objectContaining({ id: local.id, scope: 'project', source })]);
    expect(summaries[0]).not.toHaveProperty('body');
    expect(summaries[0]).not.toHaveProperty('schemaVersion');
    await expect(reopened.list({}, 'project-b')).resolves.toEqual([]);
    await expect(reopened.list({ scope: 'app' }, 'project-b')).resolves.toEqual([expect.objectContaining({ id: shared.id })]);
    await expect(reopened.get(local, 'project-a')).resolves.toMatchObject(fields);
    await expect(reopened.get(local, 'project-b')).rejects.toThrow('Board message not found');
    await expect(reopened.get(shared, 'project-b')).resolves.toMatchObject(fields);
  });

  it('generates a different ID on collision and persists both concurrent posts', async () => {
    const ids = ['12345678', '12345678', '9abcdeff'];
    const board = createRecordRepository(directory, legacyDir, () => ids.shift()!);
    const [first, second] = await Promise.all([board.post(fields, source), board.post({ ...fields, title: 'Later' }, source)]);
    expect(second.id).not.toBe(first.id);
    await expect(board.get(first, source.projectId)).resolves.toMatchObject(fields);
    await expect(board.get(second, source.projectId)).resolves.toMatchObject({ title: 'Later' });
  });

  it('rejects caller-supplied source, other scopes, and path-like IDs', async () => {
    const board = createRecordRepository(directory, legacyDir);
    await expect(board.post({ ...fields, projectId: 'project-b' }, source)).rejects.toThrow();
    await expect(board.list({ scope: 'session' }, source.projectId)).rejects.toThrow();
    await expect(board.get({ id: '../other' }, source.projectId)).rejects.toThrow();
    await expect(board.list({}, source.projectId)).resolves.toEqual([]);
  });
});
