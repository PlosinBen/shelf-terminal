import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { buildEnvExportPrefix } from '@shared/project-env';
import { log } from '@shared/logger';
import { shellSingleQuote } from './file-utils';
import type { ConnectorRuntime } from './runtime';
import {
  LOCAL_WINDOWS_TERMINAL_SHELL,
  type LocalWindowsTerminalShell,
} from '@shared/terminal-shell';

const WINDOWS_EXECUTABLES = {
  [LOCAL_WINDOWS_TERMINAL_SHELL.pwsh]: 'pwsh.exe',
  [LOCAL_WINDOWS_TERMINAL_SHELL.powershell]: 'powershell.exe',
  [LOCAL_WINDOWS_TERMINAL_SHELL.cmd]: 'cmd.exe',
};
const AUTO_CANDIDATES = Object.values(WINDOWS_EXECUTABLES);

export class TerminalExecutableMissing extends Error {
  constructor(readonly executable: string) {
    super('Terminal executable was not found');
  }
}

export function resolveLocalWindowsShell(
  override?: string,
  preference: LocalWindowsTerminalShell = LOCAL_WINDOWS_TERMINAL_SHELL.auto,
  available: (name: string) => boolean = probeWindowsAutoCandidate,
): string {
  if (override) return override;
  if (preference !== LOCAL_WINDOWS_TERMINAL_SHELL.auto) return WINDOWS_EXECUTABLES[preference];
  const executable = AUTO_CANDIDATES.find(available);
  if (!executable) throw new TerminalExecutableMissing(AUTO_CANDIDATES.join(', '));
  return executable;
}

function probeWindowsAutoCandidate(executable: string): boolean {
  const available = Boolean(findWindowsExecutable(executable));
  log.debug('terminal-runtime', 'windows-auto-candidate', {
    connectorType: 'local', executable, outcome: available ? 'selected' : 'unavailable',
  });
  return available;
}

function isExecutable(file: string, mode: number): boolean {
  try {
    fs.accessSync(file, mode);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function findWindowsExecutable(executable: string): string | undefined {
  if (path.win32.isAbsolute(executable)) {
    return isExecutable(executable, fs.constants.F_OK) ? executable : undefined;
  }
  const pathValue = Object.entries(process.env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? '';
  const filename = path.win32.extname(executable) ? executable : `${executable}.exe`;
  return pathValue.split(';')
    .map(directory => directory.replace(/^"|"$/g, ''))
    .filter(directory => path.win32.isAbsolute(directory))
    .map(directory => path.win32.join(directory, filename))
    .find(file => isExecutable(file, fs.constants.F_OK));
}

export function assertLocalUnixExecutable(
  executable: string, cwd: string, env: Readonly<Record<string, string>>,
): void {
  const paths = executable.includes('/')
    ? [path.resolve(cwd, executable)]
    : (env.PATH ?? '/usr/bin:/bin').split(':').map(directory => path.resolve(cwd, directory, executable));
  if (!paths.some(file => isExecutable(file, fs.constants.X_OK))) {
    throw new TerminalExecutableMissing(executable);
  }
}

export async function assertRemoteExecutable(
  runtime: ConnectorRuntime, cwd: string, executable: string, env?: Record<string, string>,
): Promise<void> {
  // A missing file is a successful probe with a negative result. Transport
  // errors reject or produce no nonce-bound result.
  const marker = randomBytes(18).toString('hex');
  const prefix = buildEnvExportPrefix(env ?? {});
  const quoted = shellSingleQuote(executable);
  const { stdout } = await runtime.exec(cwd,
    `${prefix}if p=$(command -v ${quoted}) && [ -f "$p" ] && [ -x "$p" ]; then printf '\\n${marker}:yes\\n'; else printf '\\n${marker}:no\\n'; fi`);
  const result = stdout.split(/\r?\n/).find(line => line.startsWith(`${marker}:`));
  if (result === `${marker}:no`) throw new TerminalExecutableMissing(executable);
  if (result !== `${marker}:yes`) throw new Error('Target executable probe returned no result');
}
