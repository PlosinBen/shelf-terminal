import { createHash } from 'node:crypto';
import path from 'node:path';

const KNOWN_EXECUTABLE = /^(?:zsh|bash|sh|dash|fish|ksh|tcsh|pwsh|powershell|cmd|ssh|wsl|docker)(?:\.exe)?$/;

/** Keep common executable names readable without exposing arbitrary path components. */
export function executableLogLabel(executable: string): string {
  const name = path.win32.basename(executable).toLowerCase();
  if (KNOWN_EXECUTABLE.exec(name)?.[0] === name) return name;
  return `sha256:${createHash('sha256').update(executable).digest('hex').slice(0, 12)}`;
}
