/**
 * Runtime cache (R1, Phase 1.1).
 *
 * Lazily fetches the per-target Node runtime (glibc only) and the Claude CLI
 * binary, verifies integrity, extracts the single file we need, and caches it
 * under userData so we only pay the download once per (target × artifact). The
 * deploy layer then ships the cached file to the remote.
 *
 * Cross-platform with zero environment branching: gzip via built-in `zlib`,
 * tar via our own `tar.ts` — never the system `tar`/`xz` (host may be Windows).
 *
 * Pure helpers (parseShasums / integrityMatches / sha256hex) are exported for
 * unit tests; `download` is injectable so the cache orchestration can be tested
 * with synthetic archives, no network.
 */

import { createHash } from 'crypto';
import { gunzipSync } from 'zlib';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import * as https from 'https';
import { findFile, readTar } from './tar';
import { type RuntimeTarget, targetId } from './runtime-target';
import {
  NODE_VERSION,
  nodeArchiveName,
  nodeDownloadUrl,
  nodeShasumsUrl,
  claudeTarballUrl,
  claudeManifestUrl,
  copilotTarballUrl,
  copilotManifestUrl,
  codexNativeManifestUrl,
} from './agent-runtime-versions';
import { cachedNodeBin, cachedClaudeBin, cachedCopilotBin, cachedCodexNativeDir } from './deploy-layout';
import type { AntigravityArtifact } from '@shared/antigravity-runtime';
import { antigravityBinary } from '../../../agent-server/providers/antigravity/runtime';

// ── pure helpers ──────────────────────────────────────────────────────────

export function sha256hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** Find the sha256 for `filename` in a nodejs.org SHASUMS256.txt body. */
export function parseShasums(text: string, filename: string): string | undefined {
  for (const line of text.split('\n')) {
    // `<64-hex>  <name>` (a leading `*` marks binary mode in some tools).
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m && m[2] === filename) return m[1].toLowerCase();
  }
  return undefined;
}

/** Verify a buffer against an SRI integrity string like `sha512-<base64>`. */
export function integrityMatches(buf: Buffer, integrity: string): boolean {
  const dash = integrity.indexOf('-');
  if (dash < 0) return false;
  const algo = integrity.slice(0, dash);
  const expected = integrity.slice(dash + 1);
  try {
    return createHash(algo).update(buf).digest('base64') === expected;
  } catch {
    return false;
  }
}

// ── I/O ───────────────────────────────────────────────────────────────────

export interface CacheDeps {
  download(url: string): Promise<Buffer>;
}

function httpGet(url: string, redirectsLeft = 5): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    https
      .get(url, (res) => {
        const { statusCode = 0, headers } = res;
        if ([301, 302, 303, 307, 308].includes(statusCode) && headers.location) {
          res.resume();
          if (redirectsLeft <= 0) return reject(new Error(`Too many redirects for ${url}`));
          return resolve(httpGet(new URL(headers.location, url).toString(), redirectsLeft - 1));
        }
        if (statusCode !== 200) {
          res.resume();
          return reject(new Error(`GET ${url} → HTTP ${statusCode}`));
        }
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      })
      .on('error', reject);
  });
}

const defaultDeps: CacheDeps = { download: httpGet };

const antigravityDownloads = new Map<string, Promise<string>>();
/** Local official artifact: pinned source and mandatory integrity, never an installer. */
export function ensureAntigravityCached(root: string, artifact: AntigravityArtifact, deps: CacheDeps = defaultDeps): Promise<string> {
  const dest = antigravityBinary(root, artifact);
  const pending = antigravityDownloads.get(dest);
  if (pending) return pending;
  const work = (async () => {
    if (fs.existsSync(dest) && sha256hex(await fsp.readFile(dest)) === artifact.binarySha256) return dest;
    const archive = await deps.download(artifact.archiveUrl);
    if (createHash('sha512').update(archive).digest('hex') !== artifact.archiveSha512) throw new Error('Antigravity archive integrity check failed');
    const entries = [...readTar(gunzipSync(archive))];
    if (entries.length !== 1 || entries[0].name !== 'antigravity' || entries[0].type !== 'file'
      || entries[0].size !== entries[0].data.length || sha256hex(entries[0].data) !== artifact.binarySha256) {
      throw new Error('Unexpected Antigravity archive contents');
    }
    await writeBinary(dest, entries[0].data);
    return dest;
  })().finally(() => antigravityDownloads.delete(dest));
  antigravityDownloads.set(dest, work);
  return work;
}

/** Atomically write a binary file with the executable bit set. */
async function writeBinary(dest: string, data: Buffer): Promise<void> {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp`;
  await fsp.writeFile(tmp, data);
  await fsp.chmod(tmp, 0o755).catch(() => {}); // no-op semantics on win32
  await fsp.rename(tmp, dest);
}

/**
 * Ensure the glibc Node binary for `target` is cached; returns its path.
 * Downloads + sha256-verifies + extracts `bin/node` on a cache miss.
 */
export async function ensureNodeCached(
  userData: string,
  target: RuntimeTarget,
  deps: CacheDeps = defaultDeps,
): Promise<string> {
  const archive = nodeArchiveName(target); // node-<pinned version>-linux-<arch>
  const dest = cachedNodeBin(userData, targetId(target), archive);
  if (fs.existsSync(dest)) return dest;

  const [tgz, shasums] = await Promise.all([
    deps.download(nodeDownloadUrl(target)),
    deps.download(nodeShasumsUrl()),
  ]);

  const expected = parseShasums(shasums.toString('utf8'), `${archive}.tar.gz`);
  if (!expected) throw new Error(`No SHASUMS256 entry for ${archive}.tar.gz`);
  if (sha256hex(tgz) !== expected) throw new Error(`Node tarball sha256 mismatch for ${archive}`);

  const entry = findFile(gunzipSync(tgz), `${archive}/bin/node`);
  if (!entry) throw new Error(`bin/node not found in ${archive}.tar.gz`);

  await writeBinary(dest, entry.data);
  return dest;
}

/**
 * Shared: ensure an npm-published CLI binary (single file inside `package/`) is
 * cached. Downloads + SRI-verifies (npm `dist.integrity`) + extracts on a miss.
 */
async function ensureNpmCliBinary(
  deps: CacheDeps,
  o: { tarballUrl: string; manifestUrl: string; binEntry: string; dest: string; label: string },
): Promise<string> {
  if (fs.existsSync(o.dest)) return o.dest;

  const tgz = await deps.download(o.tarballUrl);
  const integrity: string | undefined = JSON.parse((await deps.download(o.manifestUrl)).toString('utf8'))?.dist?.integrity;
  if (integrity && !integrityMatches(tgz, integrity)) {
    throw new Error(`${o.label} tarball integrity mismatch`);
  }
  const entry = findFile(gunzipSync(tgz), o.binEntry);
  if (!entry) throw new Error(`${o.binEntry} not found in ${o.label} tarball`);

  await writeBinary(o.dest, entry.data);
  return o.dest;
}

/** Ensure the Claude CLI binary for `target`+`sdkVersion` is cached. */
export function ensureClaudeCached(
  userData: string,
  target: RuntimeTarget,
  sdkVersion: string,
  deps: CacheDeps = defaultDeps,
): Promise<string> {
  return ensureNpmCliBinary(deps, {
    tarballUrl: claudeTarballUrl(target, sdkVersion),
    manifestUrl: claudeManifestUrl(target, sdkVersion),
    binEntry: 'package/claude',
    dest: cachedClaudeBin(userData, targetId(target), sdkVersion),
    label: `Claude (${targetId(target)}@${sdkVersion})`,
  });
}

/** Ensure the Copilot CLI binary for `target`+`version` is cached. */
export function ensureCopilotCached(
  userData: string,
  target: RuntimeTarget,
  version: string,
  deps: CacheDeps = defaultDeps,
): Promise<string> {
  return ensureNpmCliBinary(deps, {
    tarballUrl: copilotTarballUrl(target, version),
    manifestUrl: copilotManifestUrl(target, version),
    binEntry: 'package/copilot',
    dest: cachedCopilotBin(userData, targetId(target), version),
    label: `Copilot (${targetId(target)}@${version})`,
  });
}

/** Ensure the target-native Codex package is integrity-verified and extracted as a tree. */
export async function ensureCodexNativeCached(
  userData: string,
  target: RuntimeTarget,
  version: string,
  deps: CacheDeps = defaultDeps,
): Promise<string> {
  const dest = cachedCodexNativeDir(userData, targetId(target), version);
  const nativeBin = target.arch === 'x64' ? 'x86_64-unknown-linux-musl' : 'aarch64-unknown-linux-musl';
  const sentinel = path.join(dest, 'vendor', nativeBin, 'bin', 'codex');
  if (fs.existsSync(sentinel)) return dest;

  const manifest = JSON.parse((await deps.download(codexNativeManifestUrl(target.arch, version))).toString('utf8'));
  const tarballUrl: string | undefined = manifest?.dist?.tarball;
  if (!tarballUrl) throw new Error(`Codex (${targetId(target)}@${version}) manifest has no tarball URL`);
  const tgz = await deps.download(tarballUrl);
  const integrity: string | undefined = manifest?.dist?.integrity;
  if (integrity && !integrityMatches(tgz, integrity)) throw new Error(`Codex (${targetId(target)}@${version}) tarball integrity mismatch`);
  for (const entry of readTar(gunzipSync(tgz))) {
    if (entry.type !== 'file' || !entry.name.startsWith('package/')) continue;
    const relative = entry.name.slice('package/'.length);
    const out = path.join(dest, relative);
    await fsp.mkdir(path.dirname(out), { recursive: true });
    await fsp.writeFile(out, entry.data);
    if ((entry.mode & 0o111) !== 0) await fsp.chmod(out, entry.mode & 0o777);
  }
  if (!fs.existsSync(sentinel)) throw new Error(`Codex native executable not found in ${targetId(target)} package`);
  return dest;
}

export { NODE_VERSION };
