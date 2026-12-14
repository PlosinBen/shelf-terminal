import { DatabaseSync } from 'node:sqlite';

export function sqliteTransaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Each entry upgrades user_version by one, starting from an empty database.
export function openSqlite(file: string, migrations: readonly string[]): DatabaseSync {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    sqliteTransaction(db, () => {
      const version = Number(db.prepare('PRAGMA user_version').get()!.user_version);
      if (version > migrations.length) throw new Error(`Unsupported SQLite schema version ${version} for ${file}`);
      for (const migration of migrations.slice(version)) db.exec(migration);
      db.exec(`PRAGMA user_version = ${migrations.length}`);
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
