import { expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertRemoteExecutable, resolveLocalWindowsShell, TerminalExecutableMissing } from './terminal-executable';
import type { ConnectorRuntime } from './runtime';

it.each([
  ['pwsh.exe', ['pwsh.exe']],
  ['powershell.exe', ['pwsh.exe', 'powershell.exe']],
  ['cmd.exe', ['pwsh.exe', 'powershell.exe', 'cmd.exe']],
] as const)('selects the first available Local Windows shell, %s', (preferred, probes) => {
  const available = vi.fn((name: string) => name === preferred);
  expect(resolveLocalWindowsShell(undefined, 'auto', available)).toBe(preferred);
  expect(available.mock.calls.map(([name]) => name)).toEqual(probes);
});

it.skipIf(process.platform === 'win32')('probes an executable with spaces and quotes on a POSIX target', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-executable-'));
  const executable = path.join(cwd, "target's shell");
  const runtime = {
    exec: async (cwd: string, command: string) => ({
      stdout: execFileSync('/bin/sh', ['-c', command], { cwd, encoding: 'utf8' }), stderr: '',
    }),
  } as ConnectorRuntime;
  try {
    await expect(assertRemoteExecutable(runtime, cwd, executable)).rejects.toBeInstanceOf(TerminalExecutableMissing);
    fs.writeFileSync(executable, '#!/bin/sh\n', { mode: 0o755 });
    await expect(assertRemoteExecutable(runtime, cwd, executable)).resolves.toBeUndefined();
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

it('gives the project override priority and never probes an explicit choice', () => {
  const available = vi.fn(() => false);
  const override = 'C:\\Program Files\\Git\\bin\\bash.exe';
  expect(resolveLocalWindowsShell(override, 'pwsh', available)).toBe(override);
  expect(resolveLocalWindowsShell(undefined, 'pwsh', available)).toBe('pwsh.exe');
  expect(available).not.toHaveBeenCalled();
  expect(() => resolveLocalWindowsShell(undefined, 'auto', available)).toThrow(TerminalExecutableMissing);
});
