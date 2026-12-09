import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { PreviewRuntime } from './connector/preview-read';
import { createRemoteDocumentReader } from './document-preview-source';

function connectedRuntime() {
  return {
    isConnected: async () => true,
    isCurrentGeneration: () => true,
    spawnProcess: vi.fn<PreviewRuntime['spawnProcess']>(({ executable, args }) => spawn(executable, args)),
  };
}

describe('remote document reader', () => {
  it('rejects malformed paths before contacting the connector', async () => {
    const runtime = connectedRuntime();
    expect(() => createRemoteDocumentReader('relative.html', runtime)).toThrow('absolute POSIX');
    const read = createRemoteDocumentReader('/preview/index.html', runtime);
    for (const resource of ['../out.css', 'sub/../out.css', '/out.css', 'sub//file.js', 'sub\\file.js', '.hidden.css', 'bad\0.css']) {
      await expect(read(resource)).rejects.toThrow('Invalid document resource path');
    }
    expect(runtime.spawnProcess).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')('reads bounded bytes and rejects realpath aliases in the worker', async () => {
    const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'shelf-document-'));
    try {
      const directory = path.join(root, 'document');
      await fs.mkdir(directory);
      const bytes = Buffer.from([0, 255, 2]);
      await fs.writeFile(path.join(directory, "asset 'quoted'.png"), bytes);
      await fs.writeFile(path.join(root, 'outside.png'), bytes);
      await fs.symlink(path.join(root, 'outside.png'), path.join(directory, 'outside.png'));
      await fs.symlink(root, path.join(directory, 'lookalike-directory'));
      const read = createRemoteDocumentReader(path.join(directory, 'index.html'), connectedRuntime());
      await expect(read("asset 'quoted'.png", bytes.length)).resolves.toEqual(bytes);
      await expect(read("asset 'quoted'.png", bytes.length - 1)).rejects.toThrow('limited to');
      await expect(read('outside.png')).rejects.toThrow('realpath');
      await expect(read('lookalike-directory/outside.png')).rejects.toThrow('realpath');
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('queues the fifth read until one of four slots is returned, including on failure', async () => {
    const probes: Array<(connected: boolean) => void> = [];
    const runtime = {
      ...connectedRuntime(),
      isConnected: () => new Promise<boolean>(resolve => probes.push(resolve)),
    };
    const read = createRemoteDocumentReader('/docs/index.html', runtime);
    const results = Promise.allSettled(Array.from({ length: 6 }, (_, index) => read(`asset-${index}.css`)));
    expect(probes).toHaveLength(4);
    probes[0](false);
    await vi.waitFor(() => expect(probes).toHaveLength(5));
    probes[4](false);
    await vi.waitFor(() => expect(probes).toHaveLength(6));
    probes.slice(1).forEach(resolve => resolve(false));
    expect(await results).toEqual(Array.from({ length: 6 }, () => ({
      status: 'rejected', reason: new Error('Remote connection is disconnected'),
    })));
  });
});
