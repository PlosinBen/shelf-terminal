import { createHash, randomUUID } from 'node:crypto';
import type { ExecResult } from '../connector';
import { shellSingleQuote } from '../connector/file-utils';

export interface ShellShimRuntime {
  exec(cwd: string, cmd: string): Promise<ExecResult>;
  putFile(remotePath: string, buffer: Buffer): Promise<void>;
}

const installs = new WeakMap<object, Map<string, Promise<void>>>();

export function installShellShim(
  runtime: ShellShimRuntime,
  home: string,
  shimPath: string,
  marker: string,
  content: string,
): Promise<void> {
  let byPath = installs.get(runtime);
  if (!byPath) {
    byPath = new Map();
    installs.set(runtime, byPath);
  }
  let pending = byPath.get(shimPath);
  if (!pending) {
    pending = installOnce(runtime, home, shimPath, marker, content);
    byPath.set(shimPath, pending);
  }
  return pending;
}

async function installOnce(runtime: ShellShimRuntime, home: string, shimPath: string, marker: string, content: string): Promise<void> {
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
    return;
  } catch {
    // Versioned target is absent; install through an app-owned temporary path.
  }

  const temporaryPath = `${shimPath}.tmp-${randomUUID()}`;
  await runtime.putFile(temporaryPath, Buffer.from(content, 'utf8'));
  const shimDir = shimPath.slice(0, shimPath.lastIndexOf('/'));
  await runtime.exec(home, [
    'umask 077',
    `mkdir -p ${shellSingleQuote(shimDir)}`,
    `if [ ! -e ${shellSingleQuote(shimPath)} ]; then mv ${shellSingleQuote(temporaryPath)} ${shellSingleQuote(shimPath)}; else rm -f ${shellSingleQuote(temporaryPath)}; fi`,
    verify,
  ].join(' && '));
}
