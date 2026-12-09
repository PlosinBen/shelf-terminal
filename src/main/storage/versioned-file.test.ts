import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFile, readFileSync, VersionedFile, writeAtomic, type AtomicFileOperations } from './versioned-file';

const file = new VersionedFile<string, unknown>({
  version: 1,
  payloadKey: 'value',
  decode: envelope => envelope.value,
  migrateUnversioned: value => value,
  encode: value => value,
});

let directory: string;
let target: string;

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'shelf-versioned-file-'));
  target = path.join(directory, 'document.json');
});

afterEach(async () => {
  await fs.rm(directory, { recursive: true, force: true });
});

describe('VersionedFile', () => {
  it('distinguishes missing from empty data and corrupt JSON', async () => {
    const missing = { ok: true, state: 'missing' };
    expect(readFileSync(target)).toEqual(missing);
    await expect(readFile(target)).resolves.toEqual(missing);

    for (const raw of ['', '{']) {
      await fs.writeFile(target, raw);
      const result = readFileSync(target);
      expect(result).toMatchObject({ ok: true, state: 'present' });
      if (result.ok && result.state === 'present') {
        expect(() => file.decode(result.data)).toThrow(expect.objectContaining({ stage: 'parse' }));
      }
      expect(await fs.readFile(target, 'utf8')).toBe(raw);
    }
  });

  it.each([
    ['EACCES', 'permission'],
    ['EPERM', 'permission'],
    ['EIO', 'io'],
  ])('classifies %s as %s', (code, kind) => {
    const cause = Object.assign(new Error(code), { code });
    const result = readFileSync(target, () => { throw cause; });
    expect(result).toMatchObject({ ok: false, error: { operation: 'read', kind, path: target, cause } });
  });

  it('reports an async read error for a path through a regular file', async () => {
    await fs.writeFile(target, '');
    await expect(readFile(path.join(target, 'child.json'))).resolves.toMatchObject({
      ok: false, error: { operation: 'read', kind: 'io' },
    });
  });

  it('loads unversioned data in memory and writes the current envelope on save', async () => {
    await fs.writeFile(target, '"legacy"');
    const loaded = readFileSync(target);
    if (!loaded.ok || loaded.state !== 'present') throw new Error('expected the legacy file');
    expect(file.decode(loaded.data)).toBe('legacy');
    expect(await fs.readFile(target, 'utf8')).toBe('"legacy"');

    await expect(writeAtomic(target, file.encode('legacy'), 'replace')).resolves.toEqual({ ok: true });
    expect(await fs.readFile(target, 'utf8')).toBe('{"schemaVersion":1,"value":"legacy"}');
    expect(await fs.readdir(directory)).toEqual(['document.json']);
  });

  it.each([0, 2, '1', null])('rejects unsupported schema version %s', version => {
    expect(() => file.decode(JSON.stringify({ schemaVersion: version, value: 'other' })))
      .toThrow(expect.objectContaining({ stage: 'schema', context: 'schemaVersion' }));
  });

  it('publishes one file under concurrent creation and leaves no temporary file', async () => {
    const contents = [file.encode('first'), file.encode('second')];
    const results = await Promise.all(contents.map(content => writeAtomic(target, content, 'create', { mode: 0o600 })));
    const winner = results.findIndex(result => result.ok);
    expect(winner).toBeGreaterThanOrEqual(0);
    expect(results[1 - winner]).toEqual({ ok: false, collision: true });
    expect(await fs.readFile(target, 'utf8')).toBe(contents[winner]);
    if (process.platform !== 'win32') expect((await fs.stat(target)).mode & 0o777).toBe(0o600);
    expect(await fs.readdir(directory)).toEqual(['document.json']);
  });

  it.each(['write-temp', 'replace', 'create'] as const)('cleans up after %s fails', async operation => {
    await fs.writeFile(target, 'original');
    const failure = Object.assign(new Error('simulated failure'), { code: 'EIO' });
    const operations: AtomicFileOperations = {
      mkdir: async () => {},
      async writeFile(name, data) {
        await fs.writeFile(name, data);
        if (operation === 'write-temp') throw failure;
      },
      rename: async () => { throw failure; },
      link: async () => { throw failure; },
      unlink: fs.unlink,
    };

    const result = operation === 'create'
      ? await writeAtomic(target, 'candidate', 'create', { operations })
      : await writeAtomic(target, 'candidate', 'replace', { operations });
    expect(result).toMatchObject({ ok: false, error: { operation, kind: 'io', cause: failure } });
    expect(await fs.readFile(target, 'utf8')).toBe('original');
    expect(await fs.readdir(directory)).toEqual(['document.json']);
  });

  it('preserves a temporary file owned by another writer', async () => {
    const otherTemp = path.join(directory, '.same-token.tmp');
    await fs.writeFile(otherTemp, 'another writer');
    const result = await writeAtomic(target, 'candidate', 'create', { createTempToken: () => 'same-token' });
    expect(result).toMatchObject({ ok: false, error: { operation: 'write-temp' } });
    expect(await fs.readFile(otherTemp, 'utf8')).toBe('another writer');
    expect(await fs.readdir(directory)).toEqual(['.same-token.tmp']);
  });
});
