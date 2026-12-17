import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { launchElectron } from './launch-electron';
import { closeTestApp } from './helpers';
import path from 'path';
import fs from 'fs';
import os from 'os';

const A = 'grp-A';
const A_CHILD = 'grp-A-wt';
const B = 'grp-B';

function mkdir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-grp-'));
}

function seedProjects(userDataDir: string) {
  // Seeded OUT of grouped order (child last) to prove load-time normalization
  // pulls the child up under its parent.
  const projects = [
    { id: A, name: 'Alpha', cwd: mkdir(), connection: { type: 'local' }, maxTabs: 5 },
    { id: B, name: 'Bravo', cwd: mkdir(), connection: { type: 'local' }, maxTabs: 5 },
    {
      id: A_CHILD,
      name: 'Alpha',
      cwd: mkdir(),
      connection: { type: 'local' },
      maxTabs: 5,
      parentProjectId: A,
      worktreeBranch: 'feature/child',
      baseBranch: 'main',
    },
  ];
  projects.push({
    ...projects[2],
    id: 'grp-A-second',
    worktreeBranch: 'feature/second',
    cwd: mkdir(),
    longTermWorktree: true,
  });
  fs.writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify(projects), 'utf-8');
}

test.describe('sidebar worktree grouping', () => {
  let userDataDir: string;
  let app: ElectronApplication;
  let page: Page;

  test.beforeEach(async () => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-grp-e2e-'));
    seedProjects(userDataDir);
    app = await launchElectron({
      args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
      env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } as Record<string, string>,
    });
    page = await app.firstWindow();
    await page.waitForSelector('.app', { timeout: 10_000 });
  });

  test.afterEach(async () => {
    if (app) await closeTestApp(app);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  });

  test('child renders indented under its parent (order normalized on load)', async () => {
    const items = page.locator('.sidebar-item');
    await expect(items).toHaveCount(4, { timeout: 8_000 });

    // Grouped order: Alpha, its child, then Bravo — even though seeded child-last.
    await expect(items.nth(0)).toContainText('Alpha');
    await expect(items.nth(0)).not.toHaveClass(/worktree-child/);

    await expect(items.nth(1)).toHaveClass(/worktree-child/);
    await expect(items.nth(1)).toContainText('feature/child');
    // The child shows only its branch — never repeats the parent project name.
    await expect(items.nth(1)).not.toContainText('Alpha');
    await expect(items.nth(1)).toHaveAttribute('draggable', 'true');
    await expect(items.nth(1)).toHaveClass(/has-sibling-below/);
    await expect(items.nth(2)).toHaveClass(/worktree-child/);
    await expect(items.nth(2)).not.toHaveClass(/has-sibling-below/);

    await expect(items.nth(3)).toContainText('Bravo');
  });

  test('worktree rows have compact heights and retain selection', async ({}, testInfo) => {
    const sidebar = page.locator('.sidebar');
    const parent = sidebar.locator(`[data-project-id="${A}"]`);
    const standalone = sidebar.locator(`[data-project-id="${B}"]`);
    const children = sidebar.locator('.sidebar-item.worktree-child');
    const selected = children.filter({ hasText: 'feature/second' });
    const lock = selected.getByRole('img', { name: 'Long-term worktree' });

    await expect(children).toHaveCount(2);
    await expect(sidebar).toHaveCSS('width', '220px');
    for (const row of [parent, standalone]) {
      await expect(row).toHaveCSS('height', '40px');
    }
    for (const child of await children.all()) {
      await expect(child).toHaveCSS('height', '28px');
    }

    await selected.click();
    await expect(selected).toHaveClass(/active/);
    await expect(lock).toBeVisible();
    const rowBox = (await selected.boundingBox())!;
    const lockBox = (await lock.boundingBox())!;
    expect(lockBox.y + lockBox.height / 2).toBeCloseTo(rowBox.y + rowBox.height / 2, 0);
    await page.mouse.move(0, 0);
    await sidebar.screenshot({ path: testInfo.outputPath('project-sidebar.png'), animations: 'disabled' });

    const first = children.filter({ hasText: 'feature/child' });
    await first.press('Enter');
    await expect(first).toHaveClass(/active/);
    await first.click({ button: 'right' });
    const menu = page.locator('.context-menu');
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  });

  test('pins projects and siblings independently of protection and restores manual order', async () => {
    const row = (name: string) => page.getByRole('group', { name, exact: true });
    const rows = () => page.locator('.sidebar-item .project-name');
    const menu = () => page.getByRole('group', { name: 'Project actions' });
    const openMenu = (name: string) => row(name).click({ button: 'right' });
    const action = (name: string) => menu().getByRole('button', { name, exact: true }).click();
    const child = row('feature/child');
    const second = row('feature/second');
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

    await expect(rows()).toHaveText(['Alpha', 'feature/child', 'feature/second', 'Bravo']);
    await expect(second.getByRole('img', { name: 'Long-term worktree' })).toBeVisible();
    await expect(second.getByRole('img', { name: 'Pinned' })).toHaveCount(0);
    await openMenu('feature/second');
    await action('Pin Worktree');
    await expect(rows()).toHaveText(['Alpha', 'feature/second', 'feature/child', 'Bravo']);
    await expect(second).toHaveClass(/\bactive\b/);
    await child.dragTo(second);
    await expect(rows()).toHaveText(['Alpha', 'feature/second', 'feature/child', 'Bravo']);

    await openMenu('feature/second');
    await action('Unlock Worktree');
    await expect(second.getByRole('img', { name: 'Long-term worktree' })).toHaveCount(0);
    await expect(second.getByRole('img', { name: 'Pinned' })).toBeVisible();
    await openMenu('feature/second');
    await expect(menu().getByRole('button', { name: 'Abandon' })).toBeEnabled();
    await action('Lock Worktree');
    await expect(second.getByRole('img', { name: 'Long-term worktree' })).toBeVisible();

    await openMenu('feature/second');
    await action('Edit');
    const protection = page.getByRole('checkbox', { name: 'Long-term worktree' });
    await expect(protection).toBeChecked();
    await protection.uncheck();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(protection).toHaveCount(0);
    await expect(second.getByRole('img', { name: 'Pinned' })).toBeVisible();
    await expect(second.getByRole('img', { name: 'Long-term worktree' })).toHaveCount(0);
    await openMenu('feature/second');
    await action('Lock Worktree');
    await expect(second.getByRole('img', { name: 'Long-term worktree' })).toBeVisible();

    await openMenu('Bravo');
    await expect(menu().getByRole('button', { name: /Lock Worktree/ })).toHaveCount(0);
    await action('Pin Project');
    await expect(rows()).toHaveText(['Bravo', 'Alpha', 'feature/second', 'feature/child']);
    await page.keyboard.press(`${modifier}+ArrowDown`);
    await expect(row('Alpha')).toHaveClass(/\bactive\b/);
    await page.keyboard.press(`${modifier}+ArrowDown`);
    await expect(second).toHaveClass(/\bactive\b/);

    await closeTestApp(app);
    app = await launchElectron({
      args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
      env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } as Record<string, string>,
    });
    page = await app.firstWindow();
    await expect(rows()).toHaveText(['Bravo', 'Alpha', 'feature/second', 'feature/child']);
    await openMenu('feature/second');
    await expect(menu().getByRole('button', { name: 'Abandon' })).toBeDisabled();
    await action('Unpin Worktree');
    await expect(rows()).toHaveText(['Bravo', 'Alpha', 'feature/child', 'feature/second']);
    await expect(row('feature/second').getByRole('img', { name: 'Long-term worktree' })).toBeVisible();
    await openMenu('Bravo');
    await action('Unpin Project');
    await expect(rows()).toHaveText(['Alpha', 'feature/child', 'feature/second', 'Bravo']);
  });

  test('dragging the parent moves the whole group as a unit', async () => {
    const items = page.locator('.sidebar-item');
    await expect(items).toHaveCount(4, { timeout: 8_000 });

    await items.nth(0).dragTo(items.nth(3));
    await expect(items.nth(0)).toContainText('Bravo');
    await expect(items.nth(1)).toContainText('Alpha');
    await expect(items.nth(1)).not.toHaveClass(/worktree-child/);
    await expect(items.nth(2)).toHaveClass(/worktree-child/);
    await expect(items.nth(2)).toContainText('feature/child');
  });
  test('dragging a child reorders siblings and preserves the order after reload', async () => {
    const rows = page.locator('.sidebar-item');
    await expect(rows).toHaveCount(4);
    const first = rows.filter({ hasText: 'feature/child' });
    await first.click();
    await first.dragTo(rows.filter({ hasText: 'feature/second' }));
    await expect(rows.nth(2)).toContainText('feature/child');
    await expect(first).toHaveClass(/active/);

    await first.dragTo(rows.filter({ hasText: 'Bravo' }));
    await expect(rows.nth(3)).toContainText('Bravo');
    await page.reload();
    await expect(rows.nth(1)).toContainText('feature/second');
    await expect(rows.nth(2)).toContainText('feature/child');
  });
});
