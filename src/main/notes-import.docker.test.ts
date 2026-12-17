import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { DockerConnector } from './connector/docker';
import { remoteImportSource } from './notes-import-sources';

vi.mock('node-pty', () => ({}));

const image = process.env.SHELF_NOTES_IMPORT_DOCKER_IMAGE;
const noPythonImage = process.env.SHELF_NOTES_IMPORT_NO_PYTHON_IMAGE;
const exec = promisify(execFile);

async function withContainer(image: string, check: (connector: DockerConnector) => Promise<void>) {
  const container = `shelf-notes-import-${process.pid}`;
  await exec('docker', ['run', '--rm', '--network=none', '-d', '--name', container, image, 'sleep', '90']);
  try {
    await check(new DockerConnector(container));
  } finally {
    await exec('docker', ['rm', '-f', container]);
  }
}

it.skipIf(!image)('reads selected regular files via the Docker connector', () =>
  withContainer(image!, async connector => {
    await connector.exec('/tmp', 'mkdir -p import/sub && printf "First\r\nSecond\r\n" > "import/Two lines.md" && ln -s "Two lines.md" import/link.md && touch import/Empty.txt import/sub/Nested.md');
    const source = remoteImportSource(connector);
    const folder = await source.list('/tmp/import');
    expect(folder.entries).toEqual(expect.arrayContaining([
      { name: 'sub', directory: true },
      { name: 'Two lines.md', directory: false },
      { name: 'Empty.txt', directory: false },
    ]));
    expect(folder.entries).toHaveLength(3);
    await expect(source.read(folder, 'Two lines.md')).resolves.toBe('First\r\nSecond\r\n');
    await expect(source.read(folder, 'Empty.txt')).resolves.toBe('');
    await expect(source.read(folder, 'link.md')).rejects.toThrow();
  }), 60_000);

it.skipIf(!noPythonImage)('reports how to import locally on a Docker target without Python', () =>
  withContainer(noPythonImage!, async connector => {
    await expect(connector.exec('/', 'command -v python3')).rejects.toThrow();
    await expect(remoteImportSource(connector).list('/tmp')).rejects.toThrow(
      'Remote import requires a compatible Python 3.7+ installation. Save the files to this computer and use Import local files.',
    );
  }), 60_000);
