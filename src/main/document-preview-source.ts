import path from 'node:path';
import fs from 'node:fs/promises';
import { readLocalBytes } from './link-file-preview';
import { readRemotePreviewBytes, type PreviewRuntime } from './connector/preview-read';

export type DocumentReader = (relativePath: string, maxFileBytes?: number) => Promise<Buffer>;

function resourceSegments(relativePath: string): string[] {
  const segments = relativePath.split('/');
  if (segments.some(segment => !segment || segment.startsWith('.') || /[\\:\0]/.test(segment))) {
    throw new Error('Invalid document resource path');
  }
  return segments;
}

export async function createLocalDocumentReader(filename: string): Promise<DocumentReader> {
  const root = await fs.realpath(path.dirname(filename));
  return async (relativePath, maxFileBytes) => {
    const target = path.join(root, ...resourceSegments(relativePath));
    if (await fs.realpath(target) !== target) throw new Error('Document resource aliases are unsupported');
    return readLocalBytes(target, true, maxFileBytes);
  };
}

const maxConcurrentRemoteReads = 4;

export function createRemoteDocumentReader(filename: string, runtime: PreviewRuntime): DocumentReader {
  if (!path.posix.isAbsolute(filename)) throw new Error('Remote document requires an absolute POSIX path');
  const root = path.posix.dirname(path.posix.normalize(filename));
  let active = 0;
  const waiting: Array<() => void> = [];

  return async (relativePath, maxFileBytes) => {
    const target = path.posix.join(root, ...resourceSegments(relativePath));
    // Reserve each released slot for the oldest queued read.
    if (active === maxConcurrentRemoteReads) await new Promise<void>(resolve => waiting.push(resolve));
    else active++;
    try {
      return await readRemotePreviewBytes(runtime, target, { maxFileBytes, requireCanonicalPath: true });
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}
