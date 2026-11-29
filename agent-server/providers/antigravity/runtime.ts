import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { ANTIGRAVITY, antigravitySupported } from '@shared/antigravity';

export function antigravityRoot(appId: string, home = os.homedir()): string {
  if (!/^[a-zA-Z0-9-]+$/.test(appId)) throw new Error('Antigravity requires a valid Shelf app identity');
  return path.join(home, '.shelf', 'apps', appId, 'antigravity');
}

export function antigravityBinary(root: string): string {
  return path.join(root, 'runtime', ANTIGRAVITY.version, 'agy');
}

export function antigravityEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Allowlist prevents ambient API/Cloud/provider overrides. The official CLI
  // retains ownership of its keyring; Shelf never reads or copies credentials.
  return Object.fromEntries(Object.entries(base).filter(([key, value]) => value !== undefined
    && ['HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'SHELL', 'USER', 'LOGNAME'].includes(key)));
}

export function antigravityArgs(root: string): string[] {
  return ['acp', '--gemini-dir', path.join(root, 'gemini'), '--app-data-dir', 'shelf',
    '--log-file', path.join(root, 'acp.log'), '--disable-telemetry'];
}

export function resolveAntigravityBinary(root: string): string {
  if (!antigravitySupported(process.platform, process.arch)) throw new Error(ANTIGRAVITY.platformError);
  const binary = antigravityBinary(root);
  if (!fs.existsSync(binary)) throw new Error('Antigravity runtime is missing. Reconnect the tab to download it.');
  if (createHash('sha256').update(fs.readFileSync(binary)).digest('hex') !== ANTIGRAVITY.binarySha256) {
    throw new Error('Antigravity runtime integrity check failed. Reconnect the tab to restore the pinned runtime.');
  }
  return binary;
}
