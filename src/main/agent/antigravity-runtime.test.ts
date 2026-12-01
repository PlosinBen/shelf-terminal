import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { ensureAntigravityCached } from './runtime-cache';
import { antigravityArtifact } from '@shared/antigravity';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true })));
function fixture(name = 'antigravity', type = '0', target = 'darwin-arm64') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-agy-cache-')); roots.push(root);
  const data = Buffer.from(target); const header = Buffer.alloc(512);
  header.write(name); header.write(data.length.toString(8).padStart(11, '0'), 124); header.write(type, 156);
  const archive = gzipSync(Buffer.concat([header, data, Buffer.alloc(512 - data.length), Buffer.alloc(1024)]));
  const artifact = { target, version: 'fixture', archiveUrl: 'https://fixture.invalid/official.tar.gz', archiveSha512: createHash('sha512').update(archive).digest('hex'), binarySha256: createHash('sha256').update(data).digest('hex') };
  const download = vi.fn(async () => archive);
  return { root, artifact, download, data };
}
describe('pinned Antigravity runtime delivery', () => {
  it('verifies, atomically caches, reuses and repairs modified binaries; deduplicates download', async () => {
    const f = fixture();
    const [a, b] = await Promise.all([ensureAntigravityCached(f.root, f.artifact, f), ensureAntigravityCached(f.root, f.artifact, f)]);
    expect(a).toBe(b); expect(f.download).toHaveBeenCalledTimes(1);
    expect(fs.statSync(a).mode & 0o111).not.toBe(0);
    await ensureAntigravityCached(f.root, f.artifact, f); expect(f.download).toHaveBeenCalledTimes(1);
    fs.writeFileSync(a, 'modified'); await ensureAntigravityCached(f.root, f.artifact, f);
    expect(f.download).toHaveBeenCalledTimes(2); expect(fs.readFileSync(a)).toEqual(f.data);
  });
  it('selects distinct official assets for Apple Silicon and Intel', () => {
    expect(antigravityArtifact('darwin', 'arm64')?.archiveUrl).toContain('/darwin-arm/cli_mac_arm64.tar.gz');
    expect(antigravityArtifact('darwin', 'x64')?.archiveUrl).toContain('/darwin-x64/cli_mac_x64.tar.gz');
    expect(antigravityArtifact('darwin', 'ia32')).toBeUndefined();
    expect(antigravityArtifact('linux', 'arm64')).toBeUndefined();
    expect(antigravityArtifact('win32', 'x64')).toBeUndefined();
  });
  it('caches both architectures independently under one app profile', async () => {
    const arm = fixture();
    const intel = fixture('antigravity', '0', 'darwin-x64');
    const [a, b] = await Promise.all([
      ensureAntigravityCached(arm.root, arm.artifact, arm),
      ensureAntigravityCached(arm.root, intel.artifact, intel),
    ]);
    expect(a).not.toBe(b);
    expect(fs.readFileSync(a)).toEqual(arm.data);
    expect(fs.readFileSync(b)).toEqual(intel.data);
  });
  it('rejects a hash mismatch without extracting anything', async () => {
    const f = fixture();
    await expect(ensureAntigravityCached(f.root, f.artifact, { download: async () => Buffer.from('bad') })).rejects.toThrow('integrity');
    expect(fs.readdirSync(f.root)).toEqual([]);
  });
  it.each([['../escape', '0'], ['/absolute', '0'], ['antigravity', '2']])('rejects unsafe archive entry %s type %s', async (name, type) => {
    const f = fixture(name, type);
    await expect(ensureAntigravityCached(f.root, f.artifact, f)).rejects.toThrow();
    expect(fs.readdirSync(f.root)).toEqual([]);
  });
});
