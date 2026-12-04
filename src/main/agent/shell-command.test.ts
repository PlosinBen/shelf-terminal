import { spawn } from 'node:child_process';
import { expect, test, vi } from 'vitest';
import { runAgentShell } from './shell-command';

test.skipIf(process.platform === 'win32')('retains stdout, stderr and nonzero exit code', async () => {
  const spawnProcess = vi.fn(({ executable, args, cwd, env }) => spawn(executable, args, { cwd, env }));
  const command = 'printf "%s" "$SHELF_SHELL_FIXTURE"; printf error >&2; exit 23';
  const cwd = process.cwd();
  const env = { SHELF_SHELL_FIXTURE: 'stdout' };
  const result = await runAgentShell({ spawnProcess }, command, cwd, env, false, new AbortController().signal);
  expect(spawnProcess).toHaveBeenCalledWith({ executable: 'sh', args: ['-c', command], cwd, env });
  expect(result).toMatchObject({ command, exitCode: 23 });
  expect(result.output).toContain('stdout');
  expect(result.output).toContain('error');
});

test.skipIf(process.platform === 'win32')('settles with unknown exit status when the View closes', async () => {
  const abort = new AbortController();
  const result = runAgentShell({
    spawnProcess: ({ executable, args, cwd }) => spawn(executable, args, { cwd }),
  }, 'exec sleep 30', process.cwd(), {}, false, abort.signal);
  abort.abort();
  expect(await result).toMatchObject({ exitCode: null, error: 'Agent View closed before the command finished' });
});
