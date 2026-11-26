import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createMessageBoard } from './message-board';

const source = { projectId: 'project-a', sessionId: 'session-a' };
const fields = { category: 'improvement', title: 'Tighten the flow', body: 'Re-use the existing verification step.' };
let directory: string;
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-board-')); });
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

describe('message board', () => {
  it('keeps project records private and app records readable across projects and restarts', async () => {
    const board = createMessageBoard(directory);
    const local = await board.post(fields, source);
    const shared = await board.post({ ...fields, scope: 'app' }, source);
    const reopened = createMessageBoard(directory);
    const summaries = await reopened.list({}, 'project-a');
    expect(summaries).toEqual([expect.objectContaining({ id: local.id, scope: 'project', source })]);
    expect(summaries[0]).not.toHaveProperty('body');
    await expect(reopened.list({}, 'project-b')).resolves.toEqual([]);
    await expect(reopened.list({ scope: 'app' }, 'project-b')).resolves.toEqual([expect.objectContaining({ id: shared.id })]);
    await expect(reopened.get(local, 'project-a')).resolves.toMatchObject(fields);
    await expect(reopened.get(local, 'project-b')).rejects.toThrow('Board message not found');
    await expect(reopened.get(shared, 'project-b')).resolves.toMatchObject(fields);
  });

  it('generates a different ID on collision and persists both concurrent posts', async () => {
    const ids = ['12345678', '12345678', '9abcdeff'];
    const board = createMessageBoard(directory, () => ids.shift()!);
    const [first, second] = await Promise.all([board.post(fields, source), board.post({ ...fields, title: 'Later' }, source)]);
    expect(second.id).not.toBe(first.id);
    await expect(board.get(first, source.projectId)).resolves.toMatchObject(fields);
    await expect(board.get(second, source.projectId)).resolves.toMatchObject({ title: 'Later' });
  });

  it('rejects caller-supplied source, other scopes, and path-like IDs', async () => {
    const board = createMessageBoard(directory);
    await expect(board.post({ ...fields, projectId: 'project-b' }, source)).rejects.toThrow();
    await expect(board.list({ scope: 'session' }, source.projectId)).rejects.toThrow();
    await expect(board.get({ id: '../other' }, source.projectId)).rejects.toThrow();
    await expect(board.list({}, source.projectId)).resolves.toEqual([]);
  });
});
