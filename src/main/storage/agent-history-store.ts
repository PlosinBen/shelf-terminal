import type { AgentHistoryApi, LegacyAgentHistoryRow } from '@shared/agent-history';
import { openSqlite, sqliteTransaction } from './sqlite';

type Message = Parameters<AgentHistoryApi['saveDelta']>[1][number];

export function openAgentHistoryStore(file: string) {
  const db = openSqlite(file, [`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE project_cleanup (session_id TEXT PRIMARY KEY, project_id TEXT NOT NULL);
    CREATE TABLE messages (
      db_id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      msg_id TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      payload TEXT NOT NULL,
      UNIQUE(session_id, msg_id)
    );
    CREATE INDEX idx_messages_session_time ON messages(session_id, timestamp, db_id);
  `]);
  const latest = db.prepare(`
    SELECT payload FROM messages WHERE session_id = ?
    ORDER BY timestamp DESC, db_id DESC LIMIT ?
  `);
  const insert = 'INSERT INTO messages (session_id, msg_id, timestamp, payload) VALUES (?, ?, ?, ?)';
  const upsert = db.prepare(`${insert} ON CONFLICT(session_id, msg_id) DO UPDATE
    SET timestamp = excluded.timestamp, payload = excluded.payload`);
  const importRow = db.prepare(`${insert} ON CONFLICT(session_id, msg_id) DO NOTHING`);
  const deleteMessage = db.prepare('DELETE FROM messages WHERE session_id = ? AND msg_id = ?');
  const deleteSession = db.prepare('DELETE FROM messages WHERE session_id = ?');
  const migrationStatus = db.prepare("SELECT value FROM meta WHERE key = 'idb_migrated'");
  const stageCleanup = db.prepare('INSERT OR REPLACE INTO project_cleanup VALUES (?, ?)');
  const pendingCleanup = db.prepare('SELECT session_id, project_id FROM project_cleanup');
  const finishCleanup = db.prepare('DELETE FROM project_cleanup WHERE session_id = ?');
  const completeMigration = db.prepare("INSERT OR IGNORE INTO meta VALUES ('idb_migrated', '1')");
  const isIdbMigrated = () => migrationStatus.get()?.value === '1';
  // A detached or closing renderer can still flush after Project config commits.
  const retiredSessions = new Set<string>();

  function clearRemovedSessions(sessionIds: readonly string[], finish: boolean): void {
    for (const id of sessionIds) {
      deleteSession.run(id);
      if (finish) finishCleanup.run(id);
    }
  }

  return {
    loadLatest(sessionId: string, limit: number): Message[] {
      if (limit <= 0) return [];
      return latest.all(sessionId, limit).reverse().map(row => JSON.parse(String(row.payload)) as Message);
    },
    saveDelta(sessionId: string, messages: Message[], deletedIds: string[] = []): void {
      if (retiredSessions.has(sessionId)) return;
      sqliteTransaction(db, () => {
        for (const id of deletedIds) deleteMessage.run(sessionId, id);
        for (const message of messages) {
          if ((message.type === 'reply' || message.type === 'fold_text') && message.streaming) continue;
          upsert.run(sessionId, message.id, message.timestamp, JSON.stringify(message));
        }
      });
    },
    clearSession(sessionId: string): void {
      deleteSession.run(sessionId);
    },
    stageProjectCleanup(projectId: string, sessionIds: readonly string[]): void {
      sqliteTransaction(db, () => {
        for (const id of sessionIds) stageCleanup.run(id, projectId);
      });
    },
    clearSessions(sessionIds: readonly string[]): void {
      if (!sessionIds.length) return;
      for (const id of sessionIds) retiredSessions.add(id);
      sqliteTransaction(db, () => clearRemovedSessions(sessionIds, isIdbMigrated()));
    },
    recoverProjectCleanup(projectIds: ReadonlySet<string>, ownedSessions: ReadonlySet<string>): void {
      sqliteTransaction(db, () => {
        const removed: string[] = [];
        for (const row of pendingCleanup.all()) {
          const sessionId = String(row.session_id);
          if (projectIds.has(String(row.project_id)) || ownedSessions.has(sessionId)) {
            finishCleanup.run(sessionId);
          } else {
            removed.push(sessionId);
            retiredSessions.add(sessionId);
          }
        }
        clearRemovedSessions(removed, isIdbMigrated());
      });
    },
    isIdbMigrated,
    importIdbBatch(rows: LegacyAgentHistoryRow[]): void {
      if (isIdbMigrated() || !rows.length) return;
      sqliteTransaction(db, () => {
        for (const { sessionId, message } of rows) {
          if (!retiredSessions.has(sessionId)) importRow.run(sessionId, message.id, message.timestamp, JSON.stringify(message));
        }
      });
    },
    markIdbMigrated(): void {
      sqliteTransaction(db, () => {
        // Keep staged removals through restarts until legacy rows can no longer reappear.
        if (isIdbMigrated()) return;
        clearRemovedSessions([...retiredSessions], true);
        completeMigration.run();
      });
    },
    close(): void {
      db.close();
    },
  };
}

let store: ReturnType<typeof openAgentHistoryStore> | undefined;

export function initializeAgentHistoryStore(file: string): void {
  store = openAgentHistoryStore(file);
}

export function getAgentHistoryStore() {
  if (!store) throw new Error('Agent history storage is unavailable');
  return store;
}

export function closeAgentHistoryStore(): void {
  store?.close();
  store = undefined;
}
