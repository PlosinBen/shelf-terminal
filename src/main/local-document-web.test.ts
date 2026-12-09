import { describe, expect, it, vi } from 'vitest';
import { nativeImage } from 'electron';
import { createRemoteDocumentReader } from './document-preview-source';
import { tryCreateImageTab } from './local-document-web';

vi.mock('electron', () => ({
  nativeImage: { createFromBuffer: vi.fn(() => ({ isEmpty: () => true })) },
  protocol: {},
  session: {},
}));
vi.mock('./document-preview-source', () => ({ createRemoteDocumentReader: vi.fn() }));

describe('remote raster preview', () => {
  const runtime = {
    isCurrentGeneration: () => true,
    isConnected: async () => true,
    spawnProcess: vi.fn(),
  };

  it.each([
    ['png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
    ['jpeg', [0xff, 0xd8, 0xff]],
  ])('checks the %s signature before attempting to decode within the 16 MiB read limit', async (extension, signature) => {
    vi.mocked(nativeImage.createFromBuffer).mockClear();
    const bytes = Buffer.from(signature);
    const read = vi.fn().mockResolvedValueOnce(bytes.subarray(0, -1)).mockResolvedValueOnce(bytes);
    vi.mocked(createRemoteDocumentReader).mockReturnValue(read);
    const name = 'image.' + extension;
    const open = () => tryCreateImageTab('project-id', '/remote/' + name, runtime);
    await expect(open()).rejects.toThrow('Image content does not match');
    expect(read).toHaveBeenCalledWith(name, 16 * 1024 * 1024);
    expect(nativeImage.createFromBuffer).not.toHaveBeenCalled();
    await expect(open()).rejects.toThrow('could not be decoded');
    expect(nativeImage.createFromBuffer).toHaveBeenCalledWith(bytes);
  });
});
