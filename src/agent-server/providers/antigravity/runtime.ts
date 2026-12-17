import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { ANTIGRAVITY } from '@shared/antigravity';
import { antigravityArtifact, type AntigravityArtifact } from '@shared/antigravity-runtime';
import { applyEnvMap, sanitizeEnvMap, type EnvMap } from '@shared/project-env';
import { appSkillsPluginPath } from '../shared';

export function antigravityRoot(appId: string, home = os.homedir()): string {
  if (!/^[a-zA-Z0-9-]+$/.test(appId)) throw new Error('Antigravity requires a valid Shelf app identity');
  return path.join(home, '.shelf', 'apps', appId, 'antigravity');
}

export function antigravityBinary(root: string, artifact: AntigravityArtifact): string {
  return path.join(root, 'runtime', artifact.version, artifact.target, 'agy');
}

const protectedProjectEnv = /^(?:HOME$|USER$|LOGNAME$|NODE_OPTIONS$|GEMINI_|AGY_|ANTIGRAVITY_|GOOGLE_(?:API_KEY$|APPLICATION_CREDENTIALS$|CLOUD_|GEMINI_|GENAI_|OAUTH_|VERTEX_)|GCLOUD_|CLOUDSDK_|XDG_|DYLD_|LD_)/;

export function antigravityEnv(base: NodeJS.ProcessEnv, projectEnv: EnvMap = {}): EnvMap {
  const host = Object.fromEntries(Object.entries(base).filter(([key, value]) => value !== undefined
    && ['HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'SHELL', 'USER', 'LOGNAME'].includes(key)));
  // Keep CLI configuration, personal authentication and loader controls Shelf-owned.
  const project = sanitizeEnvMap(Object.fromEntries(Object.entries(projectEnv)
    .filter(([key]) => !protectedProjectEnv.test(key))));
  // Shelf installs and verifies this binary against a repo pin.
  return applyEnvMap(host, project, { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
}

export function antigravityArgs(root: string, login = false): string[] {
  return ['acp', '--gemini-dir', path.join(root, 'gemini'), '--app-data-dir', 'shelf',
    '--log-file', login ? '/dev/null' : path.join(root, 'acp.log'), '--disable-telemetry',
    ...(login ? [] : ['--process-per-session'])];
}

export function antigravitySkillsManifest(root: string): string {
  return path.join(root, 'gemini', 'config', 'skills.json');
}

/** Expose the existing enabled-skill projection to native CLI discovery. */
export function writeAntigravitySkillsManifest(root: string, appId: string): void {
  const source = path.join(appSkillsPluginPath(appId), 'skills');
  const manifest = antigravitySkillsManifest(root);
  const contents = JSON.stringify({ entries: [{ path: source }] });
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  const temporary = `${manifest}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, contents, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, manifest);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function resolveAntigravityBinary(root: string): string {
  const artifact = antigravityArtifact(process.platform, process.arch);
  if (!artifact) throw new Error(ANTIGRAVITY.platformError);
  const binary = antigravityBinary(root, artifact);
  if (!fs.existsSync(binary)) throw new Error('Antigravity runtime is missing. Reconnect the tab to download it.');
  if (createHash('sha256').update(fs.readFileSync(binary)).digest('hex') !== artifact.binarySha256) {
    throw new Error('Antigravity runtime integrity check failed. Reconnect the tab to restore the pinned runtime.');
  }
  return binary;
}
