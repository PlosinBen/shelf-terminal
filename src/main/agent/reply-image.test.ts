import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { nativeImage } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createConnector } from '../connector';
import { readRemotePreviewBytes } from '../connector/preview-read';
import { readAgentReplyImage } from './reply-image';

vi.mock('electron', () => ({
  nativeImage: { createFromBuffer: vi.fn(() => ({ isEmpty: () => false })) },
}));
vi.mock('../connector', () => ({ createConnector: vi.fn(() => ({})) }));
vi.mock('../connector/preview-read', () => ({ readRemotePreviewBytes: vi.fn() }));

// PNG container from the file header through IHDR. Electron E2E covers actual decoding.
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000', 'hex');
let fixture: string;
let project: { cwd: string; connection: { type: 'local' } };

beforeEach(async () => {
  vi.clearAllMocks();
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'shelf-reply-image-'));
  project = { cwd: path.join(fixture, 'project'), connection: { type: 'local' } };
  await fs.mkdir(path.join(project.cwd, '.tmp', 'shelf'), { recursive: true });
});

afterEach(async () => { await fs.rm(fixture, { recursive: true, force: true }); });

it('accepts paths scoped to the project with spaces and hidden directories', async () => {
  const filename = path.join(project.cwd, '.tmp', 'shelf', 'shot one.PNG');
  await fs.writeFile(filename, pngHeader);
  const expected = { type: 'image/png', bytes: Uint8Array.from(pngHeader), pixels: 1 };
  await expect(readAgentReplyImage(project, './.tmp/shelf/shot%20one.PNG')).resolves.toEqual(expected);
  await expect(readAgentReplyImage(project, filename)).resolves.toEqual(expected);
});

it('rejects non-path sources, encoded traversal, and sibling projects before decoding', async () => {
  const sibling = path.join(fixture, 'project-copy');
  await fs.mkdir(sibling);
  const outside = path.join(sibling, 'shot.png');
  await fs.writeFile(outside, pngHeader);
  for (const reference of [
    outside, '../project-copy/shot.png', '%2e%2e%2fproject-copy/shot.png',
    '%252e%252e/project-copy/shot.png', '//example.invalid/shot.png',
    'https://example.invalid/shot.png', 'file:///shot.png', 'C:shot.png', 'shot.png%00',
  ]) {
    await expect(readAgentReplyImage(project, reference)).resolves.toBeNull();
  }
  expect(nativeImage.createFromBuffer).not.toHaveBeenCalled();
});

it.skipIf(process.platform === 'win32')('rejects linked files and intermediate directory aliases', async () => {
  const outside = path.join(fixture, 'outside.png');
  await fs.writeFile(outside, pngHeader);
  await fs.symlink(outside, path.join(project.cwd, 'file.png'));
  await fs.symlink(fixture, path.join(project.cwd, 'folder'));
  await expect(readAgentReplyImage(project, 'file.png')).resolves.toBeNull();
  await expect(readAgentReplyImage(project, 'folder/outside.png')).resolves.toBeNull();
  expect(nativeImage.createFromBuffer).not.toHaveBeenCalled();
});

it('bounds bytes and declared pixels and checks signatures before decoding', async () => {
  const oversized = await fs.open(path.join(project.cwd, 'oversized.png'), 'w');
  await oversized.truncate(16 * 1024 * 1024 + 1);
  await oversized.close();
  const largeCanvas = Buffer.from(pngHeader);
  largeCanvas.writeUInt32BE(8192, 16);
  largeCanvas.writeUInt32BE(8192, 20);
  await fs.writeFile(path.join(project.cwd, 'large-canvas.png'), largeCanvas);
  await fs.writeFile(path.join(project.cwd, 'mismatch.jpg'), pngHeader);
  await fs.writeFile(path.join(project.cwd, 'unsupported.webp'), pngHeader);
  for (const reference of ['oversized.png', 'large-canvas.png', 'mismatch.jpg', 'unsupported.webp']) {
    await expect(readAgentReplyImage(project, reference)).resolves.toBeNull();
  }
  expect(nativeImage.createFromBuffer).not.toHaveBeenCalled();
});

it('uses the project worker and fails closed when it cannot read the file', async () => {
  const remote = { cwd: '/project', connection: { type: 'docker' as const, container: 'fixture' } };
  vi.mocked(readRemotePreviewBytes).mockResolvedValueOnce(pngHeader).mockRejectedValueOnce(new Error('disconnected'));
  await expect(readAgentReplyImage(remote, '/project/.tmp/shelf/shot.png')).resolves.toMatchObject({ pixels: 1 });
  expect(createConnector).toHaveBeenCalledWith(remote.connection);
  expect(readRemotePreviewBytes).toHaveBeenCalledWith(expect.anything(), '/project/.tmp/shelf/shot.png', {
    maxFileBytes: 16 * 1024 * 1024, requireCanonicalPath: true, existingConnectionOnly: true,
  });
  await expect(readAgentReplyImage(remote, 'shot.png')).resolves.toBeNull();
  await expect(readAgentReplyImage(remote, '/outside/shot.png')).resolves.toBeNull();
  expect(readRemotePreviewBytes).toHaveBeenCalledTimes(2);
});
