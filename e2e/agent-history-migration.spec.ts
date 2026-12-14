import path from 'node:path';
import { AGENT_HISTORY_IMPORT_BATCH_SIZE, LEGACY_AGENT_HISTORY_DB } from '../src/shared/agent-history';
import { closeTestApp, expect, test } from './helpers';
import { launchElectron } from './launch-electron';
import { quitWithHistoryFlush, readAgentHistory } from './agent-history-fixtures';

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });

test('imports bounded legacy pages, excludes pending cleanup and deletes IndexedDB', async ({ shelfApp: { app, page, userDataDir } }) => {
  const count = AGENT_HISTORY_IMPORT_BATCH_SIZE * 2 + 1;
  await expect.poll(() => page.evaluate(() => window.shelfApi.agentHistory.getMigrationStatus())).toBe(true);
  expect(await page.evaluate(name => indexedDB.databases().then(dbs => dbs.some(db => db.name === name)), LEGACY_AGENT_HISTORY_DB)).toBe(false);

  await page.evaluate(async ({ name, count }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(name, 5);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('messages', { keyPath: 'dbId', autoIncrement: true });
        open.result.createObjectStore('pending-cleanup', { keyPath: 'sessionId' });
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['messages', 'pending-cleanup'], 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        const messages = tx.objectStore('messages');
        for (let index = 0; index < count; index++) {
          messages.add({ sessionId: 'kept', id: `message-${index}`, type: 'reply', content: `Legacy ${index}`, timestamp: 10 });
        }
        messages.add({ sessionId: 'kept', id: 'interrupted', type: 'fold_text', label: 'Read', timestamp: 11 });
        messages.add({ sessionId: 'removed', id: 'deleted-message', type: 'reply', content: 'Pending cleanup', timestamp: 12 });
        tx.objectStore('pending-cleanup').add({ sessionId: 'removed', projectId: 'removed-project' });
      });
    } finally {
      db.close();
    }
    // Simulate SQLite already holding a committed batch from an interrupted migration.
    await window.shelfApi.agentHistory.saveDelta('kept', [
      { id: 'message-0', type: 'reply', content: 'Already committed', timestamp: 10 },
    ], []);
  }, { name: LEGACY_AGENT_HISTORY_DB, count });

  await app.evaluate(({ app }) => {
    const { join } = process.getBuiltinModule('node:path')!;
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')!;
    const db = new DatabaseSync(join(app.getPath('userData'), 'agent-history.sqlite'));
    try {
      db.exec("DELETE FROM meta WHERE key = 'idb_migrated'");
    } finally {
      db.close();
    }
  });
  await quitWithHistoryFlush(app);

  const restarted = await launchElectron({
    args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
    env: { ...process.env, NODE_ENV: 'test', SHELF_TEST_MODE: '1', HOME: path.join(userDataDir, 'home'), TMPDIR: path.join(userDataDir, 'tmp') },
  });
  try {
    const next = await restarted.firstWindow();
    await next.waitForSelector('.app');
    await expect.poll(() => next.evaluate(() => window.shelfApi.agentHistory.getMigrationStatus())).toBe(true);
    await expect.poll(() => next.evaluate(name => indexedDB.databases().then(dbs => dbs.some(db => db.name === name)), LEGACY_AGENT_HISTORY_DB)).toBe(false);
    const rows = await next.evaluate(limit => window.shelfApi.agentHistory.loadLatest('kept', limit), count + 1);
    expect(rows.map(row => row.id)).toEqual([...Array.from({ length: count }, (_, index) => `message-${index}`), 'interrupted']);
    expect(rows[0]).toMatchObject({ content: 'Already committed' });
    expect(await readAgentHistory(restarted)).toHaveLength(count + 1);
    await next.reload();
    await next.waitForSelector('.app');
    expect(await next.evaluate(name => indexedDB.databases().then(dbs => dbs.some(db => db.name === name)), LEGACY_AGENT_HISTORY_DB)).toBe(false);
  } finally {
    await closeTestApp(restarted);
  }
});
