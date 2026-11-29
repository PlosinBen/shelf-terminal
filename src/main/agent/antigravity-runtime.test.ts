import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { ensureAntigravityCached } from './runtime-cache';
import { ANTIGRAVITY } from '@shared/antigravity';

vi.mock('@shared/antigravity', () => ({ ANTIGRAVITY: { version: 'fixture', archiveUrl: 'https://fixture.invalid/official.tar.gz', archiveSha512: '', binarySha256: '' } }));
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true })));
function fixture(name = 'antigravity', type = '0') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-agy-cache-')); roots.push(root);
  const data = Buffer.from('official fixture'); const header = Buffer.alloc(512);
  header.write(name); header.write(data.length.toString(8).padStart(11, '0'), 124); header.write(type, 156);
  const archive = gzipSync(Buffer.concat([header, data, Buffer.alloc(512 - data.length), Buffer.alloc(1024)]));
  Object.assign(ANTIGRAVITY, { archiveSha512: createHash('sha512').update(archive).digest('hex'), binarySha256: createHash('sha256').update(data).digest('hex') });
  const download = vi.fn(async () => archive);
  return { root, archive, download };
}
describe('pinned Antigravity runtime delivery', () => {
  it('verifies, atomically caches, reuses and repairs modified binaries; deduplicates download', async () => {
    const f = fixture();
    const [a, b] = await Promise.all([ensureAntigravityCached(f.root, f), ensureAntigravityCached(f.root, f)]);
    expect(a).toBe(b); expect(f.download).toHaveBeenCalledTimes(1);
    expect(fs.statSync(a).mode & 0o111).not.toBe(0);
    await ensureAntigravityCached(f.root, f); expect(f.download).toHaveBeenCalledTimes(1);
    fs.writeFileSync(a, 'modified'); await ensureAntigravityCached(f.root, f);
    expect(f.download).toHaveBeenCalledTimes(2); expect(fs.readFileSync(a, 'utf8')).toBe('official fixture');
  });
  it('rejects a hash mismatch without extracting anything', async () => {
    const f = fixture();
    await expect(ensureAntigravityCached(f.root, { download: async () => Buffer.from('bad') })).rejects.toThrow('integrity');
    expect(fs.readdirSync(f.root)).toEqual([]);
  });
  it.each([['../escape', '0'], ['/absolute', '0'], ['antigravity', '2']])('rejects unsafe archive entry %s type %s', async (name, type) => {
    const f = fixture(name, type);
    await expect(ensureAntigravityCached(f.root, f)).rejects.toThrow();
    expect(fs.readdirSync(f.root)).toEqual([]);
  });
});
