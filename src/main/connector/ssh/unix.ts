import * as pty from 'node-pty';
import { execFile, spawn } from 'child_process';
import { sshConnectionOptions } from './options';
import { connectWithKey, connectWithPassword } from './connect';
import os from 'os';
import { sshDestination, sshTargetLabel } from '@shared/ssh-target';
import type { FolderListResult, SSHTarget } from '@shared/types';
import { log } from '@shared/logger';
import type { Connector, Shell, ExecResult, ProcessRequest } from '../types';
import { copyWithCommand, resolvePosixHome, remoteProcessCommand } from '../process';
import { wrapPty } from '../wrap-pty';
import { getShellEnv, shellEscape } from '../shell-env';
import { buildEnvExportPrefix } from '@shared/project-env';
import { checkConnection } from '../../ssh-control';
import {
  assertSafeCwd, parseUploadPrefix, normalizeCwd, REL_DIR,
  shellSingleQuote, remoteUploadFile, buildRemotePutCmd, spawnPipeWrite,
  listRemoteShelfDir, removeRemoteFiles, sizeRemoteShelfDir,
} from '../file-utils';

export class SSHUnixConnector implements Connector {
  resolveHomePath(): Promise<string> {
    return resolvePosixHome(() => this.exec('/', 'printf "%s\\n" "$HOME"'), `SSH ${sshTargetLabel(this.target)}`);
  }

  copyFile(localPath: string, targetPath: string): Promise<void> {
    return copyWithCommand('scp', [
      ...sshConnectionOptions(this.target, true, true),
      '--', localPath, `${sshDestination(this.target)}:${targetPath}`,
    ], `SSH ${sshTargetLabel(this.target)} copyFile`);
  }

  spawnProcess(request: ProcessRequest) {
    // A proxy that exits prevents a fresh connection if the master disappears
    // between the connectivity probe and this invocation.
    const options = request.existingConnectionOnly ? ['-o', 'ProxyCommand=false', '-o', 'BatchMode=yes'] : [];
    return spawn('ssh', this.sshArgs([remoteProcessCommand(request)], options), { stdio: ['pipe', 'pipe', 'pipe'] });
  }

  constructor(private readonly target: SSHTarget) {}

  private sshArgs(extraArgs: string[], extraOptions: string[] = []): string[] {
    return [...sshConnectionOptions(this.target, true),
      '-o', 'ServerAliveInterval=30', ...extraOptions, '--', sshDestination(this.target), ...extraArgs];
  }

  private sshExecArgs(extraArgs: string[]): string[] {
    return [...sshConnectionOptions(this.target, true),
      '-o', 'ConnectTimeout=5', '-o', 'BatchMode=yes', '--', sshDestination(this.target), ...extraArgs];
  }

  createShell(cwd: string, env?: Record<string, string>, requiredEnv?: Record<string, string>): Shell {
    const args = this.sshArgs([
      `${buildEnvExportPrefix(env ?? {}, requiredEnv ?? {})}cd ${shellEscape(cwd)} && exec $SHELL -l`,
    ], ['-t']);
    log.info('connector', `ssh/unix spawn: ${sshTargetLabel(this.target)} cwd=${cwd}`);
    const p = pty.spawn('ssh', args, {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: os.homedir(),
      env: getShellEnv(),
    });
    return wrapPty(p);
  }

  isConnected(): Promise<boolean> {
    return checkConnection([
      ...sshConnectionOptions(this.target, true), '-O', 'check', '--', sshDestination(this.target),
    ]);
  }

  async connect(password?: string): Promise<void> {
    if (await this.isConnected()) return;
    if (!password) return connectWithKey(this.sshExecArgs(['true']));
    return connectWithPassword([
      ...sshConnectionOptions(this.target, true),
      '-o', 'ConnectTimeout=5', '-o', 'NumberOfPasswordPrompts=1',
      '--', sshDestination(this.target), 'true',
    ], password);
  }

  exec(cwd: string, cmd: string): Promise<ExecResult> {
    const remoteCmd = `cd ${shellEscape(cwd)} && ${cmd}`;
    return new Promise((resolve, reject) => {
      execFile('ssh', this.sshExecArgs([remoteCmd]), { timeout: 15000 }, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || error.message));
          return;
        }
        resolve({ stdout, stderr });
      });
    });
  }

  listDir(dirPath: string): Promise<FolderListResult> {
    log.debug('connector', `ssh listDir: ${sshTargetLabel(this.target)} path=${dirPath}`);
    return new Promise((resolve) => {
      const directory = shellEscape(dirPath);
      const cmd = `cd ${directory} && ls -1 -p | sed -n 's|/$||p'`;
      execFile('ssh', this.sshExecArgs([cmd]), { timeout: 10000 }, (error, stdout, stderr) => {
        if (error) {
          resolve({ path: dirPath, entries: [], error: stderr || error.message });
          return;
        }
        const entries = stdout.trim().split('\n')
          .filter((e) => e.length > 0)
          .sort((a, b) => {
            const aDot = a.startsWith('.');
            const bDot = b.startsWith('.');
            if (aDot !== bDot) return aDot ? 1 : -1;
            return a.localeCompare(b);
          });
        resolve({ path: dirPath, entries });
      });
    });
  }

  homePath(): Promise<string> {
    return this.resolveHomePath();
  }

  // ── File transfer ──

  uploadFile(cwd: string, filename: string, buffer: Buffer): Promise<string> {
    return remoteUploadFile('ssh', (cmd) => this.sshExecArgs([cmd]), (p, b) => this.putFile(p, b), cwd, filename, buffer);
  }

  async putFile(remotePath: string, buffer: Buffer): Promise<void> {
    await spawnPipeWrite('ssh', this.sshExecArgs([buildRemotePutCmd(remotePath)]), buffer, remotePath, 'ssh putFile');
  }

  async cleanupSession(cwd: string, cutoffMs: number): Promise<number> {
    assertSafeCwd(cwd);
    const entries = await listRemoteShelfDir(
      'ssh', (cmd) => this.sshExecArgs([cmd]), cwd, 'ssh',
    );
    const stale = entries.filter((name) => {
      const ts = parseUploadPrefix(name);
      return ts !== null && ts < cutoffMs;
    });
    if (stale.length === 0) return 0;
    await removeRemoteFiles('ssh', (cmd) => this.sshExecArgs([cmd]), cwd, stale, 'ssh');
    return stale.length;
  }

  async clearUploads(cwd: string): Promise<number> {
    assertSafeCwd(cwd);
    const entries = await listRemoteShelfDir(
      'ssh', (cmd) => this.sshExecArgs([cmd]), cwd, 'ssh',
    );
    if (entries.length === 0) return 0;
    await removeRemoteFiles('ssh', (cmd) => this.sshExecArgs([cmd]), cwd, entries, 'ssh');
    return entries.length;
  }

  async getUploadsSize(cwd: string): Promise<{ totalBytes: number; fileCount: number }> {
    try {
      assertSafeCwd(cwd);
    } catch {
      return { totalBytes: 0, fileCount: 0 };
    }
    return sizeRemoteShelfDir('ssh', (cmd) => this.sshExecArgs([cmd]), cwd, 'ssh');
  }
}
