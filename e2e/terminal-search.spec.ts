import type { Page } from '@playwright/test';
import type { Terminal } from '@xterm/xterm';
import { test as shelfTest, expect, connectToProject } from './helpers';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const tabs = (page: Page) => page.locator('.tab-bar .tab');
const input = (page: Page) => page.locator('.search-input');
const terminalInput = (page: Page) => page.locator('.xterm-helper-textarea:visible');
type TerminalCacheWindow = Window & { __shelfTerminalCache__: Map<string, { term: Terminal; webgl?: unknown }> };

const selection = (page: Page, index: number) => page.evaluate(tabIndex => {
  const cache = (window as unknown as TerminalCacheWindow).__shelfTerminalCache__;
  return [...cache.values()][tabIndex].term.getSelection();
}, index);

const selectedRow = (page: Page) => page.evaluate(() => {
  const cache = (window as unknown as TerminalCacheWindow).__shelfTerminalCache__;
  return cache.values().next().value?.term.getSelectionPosition()?.start.y;
});

const test = shelfTest.extend<{ projectPage: Page }>({
  projectPage: async ({ shelfApp: { page: shell, userDataDir } }, use) => {
    await shell.evaluate(async cwd => {
      await window.shelfApi.project.add({
        name: 'Terminal search', cwd, maxTabs: 3, connection: { type: 'local' },
        defaultTabs: [{ name: 'First shell' }, { name: 'Second shell' }],
      });
    }, userDataDir);
    await shell.reload();
    await shell.locator('.sidebar-item').first().click();
    const page = await connectToProject(shell);
    await expect(tabs(page)).toHaveCount(2);
    await expect(page.locator('.xterm-helper-textarea')).toHaveCount(2);
    await expect(page.locator('.terminal-loading')).toBeHidden();
    await page.evaluate(async () => {
      const cache = (window as unknown as TerminalCacheWindow).__shelfTerminalCache__;
      for (const { term } of cache.values()) {
        await new Promise<void>(resolve => term.write('\r\norchard forest\r\norchard 河川\r\n', resolve));
      }
    });
    await expect(terminalInput(page)).toBeFocused();
    await page.keyboard.press(`${mod}+f`);
    await expect(input(page)).toBeFocused();
    await expect(input(page)).toHaveCSS('outline-style', 'none');
    await use(page);
  },
});
test.use({ homeProjectDirectories: false });

test('pauses background terminal rendering and restores focus when switching back', async ({ projectPage: page }, testInfo) => {
  await expect(input(page)).toHaveValue('');
  await page.screenshot({ path: testInfo.outputPath('terminal-search-empty-focused.png') });
  await page.keyboard.press('Escape');
  const rendering = () => page.evaluate(() => {
    const cache = (window as unknown as TerminalCacheWindow).__shelfTerminalCache__;
    return [...cache.values()].map(({ term, webgl }) => ({
      cursorBlink: term.options.cursorBlink,
      webgl: Boolean(webgl),
    }));
  });

  const [first] = await rendering();
  expect(first.cursorBlink).toBe(true);
  await expect.poll(rendering).toEqual([first, { cursorBlink: false, webgl: false }]);

  await tabs(page).nth(1).click();
  await expect(terminalInput(page)).toBeFocused();
  await expect.poll(rendering).toEqual([{ cursorBlink: false, webgl: false }, { cursorBlink: true, webgl: first.webgl }]);

  await tabs(page).first().click();
  await expect(terminalInput(page)).toBeFocused();
  await expect.poll(rendering).toEqual([first, { cursorBlink: false, webgl: false }]);
});

test('reapplies the current query to the selected terminal and clears the previous highlight', async ({ projectPage: page }) => {
  await page.evaluate(() => {
    const cache = (window as unknown as TerminalCacheWindow).__shelfTerminalCache__;
    const { term } = [...cache.values()][1];
    // A hidden terminal can retain dimensions from its last visible layout.
    term.resize(term.cols, term.rows + 5);
  });
  await input(page).fill('orchard');
  await expect.poll(() => selection(page, 0)).toBe('orchard');
  await page.keyboard.press(`${mod}+2`);
  await expect(tabs(page).nth(1)).toHaveClass(/active/);
  await expect(input(page)).toHaveValue('orchard');
  await expect(terminalInput(page)).toBeFocused();
  await expect.poll(() => selection(page, 1)).toBe('orchard');
  await expect.poll(() => selection(page, 0)).toBe('');
  await input(page).fill('forest');
  await tabs(page).first().click();
  await expect(input(page)).toHaveValue('forest');
  await expect.poll(() => selection(page, 0)).toBe('forest');
  await page.keyboard.press(`${mod}+2`);
  await expect(terminalInput(page)).toBeFocused();
  await page.getByTitle('Close (Esc)').click();
  await expect(terminalInput(page)).toBeFocused();
});

for (const method of ['Escape', 'button', 'shortcut']) {
  test(`restores terminal focus after close by ${method}`, async ({ projectPage: page }) => {
    await input(page).fill('orchard');
    await expect.poll(() => selection(page, 0)).toBe('orchard');
    if (method === 'button') await page.getByTitle('Close (Esc)').click();
    else await page.keyboard.press(method === 'shortcut' ? `${mod}+f` : method);
    await expect(input(page)).toBeHidden();
    await expect(terminalInput(page)).toBeFocused();
    await expect.poll(() => selection(page, 0)).toBe('');
  });
}

test('restores focus to the originating terminal in a split', async ({ projectPage: page }) => {
  await page.keyboard.press('Escape');
  await page.keyboard.press(`${mod}+Shift+\\`);
  await expect(tabs(page)).toHaveCount(3);
  await tabs(page).first().click();
  await expect(terminalInput(page)).toHaveCount(2);
  await expect(terminalInput(page).first()).toBeFocused();
  const secondPane = terminalInput(page).nth(1);
  await secondPane.focus();
  await page.keyboard.press(`${mod}+f`);
  await expect(input(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(secondPane).toBeFocused();
});

test('lets IME commit or cancel composition before acting on the search', async ({ projectPage: page }) => {
  await input(page).fill('orchard');
  await expect.poll(() => selection(page, 0)).toBe('orchard');
  await input(page).dispatchEvent('compositionstart');
  await input(page).fill('河');
  expect.soft(await selection(page, 0)).toBe('orchard');
  for (const key of ['Enter', 'Escape']) {
    const handled = await input(page).evaluate((element, composingKey) =>
      !element.dispatchEvent(new KeyboardEvent('keydown', {
        key: composingKey, isComposing: true, bubbles: true, cancelable: true,
      })), key);
    expect.soft(handled, key).toBe(false);
  }
  await expect(input(page)).toBeFocused();
  await input(page).fill('河川');
  await input(page).dispatchEvent('compositionend', { data: '河川' });
  await expect.poll(() => selection(page, 0)).toBe('河川');
  await input(page).dispatchEvent('compositionstart');
  await input(page).fill('河川甲');
  expect(await selection(page, 0)).toBe('河川');
  await input(page).fill('河川');
  await input(page).dispatchEvent('compositionend', { data: '' });
  await expect.poll(() => selection(page, 0)).toBe('河川');
});

test('shows zero matches and clears that feedback when a match is found or the query is emptied', async ({ projectPage: page }) => {
  const count = page.locator('.search-count');
  await input(page).fill('shelf-search-no-such-token');
  await expect(count).toHaveText('0/0');
  await input(page).fill('orchard');
  await expect.poll(() => selection(page, 0)).toBe('orchard');
  await expect(count).toBeHidden();
  const firstRow = await selectedRow(page);
  expect(firstRow).toBeDefined();
  await input(page).press('Enter');
  await expect.poll(() => selectedRow(page)).not.toBe(firstRow);
  await input(page).press('Shift+Enter');
  await expect.poll(() => selectedRow(page)).toBe(firstRow);
  await input(page).fill('shelf-search-no-such-token');
  await expect(count).toHaveText('0/0');
  await input(page).clear();
  await expect(count).toBeHidden();
});
