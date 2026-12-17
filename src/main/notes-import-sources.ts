import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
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

const directoryResponse = z.object({
  folder: z.string(),
  identity: z.string(),
  entries: z.array(z.object({ name: z.string(), directory: z.boolean() })).max(MAX_IMPORT_ENTRIES),
});

export type RemoteImportDirectory = z.infer<typeof directoryResponse>;

const fileResponse = z.object({
  size: z.int().min(0).max(BYTE_LIMIT),
  data: z.string(),
});

const localFallback = 'Save the files to this computer and use Import local files.';
const remoteErrors = {
  python_unavailable: `Remote import requires a compatible Python 3.7+ installation. ${localFallback}`,
  folder_changed: 'The selected folder changed. Browse again.',
  too_many_entries: 'Too many entries. Choose a smaller folder.',
  invalid_file: 'Only regular Markdown or text files can be imported.',
  too_large: 'File exceeds the note size limit.',
  incomplete_file: 'Remote file length changed during the read. Try importing it again.',
  inaccessible: 'Cannot access the remote file or folder. Check permissions and select a regular file or folder.',
} as const;
const errorResponse = z.object({ error: z.enum(Object.keys(remoteErrors) as (keyof typeof remoteErrors)[]) });
const invalidResponse = 'The remote file reader returned an invalid or incomplete response. Try again.';
const pythonUnavailable = shellEscape(JSON.stringify({ error: 'python_unavailable' }));

// Walk with directory descriptors to reject symlinks in every component.
// Reopen the listed directory and verify its identity before reading a child.
const REMOTE_SCRIPT = `
import base64, json, os, stat, sys

class ImportFailure(Exception):
    pass

def read_selection(operation, folder, name, identity):
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    directory = os.open('/', flags)
    try:
        for part in folder.split('/'):
            if part:
                child = os.open(part, flags, dir_fd=directory)
                os.close(directory)
                directory = child
        info = os.fstat(directory)
        current = '{}:{}'.format(info.st_dev, info.st_ino)
        if identity and current != identity:
            raise ImportFailure('folder_changed')
        if operation == 'list':
            entries = []
            with os.scandir(directory) as children:
                for entry in children:
                    is_dir = entry.is_dir(follow_symlinks=False)
                    if is_dir or (entry.name.lower().endswith(('.md', '.txt')) and entry.is_file(follow_symlinks=False)):
                        if len(entries) >= ${MAX_IMPORT_ENTRIES}:
                            raise ImportFailure('too_many_entries')
                        entries.append(dict(name=entry.name, directory=is_dir))
            return dict(folder=folder, identity=current, entries=entries)

        if name in ('', '.', '..') or '/' in name:
            raise ImportFailure('invalid_file')
        descriptor = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        with os.fdopen(descriptor, 'rb') as file:
            info = os.fstat(file.fileno())
            if not stat.S_ISREG(info.st_mode):
                raise ImportFailure('invalid_file')
            if info.st_size > ${BYTE_LIMIT}:
                raise ImportFailure('too_large')
            data = file.read(${BYTE_LIMIT + 1})
            if len(data) != info.st_size or os.fstat(file.fileno()).st_size != info.st_size:
                raise ImportFailure('incomplete_file')
            return dict(size=info.st_size, data=base64.b64encode(data).decode('ascii'))
    finally:
        os.close(directory)

try:
    if (sys.version_info < (3, 7)
            or os.open not in os.supports_dir_fd or os.scandir not in os.supports_fd
            or not all(hasattr(os, flag) for flag in ('O_DIRECTORY', 'O_NOFOLLOW', 'O_NONBLOCK'))):
        raise ImportFailure('python_unavailable')
    response = read_selection(*sys.argv[1:])
except ImportFailure as error:
    response = dict(error=str(error))
except NotImplementedError:
    response = dict(error='python_unavailable')
except OSError:
    response = dict(error='inaccessible')
print(json.dumps(response))
`;

export function remoteImportSource(connector: Pick<Connector, 'exec'>) {
  async function run(operation: 'list' | 'read', folder: string, name = '', identity = ''): Promise<unknown> {
    if (!path.posix.isAbsolute(folder) || folder.includes('\0')) throw new Error('Invalid remote folder.');
    const args = [REMOTE_SCRIPT, operation, path.posix.resolve(folder), name, identity].map(shellEscape);
    let stdout: string;
    try {
      ({ stdout } = await connector.exec('/', `if command -v python3 >/dev/null 2>&1; then python3 -I -c ${args.join(' ')}; else printf '%s\\n' ${pythonUnavailable}; fi`));
    } catch {
      throw new Error(`Could not run the remote file reader. Check the connection and Python 3.7+ compatibility. ${localFallback}`);
    }
    let response: unknown;
    try {
      response = JSON.parse(stdout);
    } catch {
      throw new Error(invalidResponse);
    }
    const error = errorResponse.safeParse(response);
    if (error.success) throw new Error(remoteErrors[error.data.error]);
    return response;
  }
  return {
    async list(folder: string): Promise<RemoteImportDirectory> {
      const response = directoryResponse.safeParse(await run('list', folder));
      if (!response.success || response.data.folder !== path.posix.resolve(folder)) throw new Error(invalidResponse);
      const listed = response.data;
      // Surrogate escapes denote filenames that cannot round-trip via UTF-8.
      listed.entries = listed.entries.filter(entry => !/[\uD800-\uDFFF]/u.test(entry.name) && !/[\\/\0]/.test(entry.name));
      return listed;
    },
    async read(folder: RemoteImportDirectory, name: string): Promise<string> {
      if (!isImportFilename(name)) throw new Error('Choose a Markdown or text file.');
      const response = fileResponse.safeParse(await run('read', folder.folder, name, folder.identity));
      if (!response.success) throw new Error(invalidResponse);
      const { size, data } = response.data;
      if (data.length !== Math.ceil(size / 3) * 4) throw new Error(invalidResponse);
      const bytes = Buffer.from(data, 'base64');
      if (bytes.length !== size || bytes.toString('base64') !== data) throw new Error(invalidResponse);
      return decodeImportText(bytes);
    },
  };
}
