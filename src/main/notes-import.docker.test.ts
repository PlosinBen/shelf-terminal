import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { DockerConnector } from './connector/docker';
import { remoteImportSource } from './notes-import-sources';

vi.mock('node-pty', () => ({}));

const image = process.env.SHELF_NOTES_IMPORT_DOCKER_IMAGE;
const exec = promisify(execFile);
it.skipIf(!image)('reads selected regular files via the Docker connector', async () => {
  const container = `shelf-notes-import-${process.pid}`;
  await exec('docker', ['run', '--rm', '--network=none', '-d', '--name', container, image!, 'sleep', '90']);
  try {
    const connector = new DockerConnector(container);
    await connector.exec('/tmp', 'mkdir -p import/sub && printf "First\r\nSecond\r\n" > "import/Two lines.md" && ln -s "Two lines.md" import/link.md && touch import/sub/Nested.md');
    const source = remoteImportSource(connector);
    const folder = await source.list('/tmp/import');
    expect(folder.entries).toEqual(expect.arrayContaining([
      { name: 'sub', directory: true }, { name: 'Two lines.md', directory: false },
    ]));
    expect(folder.entries).toHaveLength(2);
    await expect(source.read(folder, 'Two lines.md')).resolves.toBe('First\r\nSecond\r\n');
    await expect(source.read(folder, 'link.md')).rejects.toThrow();
  } finally {
    await exec('docker', ['rm', '-f', container]);
  }
}, 60_000);
