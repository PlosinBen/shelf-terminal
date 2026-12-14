import { AGENT_HISTORY_IMPORT_BATCH_SIZE, LEGACY_AGENT_HISTORY_DB, type AgentHistoryApi } from '@shared/agent-history';

const MESSAGES = 'messages';
const PENDING_CLEANUP = 'pending-cleanup';

type LegacyRow = Parameters<AgentHistoryApi['saveDelta']>[1][number] & {
  sessionId: string;
  dbId: number;
};

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function migrateLegacyAgentHistory(api: AgentHistoryApi, indexedDB: IDBFactory): Promise<void> {
  const databases = await indexedDB.databases();
  if (!databases.some(database => database.name === LEGACY_AGENT_HISTORY_DB)) {
    await api.completeMigration();
    return;
  }

  const db = await requestResult(indexedDB.open(LEGACY_AGENT_HISTORY_DB));
  try {
    // Versions before v4 used an obsolete message vocabulary and were reset by v4.
    if (db.version >= 4 && db.objectStoreNames.contains(MESSAGES)) {
      const excluded = new Set(db.objectStoreNames.contains(PENDING_CLEANUP)
        ? await requestResult(db.transaction(PENDING_CLEANUP).objectStore(PENDING_CLEANUP).getAllKeys())
        : []);
      let range: IDBKeyRange | undefined;
      for (;;) {
        // Use a fresh read transaction per page so it can finish before awaiting IPC.
        const rows = await requestResult(db.transaction(MESSAGES).objectStore(MESSAGES)
          .getAll(range, AGENT_HISTORY_IMPORT_BATCH_SIZE)) as LegacyRow[];
        if (!rows.length) break;
        await api.importLegacyBatch(rows.flatMap(({ dbId: _dbId, sessionId, ...message }) =>
          excluded.has(sessionId) ? [] : [{ sessionId, message }]));
        if (rows.length < AGENT_HISTORY_IMPORT_BATCH_SIZE) break;
        range = IDBKeyRange.lowerBound(rows.at(-1)!.dbId, true);
      }
    }
    await api.completeMigration();
  } finally {
    db.close();
  }

  const deletion = indexedDB.deleteDatabase(LEGACY_AGENT_HISTORY_DB);
  await new Promise<void>((resolve, reject) => {
    deletion.onsuccess = () => resolve();
    deletion.onerror = () => reject(deletion.error);
    deletion.onblocked = () => reject(new Error('Legacy Agent history deletion is blocked by an open IndexedDB connection'));
  });
}
