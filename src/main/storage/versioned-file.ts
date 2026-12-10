import { randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { log } from '@shared/logger';

export type FileOperation = 'read' | 'prepare-directory' | 'backup' | 'write-temp' | 'replace' | 'create';

export interface FileFailure {
  readonly operation: FileOperation;
  readonly kind: 'permission' | 'io';
  readonly path: string;
  readonly message: string;
  readonly cause: unknown;
}

export type FileReadResult<Failure = FileFailure> =
  | { readonly ok: true; readonly state: 'missing' }
  | { readonly ok: true; readonly state: 'present'; readonly data: Uint8Array }
  | { readonly ok: false; readonly error: Failure };

export type FileWriteResult<Failure = FileFailure> =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: Failure };

export interface AtomicFileOperations {
  mkdir(directory: string): Promise<void>;
  writeFile(filePath: string, data: string | Uint8Array): Promise<void>;
  rename(sourcePath: string, targetPath: string): Promise<void>;
  link(sourcePath: string, targetPath: string): Promise<void>;
  unlink(filePath: string): Promise<void>;
}

type AtomicWriteResult = FileWriteResult | { readonly ok: false; readonly collision: true };

export const SCHEMA_VERSION_KEY = 'schemaVersion';

export class VersionedDocumentError extends Error {
  constructor(readonly stage: 'decode' | 'parse' | 'schema' | 'format', message: string, readonly context = 'document') {
    super(message);
  }
}

interface VersionedFileCodec<Input, Output, Context> {
  readonly version: number;
  readonly payloadKey: string;
  readonly indentation?: number;
  readonly legacyVersions?: readonly number[];
  decode(envelope: Record<string, unknown>, version: number, context: Context): Output;
  migrateUnversioned(value: unknown, context: Context): Output;
  encode(value: Input): unknown;
}

export class VersionedFile<Input, Output, Context = void> {
  constructor(private readonly codec: VersionedFileCodec<Input, Output, Context>) {}

  readSync(filePath: string, context: Context): Output | undefined {
    const result = readFileSync(filePath);
    if (!result.ok) throw result.error.cause;
    if (result.state === 'present') return this.decode(result.data, context);
  }

  decode(data: string | Uint8Array, context: Context): Output {
    let raw: string;
    try {
      raw = typeof data === 'string' ? data : new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch (error) {
      throw new VersionedDocumentError('decode', errorMessage(error));
    }

    let document: unknown;
    try {
      document = JSON.parse(raw) as unknown;
    } catch (error) {
      throw new VersionedDocumentError('parse', errorMessage(error));
    }

    if (typeof document !== 'object' || document === null || !Object.hasOwn(document, SCHEMA_VERSION_KEY)) {
      return this.codec.migrateUnversioned(document, context);
    }

    const envelope = document as Record<string, unknown>;
    const version = envelope[SCHEMA_VERSION_KEY];
    if (typeof version !== 'number' || (version !== this.codec.version && !this.codec.legacyVersions?.includes(version))) {
      throw new VersionedDocumentError('schema', `unsupported schema version ${String(version)}`, SCHEMA_VERSION_KEY);
    }
    return this.codec.decode(envelope, version, context);
  }

  encode(value: Input): string {
    const payload = this.codec.encode(value);
    try {
      return JSON.stringify({ [SCHEMA_VERSION_KEY]: this.codec.version, [this.codec.payloadKey]: payload }, null, this.codec.indentation);
    } catch (error) {
      throw new VersionedDocumentError('format', errorMessage(error));
    }
  }
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function fileFailure(operation: FileOperation, filePath: string, cause: unknown): FileFailure {
  const code = errorCode(cause);
  return {
    operation,
    kind: code === 'EACCES' || code === 'EPERM' ? 'permission' : 'io',
    path: filePath,
    message: errorMessage(cause),
    cause,
  };
}

function readFailure(filePath: string, error: unknown): FileReadResult {
  if (errorCode(error) === 'ENOENT') return { ok: true, state: 'missing' };
  return { ok: false, error: fileFailure('read', filePath, error) };
}

export function readFileSync(filePath: string, read: (filePath: string) => Uint8Array = fsSync.readFileSync): FileReadResult {
  try {
    return { ok: true, state: 'present', data: read(filePath) };
  } catch (error) {
    return readFailure(filePath, error);
  }
}

export async function readFile(filePath: string): Promise<FileReadResult> {
  try {
    return { ok: true, state: 'present', data: await fs.readFile(filePath) };
  } catch (error) {
    return readFailure(filePath, error);
  }
}

interface AtomicWriteOptions {
  readonly mode?: number;
  readonly directoryMode?: number;
  readonly createTempToken?: () => string;
  readonly operations?: AtomicFileOperations;
}

export function writeAtomic(
  filePath: string, data: string | Uint8Array, publish: 'replace', options: { readonly sync: true; readonly mode?: number },
): FileWriteResult;
export function writeAtomic(
  filePath: string, data: string | Uint8Array, publish: 'replace', options?: AtomicWriteOptions,
): Promise<FileWriteResult>;
export function writeAtomic(
  filePath: string, data: string | Uint8Array, publish: 'create', options?: AtomicWriteOptions,
): Promise<AtomicWriteResult>;
export function writeAtomic(
  filePath: string, data: string | Uint8Array, publish: 'replace' | 'create',
  options: AtomicWriteOptions & { readonly sync?: true } = {},
): Promise<AtomicWriteResult> | FileWriteResult {
  if (options.sync) return replaceSync(filePath, data, options.mode);
  return writeAtomicAsync(filePath, data, publish, options);
}

function replaceSync(filePath: string, data: string | Uint8Array, mode?: number): FileWriteResult {
  const directory = path.dirname(filePath);
  const temporary = path.join(directory, `.${randomUUID()}.tmp`);
  let operation: FileOperation = 'prepare-directory';
  let ownsTemporary = false;
  try {
    fsSync.mkdirSync(directory, { recursive: true });
    operation = 'write-temp';
    ownsTemporary = true;
    fsSync.writeFileSync(temporary, data, { flag: 'wx', mode });
    operation = 'replace';
    fsSync.renameSync(temporary, filePath);
    ownsTemporary = false;
    return { ok: true };
  } catch (error) {
    if (operation === 'write-temp' && errorCode(error) === 'EEXIST') ownsTemporary = false;
    return { ok: false, error: fileFailure(operation, filePath, error) };
  } finally {
    if (ownsTemporary) {
      try {
        fsSync.unlinkSync(temporary);
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') {
          log.warn('versioned-file', `Failed to remove temporary file ${temporary}`, error);
        }
      }
    }
  }
}

async function writeAtomicAsync(
  filePath: string, data: string | Uint8Array, publish: 'replace' | 'create', options: AtomicWriteOptions,
): Promise<AtomicWriteResult> {
  const operations = options.operations ?? {
    mkdir: async directory => { await fs.mkdir(directory, { recursive: true, mode: options.directoryMode }); },
    writeFile: (temporary, content) => fs.writeFile(temporary, content, { flag: 'wx', mode: options.mode }),
    rename: fs.rename,
    link: fs.link,
    unlink: fs.unlink,
  };
  const directory = path.dirname(filePath);
  const temporary = path.join(directory, `.${(options.createTempToken ?? randomUUID)()}.tmp`);
  try {
    await operations.mkdir(directory);
  } catch (error) {
    return { ok: false, error: fileFailure('prepare-directory', filePath, error) };
  }

  let operation: FileOperation = 'write-temp';
  let ownsTemporary = true;
  try {
    await operations.writeFile(temporary, data);
    operation = publish;
    if (publish === 'replace') {
      await operations.rename(temporary, filePath);
      ownsTemporary = false;
    } else {
      await operations.link(temporary, filePath);
    }
    return { ok: true };
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
      if (operation === 'create') return { ok: false, collision: true };
      if (operation === 'write-temp') ownsTemporary = false;
    }
    return { ok: false, error: fileFailure(operation, filePath, error) };
  } finally {
    if (ownsTemporary) {
      try {
        await operations.unlink(temporary);
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') {
          log.warn('versioned-file', `Failed to remove temporary file ${temporary}`, error);
        }
      }
    }
  }
}
