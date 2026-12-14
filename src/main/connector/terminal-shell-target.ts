import { hostname } from 'node:os';
import { shellHostname, type ShellCwdTarget } from '@shared/terminal-shell-integration';
import type { ConnectorRuntime } from './runtime';

/** Resolve authority on the connector, independently of the terminal stream. */
export async function resolveTerminalShellTarget(
  runtime: ConnectorRuntime, local: boolean, windows: boolean,
): Promise<ShellCwdTarget | undefined> {
  try {
    if (!local && windows) return undefined;
    const reported = local ? hostname() : (await runtime.exec('/', 'hostname')).stdout.trim();
    const authority = shellHostname(reported);
    if (authority) return { hostname: authority, platform: windows ? 'windows' : 'unix' };
  } catch {
    // A failed authority lookup disables cwd attribution for this shell.
  }
  return undefined;
}
