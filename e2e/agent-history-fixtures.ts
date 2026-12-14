import type { ElectronApplication } from '@playwright/test';

export function readAgentHistory(app: ElectronApplication): Promise<any[]> {
  return app.evaluate(({ app }) => {
    const { join } = process.getBuiltinModule('node:path')!;
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')!;
    const db = new DatabaseSync(join(app.getPath('userData'), 'agent-history.sqlite'), { readOnly: true });
    try {
      return db.prepare('SELECT session_id, payload FROM messages ORDER BY db_id').all()
        .map(row => ({ ...JSON.parse(String(row.payload)), sessionId: row.session_id }));
    } finally {
      db.close();
    }
  });
}

export async function failAgentHistoryWrite(app: ElectronApplication, sql: string, once = false) {
  await app.evaluate((_electron, { sql, once }) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')!;
    const db = new DatabaseSync(':memory:');
    const prototype = Object.getPrototypeOf(db.prepare('SELECT 1'));
    db.close();
    const original = prototype.run;
    const restore = () => { prototype.run = original; };
    (globalThis as any).__restoreHistoryWrite = restore;
    prototype.run = function (...args: unknown[]) {
      if (this.sourceSQL.startsWith(sql)) {
        if (once) restore();
        throw new Error('simulated Agent history write failure');
      }
      return original.apply(this, args);
    };
  }, { sql, once });
}

export function restoreAgentHistoryWrites(app: ElectronApplication) {
  return app.evaluate(() => (globalThis as any).__restoreHistoryWrite());
}

export async function quitWithHistoryFlush(app: ElectronApplication) {
  const closed = app.waitForEvent('close');
  await app.evaluate(({ app }) => app.quit());
  await closed;
}
