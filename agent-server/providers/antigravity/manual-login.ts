import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { stripVTControlCharacters } from 'node:util';
import type { IPty } from 'node-pty';
import { antigravityArgs, antigravityEnv, resolveAntigravityBinary } from './runtime';

export interface ManualLoginOptions {
  root: string;
  cwd: string;
  signal: AbortSignal;
  onUrl(url: string): void;
}

export interface ManualLogin {
  done: Promise<void>;
  submit(code: string): void;
}

export function manualLoginUrl(output: string): string | undefined {
  const clean = stripVTControlCharacters(output);
  if (!/paste the authorization code[^\r\n]*press Enter/i.test(clean)) return;
  const match = clean.match(/^\s*(https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?[^\s]+)\r?$/m);
  return match?.[1];
}

export function openManualLogin({ root, cwd, signal, onUrl }: ManualLoginOptions): ManualLogin {
  signal.throwIfAborted();
  const binary = fs.realpathSync(resolveAntigravityBinary(root));
  // A second agent-server for the same Shelf profile must not start another OAuth.
  const lock = path.join(root, 'manual-login.lock');
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('Antigravity sign-in is already in progress for this Shelf profile.');
    throw new Error('Could not reserve the Antigravity Shelf profile for sign-in.');
  }
  const release = () => fs.rmdirSync(lock);
  let terminal: IPty;
  try {
    // The unpackaged local agent-server runs on Electron's Node. Load its
    // native PTY dependency at runtime so the remote bundle stays self-contained.
    const pty: typeof import('node-pty') = createRequire(__filename)('node-pty');
    const sandbox = [
      '(version 1)(allow default)',
      `(deny process-exec (require-not (require-any (literal ${JSON.stringify(binary)}) (literal "/usr/bin/false"))))`,
      '(deny mach-lookup (global-name "com.apple.lsd.open") (global-name "com.apple.coreservices.launchservicesd"))',
    ].join('\n');
    terminal = pty.spawn('/bin/sh', ['-c', '/bin/stty -echo && export SSH_TTY="$(/usr/bin/tty)" && exec "$@"', 'shelf-agy-login',
      '/usr/bin/sandbox-exec', '-p', sandbox, binary, ...antigravityArgs(root, true), '--login'], {
      cwd, name: 'xterm-256color', cols: 120, rows: 24,
      env: {
        ...antigravityEnv(process.env), PATH: '/usr/bin:/bin', BROWSER: '/usr/bin/false',
        SSH_CONNECTION: '127.0.0.1 12345 127.0.0.1 22',
      },
    });
  } catch {
    release();
    throw new Error('Could not launch the Antigravity manual sign-in CLI.');
  }
  let output = '';
  let waiting = false;
  const stop = () => terminal.kill('SIGKILL');
  signal.addEventListener('abort', stop, { once: true });
  const data = terminal.onData(chunk => {
    if (waiting || signal.aborted) return;
    output = (output + chunk).slice(-16384);
    const url = manualLoginUrl(output);
    if (!url) return;
    output = '';
    waiting = true;
    onUrl(url);
  });
  const done = new Promise<void>((resolve, reject) => {
    terminal.onExit(({ exitCode, signal: exitSignal }) => {
      signal.removeEventListener('abort', stop);
      data.dispose();
      output = '';
      try { release(); }
      catch { reject(new Error('Could not release the Antigravity sign-in lock.')); return; }
      if (exitCode === 0 && !exitSignal && !signal.aborted) resolve();
      else reject(new Error('Antigravity manual sign-in did not complete.'));
    });
  });
  return { done, submit(code) { terminal.write(code + '\r'); } };
}
