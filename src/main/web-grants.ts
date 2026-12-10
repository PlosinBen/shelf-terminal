import path from 'path';
import fs from 'fs';
import { projectDir, projectsRoot } from './project-storage';
import { log } from '@shared/logger';
import type { WebGrantsByProject } from '@shared/web-session';
import { VersionedDocumentError, VersionedFile, writeAtomic } from './storage/versioned-file';

// Per-project agent `web.fetch` grants: which origins the agent in THIS project
// may hit with the user's logged-in web session. Key = (projectId, origin).
//
// Grant is per-project (least privilege) even though the cookie jar is global:
// "you logged in" = global identity; "this agent may USE it" = per-project
// delegation. A prompt-injected agent can only abuse origins granted in its own
// project, not everything you ever authorized. Grants are until-revoked (removed
// via the whitelist UI). See the web-tab network-identity design.
//
// `origin` MUST be the canonical value from parseHttpOrigin().origin so checks
// and grants match exactly.

function grantsPath(projectId: string): string {
  return path.join(projectDir(projectId), 'web-grants.json');
}

function decodeOrigins(value: unknown): string[] {
  if (!Array.isArray(value)) throw new VersionedDocumentError('schema', 'expected an array of allowed origins');
  return value.filter((origin): origin is string => typeof origin === 'string');
}

const payloadKey = 'origins';
const grantsFile = new VersionedFile<string[], string[]>({
  version: 1,
  payloadKey,
  indentation: 2,
  decode: envelope => decodeOrigins(envelope[payloadKey]),
  migrateUnversioned: decodeOrigins,
  encode: origins => [...new Set(origins)].sort(),
});

function readGrants(projectId: string): string[] {
  try {
    return grantsFile.readSync(grantsPath(projectId)) ?? [];
  } catch (error) {
    log.error('web-grants', `failed to read grants for ${projectId}`, error);
    return [];
  }
}

function writeGrants(filePath: string, origins: string[]): void {
  const written = writeAtomic(filePath, grantsFile.encode(origins), 'replace', { sync: true });
  if (!written.ok) throw written.error.cause;
}

export function isGranted(projectId: string, origin: string): boolean {
  return readGrants(projectId).includes(origin);
}

export function grant(projectId: string, origin: string): void {
  const filePath = grantsPath(projectId);
  const current = grantsFile.readSync(filePath) ?? [];
  if (!current.includes(origin)) writeGrants(filePath, [...current, origin]);
}

export function revoke(projectId: string, origin: string): void {
  const filePath = grantsPath(projectId);
  const current = grantsFile.readSync(filePath) ?? [];
  writeGrants(filePath, current.filter(o => o !== origin));
}

export function listGrants(projectId: string): string[] {
  return readGrants(projectId);
}

/**
 * Every project's grants (projectId → origins) for the whitelist UI. Scans the
 * projects storage root; only includes projects that have at least one grant.
 */
export function listAllGrants(): WebGrantsByProject {
  const out: WebGrantsByProject = {};
  let ids: string[] = [];
  try {
    ids = fs.readdirSync(projectsRoot());
  } catch {
    return out;
  }
  for (const id of ids) {
    const grants = readGrants(id);
    if (grants.length) out[id] = grants;
  }
  return out;
}
