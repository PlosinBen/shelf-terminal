import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { DOCUMENT_SOURCE, FILE_LINE_SUFFIX, LINK_OPEN, type DocumentSource, type LinkOpenInput, type LinkOpenResult } from '@shared/link-open-intent';
import type { Project } from '@shared/projects';
import { readRemotePreviewBytes, type PreviewRuntime } from './connector/preview-read';

type FileTarget = Pick<Project, 'cwd' | 'connection'>;
type FileReference = Pick<LinkOpenInput, 'url' | 'pathFormat'>;

export async function readLinkFile(input: FileReference, project: FileTarget, runtime?: PreviewRuntime, relativeOnly = false): Promise<Extract<LinkOpenResult, { kind: 'file' }>> {
  const { path: resolved, line } = resolveLinkFile(input, project, { relativeOnly });
  const remote = project.connection.type !== 'local';
  if (remote && !runtime) throw new Error('File preview requires a remote connector');
  const bytes = remote ? await readRemotePreviewBytes(runtime!, resolved) : await readLocalBytes(resolved);
  if (bytes.includes(0)) throw new Error('Binary files cannot be previewed');
  let content: string;
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('File preview requires UTF-8 text'); }
  return { kind: 'file', url: input.url, path: resolved, content, line };
}

export function resolveLinkFile(
  input: FileReference,
  project: FileTarget,
  { relativeOnly = false, documentSource }: { relativeOnly?: boolean; documentSource?: DocumentSource } = {},
): { path: string; line?: number } {
  const localDocument = project.connection.type !== 'local' && documentSource === DOCUMENT_SOURCE.local;
  const remote = project.connection.type !== 'local' && !localDocument;
  let file = input.url;
  let line: number | undefined;
  const location = FILE_LINE_SUFFIX.exec(file);
  if (location) {
    line = Number(location[1] ?? location[2]);
    if (!Number.isSafeInteger(line) || line < 1) throw new Error('Invalid file line number');
    file = file.slice(0, location.index);
  }
  if (localDocument) {
    // A Windows path rooted at a single slash still depends on the current drive.
    const absolute = path.isAbsolute(file) && (process.platform !== 'win32' || path.parse(file).root.length > 1);
    if (!absolute && !file.startsWith('~/') && !/^file:\/\//i.test(file)) {
      throw new Error('Local previews in remote projects require an absolute path, ~/, or file:// URL');
    }
  }
  if (relativeOnly) {
    if (/[\p{Cc}\p{Cf}]/u.test(file) || path.posix.isAbsolute(file) || path.win32.isAbsolute(file) || /^[a-z][a-z0-9+.-]*:/i.test(file)) {
      throw new Error('Terminal preview requires a relative filename');
    }
  } else if (remote && /^file:/i.test(file)) {
    const url = new URL(file);
    if ((url.hostname && url.hostname !== 'localhost') || url.search) throw new Error('Unsupported remote file URL');
    file = decodeURIComponent(url.pathname);
  } else if (/^file:/i.test(file)) file = fileURLToPath(file);
  else if (input.pathFormat !== 'literal') file = decodeURIComponent(file);
  if (!file || file.includes('\0')) throw new Error('Invalid file path');
  if (!relativeOnly && file.startsWith('~/')) {
    if (remote) throw new Error('Home-relative paths are unavailable for remote previews');
    file = path.resolve(os.homedir(), `./${file.slice(2)}`);
  }
  if (remote && (!path.posix.isAbsolute(project.cwd) || /^[a-z]:[\\/]/i.test(file))) throw new Error('Remote preview requires a POSIX worker path');
  if (localDocument) return { path: path.normalize(file), line };
  const resolved = remote ? path.posix.resolve(project.cwd, file) : path.resolve(project.cwd, file);
  return { path: resolved, line };
}

export async function readLocalBytes(resolved: string, noFollow = false, maxFileBytes: number = LINK_OPEN.maxFileBytes): Promise<Buffer> {
  const handle = await fs.open(resolved, constants.O_RDONLY | constants.O_NONBLOCK | (noFollow ? constants.O_NOFOLLOW : 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Only regular files can be previewed');
    const sizeError = `File preview is limited to ${maxFileBytes / (1024 * 1024)} MiB`;
    if (stat.size > maxFileBytes) throw new Error(sizeError);
    const buffer = Buffer.alloc(maxFileBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = await handle.read(buffer, length, buffer.length - length, null);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    if (length > maxFileBytes) throw new Error(sizeError);
    return buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
}
