import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { execFile, execFileSync } from 'child_process';
import { app } from 'electron';
import { sshTargetKey } from '@shared/ssh-target';
import type { SSHTarget } from '@shared/types';

// OpenSSH appends a temporary suffix when binding a master socket.
function controlDirectory(): string {
  const scope = crypto.createHash('sha256').update(app.getPath('userData')).digest('hex').slice(0, 12);
  return path.join('/tmp', `shelf-ssh-${process.getuid?.()}-${scope}`);
}

function getControlDir(): string {
  const directory = controlDirectory();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stats = fs.lstatSync(directory);
  if (!stats.isDirectory() || stats.uid !== process.getuid?.() || (stats.mode & 0o077) !== 0) {
    throw new Error('Invalid SSH control socket directory');
  }
  return directory;
}

export function getControlPath(target: SSHTarget): string {
  // %C incorporates OpenSSH's effective connection settings, including alias resolution.
  const hash = crypto.createHash('sha256').update(sshTargetKey(target)).digest('hex').slice(0, 12);
  return path.join(getControlDir(), `${hash}-%C`);
}

export function checkConnection(args: string[]): Promise<boolean> {
  return new Promise(resolve => {
    execFile('ssh', args, { timeout: 3000 }, error => resolve(!error));
  });
}

export function cleanupControlSockets(): void {
  if (process.platform === 'win32') return;
  const directory = controlDirectory();
  if (!fs.existsSync(directory)) return;
  getControlDir();

  // Send `ssh -O exit` to each socket to terminate the master process,
  // otherwise ControlPersist keeps it alive in the background.
  for (const file of fs.readdirSync(directory)) {
    const sock = path.join(directory, file);
    try {
      execFileSync('ssh', ['-o', `ControlPath=${sock}`, '-O', 'exit', 'dummy'], {
        timeout: 2000,
        stdio: 'ignore',
      });
    } catch {
      // Ignore — master may already be gone
    }
  }
  fs.rmSync(directory, { recursive: true, force: true });
}

// ── Known hosts ──

export function getKnownHostsPath(): string {
  const p = path.join(app.getPath('userData'), 'ssh_known_hosts');
  const dir = path.dirname(p);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return p;
}

/**
 * Remove a host key entry from Shelf's known_hosts file.
 */
export function removeHostKey(args: string[]): void {
  const knownHostsPath = getKnownHostsPath();
  if (!fs.existsSync(knownHostsPath)) return;

  const effective = execFileSync('ssh', ['-G', ...args], { encoding: 'utf8', timeout: 5000 });
  const host = effective.match(/^hostname (.+)$/m)?.[1];
  const port = effective.match(/^port (\d+)$/m)?.[1];
  const alias = effective.match(/^hostkeyalias (.+)$/m)?.[1];
  if (!host || !port) throw new Error('Could not resolve the SSH host key target');
  const marker = alias ?? (port === '22' ? host : `[${host}]:${port}`);
  execFileSync('ssh-keygen', ['-R', marker, '-f', knownHostsPath], { timeout: 5000 });
}
