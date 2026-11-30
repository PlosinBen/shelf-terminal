import { test, expect } from './helpers';
import { IPC } from '../src/shared/ipc-channels';

test.use({ homeProjectDirectories: false });

const longName = 'A very long shell name that should remain readable in the tooltip '.repeat(4).trim();

test.beforeEach(async ({ shelfApp: { page, userDataDir } }) => {
  await page.evaluate(async ({ cwd, name }) => {
    await window.shelfApi.project.add({
      name: 'Tab layout', cwd, connection: { type: 'local' }, maxTabs: 9,
      defaultTabs: [{ name, color: '#f9e2af' }, ...Array.from({ length: 7 }, (_, i) => ({ name: `Shell ${i + 2}` }))],
    });
  }, { cwd: userDataDir, name: longName });
  await page.reload();
  await page.locator('.sidebar-item').first().click();
  await page.locator('.connect-prompt').click();
  await expect(page.locator('.tab-bar .tab')).toHaveCount(8);
});

test('narrow tab strip keeps controls reachable and preserves terminal focus', async ({ shelfApp: { app, page } }) => {
  await page.setViewportSize({ width: 520, height: 420 });
  await app.evaluate(({ BrowserWindow }, channel) => BrowserWindow.getAllWindows()[0].webContents.send(channel, true), IPC.PM_ACTIVE);
  const add = page.locator('.tab-add');
  const pm = page.locator('.tab-pm-badge');
  await expect(add).toBeInViewport({ ratio: 1 });
  await expect(pm).toBeInViewport({ ratio: 1 });
  const label = page.locator('.tab-label').first();
  await expect(label).toHaveAttribute('title', longName);
  expect(await label.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  const last = page.locator('.tab-bar .tab').last();
  await label.hover();
  await page.mouse.wheel(1000, 0);
  // The browser rounds the scroll limit to whole pixels.
  await expect(last).toBeInViewport({ ratio: 0.99 });
  await last.click();
  await expect(last).toHaveClass(/active/);
  await expect(page.locator('.terminal-loading')).toBeHidden();
  const terminalInput = page.locator('.xterm-helper-textarea:visible');
  await expect(terminalInput).toBeFocused();
  await add.click();
  await expect(terminalInput).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(terminalInput).toBeFocused();
  await pm.click();
  await expect(page.locator('.pm-panel')).toBeVisible();
});

test('tab and add menus stay inside the Electron viewport', async ({ shelfApp: { page } }) => {
  await page.setViewportSize({ width: 520, height: 200 });
  const menu = page.locator('.tab-bar .context-menu');
  const tabs = page.locator('.tab-bar .tab');
  await tabs.last().scrollIntoViewIfNeeded();
  await tabs.last().click({ button: 'right' });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  // Fill the viewport with tabs and open the add menu beside the right edge.
  await page.locator('.tab-add').click({ button: 'right' });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await menu.getByRole('button', { name: 'Terminal', exact: true }).click();
  await expect(tabs).toHaveCount(9);
  await expect(page.locator('.xterm-helper-textarea:focus')).toHaveCount(1);
  await expect(page.locator('.tab-add')).toBeDisabled();
  await expect(page.locator('.tab-add')).toHaveAttribute('title', 'Tab limit reached (9)');
  await page.locator('.tab-add').evaluate(button => button.click());
  await expect(menu).toHaveCount(0);
});
