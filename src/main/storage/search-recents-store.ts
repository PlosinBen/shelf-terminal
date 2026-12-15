import path from 'node:path';
import { z } from 'zod';
import { log } from '@shared/logger';
import { recordRecent, SEARCH_RECENTS_LIMIT, type Destination } from '@shared/search-recents';
import { VersionedDocumentError, VersionedFile, writeAtomic } from './versioned-file';

const WRITE_DELAY_MS = 300;
const projectIdsSchema = z.array(z.string());
const codec = new VersionedFile<readonly string[], string[]>({
  version: 1,
  payloadKey: 'projectIds',
  decode: envelope => projectIdsSchema.parse(envelope.projectIds),
  migrateUnversioned: () => {
    throw new VersionedDocumentError('schema', 'Missing search recents schema version');
  },
  encode: projectIds => projectIds,
});

export function createSearchRecentsStore(userData: string, projectExists: (id: string) => boolean) {
  const filePath = path.join(userData, 'search-recents.json');
  let recents: Destination[] = [];
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const ids = codec.readSync(filePath, undefined) ?? [];
    recents = [...new Set(ids)].filter(projectExists).slice(0, SEARCH_RECENTS_LIMIT).map(projectId => ({ projectId }));
  } catch (error) {
    log.warn('search-recents', 'Could not read search-recents.json', error);
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!dirty) return;
    const ids = recents.filter(item => item.tabId === undefined).map(item => item.projectId);
    const saved = writeAtomic(filePath, codec.encode(ids), 'replace', { sync: true });
    if (saved.ok) dirty = false;
    else log.warn('search-recents', 'Could not save search-recents.json', saved.error.message);
  }

  function scheduleWrite() {
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(flush, WRITE_DELAY_MS);
    timer.unref();
  }

  return {
    get: () => recents,
    record(active: Destination) {
      if (!projectExists(active.projectId)) return;
      const firstProject = recents.find(item => item.tabId === undefined);
      recents = recordRecent(recents, { projectId: active.projectId });
      if (active.tabId !== undefined) recents = recordRecent(recents, active);
      if (firstProject?.projectId !== active.projectId) scheduleWrite();
    },
    prune(projectId: string) {
      const hadProject = recents.some(item => item.projectId === projectId && item.tabId === undefined);
      recents = recents.filter(item => item.projectId !== projectId);
      if (hadProject) scheduleWrite();
    },
    flush,
  };
}
