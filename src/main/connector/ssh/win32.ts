import * as pty from 'node-pty';
import { execFile, spawn } from 'child_process';
import { sshConnectionOptions } from './options';
import { connectWithKey } from './connect';
import { SSH_CONNECT_FAILURE } from '@shared/ssh-connect-failure';
import os from 'os';
import { sshDestination, sshTargetLabel } from '@shared/ssh-target';
import type { FolderListResult, SSHTarget } from '@shared/types';
import { log } from '@shared/logger';
import type { Connector, Shell, ExecResult, ProcessRequest } from '../types';
import { copyWithCommand, resolvePosixHome, remoteProcessCommand } from '../process';
import { wrapPty } from '../wrap-pty';
import { shellEscape } from '../shell-env';
import { buildEnvExportPrefix } from '@shared/project-env';
import {
  assertSafeCwd, parseUploadPrefix, remoteUploadFile, buildRemotePutCmd,
  spawnPipeWrite, listRemoteShelfDir, removeRemoteFiles, sizeRemoteShelfDir,
} from '../file-utils';

/**
 * SSH connector for Windows — no ControlMaster support.
 * Each operation opens an independent SSH connection.
 */
export class SSHWin32Connector implements Connector {
  resolveHomePath(): Promise<string> {
    return resolvePosixHome(() => this.exec('/', 'printf "%s\\n" "$HOME"'), `SSH ${sshTargetLabel(this.target)}`);
  }

  copyFile(localPath: string, targetPath: string): Promise<void> {
    return copyWithCommand('scp', [
      ...sshConnectionOptions(this.target, false, true),
      '--', localPath, `${sshDestination(this.target)}:${targetPath}`,
    ], `SSH ${sshTargetLabel(this.target)} copyFile`);
  }

  spawnProcess(request: ProcessRequest) {
    return spawn('ssh', this.sshArgs([remoteProcessCommand(request)]), { stdio: ['pipe', 'pipe', 'pipe'] });
  }

  constructor(private readonly target: SSHTarget) {}

  private sshArgs(extraArgs: string[], extraOptions: string[] = []): string[] {
    return [...sshConnectionOptions(this.target, false),
      '-o', 'ServerAliveInterval=30', ...extraOptions, '--', sshDestination(this.target), ...extraArgs];
  }

  private sshExecArgs(extraArgs: string[]): string[] {
    return [...sshConnectionOptions(this.target, false),
      '-o', 'ConnectTimeout=5', '-o', 'BatchMode=yes', '--', sshDestination(this.target), ...extraArgs];
  }

  createShell(cwd: string, env?: Record<string, string>, requiredEnv?: Record<string, string>): Shell {
    const args = this.sshArgs([
      `${buildEnvExportPrefix(env ?? {}, requiredEnv ?? {})}cd ${shellEscape(cwd)} && exec $SHELL -l`,
    ], ['-t']);
    log.info('connector', `ssh/win32 spawn: ${sshTargetLabel(this.target)} cwd=${cwd}`);
    const p = pty.spawn('ssh', args, {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: os.homedir(),
      env: process.env as Record<string, string>,
    });
    return wrapPty(p);
  }

  isConnected(): Promise<boolean> {
    // Without ControlMaster we attempt a quick SSH exec to check connectivity
    return new Promise((resolve) => {
      execFile('ssh', this.sshExecArgs(['echo ok']), { timeout: 5000 }, (error) => {
        resolve(!error);
      });
    });
  }

  async connect(_password?: string): Promise<void> {
    // Independent OpenSSH processes must each authenticate without prompting.
    try {
      await connectWithKey(this.sshExecArgs(['true']));
    } catch (error) {
      if (error instanceof Error && error.message === SSH_CONNECT_FAILURE.AUTHENTICATION) {
        throw new Error(SSH_CONNECT_FAILURE.WINDOWS_NONINTERACTIVE_AUTH);
      }
      throw error;
    }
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
    log.debug('connector', `ssh/win32 listDir: ${sshTargetLabel(this.target)} path=${dirPath}`);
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
