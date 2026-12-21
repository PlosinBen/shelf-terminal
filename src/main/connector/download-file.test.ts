import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { SHELF_UPLOAD_DIR_REL } from '@shared/shelf-paths';
import type { ConnectorRuntime } from './runtime';
import { saveDownloadFile } from './download-file';

let root: string;
let cwd: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-download-write-'));
  cwd = path.join(root, 'project directory');
  fs.mkdirSync(cwd);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const local = { config: { type: 'local' } } as ConnectorRuntime;
const remote = {
  config: { type: 'ssh', host: 'fixture' },
  spawnProcess: ({ executable, args }: { executable: string; args: string[] }) => spawn(executable, args),
} as unknown as ConnectorRuntime;
const bytes = Buffer.from([1, 0, 255, 2]);
const fixtures = process.platform === 'win32' ? [local] : [local, remote];

it.each(fixtures)('publishes complete bytes and keeps same names distinct on $config.type', async runtime => {
  const signal = new AbortController().signal;
  const first = await saveDownloadFile(runtime, cwd, '../../report.bin', bytes, signal);
  const second = await saveDownloadFile(runtime, cwd, '../../report.bin', Buffer.from([9]), signal);
  expect(second).not.toBe(first);
  expect(path.dirname(first)).toBe(path.join(cwd, SHELF_UPLOAD_DIR_REL));
  expect(fs.readFileSync(first)).toEqual(bytes);
  expect(fs.readFileSync(second)).toEqual(Buffer.from([9]));
  expect(fs.readdirSync(path.dirname(first))).toHaveLength(2);
});

it.each(fixtures)('rejects an upload-directory symlink on $config.type', async runtime => {
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(cwd, '.tmp'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(saveDownloadFile(runtime, cwd, 'report.bin', bytes, new AbortController().signal)).rejects.toThrow();
  expect(fs.readdirSync(outside)).toEqual([]);
});

it.skipIf(process.platform === 'win32')('does not publish a partial remote write if the input pipe fails', async () => {
  const broken = {
    ...remote,
    spawnProcess: ({ executable, args }: { executable: string; args: string[] }) => {
      // Invoke the real script with one byte missing from the supplied size.
      args[args.length - 1] = String(bytes.length + 1);
      return spawn(executable, args);
    },
  } as unknown as ConnectorRuntime;
  await expect(saveDownloadFile(broken, cwd, 'partial.bin', bytes, new AbortController().signal)).rejects.toThrow('Connector could not save');
  expect(fs.readdirSync(path.join(cwd, SHELF_UPLOAD_DIR_REL))).toEqual([]);
});
