import { execFile } from 'node:child_process';
import * as pty from 'node-pty';
import { SSH_CONNECT_FAILURE } from '@shared/ssh-connect-failure';
import { sshConnectExitError } from './connect-failure';

const CONNECT_TIMEOUT_MS = 15_000;

export function connectWithKey(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('ssh', args, { timeout: CONNECT_TIMEOUT_MS }, (error, _stdout, stderr) => {
      if (!error) resolve();
      else if (error.killed) reject(new Error(SSH_CONNECT_FAILURE.TIMEOUT));
      else reject(sshConnectExitError(stderr || error.message, true));
    });
  });
}

export function connectWithPassword(args: string[], password: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const terminal = pty.spawn('ssh', args, { name: 'xterm-256color', cols: 80, rows: 24 });
    let output = '';
    let passwordSent = false;
    const timeout = setTimeout(() => {
      reject(new Error(SSH_CONNECT_FAILURE.TIMEOUT));
      terminal.kill();
    }, CONNECT_TIMEOUT_MS);

    terminal.onData(data => {
      output = (output + data).slice(-8000);
      if (!passwordSent && /(?:password|passphrase[^:\r\n]*):\s*$/i.test(output)) {
        passwordSent = true;
        terminal.write(password + '\n');
      }
    });

    terminal.onExit(({ exitCode, signal }) => {
      clearTimeout(timeout);
      // PTY output can arrive after exit. OpenSSH's status is the authentication result.
      if (exitCode === 0 && !signal) resolve();
      else reject(sshConnectExitError(output));
    });
  });
}
