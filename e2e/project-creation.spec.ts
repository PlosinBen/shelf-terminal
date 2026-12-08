import { test, expect, connectToProject, projectPage, readActiveTerminalText } from './helpers';
import { type ElectronApplication, type Page } from '@playwright/test';
import { launchElectron } from './launch-electron';
import fs from 'fs';
import os from 'os';
import path from 'path';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

async function openFolderPicker(page: Page) {
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  const overlay = page.locator('.folder-picker-overlay');
  await expect(overlay).toBeVisible();
  await expect(overlay.locator('[aria-current="location"]')).toBeVisible();
  await expect(overlay.getByRole('textbox', { name: 'Search folders or enter a path' })).toBeFocused();
}

/**
 * Per-test fixture means earlier tests in this file no longer leave a
 * project + terminal lying around — every test that needs them has to
 * build them itself. Idempotent: skips steps already done.
 */
async function ensureProjectWithTerminal(page: any) {
  // Close any stale folder picker first.
  if (await page.locator('.folder-picker-overlay').isVisible().catch(() => false)) {
    await page.keyboard.press('Escape');
    await expect(page.locator('.folder-picker-overlay')).not.toBeVisible({ timeout: 3_000 });
  }
  // Create project if sidebar is empty.
  if (await page.locator('.sidebar-item').count() === 0) {
    await openFolderPicker(page);
    await page.keyboard.press(`${modifier}+Enter`);
    await expect(page.locator('.folder-picker-overlay')).not.toBeVisible({ timeout: 3_000 });
  }
  return connectToProject(page);
}

interface SeededProjectApp {
  app: ElectronApplication;
  page: Page;
  userDataDir: string;
  targetDir: string;
  close(): Promise<void>;
}

function seededProject(id: string, name: string, cwd: string) {
  return {
    id,
    name,
    cwd,
    connection: { type: 'local' as const },
    maxTabs: 5,
  };
}

async function launchSeededProjectApp(duplicateCount = 1): Promise<SeededProjectApp> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-duplicate-project-e2e-'));
  const targetDir = fs.mkdtempSync(path.join(os.homedir(), 'shelf-duplicate-target-'));
  const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-other-project-'));
  const projects = [
    seededProject('first-match', 'First Match', targetDir),
    ...(duplicateCount > 1
      ? [seededProject('second-match', 'Second Match', `${targetDir}${path.sep}`)]
      : []),
    seededProject('other-project', 'Other Project', otherDir),
  ];
  fs.writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify(projects), 'utf-8');

  const app = await launchElectron({
    args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
    env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } as Record<string, string>,
  });
  const page = await app.firstWindow();
  await page.waitForSelector('.app', { timeout: 10_000 });

  return {
    app,
    page,
    userDataDir,
    targetDir,
    async close() {
      await app.close().catch(() => {});
      fs.rmSync(userDataDir, { recursive: true, force: true });
      fs.rmSync(targetDir, { recursive: true, force: true });
      fs.rmSync(otherDir, { recursive: true, force: true });
    },
  };
}

async function selectSeededTarget(page: Page, targetDir: string) {
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  await expect(page.locator('.folder-picker-overlay')).toBeVisible({ timeout: 5_000 });
  await expect(page.locator('.fp-browser-path')).toContainText('/', { timeout: 5_000 });

  const targetName = path.basename(targetDir);
  const targetRow = page.locator('.folder-picker-item').filter({ hasText: targetName });
  await expect(targetRow).toHaveCount(1);
  await expect(targetRow.getByText('Added', { exact: true })).toBeVisible();
  await targetRow.click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Open', exact: true })).toBeEnabled();
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.locator('.folder-picker-overlay')).not.toBeVisible({ timeout: 3_000 });
}

function persistedProjects(userDataDir: string): unknown[] {
  const data: unknown[] | { projects: unknown[] } = JSON.parse(
    fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf-8'),
  );
  return Array.isArray(data) ? data : data.projects;
}

test('open folder picker via sidebar button', async ({ shelfApp: { page } }) => {
  const addBtn = page.locator('.sidebar-btn', { hasText: '+' });
  await addBtn.click();

  const overlay = page.locator('.folder-picker-overlay');
  await expect(overlay).toBeVisible({ timeout: 5_000 });

  const header = page.locator('.fp-header');
  await expect(header).toContainText('New Project');
});

test('folder picker opens Local browsing by default', async ({ shelfApp: { page } }) => {
  if (!await page.locator('.folder-picker-overlay').isVisible()) {
    await page.locator('.sidebar-btn', { hasText: '+' }).click();
    await expect(page.locator('.folder-picker-overlay')).toBeVisible({ timeout: 5_000 });
  }

  const localBtn = page.locator('.conn-type-btn.active');
  await expect(localBtn).toContainText('Local');
});

test('folder picker shows home directory entries on opening', async ({ shelfApp: { page } }) => {
  // Close if open, then reopen with full flow
  const overlay = page.locator('.folder-picker-overlay');
  if (await overlay.isVisible()) {
    await page.keyboard.press('Escape');
    await expect(overlay).not.toBeVisible({ timeout: 3_000 });
  }

  await openFolderPicker(page);

  const list = page.locator('.fp-browser-list');
  await expect(list).toBeVisible();

  const items = page.locator('.folder-picker-item');
  await expect(items.first()).toBeVisible({ timeout: 3_000 });
  const count = await items.count();
  expect(count).toBeGreaterThan(1);
});

test('folder picker keyboard navigation works', async ({ shelfApp: { page, userDataDir } }) => {
  const parent = fs.mkdtempSync(path.join(os.homedir(), 'shelf-folder-keys-'));
  const child = path.join(parent, 'child');
  fs.mkdirSync(child);
  const overlay = page.locator('.folder-picker-overlay');
  const current = overlay.locator('.fp-browser-path');
  const highlighted = overlay.locator('.folder-picker-item.selected .folder-picker-item-name');
  try {
    await openFolderPicker(page);
    const search = overlay.getByRole('textbox');
    await search.fill('no-matching-fixture-abc123');
    await expect(overlay.getByText('No matching folders')).toBeVisible();
    await search.press('Enter');
    await search.press(`${modifier}+Enter`);
    await expect(overlay).toBeVisible();
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await search.fill(path.basename(parent));
    await expect(highlighted).toHaveText(path.basename(parent));
    await search.press('Enter');
    await expect(current.locator('[aria-current="location"]')).toHaveAttribute('title', parent);
    await expect(highlighted).toHaveCount(0);
    await search.press('ArrowDown');
    await expect(highlighted).toHaveText('child');
    await search.press('Enter');
    await expect(current.locator('[aria-current="location"]')).toHaveAttribute('title', child);
    await overlay.getByRole('button', { name: 'Up', exact: true }).click();
    await expect(current.locator('[aria-current="location"]')).toHaveAttribute('title', parent);
    await expect(search).toBeFocused();
    await search.press('ArrowDown');
    await expect(highlighted).toHaveText('child');
    await search.press('ArrowUp');
    await expect(highlighted).toHaveCount(0);
    await search.press('ArrowDown');
    await expect(overlay.locator('.fp-browser-hints')).toContainText(
      process.platform === 'darwin' ? '⌘Enter' : 'Ctrl+Enter',
    );
    await page.keyboard.press(`${modifier}+Enter`);
    await expect(overlay).toBeHidden();
    await expect.poll(() => persistedProjects(userDataDir)).toEqual([
      expect.objectContaining({ cwd: child }),
    ]);
    await openFolderPicker(page);
    await page.keyboard.press('Escape');
    await expect(overlay).toBeHidden();
    expect(persistedProjects(userDataDir)).toHaveLength(1);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('folder browser supports the complete mouse flow', async ({ shelfApp: { page, userDataDir } }) => {
  const parent = fs.mkdtempSync(path.join(os.homedir(), 'shelf-folder-browser-'));
  const child = path.join(parent, 'child');
  fs.mkdirSync(path.join(child, 'grandchild'), { recursive: true });
  const overlay = page.locator('.folder-picker-overlay');
  const row = (name: string) => overlay.locator('.folder-picker-item-name').getByText(name, { exact: true });
  try {
    await openFolderPicker(page);
    await row(path.basename(parent)).dblclick();
    await row('child').dblclick();
    await overlay.getByRole('button', { name: 'Up' }).click({ timeout: 5_000 });
    await expect(overlay.locator('[aria-current="location"]')).toHaveAttribute('title', parent);
    await expect(row('child')).toBeVisible();

    const search = overlay.getByRole('textbox');
    await search.fill(child);
    await search.press('Enter');
    await expect(overlay.locator('[aria-current="location"]')).toHaveAttribute('title', child);
    await overlay.getByRole('button', { name: path.basename(parent), exact: true }).click();
    await expect(overlay.locator('[aria-current="location"]')).toHaveAttribute('title', parent);
    await row('child').dblclick();
    await row('grandchild').click();
    await overlay.getByRole('button', { name: 'Select', exact: true }).click();
    await expect(overlay).toBeHidden();
    await expect.poll(() => persistedProjects(userDataDir)).toEqual([
      expect.objectContaining({ cwd: path.join(child, 'grandchild') }),
    ]);

    await openFolderPicker(page);
    await overlay.getByRole('button', { name: 'Cancel' }).click();
    await expect(overlay).toBeHidden();
    expect(persistedProjects(userDataDir)).toHaveLength(1);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('Tab in browse step does not leak focus to background', async ({ shelfApp: { page } }) => {
  if (await page.locator('.folder-picker-overlay').isVisible()) {
    await page.keyboard.press('Escape');
  }
  await expect(page.locator('.folder-picker-overlay')).not.toBeVisible();

  await openFolderPicker(page);

  const picker = page.locator('.folder-picker-overlay');
  const primary = picker.getByRole('button', { name: 'Select', exact: true });
  await primary.focus();
  await page.keyboard.press('Tab');
  await expect(primary).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(primary).toBeFocused();
});

test('select folder and create project', async ({ shelfApp: { page } }) => {
  if (await page.locator('.folder-picker-overlay').isVisible()) {
    await page.keyboard.press('Escape');
  }

  await openFolderPicker(page);

  // Press Cmd+Enter (macOS) / Ctrl+Enter to select current dir as project
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.locator('.folder-picker-overlay')).not.toBeVisible({ timeout: 3_000 });

  // Project should appear in sidebar (count increases by 1)
  const sidebarItems = page.locator('.sidebar-item');
  await expect(sidebarItems).toHaveCount(1, { timeout: 5_000 });
  await expect(sidebarItems.first()).toHaveClass(/\bactive\b/);
});

test('project shows connect prompt before connecting', async ({ shelfApp: { page } }) => {
  // Need a project but no terminal yet — open folder picker manually.
  await openFolderPicker(page);
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.locator('.folder-picker-overlay')).not.toBeVisible({ timeout: 3_000 });

  const prompt = page.locator('.connect-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });
});

test('clicking connect prompt opens terminal', async ({ shelfApp: { page: shell } }) => {
  await openFolderPicker(shell);
  await shell.keyboard.press(`${modifier}+Enter`);
  await expect(shell.locator('.folder-picker-overlay')).not.toBeVisible({ timeout: 3_000 });

  const prompt = shell.locator('.connect-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });
  const page = await connectToProject(shell);

  await expect(page.locator('.tab-bar .tab')).toHaveCount(1, { timeout: 5_000 });

  const xtermScreen = page.locator('.xterm-screen:visible');
  await expect(xtermScreen).toBeVisible({ timeout: 10_000 });
});

test('Cmd+T adds another tab', async ({ shelfApp: { page: shell } }) => {
  const page = await ensureProjectWithTerminal(shell);
  await page.keyboard.press(`${modifier}+t`);

  await expect(page.locator('.tab-bar .tab')).toHaveCount(2, { timeout: 5_000 });
});

test('terminal spawns and shows output', async ({ shelfApp: { page: shell } }) => {
  const page = await ensureProjectWithTerminal(shell);
  const terminal = page.locator('.terminal-container:visible');
  await expect(terminal).toBeVisible({ timeout: 5_000 });

  await page.waitForTimeout(2000);
  expect((await readActiveTerminalText(page)).length).toBeGreaterThan(0);
});

test('a Terminal-only project has an open name and an empty Agent status slot', async ({ shelfApp: { page } }) => {
  await ensureProjectWithTerminal(page);
  const row = page.locator('.sidebar-item.active');
  await expect(row).toHaveAttribute('data-open', 'true');
  await expect(row.locator('.project-agent-rail')).toHaveCount(0);
});

test('selecting a disconnected duplicate reopens and connects the existing project', async () => {
  const seeded = await launchSeededProjectApp();
  try {
    await seeded.page.locator('.sidebar-item', { hasText: 'Other Project' }).click();

    await selectSeededTarget(seeded.page, seeded.targetDir);

    await expect(seeded.page.locator('.sidebar-item.active')).toContainText('First Match');
    const project = await projectPage(seeded.page, 'first-match');
    await expect(project.locator('.tab-bar .tab')).toHaveCount(1, { timeout: 8_000 });
    expect(persistedProjects(seeded.userDataDir)).toHaveLength(2);
  } finally {
    await seeded.close();
  }
});

test('selecting a connected duplicate preserves its existing tab without reconnecting', async () => {
  const seeded = await launchSeededProjectApp();
  try {
    await seeded.page.locator('.sidebar-item', { hasText: 'First Match' }).click();
    const project = await connectToProject(seeded.page);
    await expect(project.locator('.terminal-container:visible')).toBeVisible({ timeout: 8_000 });
    await project.locator('.terminal-container:visible').evaluate((element) => {
      element.setAttribute('data-existing-terminal', 'true');
    });
    await seeded.page.locator('.sidebar-item', { hasText: 'Other Project' }).click();

    await selectSeededTarget(seeded.page, seeded.targetDir);

    await expect(seeded.page.locator('.sidebar-item.active')).toContainText('First Match');
    await expect(project.locator('[data-existing-terminal="true"]:visible')).toBeVisible();
    await expect(project.locator('.tab-bar .tab')).toHaveCount(1);
    expect(persistedProjects(seeded.userDataDir)).toHaveLength(2);
  } finally {
    await seeded.close();
  }
});

test('selecting a legacy duplicate target reopens the first project in reconciled order', async () => {
  const seeded = await launchSeededProjectApp(2);
  try {
    await seeded.page.locator('.sidebar-item', { hasText: 'Other Project' }).click();

    await selectSeededTarget(seeded.page, seeded.targetDir);

    await expect(seeded.page.locator('.sidebar-item.active')).toContainText('First Match');
    await expect(seeded.page.locator('.sidebar-item', { hasText: 'First Match' })).toHaveAttribute('data-open', 'true');
    await expect(seeded.page.locator('.sidebar-item', { hasText: 'Second Match' })).toHaveAttribute('data-open', 'false');
    expect(persistedProjects(seeded.userDataDir)).toHaveLength(3);
  } finally {
    await seeded.close();
  }
});
