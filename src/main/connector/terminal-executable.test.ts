import { expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { log } from '@shared/logger';
import { assertRemoteExecutable, resolveLocalWindowsShell, TerminalExecutableMissing } from './terminal-executable';
import type { ConnectorRuntime } from './runtime';
import { materializeLocalWindows } from './local/win32';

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

it('logs the ordered Auto checks and hit without logging PATH', () => {
  using debug = vi.spyOn(log, 'debug').mockImplementation(() => {});
  using access = vi.spyOn(fs, 'accessSync').mockImplementation(file => {
    if (file !== 'C:\\private-path\\cmd.exe') throw new Error('private-path');
  });
  using stat = vi.spyOn(fs, 'statSync').mockReturnValue({ isFile: () => true } as fs.Stats);
  const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === 'path') ?? 'PATH';
  vi.stubEnv(pathKey, 'C:\\private-path');
  try {
    expect(resolveLocalWindowsShell()).toBe('cmd.exe');
    expect(access).toHaveBeenCalledTimes(3);
    expect(stat).toHaveBeenCalledOnce();
    expect(debug.mock.calls).toEqual([
      ['terminal-runtime', 'windows-auto-candidate', { connectorType: 'local', executable: 'pwsh.exe', outcome: 'unavailable' }],
      ['terminal-runtime', 'windows-auto-candidate', { connectorType: 'local', executable: 'powershell.exe', outcome: 'unavailable' }],
      ['terminal-runtime', 'windows-auto-candidate', { connectorType: 'local', executable: 'cmd.exe', outcome: 'selected' }],
    ]);
  } finally {
    vi.unstubAllEnvs();
  }
});

it('reports an explicit Windows executable lookup using safe executable metadata', () => {
  using debug = vi.spyOn(log, 'debug').mockImplementation(() => {});
  using access = vi.spyOn(fs, 'accessSync').mockImplementation(() => {});
  using stat = vi.spyOn(fs, 'statSync').mockReturnValue({ isFile: () => true } as fs.Stats);
  const interpreter = 'C:\\private-directory\\custom-private-shell.exe';
  const plan = materializeLocalWindows({
    kind: 'interpreter', interpreter, interpreterArgs: ['private-bootstrap'], cwd: os.homedir(),
    env: { DIAGNOSTIC_TEST_ENV: 'private-env' }, requiredEnv: {}, preserveEnv: [],
  });
  expect(access).toHaveBeenCalledWith(interpreter, fs.constants.F_OK);
  expect(stat).toHaveBeenCalledWith(interpreter);
  expect(plan.executable).toBe(interpreter);
  expect(plan.env.DIAGNOSTIC_TEST_ENV).toBe('private-env');
  expect(debug).toHaveBeenCalledExactlyOnceWith('terminal-runtime', 'windows-executable-lookup', {
    connectorType: 'local', outcome: 'found', executable: expect.stringMatching(/^sha256:[0-9a-f]{12}$/),
  });
});
