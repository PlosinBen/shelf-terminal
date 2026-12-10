import { connectToProject, openAgentTab, selectTheme, sendAgentPrompt, shelfModalPage } from './helpers';
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { launchElectron } from './launch-electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROJECT_MUTATION } from '../src/shared/project-mutations';
import { SHELF_MODAL } from '../src/shared/shelf-modal';
import { IPC } from '../src/shared/ipc-channels';
const env = { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env }).toString();
test.describe('worktree reconciliation', () => {
  let root: string, base: string, child: string, userData: string;
  let app: ElectronApplication, page: Page;
  const rows = () => page.locator('.sidebar-item.worktree-child');
  async function launch() {
    app = await launchElectron({ args: [path.join(__dirname, '..'), `--user-data-dir=${userData}`], env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } as Record<string, string> });
    page = await app.firstWindow();
    await page.waitForSelector('.app');
  }
  async function connectMain() {
    await page.locator('.sidebar-item').filter({ hasText: 'Scan Base' }).first().click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: /^Connect$/ }).click();
  }
  async function reconnectMain() {
    await page.locator('.sidebar-item').filter({ hasText: 'Scan Base' }).first().click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: /^Disconnect$/ }).click();
    await connectMain();
  }
  test.beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-reconcile-'));
    base = path.join(root, 'repo'); child = path.join(root, 'external'); userData = path.join(root, 'user');
    fs.mkdirSync(base); fs.mkdirSync(userData);
    git(base, 'init', '-b', 'main'); git(base, 'commit', '--allow-empty', '-m', 'initial');
    git(base, 'worktree', 'add', '-b', 'external', child);
    fs.writeFileSync(path.join(userData, 'projects.json'), JSON.stringify([{ id: 'base', name: 'Scan Base', cwd: base, connection: { type: 'local' }, maxTabs: 5, defaultTabs: [{ name: 'Inherited terminal' }], agentSessionIds: { fake: 'parent-session' } }]));
    await launch();
  });
  test.afterEach(async () => { await app?.close().catch(() => {}); fs.rmSync(root, { recursive: true, force: true }); });

  test('Agent file mentions complete at the caret and read from the child checkout', async () => {
    fs.mkdirSync(path.join(child, 'docs'));
    fs.mkdirSync(path.join(child, 'other'));
    fs.writeFileSync(path.join(child, 'docs', '中文 file.txt'), 'selected child file contents');
    fs.writeFileSync(path.join(child, 'other', '中文 file.txt'), 'other child file');
    fs.writeFileSync(path.join(base, '中文 parent.txt'), 'parent file');
    await connectMain();
    await expect(rows()).toHaveCount(1);
    await rows().first().click({ button: 'right' });
    const runtime = await connectToProject(page, () => page.locator('.context-menu-item', { hasText: /^Connect$/ }).click());
    await openAgentTab(runtime);
    const composer = runtime.locator('.agent-textarea:visible');
    const menu = runtime.getByRole('listbox', { name: 'Project files' });
    const options = menu.getByRole('option');
    await app.evaluate(({ ipcMain }, channel) => {
      const original = Reflect.get(ipcMain, '_invokeHandlers').get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, tabId: string, query: string) => {
        if (query === 'obsolete') {
          return new Promise<string[]>(resolve => {
            Object.assign(globalThis, { releaseMentionSearch: () => resolve(['obsolete.txt']) });
          });
        }
        return original(event, tabId, query);
      });
    }, IPC.AGENT_SEARCH_MENTION_FILES);

    await composer.click();
    await composer.fill('mail@example.com');
    await expect(menu).toBeHidden();
    await composer.fill('@obsolete');
    await expect.poll(() => app.evaluate(() => typeof Reflect.get(globalThis, 'releaseMentionSearch'))).toBe('function');
    await composer.fill('@中文');
    await expect(options.nth(0)).toHaveAccessibleName('docs/中文 file.txt');
    await expect(options.nth(1)).toHaveAccessibleName('other/中文 file.txt');
    await expect(options.locator('.agent-slash-name')).toHaveText(['中文 file.txt', '中文 file.txt']);
    await expect(options.locator('.agent-slash-desc')).toHaveText(['docs', 'other']);
    await app.evaluate(() => Reflect.get(globalThis, 'releaseMentionSearch')());
    await runtime.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await runtime.keyboard.press('ArrowDown');
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    await composer.press('ArrowUp');
    await composer.press('Tab');
    await expect(composer).toHaveValue('@"docs/中文 file.txt" ');

    await sendAgentPrompt(runtime, 'delay:15000|text:stop fixture');
    const status = runtime.locator('.agent-status-label:visible');
    await expect(status).toHaveText('running');
    await composer.fill('@docs/中文');
    await expect(options).toHaveCount(1);
    await expect(options).toHaveAccessibleName('docs/中文 file.txt');
    await composer.press('Escape');
    await expect(menu).toBeHidden();
    await expect(runtime.getByText('Press Esc again to stop')).toBeHidden();
    await composer.press('Escape');
    await expect(runtime.getByText('Press Esc again to stop')).toBeVisible();
    await composer.press('Escape');
    await expect(status).toHaveText('idle');

    const draft = 'read-mention @docs/中文-old after';
    await composer.fill(draft);
    for (const _ of '-old after') await runtime.keyboard.press('ArrowLeft');
    await expect(options).toHaveAccessibleName('docs/中文 file.txt');
    await composer.evaluate(element => {
      element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
    });
    await expect(composer).toHaveValue(draft);
    await composer.evaluate(element => element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
    await expect(options).toHaveAccessibleName('docs/中文 file.txt');
    await composer.press('Enter');
    await expect(composer).toHaveValue('read-mention @"docs/中文 file.txt" after');
    await expect(runtime.locator('.agent-messages:visible')).not.toContainText('selected child file contents');
    await composer.press('Enter');
    await expect(composer).toHaveValue('');
    await expect(runtime.locator('.agent-messages:visible')).toContainText('selected child file contents');

    const completed = 'read-mention @"docs/中文 file.txt" after';
    await app.evaluate(({ ipcMain }, channel) => {
      const original = Reflect.get(ipcMain, '_invokeHandlers').get(channel);
      const sends: string[] = [];
      Object.assign(globalThis, { composerSends: sends });
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, payload) => {
        sends.push(payload.inputMessage.content);
        return original(event, payload);
      });
    }, IPC.AGENT_SEND);
    const sends = () => app.evaluate(() => Reflect.get(globalThis, 'composerSends'));
    await composer.fill(completed);
    for (const _ of ' after') await runtime.keyboard.press('ArrowLeft');
    await expect(options).toHaveAccessibleName('docs/中文 file.txt');
    await runtime.keyboard.down('Enter');
    await expect(menu).toBeHidden();
    await expect(composer).toBeFocused();
    await runtime.keyboard.down('Enter');
    await runtime.keyboard.up('Enter');
    await expect(composer).toHaveValue(completed);
    await expect(menu).toBeHidden();
    expect(await sends()).toEqual([]);
    await composer.press('Enter');
    await expect(composer).toHaveValue('');
    await expect.poll(sends).toEqual([completed]);
  });

  test('Agent shell commands use the child checkout and feed the next prompt only', async () => {
    test.skip(process.platform === 'win32', 'Uses POSIX shell syntax');
    fs.writeFileSync(path.join(child, 'child-only.txt'), 'child shell fixture');
    await connectMain();
    await expect(rows()).toHaveCount(1);
    await rows().first().click({ button: 'right' });
    const runtime = await connectToProject(page, () => page.locator('.context-menu-item', { hasText: /^Connect$/ }).click());
    await openAgentTab(runtime);
    const composer = runtime.locator('.agent-textarea:visible');
    const timeline = runtime.locator('.agent-messages:visible');
    const replies = timeline.locator('.agent-msg-reply');
    await composer.fill('!printf %s @child');
    await expect(runtime.getByRole('listbox', { name: 'Project files' })).toHaveCount(0);
    await composer.fill('!printf "@child"; cat child-only.txt; printf "shell error marker" >&2; exit 7');
    await composer.press('Enter');
    await expect(timeline.getByText('Exited with code 7')).toBeVisible();
    await expect(timeline.getByLabel('Details', { exact: true })).toContainText('cat child-only.txt');
    await expect(timeline.getByLabel('Output', { exact: true })).toContainText('child shell fixture');
    await expect(replies).toHaveCount(0);
    await expect(runtime.locator('.agent-status-label:visible')).toHaveText('idle');

    await sendAgentPrompt(runtime, '!pwd -P');
    await expect(timeline.getByText('Exit code 0', { exact: true })).toBeVisible();
    await expect(replies).toHaveCount(0);
    await sendAgentPrompt(runtime, 'inspect shell context');
    await expect(replies.last()).toContainText('Provider prompt: inspect shell context');
    await expect(replies.last()).toContainText('child shell fixture');
    await expect(replies.last()).toContainText('shell error marker');
    await expect(replies.last()).toContainText('"exitCode":7');
    await expect(replies.last()).toContainText(fs.realpathSync(child));
    await sendAgentPrompt(runtime, 'inspect shell context');
    await expect(replies).toHaveCount(2);
    await expect(replies.last()).not.toContainText('child shell fixture');

    await composer.fill('Check @child');
    await expect(runtime.getByRole('option', { name: 'child-only.txt' })).toBeVisible();
    await composer.press('Tab');
    await expect(composer).toHaveValue('Check @child-only.txt ');
  });

  test('invalid folder overlay keeps its message and path readable across themes', async () => {
    const [project] = await page.evaluate(() => window.shelfApi.project.getAll());
    const missing = path.join(root, 'missing-folder');
    await app.close();
    fs.writeFileSync(path.join(userData, 'projects.json'), JSON.stringify([{ ...project, cwd: missing }]));
    await launch();
    await page.locator('.sidebar-item').getByText('Scan Base', { exact: true }).click();
    const overlay = page.locator('.invalid-folder-overlay');
    const folderPath = overlay.locator('.invalid-folder-path');
    await expect(overlay.getByText('Invalid folder', { exact: true })).toBeVisible();
    await expect(folderPath).toHaveText(missing);

    for (const [theme, background, text, muted] of [
      ['catppuccin-mocha', 'rgb(24, 24, 37)', 'rgb(205, 214, 244)', 'rgb(166, 173, 200)'],
      ['catppuccin-latte', 'rgb(230, 233, 239)', 'rgb(76, 79, 105)', 'rgb(83, 87, 108)'],
      ['saffron', 'rgb(235, 199, 131)', 'rgb(57, 41, 22)', 'rgb(92, 68, 38)'],
    ]) {
      await selectTheme(page, theme);
      await expect(overlay).toHaveCSS('background-color', background);
      await expect(overlay).toHaveCSS('color', text);
      await expect(folderPath).toHaveCSS('color', muted);
      await expect(folderPath).toHaveCSS('opacity', '1');
    }
  });

  test('parent removal confirms children, removes the whole group and preserves Git worktrees', async () => {
    await connectMain();
    await expect(rows()).toHaveCount(1);
    const projects = await page.evaluate(() => window.shelfApi.project.getAll());
    const registeredChild = projects.find(project => project.parentProjectId === 'base')!;
    // Include child-owned Shelf data, so removal proves more than hiding sidebar rows.
    const childStorage = path.join(userData, 'projects', registeredChild.id);
    fs.mkdirSync(childStorage, { recursive: true });
    fs.writeFileSync(path.join(childStorage, 'removal-marker'), 'child data');
    const gitBefore = git(base, 'worktree', 'list', '--porcelain');
    await rows().first().click({ button: 'right' });
    const runtime = await connectToProject(page, () => page.locator('.context-menu-item', { hasText: /^Connect$/ }).click());
    await expect(runtime.locator('.terminal-section')).toHaveAttribute('data-active-project-id', registeredChild.id);
    await openAgentTab(runtime);
    await sendAgentPrompt(runtime, 'hello');
    const historyCount = () => page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('shelf-agent-history');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise<number>((resolve, reject) => {
          const request = db.transaction('messages').objectStore('messages').count();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      } finally { db.close(); }
    });
    await expect.poll(historyCount, { timeout: 10_000 }).toBeGreaterThan(0);
    const remove = async () => {
      await page.locator('.sidebar-item').filter({ hasText: 'Scan Base' }).first().click({ button: 'right' });
      await page.locator('.context-menu-item', { hasText: /^Remove$/ }).click();
      const popup = await shelfModalPage(page, SHELF_MODAL.removeProject);
      return popup.getByRole('dialog', { name: 'Remove Project' });
    };
    const dialog = await remove();
    await expect(dialog).toContainText('external');
    await expect(dialog).toContainText(registeredChild.cwd);
    await expect(dialog).toContainText('conversation history');
    await expect(dialog).toContainText('Git worktree files and branches will be kept');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(() => dialog.page().isClosed()).toBe(true);
    expect(await page.evaluate(() => window.shelfApi.project.getAll())).toHaveLength(2);
    expect(fs.existsSync(childStorage)).toBe(true);
    expect(await historyCount()).toBeGreaterThan(0);
    const confirmed = await remove();
    await confirmed.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.locator('.sidebar-item')).toHaveCount(0);
    await expect.poll(() => fs.existsSync(childStorage)).toBe(false);
    await expect.poll(historyCount).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(userData, 'projects.json'), 'utf8')).projects).toEqual([]);
    expect(git(base, 'worktree', 'list', '--porcelain')).toBe(gitBefore);
    expect(fs.existsSync(child)).toBe(true);
    await app.close();
    await launch();
    await expect(page.locator('.sidebar-item')).toHaveCount(0);
  });

  test('connect scan detects orphan registrations and rescan retries after cancellation', async () => {
    const [main] = await page.evaluate(() => window.shelfApi.project.getAll());
    await app.close();
    const old = { ...main, id: 'orphan', parentProjectId: 'removed', cwd: fs.realpathSync(child), agentViews: {} };
    const second = { ...old, id: 'unregistered', cwd: path.join(root, 'absent') };
    const configPath = path.join(userData, 'projects.json');
    fs.writeFileSync(configPath, JSON.stringify({ schemaVersion: 4, projects: [main, old, second] }));
    for (const { id } of [old, second]) fs.mkdirSync(path.join(userData, 'projects', id), { recursive: true });
    const before = git(base, 'worktree', 'list', '--porcelain');
    await launch();
    await app.evaluate(({ dialog }) => {
      (globalThis as any).orphanPrompts = 0;
      dialog.showMessageBox = async (_window, options) => {
        if (options.title !== 'Remove orphan Shelf projects?') throw new Error('Unexpected dialog: ' + options.title);
        return { response: ++(globalThis as any).orphanPrompts === 1 ? 1 : 0, checkboxChecked: false };
      };
    });
    await connectMain();
    await expect.poll(() => app.evaluate(() => (globalThis as any).orphanPrompts)).toBe(1);
    const warning = page.getByRole('button', { name: 'Worktree scan failed' });
    await warning.click();
    const rescan = page.getByRole('button', { name: 'Rescan project worktrees' }).first();
    expect((await page.evaluate(() => window.shelfApi.project.getAll())).map(project => project.id)).toContain(old.id);
    await rescan.click();
    await expect(warning).toHaveCount(0);
    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8')).projects;
    expect(saved).toHaveLength(2);
    expect(saved[1]).toMatchObject({ parentProjectId: main.id, cwd: old.cwd });
    expect(saved[1].id).not.toBe(old.id);
    for (const { id } of [old, second]) expect(fs.existsSync(path.join(userData, 'projects', id))).toBe(false);
    expect(git(base, 'worktree', 'list', '--porcelain')).toBe(before);
  });

  test('explains duplicate main projects and preserves existing worktrees on rescan', async () => {
    const [main] = await page.evaluate(() => window.shelfApi.project.getAll());
    const other = { ...main, id: 'other-main', agentViews: {} };
    // Git reports canonical checkout paths; macOS tmpdir may use the /var alias.
    const existing = { ...other, id: 'existing-child', cwd: fs.realpathSync(child), parentProjectId: other.id,
      worktreeBranch: 'external', baseBranch: 'main' };
    await app.close();
    fs.writeFileSync(path.join(userData, 'projects.json'), JSON.stringify({
      schemaVersion: 4, projects: [main, other, existing],
    }));
    const gitBefore = git(base, 'worktree', 'list', '--porcelain');
    await launch();
    await connectMain();
    const trigger = page.getByRole('button', { name: 'Worktree scan failed' });
    await trigger.hover();
    await expect(page.locator('.worktree-scan-popover')).toBeVisible();
    const warning = page.locator('.worktree-scan-popover');
    await expect(warning).toContainText('Duplicate main projects');
    const anchor = await trigger.boundingBox();
    const name = await page.locator('.sidebar-item').first().locator('.project-name').boundingBox();
    expect.soft(Math.abs(anchor!.y + anchor!.height / 2 - name!.y - name!.height / 2)).toBeLessThanOrEqual(1);
    await expect(trigger).toHaveCSS('color', 'rgb(229, 192, 123)');
    for (const button of await warning.getByRole('button').all()) {
      await expect.soft(button).toHaveCSS('border-radius', '4px', { timeout: 1000 });
    }
    const panel = await warning.boundingBox();
    expect(panel!.x).toBeCloseTo(anchor!.x + anchor!.width + 8, 0);
    await warning.hover();
    // Wait beyond the dismissal delay to prove moving into the panel cancels it.
    await page.waitForTimeout(450);
    await expect(warning).toBeVisible();
    await page.mouse.move(790, 10);
    await expect(warning).toHaveCount(0);
    await trigger.focus();
    await expect(warning).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(warning.getByRole('button', { name: 'Rescan project worktrees' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(warning).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(warning).toBeVisible();
    await page.mouse.click(790, 10);
    await expect(warning).toHaveCount(0);
    await trigger.hover();
    await expect(warning).toBeVisible();
    // A sidebar warning near the bottom must not put Close outside the viewport.
    await page.getByRole('button', { name: 'Worktree scan failed' }).evaluate(button => {
      const host = button.parentElement!;
      host.style.position = 'fixed';
      host.style.bottom = '60px';
      host.style.left = '20px';
      host.style.zIndex = '100';
    });
    const close = warning.getByRole('button', { name: 'Close', exact: true });
    await expect(close).toBeInViewport({ ratio: 1 });
    await close.click();
    await expect(warning).toHaveCount(0);
    await page.getByRole('button', { name: 'Worktree scan failed' }).click();
    await expect(warning).toContainText('Duplicate main projects');
    const testWindow = await app.browserWindow(page);
    await testWindow.evaluate(browserWindow => {
      browserWindow.setMinimumSize(0, 0);
      browserWindow.setContentSize(800, 250);
    });
    await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(250);
    await trigger.hover();
    await warning.hover();
    await expect(close).toBeInViewport({ ratio: 1 });
    await expect(warning.getByRole('button', { name: 'Rescan project worktrees' })).toBeInViewport({ ratio: 1 });
    const details = warning.locator(':scope > span');
    expect(await details.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    await details.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await close.click();
    await expect(warning).toHaveCount(0);
    await page.getByRole('button', { name: 'Worktree scan failed' }).click();
    for (const detail of ['Scan Base', 'ID: base', 'ID: other-main', 'ID: existing-child', base, child,
      'No scan updates were saved', 'Rescanning will fail again']) {
      await expect(warning).toContainText(detail);
    }
    await warning.getByRole('button', { name: 'Rescan project worktrees' }).click();
    await expect(warning.getByRole('button', { name: 'Rescan project worktrees' })).toBeEnabled();
    await page.waitForTimeout(450);
    await expect(warning).toContainText('Duplicate main projects');
    await expect(rows()).toHaveCount(1);
    const saved = await page.evaluate(() => window.shelfApi.project.getAll());
    expect(saved).toHaveLength(3);
    expect(saved.find(project => project.id === other.id)).toEqual(other);
    expect(saved.find(project => project.id === existing.id)).toEqual(existing);
    expect(git(base, 'worktree', 'list', '--porcelain')).toBe(gitBefore);
  });

  test('discovers external worktrees without focus, tabs or inherited sessions; persists missing and restores', async () => {
    const longDirectory = path.join(root, 'checkout'.repeat(20));
    fs.mkdirSync(longDirectory);
    const longChild = path.join(longDirectory, 'external');
    git(base, 'worktree', 'move', child, longChild);
    child = longChild;
    await selectTheme(page, 'saffron');
    await connectMain();
    await expect(rows()).toHaveCount(1);
    await expect(page.locator('.sidebar-item.active')).toContainText('Scan Base');
    const saved = await page.evaluate(() => window.shelfApi.project.getAll());
    const added = saved.find(p => p.parentProjectId === 'base')!;
    expect(added.defaultTabs).toEqual([{ name: 'Terminal' }]);
    expect(added.agentViews).toEqual({});
    await rows().click();
    const connect = page.locator('.connect-prompt');
    await expect(connect).toBeVisible();
    const connectFontSize = await connect.evaluate(element => getComputedStyle(element).fontSize);
    await connect.click();
    git(base, 'worktree', 'remove', '--force', child);
    await reconnectMain();
    await expect(rows()).toHaveClass(/worktree-missing/);
    await rows().click();
    const unavailable = page.locator('.worktree-unavailable');
    await expect(unavailable).toBeVisible();
    await expect(unavailable).toHaveCSS('background-color', 'rgb(235, 199, 131)');
    await expect.soft(unavailable.getByText('Worktree is unavailable', { exact: true })).toHaveCSS('font-size', connectFontSize, { timeout: 1000 });
    for (const button of await unavailable.getByRole('button').all()) {
      await expect.soft(button).toHaveCSS('background-color', 'rgb(235, 199, 131)', { timeout: 1000 });
      await expect.soft(button).toHaveCSS('font-size', '14px', { timeout: 1000 });
    }
    const missingPath = unavailable.locator('.invalid-folder-path');
    await expect(missingPath).toHaveText(added.cwd);
    await expect(missingPath).toHaveCSS('font-size', '12px');
    await expect(missingPath).toHaveCSS('color', 'rgb(92, 68, 38)');
    await expect(missingPath).toHaveCSS('opacity', '1');
    const rescan = unavailable.getByRole('button', { name: 'Rescan project worktrees' });
    const remove = unavailable.getByRole('button', { name: 'Remove', exact: true });
    const win = await app.browserWindow(page);
    for (const requested of [1000, 320]) {
      const width = await win.evaluate((window, requestedWidth) => {
        window.setContentSize(requestedWidth, 700);
        return window.getContentSize()[0];
      }, requested);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      const bounds = (await unavailable.boundingBox())!;
      for (const element of [missingPath, rescan, remove]) {
        const box = (await element.boundingBox())!;
        expect.soft(box.x).toBeGreaterThanOrEqual(bounds.x);
        expect.soft(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
        expect.soft(await element.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      }
      const scanBox = (await rescan.boundingBox())!;
      const removeBox = (await remove.boundingBox())!;
      if (requested === 1000) {
        expect.soft(scanBox.y).toBe(removeBox.y);
        expect.soft(scanBox.x + scanBox.width).toBeLessThan(removeBox.x);
      } else {
        expect.soft(removeBox.y).toBeGreaterThan(scanBox.y);
        expect.soft(await missingPath.evaluate(element => {
          const text = document.createRange();
          text.selectNodeContents(element);
          return text.getClientRects().length;
        })).toBeGreaterThan(1);
      }
    }
    await win.evaluate(window => window.setContentSize(1000, 700));
    const add = page.getByRole('button', { name: 'New tab', exact: true });
    await expect(add).toBeDisabled();
    await expect(add).toHaveAccessibleDescription('Worktree checkout is missing');
    await add.hover();
    await expect(page.getByRole('tooltip', { name: 'Worktree checkout is missing' })).toBeVisible();
    await rows().click({ button: 'right' });
    await expect(page.locator('.context-menu')).toHaveCount(0);
    await expect(page.locator('.tab')).toHaveCount(0);
    await app.close(); await launch();
    await rows().click();
    const restoredOverlay = page.locator('.worktree-unavailable');
    await expect(restoredOverlay).toBeVisible();
    git(base, 'worktree', 'add', child, 'external');
    const restoredRescan = restoredOverlay.getByRole('button', { name: 'Rescan project worktrees' });
    await restoredRescan.focus();
    await page.keyboard.press('ArrowDown');
    await expect(restoredOverlay.getByRole('button', { name: 'Remove', exact: true })).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(restoredRescan).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.connect-prompt')).toBeVisible();
    const restored = await page.evaluate(() => window.shelfApi.project.getAll());
    expect(restored.find(p => p.parentProjectId === 'base')?.id).toBe(added.id);
    await expect(rows()).toHaveCount(1);
    await expect(page.locator('.sidebar-item.active')).toContainText('external');
  });

  test('shows repo scan failure on main and Remove does not clean Git registrations', async () => {
    await connectMain(); await expect(rows()).toHaveCount(1);
    const childProject = await page.evaluate(async () =>
      (await window.shelfApi.project.getAll()).find(project => project.parentProjectId === 'base'));
    expect(childProject).toBeDefined();
    await rows().click({ button: 'right' });
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Long-term worktree' }).check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'Long-term worktree' })).toHaveCount(0);
    fs.rmSync(child, { recursive: true, force: true });
    await reconnectMain(); await expect(rows()).toHaveClass(/worktree-missing/);
    await rows().click();
    const moved = base + '-moved'; fs.renameSync(base, moved);
    await page.getByRole('button', { name: 'Rescan project worktrees' }).click();
    await expect(page.getByRole('button', { name: 'Worktree scan failed' })).toBeVisible();
    await page.getByRole('button', { name: 'Worktree scan failed' }).click();
    await expect(page.locator('.sidebar-item.active')).toContainText('external');
    await expect(page.locator('.worktree-scan-popover')).toBeVisible();
    fs.renameSync(moved, base);
    await page.locator('.worktree-scan-popover').getByRole('button', { name: 'Rescan project worktrees' }).click();
    await expect(page.getByRole('button', { name: 'Worktree scan failed' })).toHaveCount(0);
    const registration = git(base, 'worktree', 'list', '--porcelain');
    const unavailable = page.locator('.worktree-unavailable');
    const remove = unavailable.getByRole('button', { name: 'Remove', exact: true });
    const turnOff = unavailable.getByRole('button', { name: 'Turn off Long-term worktree' });
    await expect(remove).toBeDisabled();
    await expect(turnOff).toHaveCSS('border-radius', '4px');
    await unavailable.getByRole('button', { name: 'Rescan project worktrees' }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(turnOff).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(remove).toBeEnabled();
    await expect.poll(() => page.evaluate(async projectId => {
      const project = (await window.shelfApi.project.getAll()).find(project => project.id === projectId);
      return project ? project.longTermWorktree === true : null;
    }, childProject!.id)).toBe(false);
    await remove.press('Enter');
    const popup = await shelfModalPage(page, SHELF_MODAL.removeProject);
    await expect(popup.getByRole('dialog', { name: 'Remove Project' })).toBeVisible();
    await expect(popup.getByText('Also delete worktree files')).toHaveCount(0);
    await popup.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(rows()).toHaveCount(0);
    expect(git(base, 'worktree', 'list', '--porcelain')).toBe(registration);
    await reconnectMain(); await expect(rows()).toHaveCount(0);
  });

  test('includes detached HEAD and updates the existing child label', async () => {
    git(child, 'checkout', '--detach');
    await connectMain();
    await expect(rows()).toContainText('external (detached)');
    const before = await page.evaluate(() => window.shelfApi.project.getAll());
    git(child, 'checkout', 'external');
    await reconnectMain();
    await expect(rows()).toHaveText('external');
    const after = await page.evaluate(() => window.shelfApi.project.getAll());
    expect(after.find(p => p.parentProjectId)?.id).toBe(before.find(p => p.parentProjectId)?.id);
  });
  for (const kind of ['agent', 'web']) {
    test(`connect with only ${kind} tabs triggers discovery`, async () => {
      await page.evaluate(async ({ kind, mutation }) => {
        const project = (await window.shelfApi.project.getAll())[0];
        await window.shelfApi.project.update(project.id, { kind: mutation, edits: [{ field: 'defaultTabs', before: project.defaultTabs, value: kind === 'agent'
          ? [{ name: 'Agent', kind: 'agent', provider: 'claude' }]
          : [{ name: 'Web', kind: 'web', url: 'about:blank' }] }] });
      }, { kind, mutation: PROJECT_MUTATION.EDIT });
      await page.reload(); await page.waitForSelector('.app'); await connectMain();
      await expect(rows()).toHaveCount(1);
      await expect(page.locator('.sidebar-item.active')).toContainText('Scan Base');
      await rows().click();
      await expect(page.locator('.connect-prompt')).toBeVisible();
    });
  }

  test('ordinary non-Git directories skip scanning without a warning', async () => {
    fs.rmSync(path.join(base, '.git'), { recursive: true, force: true });
    await connectMain();
    const result = await page.evaluate(() => window.shelfApi.worktree.reconcile('base'));
    expect(result.outcome).toBe('skipped');
    await expect(page.getByRole('button', { name: 'Worktree scan failed' })).toHaveCount(0);
    await expect(rows()).toHaveCount(0);
  });

  test('rescans successfully after the first target probe failed', async () => {
    // Hold the first real scan until Connect has succeeded. Moving cwd before
    // Connect races startup directory validation and can disable Connect without
    // ever exercising the target-probe recovery this test protects.
    await app.evaluate(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      let first = true;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, projectId) => {
        if (first) {
          first = false;
          await new Promise<void>(resolve => { (globalThis as any).__releaseFirstWorktreeProbe = resolve; });
        }
        return original(event, projectId);
      });
    }, IPC.WORKTREE_RECONCILE);
    await connectMain();
    await expect.poll(() => app.evaluate(() => typeof (globalThis as any).__releaseFirstWorktreeProbe)).toBe('function');
    const moved = base + '-moved';
    fs.renameSync(base, moved);
    await app.evaluate(() => (globalThis as any).__releaseFirstWorktreeProbe());
    await expect(page.getByRole('button', { name: 'Worktree scan failed' })).toBeVisible();
    await page.getByRole('button', { name: 'Worktree scan failed' }).click();
    await expect(page.locator('.worktree-scan-popover')).toContainText('Cannot inspect target');
    await expect(rows()).toHaveCount(0);
    fs.renameSync(moved, base);
    await page.locator('.worktree-scan-popover').getByRole('button', { name: 'Rescan project worktrees' }).click();
    await expect(rows()).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Worktree scan failed' })).toHaveCount(0);
  });

});
