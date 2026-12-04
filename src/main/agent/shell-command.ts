import type { AgentShellResult } from '@shared/agent-shell';
import type { EnvMap } from '@shared/project-env';
import type { Connector } from '../connector';

const MAX_OUTPUT_BYTES = 32 * 1024;
const TIMEOUT_MS = 60_000;

export function runAgentShell(
  connector: Pick<Connector, 'spawnProcess'>,
  command: string,
  cwd: string,
  env: EnvMap,
  windows: boolean,
  signal: AbortSignal,
): Promise<AgentShellResult> {
  return new Promise(resolve => {
    const child = connector.spawnProcess({
      executable: windows ? 'cmd.exe' : 'sh',
      args: windows ? ['/d', '/s', '/c', command] : ['-c', command],
      cwd,
      env,
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let truncated = false;
    let settled = false;
    const timer = setTimeout(() => interrupt('Command timed out'), TIMEOUT_MS);

    function append(chunk: Buffer) {
      const remaining = MAX_OUTPUT_BYTES - bytes;
      truncated ||= chunk.length > remaining;
      if (remaining <= 0) return;
      const kept = chunk.subarray(0, remaining);
      chunks.push(kept);
      bytes += kept.length;
    }

    function finish(exitCode: number | null, error?: string) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      const output = Buffer.concat(chunks).toString('utf8') + (truncated ? '\n[Output truncated]' : '');
      resolve({ command, output, exitCode, ...(error ? { error } : {}) });
    }

    function interrupt(reason: string) {
      finish(null, reason);
      child.kill('SIGKILL');
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin.destroy();
    }

    function abort() { interrupt('Agent View closed before the command finished'); }

    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.stdin.on('error', () => { /* The command can exit before stdin closes. */ });
    child.once('error', error => finish(null, error.message));
    child.once('close', (code, exitSignal) => finish(code, exitSignal ? `Command terminated by ${exitSignal}` : undefined));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else child.stdin.end();
  });
}
