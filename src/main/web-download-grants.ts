import path from 'node:path';
import { log } from '@shared/logger';
import type { WebDownloadGrant, WebDownloadGrantsByProject } from '@shared/web-session';
import { projectDir } from './project-storage';
import { getProjectsRepository } from './projects/repository-provider';
import { VersionedDocumentError, VersionedFile, writeAtomic } from './storage/versioned-file';

const file = new VersionedFile<WebDownloadGrant[], WebDownloadGrant[]>({
  version: 1,
  payloadKey: 'grants',
  indentation: 2,
  migrateUnversioned: () => { throw new VersionedDocumentError('schema', 'Expected versioned download grants'); },
  decode: ({ grants }) => {
    if (!Array.isArray(grants)) throw new VersionedDocumentError('schema', 'Expected download grants');
    return grants.filter((entry): entry is WebDownloadGrant => !!entry && typeof entry.origin === 'string'
      && typeof entry.destinationKey === 'string' && typeof entry.destination === 'string');
  },
  encode: grants => grants,
});

function grantPath(projectId: string): string {
  return path.join(projectDir(projectId), 'web-download-grants.json');
}

function read(projectId: string): WebDownloadGrant[] {
  try {
    return file.readSync(grantPath(projectId)) ?? [];
  } catch (error) {
    log.warn('web-download-grants', 'Unable to read download grants', error);
    return [];
  }
}

function matches(entry: WebDownloadGrant, origin: string, destinationKey: string): boolean {
  return entry.origin === origin && entry.destinationKey === destinationKey;
}

export function hasDownloadGrant(projectId: string, origin: string, destinationKey: string): boolean {
  return read(projectId).some(entry => matches(entry, origin, destinationKey));
}

function write(projectId: string, grants: WebDownloadGrant[]): void {
  const result = writeAtomic(grantPath(projectId), file.encode(grants), 'replace', { sync: true });
  if (!result.ok) throw new Error('Could not save browser download permission');
}

export function rememberDownloadGrant(projectId: string, grant: WebDownloadGrant): void {
  const grants = file.readSync(grantPath(projectId)) ?? [];
  if (!grants.some(entry => matches(entry, grant.origin, grant.destinationKey))) write(projectId, [...grants, grant]);
}

export function revokeDownloadGrant(projectId: string, origin: string, destinationKey: string): void {
  if (!getProjectsRepository().get(projectId)) return;
  const grants = file.readSync(grantPath(projectId)) ?? [];
  const remaining = grants.filter(entry => !matches(entry, origin, destinationKey));
  if (remaining.length !== grants.length) write(projectId, remaining);
}

export function listDownloadGrants(): WebDownloadGrantsByProject {
  return Object.fromEntries(getProjectsRepository().getAll().flatMap(({ id }) => {
    const grants = read(id);
    return grants.length ? [[id, grants]] : [];
  }));
}
