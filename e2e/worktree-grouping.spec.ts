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
    const pin = selected.getByRole('img', { name: 'Long-term worktree' });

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
    await expect(pin).toBeVisible();
    const rowBox = (await selected.boundingBox())!;
    const pinBox = (await pin.boundingBox())!;
    expect(pinBox.y + pinBox.height / 2).toBeCloseTo(rowBox.y + rowBox.height / 2, 0);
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
