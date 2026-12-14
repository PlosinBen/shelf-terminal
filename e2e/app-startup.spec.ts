import { test, expect } from './helpers';
import { macosAccessoryPreload } from './launch-electron';

test.use({ homeProjectDirectories: false });

test('Electron main process can open a built-in SQLite database', async ({ shelfApp: { app } }) => {
  const result = await app.evaluate(() => {
    const sqlite = process.getBuiltinModule('node:sqlite');
    if (!sqlite) throw new Error(`node:sqlite unavailable in Electron ${process.versions.electron}`);
    const database = new sqlite.DatabaseSync(':memory:');
    try {
      return database.prepare('SELECT 1 AS available').get()?.available;
    } finally {
      database.close();
    }
  });
  expect(result).toBe(1);
});

test('macOS shared fixture loads accessory policy before Electron ready', async ({ shelfApp: { app } }) => {
  test.skip(process.platform !== 'darwin');
  const loaded = await app.evaluate((_electron, preload) =>
    process.getBuiltinModule('node:module')!.createRequire(preload).cache[preload]?.loaded,
    macosAccessoryPreload);
  expect(loaded).toBe(true);
});

test('app window opens with correct layout', async ({ shelfApp: { page } }) => {
  const sidebar = page.locator('.sidebar');
  await expect(sidebar).toBeVisible();

  const header = page.locator('.sidebar-header');
  await expect(header).toContainText('Shelf');

  const mainArea = page.locator('.main-area');
  await expect(mainArea).toBeVisible();

  const tabBar = page.locator('.tab-bar');
  await expect(tabBar).toBeVisible();

  await expect(sidebar.locator('.sidebar-item')).toHaveCount(0);
});

test('sidebar header actions stay out of sequential focus order', async ({ shelfApp: { page } }) => {
  const actions = page.locator('.sidebar-header-actions .sidebar-btn');
  const actionCount = await actions.count();
  expect(actionCount).toBeGreaterThan(0);

  for (let i = 0; i < actionCount; i++) {
    await expect(actions.nth(i)).toHaveAttribute('tabindex', '-1');
  }

  await page.evaluate(() => document.body.focus());
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('.sidebar-header-actions'))).toBe(false);
  }
});
