import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { MARKDOWN_NOTE_BODY_LIMIT } from '@shared/markdown-note';
import { shellEscape } from './connector/shell-env';
import type { Connector } from './connector/types';

// Each supported UTF-8 code point takes at most 3 bytes per UTF-16 code unit.
const BYTE_LIMIT = MARKDOWN_NOTE_BODY_LIMIT * 3;
export const MAX_IMPORT_ENTRIES = 1_000;

export function isImportFilename(name: string): boolean {
  return !/[\\/\0]/.test(name) && /\.(?:md|txt)$/i.test(name);
}

export function decodeImportText(bytes: Uint8Array): string {
  if (bytes.byteLength > BYTE_LIMIT) throw new Error('File exceeds the note size limit.');
  const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  if (body.includes('\0')) throw new Error('File contains binary data.');
  if (body.length > MARKDOWN_NOTE_BODY_LIMIT) throw new Error('File exceeds the note size limit.');
  return body;
}

export async function readLocalImportFile(filePath: string): Promise<string> {
  if (!path.isAbsolute(filePath) || !isImportFilename(path.basename(filePath))) {
    throw new Error('Choose a Markdown or text file.');
  }
  const selected = await lstat(filePath);
  if (!selected.isFile()) throw new Error('Only regular files can be imported.');
  const file = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.dev !== selected.dev || stat.ino !== selected.ino) throw new Error('Only regular files can be imported.');
    if (stat.size > BYTE_LIMIT) throw new Error('File exceeds the note size limit.');
    const buffer = Buffer.alloc(BYTE_LIMIT + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    return decodeImportText(buffer.subarray(0, length));
  } finally {
    await file.close();
  }
}

type DirectoryEntry = { name: string; directory: boolean };
export type RemoteImportDirectory = { folder: string; identity: string; entries: DirectoryEntry[] };

// Walk with directory descriptors to reject symlinks in every component.
// Reopen the listed directory and verify its identity before reading a child.
const REMOTE_SCRIPT = `
import base64, json, os, stat, sys

operation, folder, name, identity = sys.argv[1:]
flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
directory = os.open('/', flags)
try:
    for part in folder.split('/'):
        if part:
            child = os.open(part, flags, dir_fd=directory)
            os.close(directory)
            directory = child
    info = os.fstat(directory)
    current = f'{info.st_dev}:{info.st_ino}'
    if identity and current != identity:
        raise ValueError('The selected folder changed. Browse again.')
    if operation == 'list':
        entries = []
        with os.scandir(directory) as children:
            for entry in children:
                is_dir = entry.is_dir(follow_symlinks=False)
                if is_dir or (entry.name.lower().endswith(('.md', '.txt')) and entry.is_file(follow_symlinks=False)):
                    if len(entries) >= ${MAX_IMPORT_ENTRIES}:
                        raise ValueError('Too many entries. Choose a smaller folder.')
                    entries.append(dict(name=entry.name, directory=is_dir))
        print(json.dumps(dict(folder=folder, identity=current, entries=entries)))
    elif operation == 'read':
        if name in ('', '.', '..') or '/' in name:
            raise ValueError('Invalid filename.')
        descriptor = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        with os.fdopen(descriptor, 'rb') as file:
            info = os.fstat(file.fileno())
            if not stat.S_ISREG(info.st_mode):
                raise ValueError('Only regular files can be imported.')
            if info.st_size > ${BYTE_LIMIT}:
                raise ValueError('File exceeds the note size limit.')
            print(base64.b64encode(file.read(${BYTE_LIMIT + 1})).decode('ascii'))
finally:
    os.close(directory)
`;

export function remoteImportSource(connector: Pick<Connector, 'exec'>) {
  async function run(operation: 'list' | 'read', folder: string, name = '', identity = '') {
    if (!path.posix.isAbsolute(folder) || folder.includes('\0')) throw new Error('Invalid remote folder.');
    const args = [REMOTE_SCRIPT, operation, path.posix.resolve(folder), name, identity].map(shellEscape);
    try {
      const { stdout } = await connector.exec('/', `python3 -I -c ${args.join(' ')}`);
      return stdout;
    } catch (error) {
      const message = error instanceof Error ? error.message.trim().split('\n').at(-1) : String(error);
      throw new Error(message || 'Cannot access the remote files.');
    }
  }
  return {
    async list(folder: string): Promise<RemoteImportDirectory> {
      const listed: RemoteImportDirectory = JSON.parse(await run('list', folder));
      // Surrogate escapes denote filenames that cannot round-trip via UTF-8.
      listed.entries = listed.entries.filter(entry => !/[\uD800-\uDFFF]/u.test(entry.name) && !/[\\/\0]/.test(entry.name));
      return listed;
    },
    async read(folder: RemoteImportDirectory, name: string): Promise<string> {
      if (!isImportFilename(name)) throw new Error('Choose a Markdown or text file.');
      const encoded = (await run('read', folder.folder, name, folder.identity)).trim();
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
        throw new Error('Invalid response from the remote file reader.');
      }
      return decodeImportText(Buffer.from(encoded, 'base64'));
    },
  };
}
