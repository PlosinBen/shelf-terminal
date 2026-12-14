import * as pty from 'node-pty';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import type { FolderListResult } from '@shared/types';
import { log } from '@shared/logger';
import type { Connector, Shell, ExecResult, ProcessRequest } from '../types';
import { spawnLocalProcess } from '../process';
import { wrapPty } from '../wrap-pty';
import { applyEnvMap } from '@shared/project-env';
import { TERMINAL_LAUNCH_KIND, freezeTerminalLaunchPlan, type TerminalLaunchRequest } from '../launch-plan';
import { findWindowsExecutable, resolveLocalWindowsShell, TerminalExecutableMissing } from '../terminal-executable';
import { executableLogLabel } from '../executable-log-label';
import {
  REL_DIR, GITIGNORE_REL,
  normalizeCwd, assertSafeCwd, buildPaths, parseUploadPrefix,
} from '../file-utils';

export function materializeLocalWindows(request: TerminalLaunchRequest) {
  const cwd = fs.existsSync(request.cwd) ? request.cwd : os.homedir();
  const explicit = request.kind === TERMINAL_LAUNCH_KIND.interpreter;
  const executable = explicit ? request.interpreter : resolveLocalWindowsShell();
  const resolved = findWindowsExecutable(executable);
  log.debug('terminal-runtime', 'windows-executable-lookup', {
    connectorType: 'local', executable: executableLogLabel(executable), outcome: resolved ? 'found' : 'missing',
  });
  if (!resolved) throw new TerminalExecutableMissing(executable);
  const preserved = explicit ? Object.fromEntries(request.preserveEnv.map(({ source, target }) => [
    target, request.env[source] ?? process.env[source] ?? '',
  ])) : {};
  const env = applyEnvMap(process.env, { ...request.env }, { ...preserved, ...request.requiredEnv });
  return freezeTerminalLaunchPlan({
    kind: request.kind,
    executable: resolved,
    args: explicit ? request.interpreterArgs : [],
    cwd,
    env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    logContext: 'local/win32 spawn',
  });
}

export class LocalWin32Connector implements Connector {
  resolveHomePath(): Promise<string> {
    return Promise.resolve(os.homedir());
  }

  copyFile(localPath: string, targetPath: string): Promise<void> {
    return fs.promises.copyFile(localPath, targetPath);
  }

  spawnProcess(request: ProcessRequest) {
    return spawnLocalProcess(request);
  }

  createShell(cwd: string, env?: Record<string, string>, requiredEnv?: Record<string, string>): Shell {
    const plan = materializeLocalWindows({
      kind: TERMINAL_LAUNCH_KIND.compatibility, cwd, env: env ?? {}, requiredEnv: requiredEnv ?? {},
    });
    return wrapPty(pty.spawn(plan.executable, [...plan.args], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: plan.cwd,
      env: { ...plan.env },
    }));
  }

  isConnected(): Promise<boolean> {
    return Promise.resolve(true);
  }

  connect(): Promise<void> {
    return Promise.resolve();
  }

  exec(cwd: string, cmd: string): Promise<ExecResult> {
    return new Promise((resolve, reject) => {
      execFile('cmd', ['/c', cmd], { cwd, timeout: 15000 }, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || error.message));
          return;
        }
        resolve({ stdout, stderr });
      });
    });
  }

  listDir(dirPath: string): Promise<FolderListResult> {
    try {
      const resolved = dirPath.startsWith('~')
        ? path.join(os.homedir(), dirPath.slice(1))
        : path.resolve(dirPath);

      const entries = fs.readdirSync(resolved, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort((a, b) => {
          const aDot = a.startsWith('.');
          const bDot = b.startsWith('.');
          if (aDot !== bDot) return aDot ? 1 : -1;
          return a.localeCompare(b);
        });

      return Promise.resolve({ path: resolved, entries });
    } catch (err) {
      return Promise.resolve({
        path: dirPath,
        entries: [],
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  homePath(): Promise<string> {
    return Promise.resolve(os.homedir());
  }

  async uploadFile(cwd: string, filename: string, buffer: Buffer): Promise<string> {
    assertSafeCwd(cwd);
    const { remotePath } = buildPaths(cwd, filename);
    await this.putFile(remotePath, buffer); // the ONE byte primitive — mkdir-p's .tmp/shelf
    ensureLocalGitignore(cwd); // .tmp now exists; non-clobber guard
    return remotePath;
  }

  putFile(remotePath: string, buffer: Buffer): Promise<void> {
    const abs = path.resolve(remotePath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buffer);
    return Promise.resolve();
  }

  async cleanupSession(cwd: string, cutoffMs: number): Promise<number> {
    assertSafeCwd(cwd);
    const dir = `${normalizeCwd(cwd)}/${REL_DIR}`;
    const entries = listLocalShelfDir(dir);
    const stale = entries.filter((name) => {
      const ts = parseUploadPrefix(name);
      return ts !== null && ts < cutoffMs;
    });
    if (stale.length === 0) return 0;

    let removed = 0;
    for (const name of stale) {
      try {
        fs.rmSync(path.join(dir, name), { force: true });
        removed++;
      } catch (err: any) {
        log.debug('connector', `local rm failed for ${name}: ${err?.message ?? err}`);
      }
    }
    return removed;
  }

  async clearUploads(cwd: string): Promise<number> {
    assertSafeCwd(cwd);
    const dir = `${normalizeCwd(cwd)}/${REL_DIR}`;
    const entries = listLocalShelfDir(dir);
    if (entries.length === 0) return 0;

    let removed = 0;
    for (const name of entries) {
      try {
        fs.rmSync(path.join(dir, name), { force: true, recursive: true });
        removed++;
      } catch (err: any) {
        log.debug('connector', `local clear rm failed for ${name}: ${err?.message ?? err}`);
      }
    }
    return removed;
  }

  async getUploadsSize(cwd: string): Promise<{ totalBytes: number; fileCount: number }> {
    try {
      assertSafeCwd(cwd);
    } catch {
      return { totalBytes: 0, fileCount: 0 };
    }
    const dir = `${normalizeCwd(cwd)}/${REL_DIR}`;
    const entries = listLocalShelfDir(dir);
    let totalBytes = 0;
    let fileCount = 0;
    for (const name of entries) {
      try {
        const stat = fs.statSync(path.join(dir, name));
        if (stat.isFile()) {
          totalBytes += stat.size;
          fileCount++;
        }
      } catch { /* ignore per-file errors */ }
    }
    return { totalBytes, fileCount };
  }
}

function listLocalShelfDir(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch (err: any) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
}

function ensureLocalGitignore(cwd: string): void {
  try {
    const gitignorePath = path.join(normalizeCwd(cwd), GITIGNORE_REL);
    if (!fs.existsSync(gitignorePath)) {
      fs.writeFileSync(gitignorePath, '*\n');
    }
  } catch (err: any) {
    log.debug('connector', `gitignore write skipped: ${err?.message ?? err}`);
  }
}
