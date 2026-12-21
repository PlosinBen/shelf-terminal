import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { closeTestApp, connectToProject, expect, openAgentTab, readActiveTerminalText, selectTheme, test } from './helpers';
import { launchElectron } from './launch-electron';
import { IPC } from '../src/shared/ipc-channels';
import { expectPanelContrast, withPanelThemes } from './fixtures/panel-contrast';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const searchShortcut = `${modifier}+Shift+f`;
const searchShortcutLabel = process.platform === 'darwin' ? '⌘⇧F' : 'Ctrl+Shift+F';
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Search Everywhere' });
const input = (page: Page) => dialog(page).getByRole('combobox');
const result = (page: Page, name: string | RegExp) => dialog(page).getByRole('option', { name });
const row = (page: Page, name: string) => page.locator('.sidebar-item').filter({ hasText: name });
const searchButton = (page: Page) => page.getByRole('button', { name: 'Search Everywhere', exact: true });

async function openSearchWithShortcut(page: Page) {
  await page.keyboard.press(searchShortcut);
  await expect(input(page)).toBeFocused();
}

async function escapeAndExpectFocus(page: Page, origin: Locator) {
  await expect(input(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  // Let deferred renderer focus effects run before sampling the active element.
  const activeElement = await origin.evaluate(element => new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const active = document.activeElement;
      resolve(active === element ? 'origin' : active?.outerHTML.split('>')[0]);
    }));
  }));
  expect(activeElement).toBe('origin');
}

async function openFromEditMenu(app: ElectronApplication, focused: Page | null) {
  const clicked = await app.evaluate(({ BrowserWindow, Menu }, focusedUrl) => {
    const item = Menu.getApplicationMenu()?.items.find(item => item.label === 'Edit')
      ?.submenu?.items.find(item => item.label === 'Search Everywhere…');
    if (!item) return false;
    const focusedWindow = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === focusedUrl);
    if (focusedUrl && !focusedWindow) throw new Error('Could not find the focused test window');
    const getFocusedWindow = BrowserWindow.getFocusedWindow;
    BrowserWindow.getFocusedWindow = () => focusedWindow ?? null;
    try {
      item.click(item, focusedWindow, {});
      return true;
    } finally {
      BrowserWindow.getFocusedWindow = getFocusedWindow;
    }
  }, focused?.url() ?? null);
  expect(clicked).toBe(true);
}

async function connect(page: Page, name: string) {
  await row(page, name).click();
  await connectToProject(page);
}

async function renameTab(page: Page, title: string) {
  const tab = page.locator('.tab-bar:visible .tab.active');
  await tab.dblclick();
  const editor = tab.getByRole('textbox', { name: 'Tab name' });
  await editor.fill(title);
  await editor.press('Enter');
  await expect(tab).toContainText(title);
}

test.describe('Search Everywhere', () => {
  let userData: string;
  let app: ElectronApplication;
  let page: Page;

  async function launch() {
    app = await launchElectron({
      args: [join(__dirname, '..'), `--user-data-dir=${userData}`],
      env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } as Record<string, string>,
    });
    page = await app.firstWindow();
    await expect(row(page, 'Alpha Workspace')).toBeVisible();
  }

  test.beforeEach(async () => {
    userData = mkdtempSync(join(tmpdir(), 'shelf-search-everywhere-'));
    const projects = ['Alpha Workspace', 'Beta Platform', 'Gamma Tools'].map((name, index) => {
      const id = `search-${index}`;
      const cwd = join(userData, id);
      mkdirSync(cwd);
      const quickCommands = [
        { label: 'Print alpha', command: 'printf "%s\\n" PICKER_ALPHA', target: 'current' },
        { label: 'Print beta', command: 'printf "%s\\n" PICKER_BETA', target: 'current' },
        { label: 'List files', command: 'ls', target: 'current' },
      ];
      return { id, name, cwd, connection: { type: 'local' }, maxTabs: 5, quickCommands };
    });
    const parent = projects[0];
    const child = {
      ...parent,
      id: 'search-child',
      cwd: join(userData, 'search-child'),
      name: 'Worktree title',
      parentProjectId: parent.id,
      worktreeBranch: 'feat/search-palette',
      baseBranch: 'main',
    };
    mkdirSync(child.cwd);
    const detachedWorktree = {
      ...child,
      id: 'search-detached-worktree',
      cwd: join(userData, 'detached-checkout'),
      name: 'Archived Worktree',
      worktreeBranch: null,
    };
    mkdirSync(detachedWorktree.cwd);
    writeFileSync(join(userData, 'projects.json'), JSON.stringify([...projects, child, detachedWorktree]));
    await launch();
  });

  test('shows the Sidebar label for detached worktrees and their live tabs', async ({}, info) => {
    const label = 'detached-checkout (detached)';
    await connect(page, label);
    await renameTab(page, 'Worktree Console');
    await expect(row(page, label).locator('.project-name')).toHaveText(label);
    await page.screenshot({ path: info.outputPath('detached-worktree-sidebar.png') });

    await openSearchWithShortcut(page);
    await input(page).fill('(detached)');
    const title = result(page, /detached-checkout.*Worktree/).locator('.search-everywhere-title');
    const subtitle = result(page, /Worktree Console/).locator('.search-everywhere-subtitle');
    await expect(title).toHaveText(label);
    await expect(subtitle).toHaveText(label);
    await page.screenshot({ path: info.outputPath('detached-worktree-search.png') });

    await input(page).fill('Archived Worktree');
    await expect(title).toHaveText(label);
    await expect(subtitle).toHaveText(label);
  });

  test('restores project recents in order after quitting and relaunching', async () => {
    await connect(page, 'Beta Platform');
    await renameTab(page, 'Beta Runtime Tab');
    await connect(page, 'Gamma Tools');
    await expect.poll(async () => {
      const snapshot = await page.evaluate(() => window.shelfApi.searchEverywhere.snapshot());
      return snapshot.recents.filter(item => item.tabId === undefined).map(item => item.projectId);
    }).toEqual(['search-2', 'search-1']);

    const closed = app.waitForEvent('close');
    await app.evaluate(({ app }) => app.quit());
    await closed;
    await launch();

    await openSearchWithShortcut(page);
    const recent = dialog(page).getByRole('group', { name: 'Recent' });
    await expect(recent.getByRole('option')).toHaveCount(2);
    await expect(recent.getByRole('option').nth(0)).toContainText('Gamma Tools');
    await expect(recent.getByRole('option').nth(1)).toContainText('Beta Platform');
    const snapshot = await page.evaluate(() => window.shelfApi.searchEverywhere.snapshot());
    expect(snapshot.recents).toEqual([{ projectId: 'search-2' }, { projectId: 'search-1' }]);
  });

  test.afterEach(async ({}, info) => {
    try {
      if (page && !page.isClosed() && info.status !== info.expectedStatus) {
        await page.screenshot({ path: info.outputPath('search-failure.png'), timeout: 3000 }).catch(() => {});
      }
    } finally {
      if (app) await closeTestApp(app);
      rmSync(userData, { recursive: true, force: true });
    }
  });

  test('marks the current destination independently of ranking and keyboard selection', async ({}, info) => {
    await connect(page, 'Beta Platform');
    await renameTab(page, 'Beta Console');
    await connect(page, 'Alpha Workspace');
    await renameTab(page, 'Alpha Console');
    await openSearchWithShortcut(page);
    const recent = dialog(page).getByRole('group', { name: 'Recent' });
    await expect(recent.getByRole('option')).toHaveCount(2);
    const recentNames = await recent.getByRole('option').allTextContents();
    await expect(recent.getByRole('option', { name: /Beta Console/ })).toBeVisible();
    await expect(recent.getByRole('option', { name: /^Beta Platform/ })).toBeVisible();

    await input(page).fill('Alpha Workspace');
    const projects = dialog(page).getByRole('group', { name: 'Projects' });
    const parent = projects.getByRole('option').nth(0);
    const worktree = projects.getByRole('option').nth(1);
    const currentBadge = (option: ReturnType<typeof result>) => option.getByText('Current', { exact: true });
    await expect(parent.locator('.search-everywhere-title')).toHaveText('Alpha Workspace');
    await expect(currentBadge(parent)).toBeVisible();
    await expect(parent).toHaveAttribute('aria-selected', 'true');
    await expect(worktree.getByText('Worktree', { exact: true })).toBeVisible();
    await expect(worktree.locator('.search-everywhere-subtitle mark')).toHaveText(Array.from('AlphaWorkspace'));
    const activeTab = result(page, /Alpha Console/);
    await expect(currentBadge(activeTab)).toBeVisible();

    await input(page).press('ArrowDown');
    await expect(worktree).toHaveAttribute('aria-selected', 'true');
    await expect(parent).toHaveAttribute('aria-selected', 'false');
    await expect(currentBadge(parent)).toBeVisible();
    await expect(currentBadge(worktree)).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('current-search-result.png') });

    await input(page).fill('   ');
    await expect(recent.getByRole('option')).toHaveText(recentNames);
    await dialog(page).getByRole('button', { name: 'Clear search' }).click();
    await expect(input(page)).toHaveValue('');
    await expect(recent.getByRole('option')).toHaveText(recentNames);
    await expect(recent.getByText('Current', { exact: true })).toHaveCount(0);
  });

  test('search and command picker selection contrast across themes', async ({}, info) => {
    test.setTimeout(90_000);
    await connect(page, 'Alpha Workspace');
    const measurements: Awaited<ReturnType<typeof expectPanelContrast>>[] = [];
    const measure: typeof expectPanelContrast = async (target, label, kind) => {
      const measurement = await expectPanelContrast(target, label, kind);
      measurements.push(measurement);
      return measurement;
    };
    const picker = page.getByRole('dialog', { name: 'Quick Commands' });
    const commandInput = picker.getByRole('textbox');
    const screenshot = async (theme: string, state: string) => {
      if (['Catppuccin Latte', 'Dracula', 'Nord'].includes(theme)) {
        await page.screenshot({ path: info.outputPath(`${theme.toLowerCase().replaceAll(' ', '-')}-${state}.png`) });
      }
    };
    try {
      await withPanelThemes(page, async theme => {
        await openSearchWithShortcut(page);
        const scope = dialog(page).getByRole('tab', { name: 'Projects' });
        await scope.click();
        await input(page).hover();
        await input(page).fill('alpha');
        const alpha = result(page, /Alpha Workspace.*Current/);
        const worktree = result(page, /^feat\/search-palette /);
        await expect(alpha).toHaveAttribute('aria-selected', 'true');
        await expect(worktree).toHaveAttribute('aria-selected', 'false');
        await expect(scope).toHaveAttribute('aria-selected', 'true');
        await expect(scope).toHaveCSS('border-bottom-width', '2px');
        const background = (row: Locator) => row.evaluate(element => getComputedStyle(element).backgroundColor);
        const selectionBackground = await background(alpha);
        const normalBackground = await background(worktree);
        await expect(alpha.locator('.search-everywhere-title mark').first()).toHaveCSS('font-weight', '700');
        await measure(scope, `${theme} Search scope`);
        await measure(scope, `${theme} Search scope underline`, 'bottom-border');
        const searchRow = async (row: Locator, state: string) => {
          const label = `${theme} Search ${state}`;
          await measure(row.locator('.search-everywhere-title'), `${label} title`);
          await measure(row.locator('.search-everywhere-icon'), `${label} icon`, 'glyph');
          await measure(row.locator('.search-everywhere-subtitle'), `${label} subtitle`);
          await measure(row.locator('.search-everywhere-badges span:not(.search-everywhere-dot)').first(), `${label} badge`);
          for (const mark of await row.locator('mark').all()) await measure(mark, `${label} match`);
          if (await row.getAttribute('aria-selected') === 'true') {
            await expect(row).toHaveCSS('border-left-width', '2px');
            await measure(row, `${label} indicator`, 'left-border');
          }
        };
        await searchRow(alpha, 'selected');
        await searchRow(worktree, 'unselected');
        await worktree.hover();
        expect(await background(worktree)).not.toBe(normalBackground);
        await searchRow(worktree, 'hover');
        await screenshot(theme, 'search-unselected-hover');
        await input(page).press('ArrowDown');
        await expect(worktree).toHaveAttribute('aria-selected', 'true');
        await expect(worktree).toHaveCSS('background-color', selectionBackground);
        await searchRow(worktree, 'selected and hovered');
        await screenshot(theme, 'search-selected-hover');
        await input(page).hover();
        await searchRow(worktree, 'keyboard-selected');
        await screenshot(theme, 'search-keyboard');
        await input(page).press('Escape');
        await expect(dialog(page)).toBeHidden();

        await page.keyboard.press(`${modifier}+p`);
        await expect(commandInput).toBeFocused();
        await commandInput.fill('print');
        const first = picker.getByRole('button', { name: /Print alpha/ });
        const second = picker.getByRole('button', { name: /Print beta/ });
        await expect(picker.getByRole('button')).toHaveCount(2);
        const commandRow = async (row: Locator, state: string) => {
          const label = `${theme} Command Picker ${state}`;
          for (const role of ['label', 'cmd', 'target']) await measure(row.locator(`.command-picker-${role}`), `${label} ${role}`);
          if (await row.getAttribute('aria-current') === 'true') {
            await expect(row).toHaveCSS('border-left-width', '2px');
            await measure(row, `${label} indicator`, 'left-border');
          }
        };
        await expect(first).toHaveAttribute('aria-current', 'true');
        await commandRow(first, 'selected');
        await commandRow(second, 'unselected');
        await commandInput.press('ArrowDown');
        await expect(second).toHaveAttribute('aria-current', 'true');
        await commandRow(second, 'keyboard-selected');
        await screenshot(theme, 'command-keyboard');
        await first.hover();
        await expect(first).toHaveAttribute('aria-current', 'true');
        await commandRow(first, 'pointer-selected');
        await screenshot(theme, 'command-pointer');
        await commandInput.press('Escape');
        await expect(picker).toBeHidden();
      });
      await page.keyboard.press(`${modifier}+p`);
      await commandInput.fill('print');
      await commandInput.press('ArrowDown');
      await commandInput.press('Enter');
      await expect(picker).toBeHidden();
      await expect.poll(() => readActiveTerminalText(page)).toContain('\nPICKER_BETA');
    } finally {
      const path = info.outputPath('picker-contrast.json');
      mkdirSync(info.outputDir, { recursive: true });
      writeFileSync(path, JSON.stringify(measurements, null, 2));
      await info.attach('picker-contrast', { path, contentType: 'application/json' });
    }
  });

  for (const theme of ['catppuccin-mocha', 'catppuccin-latte']) {
    test(`shows recent and filtered results in ${theme}`, async ({}, info) => {
      await selectTheme(page, theme);
      await connect(page, 'Alpha Workspace');
      await renameTab(page, 'Alpha Shell');
      await connect(page, 'Beta Platform');

      await openSearchWithShortcut(page);
      await expect(dialog(page).getByRole('group', { name: 'Recent' })).toBeVisible();
      await expect(result(page, /Alpha Shell/)).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${theme}-recent.png`) });

      await input(page).press('Escape');
      await expect(dialog(page)).toBeHidden();

      const snapshotGate = await app.evaluateHandle(({ ipcMain }, channel) => {
        const original = Reflect.get(ipcMain, '_invokeHandlers').get(channel);
        const { promise, resolve } = Promise.withResolvers<void>();
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async event => {
          await promise;
          return original(event);
        });
        return resolve;
      }, IPC.SEARCH_EVERYWHERE_SNAPSHOT);
      await openSearchWithShortcut(page);
      await expect(dialog(page).getByRole('status', { name: 'Searching…' })).toBeVisible();
      await input(page).press('Enter');
      await snapshotGate.evaluate(resolve => resolve());
      await snapshotGate.dispose();
      await expect(dialog(page)).toBeHidden();
      await expect(row(page, 'Alpha Workspace')).toHaveClass(/active/);

      const opening = app.waitForEvent('window');
      await row(page, 'Beta Platform').click({ button: 'right' });
      await page.getByRole('button', { name: 'Open in Project Window' }).click();
      const detached = await opening;
      await expect(detached.locator('.tab-bar:visible .tab.active')).toBeVisible();
      await expect(page.getByText('This project is open in a separate window.')).toBeVisible();
      await openSearchWithShortcut(page);
      await input(page).fill('al');
      await expect(dialog(page).getByRole('group', { name: 'Projects' })).toBeVisible();
      await expect(dialog(page).getByRole('group', { name: 'Tabs' })).toBeVisible();
      await expect(result(page, /Alpha Workspace/).locator('mark')).not.toHaveCount(0);
      await expect(result(page, /Beta Platform.*Window/).filter({ has: page.locator('.search-everywhere-title', { hasText: 'Beta Platform' }) })).toBeVisible();
      await expect(result(page, /Gamma Tools.*Disconnected/)).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${theme}-filtered.png`) });
      await input(page).press('Escape');
      await expect(dialog(page)).toBeHidden();
    });
  }

  test('selects a disconnected project hidden by the sidebar filter and waits for deliberate connection', async () => {
    await connect(page, 'Alpha Workspace');
    await page.getByRole('button', { name: 'Show connected only' }).click();
    await expect(row(page, 'Gamma Tools')).toBeHidden();

    await page.keyboard.press('Shift');
    await page.keyboard.press('Shift');
    await expect(dialog(page)).toBeHidden();
    await openSearchWithShortcut(page);
    await input(page).fill('search-palette');
    await expect(result(page, /feat\/search-palette.*Alpha Workspace.*Worktree/)).toBeVisible();
    await input(page).fill('gt');
    await expect(result(page, /Gamma Tools.*Disconnected/)).toBeVisible();
    await expect(result(page, /Gamma Tools/).locator('.search-everywhere-title mark')).toHaveCount(2);
    await input(page).press('Shift+Tab');
    await expect(dialog(page).getByRole('tab', { name: 'Tabs' })).toHaveAttribute('aria-selected', 'true');
    await expect(result(page, /Gamma Tools/)).toHaveCount(0);
    await input(page).press('Tab');
    await input(page).press('Tab');
    await expect(dialog(page).getByRole('tab', { name: 'Projects' })).toHaveAttribute('aria-selected', 'true');
    await input(page).dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await input(page).dispatchEvent('keydown', { key: 'Escape', isComposing: true });
    await expect(dialog(page)).toBeVisible();
    await expect(result(page, /Gamma Tools/)).toHaveAttribute('aria-selected', 'true');
    await input(page).press('ArrowUp');
    await input(page).press('ArrowDown');
    await expect(result(page, /Gamma Tools/)).toHaveAttribute('aria-selected', 'true');
    await expect(row(page, 'Alpha Workspace')).toHaveClass(/active/);
    await input(page).press('Enter');
    await expect(dialog(page)).toBeHidden();
    const prompt = page.getByRole('button', { name: /connect to Gamma Tools/i });
    await expect(prompt).toBeFocused();
    await expect(row(page, 'Gamma Tools')).toBeHidden();
    await expect(page.locator('.tab-bar:visible .tab')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(row(page, 'Gamma Tools')).toHaveClass(/active/);
    await expect(page.locator('.tab-bar:visible .tab')).toHaveCount(1);
  });

  for (const origin of ['shortcut', 'mouse'] as const) {
    test(`restores Terminal focus on Escape from the ${origin} and delivers typing to the PTY`, async () => {
      await connect(page, 'Alpha Workspace');
      const terminal = page.locator('.xterm-helper-textarea:visible');
      await expect.poll(() => readActiveTerminalText(page)).toMatch(/[%$#>]\s*$/);
      await terminal.focus();
      await expect(terminal).toBeFocused();
      if (origin === 'mouse') await searchButton(page).click();
      else await openSearchWithShortcut(page);
      await expect(dialog(page)).toBeVisible();
      await escapeAndExpectFocus(page, terminal);

      await page.keyboard.type('echo search-focus-restored');
      await page.keyboard.press('Enter');
      await expect.poll(() => readActiveTerminalText(page)).toMatch(/^search-focus-restored$/m);
    });
  }

  for (const { split, mouse } of [
    { split: false, mouse: false },
    { split: true, mouse: false },
    { split: false, mouse: true },
  ]) {
    test(`restores Agent composer focus and selection on Escape ${split ? 'beside a split Terminal' : 'without a split'}${mouse ? ' from a mouse click' : ''}`, async () => {
      await connect(page, 'Alpha Workspace');
      await openAgentTab(page);
      if (split) {
        await page.keyboard.press(`${modifier}+Shift+\\`);
        await page.locator('.tab-bar .tab-agent').click();
        await expect(page.locator('.split-pane .xterm')).toBeVisible();
      } else {
        await expect(page.locator('.xterm:visible')).toHaveCount(0);
      }

      const composer = page.locator('.agent-textarea:visible');
      const draft = 'Keep this selected draft';
      await composer.fill(draft);
      await composer.focus();
      await composer.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(5, 18));
      await expect(composer).toBeFocused();
      if (mouse) await searchButton(page).click();
      else await openSearchWithShortcut(page);
      await expect(dialog(page)).toBeVisible();
      await escapeAndExpectFocus(page, composer);
      await expect(composer).toHaveValue(draft);
      await expect(composer).toHaveJSProperty('selectionStart', 5);
      await expect(composer).toHaveJSProperty('selectionEnd', 18);
      await page.keyboard.type('edited');
      await expect(composer).toHaveValue(`${draft.slice(0, 5)}edited${draft.slice(18)}`);
    });
  }

  test('restores persistent button focus on Escape from the keyboard shortcut and the BottomBar', async () => {
    await connect(page, 'Alpha Workspace');
    const projects = page.locator('.bottom-bar').getByRole('button', { name: 'Projects', exact: true });
    await projects.focus();
    await expect(projects).toBeFocused();
    const combo = { key: 'F', shiftKey: true, metaKey: modifier === 'Meta', ctrlKey: modifier === 'Control' };
    await projects.dispatchEvent('keydown', { ...combo, repeat: true });
    await expect(dialog(page)).toBeHidden();
    await projects.dispatchEvent('keydown', { ...combo, isComposing: true });
    await expect(dialog(page)).toBeHidden();
    await openSearchWithShortcut(page);
    await escapeAndExpectFocus(page, projects);

    const button = searchButton(page);
    await button.focus();
    await expect(button).toBeFocused();
    await button.click();
    await escapeAndExpectFocus(page, button);
    await button.press('Enter');
    await escapeAndExpectFocus(page, button);
  });

  test('routes Edit → Search Everywhere to the focused Shelf window or falls back to main', async () => {
    test.skip(process.platform !== 'darwin', 'Shelf installs the application menu on macOS');

    await connect(page, 'Alpha Workspace');
    const origin = searchButton(page);
    await origin.focus();
    await expect(origin).toBeFocused();
    await openFromEditMenu(app, page);
    await escapeAndExpectFocus(page, origin);

    const opening = app.waitForEvent('window');
    await row(page, 'Alpha Workspace').click({ button: 'right' });
    await page.getByRole('button', { name: 'Open in Project Window' }).click();
    const detached = await opening;
    await expect(page.getByText('This project is open in a separate window.')).toBeVisible();
    const detachedOrigin = searchButton(detached);
    await detachedOrigin.focus();
    await expect(detachedOrigin).toBeFocused();
    await openFromEditMenu(app, detached);
    await expect(input(detached)).toBeFocused();
    await input(detached).fill('Alpha Workspace');
    await expect(result(detached, /Alpha Workspace.*Window.*Current/).first()).toBeVisible();
    await expect(dialog(page)).toBeHidden();
    await escapeAndExpectFocus(detached, detachedOrigin);

    await openFromEditMenu(app, null);
    await expect(input(page)).toBeFocused();
    await input(page).fill('Alpha Workspace');
    await expect(result(page, /Alpha Workspace.*Window/).first()).toBeVisible();
    await expect(dialog(page).getByText('Current', { exact: true })).toHaveCount(0);
    await expect(dialog(detached)).toBeHidden();
  });

  test('matches a compound Agent query and jumps to the runtime tab', async ({}, info) => {
    await connect(page, 'Alpha Workspace');
    await openAgentTab(page);
    await renameTab(page, 'Release Review');
    await connect(page, 'Beta Platform');

    await openSearchWithShortcut(page);
    await input(page).fill('Claude Alpha Review');
    const agent = result(page, /Release Review/);
    await expect(dialog(page).getByRole('group', { name: 'Tabs' }).getByRole('option')).toHaveCount(1);
    await expect(agent.locator('.search-everywhere-subtitle')).toHaveText('Alpha Workspace · Claude');
    await expect(agent.locator('.search-everywhere-title mark')).toHaveText(Array.from('Review'));
    await expect(agent.locator('.search-everywhere-subtitle mark')).toHaveText(Array.from('AlphaClaude'));
    await page.screenshot({ path: info.outputPath('compound-agent-search.png') });
    await input(page).press('Enter');
    await expect(dialog(page)).toBeHidden();
    await expect(row(page, 'Alpha Workspace')).toHaveClass(/active/);
    await expect(page.locator('.tab-bar:visible .tab.active')).toContainText('Release Review');
    await expect(page.locator('.agent-textarea:visible')).toBeEnabled();
  });

  test('opens from both window toolbars and jumps in both directions across project windows', async ({}, info) => {
    await connect(page, 'Alpha Workspace');
    await renameTab(page, 'Main Console');
    await connect(page, 'Beta Platform');
    await renameTab(page, 'Detached Console');
    const opening = app.waitForEvent('window');
    await row(page, 'Beta Platform').click({ button: 'right' });
    await page.getByRole('button', { name: 'Open in Project Window' }).click();
    const detached = await opening;
    await expect(detached.locator('.tab-bar:visible .tab.active')).toContainText('Detached Console');
    await expect(page.getByText('This project is open in a separate window.')).toBeVisible();
    await detached.keyboard.press(`${modifier}+t`);
    await expect(detached.locator('.tab-bar:visible .tab')).toHaveCount(2);
    await expect(detached.locator('.tab-bar:visible .tab.active')).not.toContainText('Detached Console');

    await expect(searchButton(detached)).toHaveAttribute('title', `Search Everywhere (${searchShortcutLabel})`);
    await detached.locator('.detached-project-toolbar').screenshot({ path: info.outputPath('detached-search-toolbar.png') });
    await searchButton(detached).click();
    await expect(input(detached)).toBeFocused();
    await expect(dialog(page)).toBeHidden();
    await input(detached).fill('main console');
    await expect(result(detached, /Main Console/)).toBeVisible();
    await input(detached).press('Enter');
    await expect(row(page, 'Alpha Workspace')).toHaveClass(/active/);
    await expect(page.locator('.tab-bar:visible .tab.active')).toContainText('Main Console');

    await page.locator('.bottom-bar').screenshot({ path: info.outputPath('main-search-bottom-bar.png') });
    await searchButton(page).click();
    await expect(input(page)).toBeFocused();
    await expect(dialog(detached)).toBeHidden();
    await input(page).fill('detached console');
    await expect(result(page, /Detached Console.*Window/)).toBeVisible();
    await input(page).press('Enter');
    await expect(dialog(page)).toBeHidden();
    await expect(detached.locator('.tab-bar:visible .tab.active')).toContainText('Detached Console');
    expect(await page.evaluate(() => window.shelfApi.searchEverywhere.jump({ projectId: 'search-1', tabId: 'closed' }))).toBe(false);

    await openSearchWithShortcut(detached);
    await input(detached).fill('Gamma Tools');
    await expect(result(detached, /Gamma Tools.*Disconnected/)).toBeVisible();
    await input(detached).press('Enter');
    await expect(dialog(detached)).toBeHidden();
    await expect(row(page, 'Gamma Tools')).toHaveClass(/active/);
    await expect(page.getByRole('button', { name: /connect to Gamma Tools/i })).toBeFocused();
    await expect(page.locator('.tab-bar:visible .tab')).toHaveCount(0);
    await expect(detached.locator('.tab-bar:visible .tab.active')).toContainText('Detached Console');
  });

  test('records and clears the Search Everywhere shortcut in Settings', async ({}, info) => {
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Shortcuts' }).click();
    const binding = page.locator('.settings-shortcuts').getByRole('button', { name: 'Search Everywhere', exact: true });
    await expect(binding).toHaveText(searchShortcutLabel);
    await binding.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('settings-search-shortcut.png'), animations: 'disabled' });
    await page.keyboard.press(searchShortcut);
    await expect(dialog(page)).toBeHidden();
    await binding.click();
    await page.keyboard.press('Alt+Shift+K');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(settings).toBeHidden();
    await expect(searchButton(page)).toHaveAttribute('title', process.platform === 'darwin'
      ? 'Search Everywhere (⇧⌥K)' : 'Search Everywhere (Shift+Alt+K)');
    await page.keyboard.press('Shift');
    await page.keyboard.press('Shift');
    await expect(dialog(page)).toBeHidden();
    await page.keyboard.press('Alt+Shift+K');
    await expect(input(page)).toBeFocused();
    await input(page).press('Escape');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Shortcuts' }).click();
    await binding.click();
    await page.keyboard.press('Shift');
    await page.keyboard.press('Shift');
    await expect(binding).toHaveText('Press key combo...');
    await page.keyboard.press(searchShortcut);
    await expect(binding).toHaveText(searchShortcutLabel);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(settings).toBeHidden();
    await openSearchWithShortcut(page);
    await input(page).press('Escape');

    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Shortcuts' }).click();
    await binding.click();
    await page.keyboard.press('Backspace');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(settings).toBeHidden();
    await expect(searchButton(page)).toHaveAttribute('title', 'Search Everywhere');
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await expect(page.locator('.sidebar')).toBeHidden();
    await page.keyboard.press(searchShortcut);
    await expect(dialog(page)).toBeHidden();
    await searchButton(page).click();
    await expect(input(page)).toBeFocused();
  });
});
