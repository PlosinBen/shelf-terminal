import { createHash, randomUUID } from 'node:crypto';
import { log } from '@shared/logger';
import type { ExecResult } from '../connector';
import { shellSingleQuote } from '../connector/file-utils';
import { RUNNER_KIND } from './selector';

export interface ShellShimRuntime {
  exec(cwd: string, cmd: string): Promise<ExecResult>;
  putFile(remotePath: string, buffer: Buffer): Promise<void>;
}

const installs = new WeakMap<object, Map<string, Promise<void>>>();

interface ShellShim {
  readonly kind: typeof RUNNER_KIND.zsh | typeof RUNNER_KIND.bash;
  readonly version: string;
  readonly marker: string;
  readonly content: string;
}

export function installShellShim(
  runtime: ShellShimRuntime,
  home: string,
  shimPath: string,
  shim: ShellShim,
): Promise<void> {
  let byPath = installs.get(runtime);
  if (!byPath) {
    byPath = new Map();
    installs.set(runtime, byPath);
  }
  let pending = byPath.get(shimPath);
  if (!pending) {
    pending = installOnce(runtime, home, shimPath, shim);
    byPath.set(shimPath, pending);
  } else {
    log.debug('terminal-history', 'shell-shim-cache-reused', { runner: shim.kind, shimVersion: shim.version });
  }
  return pending;
}

async function installOnce(runtime: ShellShimRuntime, home: string, shimPath: string, shim: ShellShim): Promise<void> {
  const { marker, content } = shim;
  const diagnostic = { runner: shim.kind, shimVersion: shim.version };
  const hash = createHash('sha256').update(content).digest('hex');
  const quotedPath = shellSingleQuote(shimPath);
  const verify = [
    `grep -F -q -- ${shellSingleQuote(marker)} ${quotedPath}`,
    `__shelf_hash=$(if command -v sha256sum >/dev/null 2>&1; then sha256sum ${quotedPath} | awk '{print $1}'; elif command -v shasum >/dev/null 2>&1; then shasum -a 256 ${quotedPath} | awk '{print $1}'; elif command -v openssl >/dev/null 2>&1; then openssl dgst -sha256 ${quotedPath} | awk '{print $NF}'; else exit 1; fi)`,
    `[ "$__shelf_hash" = ${shellSingleQuote(hash)} ]`,
    'unset __shelf_hash',
  ].join(' && ');
  try {
    await runtime.exec(home, verify);
    log.debug('terminal-history', 'shell-shim-hash-verified', { ...diagnostic, stage: 'existing-shim' });
    return;
  } catch {
    log.debug('terminal-history', 'shell-shim-hash-unconfirmed', { ...diagnostic, stage: 'existing-shim' });
  }

  const temporaryPath = `${shimPath}.tmp-${randomUUID()}`;
  let stage: 'write' | 'place' | 'verify-hash' = 'write';
  try {
    await runtime.putFile(temporaryPath, Buffer.from(content, 'utf8'));
    stage = 'place';
    const shimDir = shimPath.slice(0, shimPath.lastIndexOf('/'));
    await runtime.exec(home, [
      'umask 077',
      `mkdir -p ${shellSingleQuote(shimDir)}`,
      `if [ ! -e ${quotedPath} ]; then mv ${shellSingleQuote(temporaryPath)} ${quotedPath}; else rm -f ${shellSingleQuote(temporaryPath)}; fi`,
    ].join(' && '));
    stage = 'verify-hash';
    await runtime.exec(home, verify);
    log.debug('terminal-history', 'shell-shim-hash-verified', { ...diagnostic, stage: 'installed-shim' });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    const reason = code === 'EACCES' || code === 'EPERM' || code === 'EROFS'
      ? 'permission-denied' : stage === 'write' ? 'write-error' : 'exec-error';
    log.warn('terminal-history', 'shell-shim-install-failed', { ...diagnostic, stage, reason });
    throw error;
  }
}
