import * as pty from 'node-pty';
import { execFile, spawn } from 'child_process';
import os from 'os';
import type { FolderListResult } from '@shared/types';
import { log } from '@shared/logger';
import type { Connector, Shell, ExecResult, ProcessRequest } from './types';
import { copyWithCommand, resolvePosixHome, remoteProcessCommand, toWslPath } from './process';
import { wrapPty } from './wrap-pty';
import { shellEscape } from './shell-env';
import { buildEnvExportPrefix } from '@shared/project-env';
import {
  assertSafeCwd, parseUploadPrefix, remoteUploadFile, buildRemotePutCmd, shellSingleQuote,
  spawnPipeWrite, listRemoteShelfDir, removeRemoteFiles, sizeRemoteShelfDir,
} from './file-utils';

export class WSLConnector implements Connector {
  resolveHomePath(): Promise<string> {
    return resolvePosixHome(() => this.exec('/', 'printf "%s\\n" "$HOME"'), `WSL ${this.distro}`);
  }

  copyFile(localPath: string, targetPath: string): Promise<void> {
    const cmd = `cp ${shellSingleQuote(toWslPath(localPath))} ${shellSingleQuote(targetPath)}`;
    return copyWithCommand('wsl.exe', this.wslExecArgs(cmd), `WSL ${this.distro} copyFile`);
  }

  spawnProcess(request: ProcessRequest) {
    return spawn('wsl.exe', ['-d', this.distro, '--', 'sh', '-lc', remoteProcessCommand(request)], { stdio: ['pipe', 'pipe', 'pipe'] });
  }

  constructor(private distro: string) {}

  private wslExecArgs(cmd: string): string[] {
    return ['-d', this.distro, '--', 'sh', '-c', cmd];
  }

  exec(cwd: string, cmd: string): Promise<ExecResult> {
    const remoteCmd = `cd ${shellEscape(cwd)} && ${cmd}`;
    return new Promise((resolve, reject) => {
      execFile('wsl.exe', ['-d', this.distro, '--', 'sh', '-c', remoteCmd], { timeout: 15000 }, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || error.message));
          return;
        }
        resolve({ stdout, stderr });
      });
    });
  }

  createShell(cwd: string, env?: Record<string, string>, requiredEnv?: Record<string, string>): Shell {
    const args = ['-d', this.distro, '--', 'sh', '-c', `${buildEnvExportPrefix(env ?? {}, requiredEnv ?? {})}cd ${shellEscape(cwd)} && exec $SHELL`];
    log.info('connector', `wsl spawn: distro=${this.distro} cwd=${cwd}`);
    const p = pty.spawn('wsl.exe', args, {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: os.homedir(),
      env: process.env as Record<string, string>,
    });
    return wrapPty(p);
  }

  async isConnected(existingConnectionOnly = false): Promise<boolean> {
    if (!existingConnectionOnly) return true;
    return (await listWSLDistros(true)).includes(this.distro);
  }

  connect(): Promise<void> {
    return Promise.resolve();
  }

  listDir(dirPath: string): Promise<FolderListResult> {
    log.debug('connector', `wsl listDir: distro=${this.distro} path=${dirPath}`);
    return new Promise((resolve) => {
      execFile(
        'wsl.exe',
        ['-d', this.distro, '--', 'ls', '-1', '-p', dirPath],
        { timeout: 10000 },
        (error, stdout, stderr) => {
          if (error) {
            resolve({ path: dirPath, entries: [], error: stderr || error.message });
            return;
          }
          const entries = stdout.trim().split('\n')
            .filter((e) => e.endsWith('/'))
            .map((e) => e.replace(/\/$/, ''))
            .filter((e) => e.length > 0)
            .sort((a, b) => {
              const aDot = a.startsWith('.');
              const bDot = b.startsWith('.');
              if (aDot !== bDot) return aDot ? 1 : -1;
              return a.localeCompare(b);
            });
          resolve({ path: dirPath, entries });
        },
      );
    });
  }

  homePath(): Promise<string> {
    log.debug('connector', `wsl homePath: distro=${this.distro}`);
    return new Promise((resolve) => {
      execFile(
        'wsl.exe',
        ['-d', this.distro, '--', 'echo', '$HOME'],
        { timeout: 5000 },
        (error, stdout) => {
          if (error) {
            resolve('/home');
            return;
          }
          resolve(stdout.trim() || '/home');
        },
      );
    });
  }

  uploadFile(cwd: string, filename: string, buffer: Buffer): Promise<string> {
    return remoteUploadFile('wsl.exe', (cmd) => this.wslExecArgs(cmd), (p, b) => this.putFile(p, b), cwd, filename, buffer);
  }

  async putFile(remotePath: string, buffer: Buffer): Promise<void> {
    await spawnPipeWrite(
      'wsl.exe', this.wslExecArgs(buildRemotePutCmd(remotePath)), buffer, remotePath, 'wsl putFile',
    );
  }

  async cleanupSession(cwd: string, cutoffMs: number): Promise<number> {
    assertSafeCwd(cwd);
    const entries = await listRemoteShelfDir(
      'wsl.exe', (cmd) => this.wslExecArgs(cmd), cwd, 'wsl',
    );
    const stale = entries.filter((name) => {
      const ts = parseUploadPrefix(name);
      return ts !== null && ts < cutoffMs;
    });
    if (stale.length === 0) return 0;
    await removeRemoteFiles('wsl.exe', (cmd) => this.wslExecArgs(cmd), cwd, stale, 'wsl');
    return stale.length;
  }

  async clearUploads(cwd: string): Promise<number> {
    assertSafeCwd(cwd);
    const entries = await listRemoteShelfDir(
      'wsl.exe', (cmd) => this.wslExecArgs(cmd), cwd, 'wsl',
    );
    if (entries.length === 0) return 0;
    await removeRemoteFiles('wsl.exe', (cmd) => this.wslExecArgs(cmd), cwd, entries, 'wsl');
    return entries.length;
  }

  async getUploadsSize(cwd: string): Promise<{ totalBytes: number; fileCount: number }> {
    try {
      assertSafeCwd(cwd);
    } catch {
      return { totalBytes: 0, fileCount: 0 };
    }
    return sizeRemoteShelfDir('wsl.exe', (cmd) => this.wslExecArgs(cmd), cwd, 'wsl');
  }
}

/** List installed WSL distros. Standalone export for FolderPicker UI. */
export function listWSLDistros(runningOnly = false): Promise<string[]> {
  log.debug('connector', 'wsl listDistros');
  return new Promise((resolve, reject) => {
    execFile(
      'wsl.exe',
      runningOnly ? ['-l', '--running', '-q'] : ['-l', '-q'],
      { timeout: 5000 },
      (error, stdout) => {
        if (error) {
          log.warn('connector', 'wsl listDistros failed', {
            code: error.code, signal: error.signal, killed: error.killed,
          });
          const message = typeof error.code === 'number'
            ? `wsl.exe exited with code ${error.code}.`
            : 'Could not complete the wsl.exe query.';
          reject(new Error(message));
          return;
        }
        const distros = stdout
          .replace(/\0/g, '')
          .trim()
          .split('\n')
          .map((d) => d.trim())
          .filter((d) => d.length > 0);
        resolve(distros);
      },
    );
  });
}
