import { test as base, type ElectronApplication, type Page, expect } from '@playwright/test';
import { formatProjectsDocument } from '../src/main/projects/project-config-codec';
import type { Project } from '../src/shared/projects';
import { closeTestApp, connectToProject, stubLocalFonts } from './helpers';
import { launchElectron } from './launch-electron';
import path from 'path';
import fs from 'fs';
import os from 'os';

/**
 * The tab `+` menu lists THIS project's granted web origins (web-grants.json)
 * as one-click "reopen this internal service to log in" shortcuts — see
 * web-tab#10. Two invariants:
 *   1. only the ACTIVE project's grants appear (never another project's), and
 *   2. clicking one opens a web tab pre-navigated to that origin.
 *
 * Pre-seed grants on disk (a grant is normally created by approving a
 * web.fetch; here we write the file directly to avoid the agent round-trip).
 */

const ACTIVE_ID = 'ql-active';
const OTHER_ID = 'ql-other';
const ACTIVE_ORIGIN = 'https://argocd.example.com';
const OTHER_ORIGIN = 'https://leaked.example.com';

const test = base.extend<{ shelfApp: { app: ElectronApplication; page: Page } }>({
  shelfApp: async ({}, use) => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-ql-'));
    const home = path.join(userDataDir, 'home');
    fs.mkdirSync(home);

    const project: Project = {
      id: ACTIVE_ID,
      name: 'QuickLinks',
      cwd: home,
      connection: { type: 'local' },
      maxTabs: 8,
      initScript: null,
      envPlain: {},
      defaultTabs: [{ name: 'Terminal' }],
      quickCommands: [],
      featureNoteDir: null,
      parentProjectId: null,
      worktreeBranch: null,
      baseBranch: null,
      agentViews: {},
      allowedAgentProviders: ['claude', 'copilot', 'codex', 'antigravity'],
    };
    const otherProject = { ...project, id: OTHER_ID, name: 'Other project', cwd: userDataDir };
    const projects = formatProjectsDocument([project, otherProject]);
    if (!projects.ok) throw new Error(projects.error.message);
    fs.writeFileSync(path.join(userDataDir, 'projects.json'), projects.data, 'utf-8');

    // Grant file for the active project (surfaces in its + menu)...
    const activeDir = path.join(userDataDir, 'projects', ACTIVE_ID);
    fs.mkdirSync(activeDir, { recursive: true });
    fs.writeFileSync(path.join(activeDir, 'web-grants.json'), JSON.stringify([ACTIVE_ORIGIN]), 'utf-8');
    // ...and a DECOY grant for a different project that must NOT leak in.
    const otherDir = path.join(userDataDir, 'projects', OTHER_ID);
    fs.mkdirSync(otherDir, { recursive: true });
    fs.writeFileSync(path.join(otherDir, 'web-grants.json'), JSON.stringify([ACTIVE_ORIGIN, OTHER_ORIGIN]), 'utf-8');

    const app = await launchElectron({
      args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
      env: { ...process.env, HOME: home, SHELF_TEST_MODE: '1', NODE_ENV: 'test' },
    });

    let page: Page;
    try {
      page = await app.firstWindow();
      await page.waitForSelector('.app', { timeout: 10_000 });
    } catch (err) {
      await closeTestApp(app);
      fs.rmSync(userDataDir, { recursive: true, force: true });
      throw err;
    }

    try {
      await use({ app, page });
    } finally {
      await closeTestApp(app);
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  },
});

test.describe('web quick-links (web-tab#10)', () => {
  test('the + menu shows only the active project grants and opens a tab at the origin', async ({ shelfApp: { page: shell } }) => {
    // Connect to the pre-seeded project.
    const page = await connectToProject(shell);
    await expect(page.locator('.tab-bar .tab')).toHaveCount(1, { timeout: 5_000 });

    await page.locator('.tab-add').click();

    // The active project's granted origin appears as a Web shortcut...
    const shortcut = page.locator('.context-menu-item-web-origin', { hasText: ACTIVE_ORIGIN });
    await expect(shortcut).toBeVisible({ timeout: 5_000 });
    // ...and another project's grant never leaks in (per-project scoping).
    await expect(page.locator('.context-menu', { hasText: OTHER_ORIGIN })).toHaveCount(0);

    await shortcut.click();

    // A new web tab opened, pre-navigated to the granted origin (the address bar
    // reflects the initial URL even though the fake origin never loads).
    await expect(page.locator('.tab-bar .tab')).toHaveCount(2, { timeout: 5_000 });
    await expect(page.locator('.web-tab-address:visible')).toHaveValue(ACTIVE_ORIGIN, { timeout: 5_000 });
  });

  test('Site names labels shared grants and uses the bare name in the + menu until cleared', async ({ shelfApp: { page } }, testInfo) => {
    await connectToProject(page);
    await stubLocalFonts(page);
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const siteNames = settings.getByRole('region', { name: 'Site names' });
    const siteRow = siteNames.getByRole('listitem').filter({ hasText: ACTIVE_ORIGIN });
    const grantRows = settings.locator('.web-grants').getByRole('listitem').filter({ hasText: ACTIVE_ORIGIN });
    const openWebSettings = async () => {
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await settings.getByRole('tab', { name: 'Web', exact: true }).click();
    };
    const shortcut = page.locator('.context-menu-item-web-origin');

    await openWebSettings();
    await expect(siteRow).toHaveCount(1);
    await expect(grantRows).toHaveCount(2);
    await siteRow.getByRole('button', { name: 'Rename' }).click();
    const input = siteRow.getByRole('textbox');
    await expect(input).toBeFocused();
    await input.fill('ArgoCD');
    await input.press('Enter');
    await expect(siteRow.locator('.web-list-main')).toHaveText('ArgoCD');
    await expect(siteRow.locator('.web-list-origin')).toHaveText(ACTIVE_ORIGIN);
    await expect(grantRows.locator('.web-list-main')).toHaveText(['ArgoCD', 'ArgoCD']);
    await expect(grantRows.getByRole('button')).toHaveText(['Revoke', 'Revoke']);

    await siteRow.getByRole('button', { name: 'Rename' }).click();
    await expect(input).toHaveValue('ArgoCD');
    await input.fill('Discard this name');
    await input.press('Escape');
    await expect(siteRow.getByRole('button', { name: 'Rename' })).toBeFocused();
    await expect(siteRow.locator('.web-list-main')).toHaveText('ArgoCD');
    await grantRows.last().scrollIntoViewIfNeeded();
    await settings.locator('.settings-panel').screenshot({
      path: testInfo.outputPath('shelf-web-site-names-settings.png'),
      animations: 'disabled',
    });
    await settings.getByRole('button', { name: 'Close settings' }).click();
    await expect(settings).toBeHidden();
    await expect(page.locator('.xterm-helper-textarea:visible')).toBeFocused();

    await page.locator('.tab-add').press('Enter');
    const menu = page.getByRole('group', { name: 'New tab types' });
    await expect(menu.locator('.context-menu-section-heading')).toHaveText('Agent');
    await expect(shortcut).toHaveText('ArgoCD');
    await expect(shortcut).toHaveAttribute('title', ACTIVE_ORIGIN);
    const buttons = menu.getByRole('button');
    await expect(buttons).toHaveText(['Terminal', 'Claude', 'Copilot', 'Codex', 'Antigravity', 'Web', 'ArgoCD']);
    await expect(buttons.first()).toBeFocused();
    for (let index = 1; index < await buttons.count(); index++) {
      await page.keyboard.press('ArrowDown');
      await expect(buttons.nth(index)).toBeFocused();
    }
    for (let index = await buttons.count() - 2; index >= 0; index--) {
      await page.keyboard.press('ArrowUp');
      await expect(buttons.nth(index)).toBeFocused();
    }
    await page.keyboard.press('Escape');
    await expect(page.locator('.tab-add')).toBeFocused();
    await page.locator('.tab-add').click();
    await expect(shortcut).toHaveText('ArgoCD');
    await menu.screenshot({
      path: testInfo.outputPath('shelf-web-site-names-menu.png'),
      animations: 'disabled',
    });
    await shortcut.click();
    await expect(page.locator('.web-tab-address:visible')).toHaveValue(ACTIVE_ORIGIN);
    await expect(page.locator('.tab-bar .tab')).toHaveCount(2);
    await expect(page.locator('.tab-bar .tab-label').last()).toHaveText(/^(Web|argocd\.example\.com)$/);

    await openWebSettings();
    await siteRow.getByRole('button', { name: 'Rename' }).click();
    await input.fill('');
    await siteRow.getByRole('button', { name: 'Save' }).click();
    await expect(siteRow.locator('.web-list-main')).toHaveText(ACTIVE_ORIGIN);
    await expect(grantRows.locator('.web-list-main')).toHaveText([ACTIVE_ORIGIN, ACTIVE_ORIGIN]);
    await settings.getByRole('button', { name: 'Close settings' }).click();
    await page.locator('.tab-add').click();
    await expect(shortcut).toHaveText(`Web (${ACTIVE_ORIGIN})`);
  });
});
