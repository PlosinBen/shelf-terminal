import fs from 'node:fs/promises';
import path from 'node:path';
import type { Project } from '@shared/projects';
import type { AgentReplyImage } from '@shared/agent-reply-image';
import { createConnector } from '../connector';
import { readRemotePreviewBytes } from '../connector/preview-read';
import { readLocalBytes } from '../link-file-preview';
import { canDecodeRaster, hasRasterSignature, MAX_RASTER_IMAGE_BYTES, rasterType } from '../raster-image';

const maxPixels = 16 * 1024 * 1024;
const jpegFrameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function jpegPixels(bytes: Buffer): number {
  // A frame header precedes the compressed scan. Bound dimensions before decoding.
  let offset = 2;
  while (offset + 4 <= bytes.length && bytes[offset++] === 0xff) {
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) break;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) break;
    if (jpegFrameMarkers.has(marker) && length >= 8) {
      return bytes.readUInt16BE(offset + 3) * bytes.readUInt16BE(offset + 5);
    }
    offset += length;
  }
  return 0;
}

function rasterPixels(bytes: Buffer, type: string): number {
  const pngHeader = bytes.length >= 24 && bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR';
  return type === 'image/png'
    ? (pngHeader ? bytes.readUInt32BE(16) * bytes.readUInt32BE(20) : 0)
    : jpegPixels(bytes);
}

type ImageProject = Pick<Project, 'cwd' | 'connection'>;

function resolveImagePath(project: ImageProject, reference: string) {
  const local = project.connection.type === 'local';
  const windows = local && process.platform === 'win32';
  const paths = local ? path : path.posix;
  const decoded = decodeURIComponent(reference);
  const file = windows ? decoded.replaceAll('\\', '/') : decoded;
  const drivePath = windows && /^[a-z]:\//i.test(file);
  const tail = drivePath ? file.slice(2) : file;
  const segments = file.split('/');
  if (!file || file.startsWith('//') || /[\\:%?#\p{Cc}\p{Cf}]/u.test(tail)
    || segments.includes('..') || (windows && (file.startsWith('/') || segments.some(segment => /[. ]$/.test(segment) && segment !== '.')))) return;

  const root = paths.normalize(project.cwd);
  if (!paths.isAbsolute(root)) return;
  const target = paths.resolve(root, file);
  const relative = paths.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative)) return;
  return { target, relative };
}

export async function readAgentReplyImage(project: ImageProject, reference: string): Promise<AgentReplyImage | null> {
  try {
    if (reference.length > 4096) return null;
    const resolved = resolveImagePath(project, reference);
    if (!resolved) return null;
    const type = rasterType(resolved.target);
    if (!type) return null;

    let bytes: Buffer;
    if (project.connection.type === 'local') {
      const root = await fs.realpath(project.cwd);
      const target = path.join(root, resolved.relative);
      if (await fs.realpath(target) !== target) return null;
      bytes = await readLocalBytes(target, true, MAX_RASTER_IMAGE_BYTES);
    } else {
      // Windows OpenSSH opens an independent connection for every process.
      if (process.platform === 'win32' && project.connection.type === 'ssh') return null;
      bytes = await readRemotePreviewBytes(createConnector(project.connection), resolved.target, {
        maxFileBytes: MAX_RASTER_IMAGE_BYTES, requireCanonicalPath: true, existingConnectionOnly: true,
      });
    }
    if (!hasRasterSignature(bytes, type)) return null;
    const pixels = rasterPixels(bytes, type);
    if (pixels === 0 || pixels > maxPixels || !canDecodeRaster(bytes)) return null;
    return { type, bytes: Uint8Array.from(bytes), pixels };
  } catch {
    return null;
  }
}
