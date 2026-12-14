import type { Page } from '@playwright/test';
import { connectToProject, test, expect } from './helpers';

test.use({ homeProjectDirectories: false });

const longName = 'A very long shell name that should remain readable in the tooltip '.repeat(4).trim();

const runtimes = new WeakMap<Page, Page>();
test.beforeEach(async ({ shelfApp: { page, userDataDir } }) => {
  await page.evaluate(async ({ cwd, name }) => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, defaultMaxTabs: 9 });
    await window.shelfApi.project.add({
      name: 'Tab layout', cwd, connection: { type: 'local' }, maxTabs: 9,
      defaultTabs: [{ name, color: '#f9e2af' }, ...Array.from({ length: 7 }, (_, i) => ({ name: `Shell ${i + 2}` }))],
    });
  }, { cwd: userDataDir, name: longName });
  await page.reload();
  await page.locator('.sidebar-item').first().click();
  const runtime = await connectToProject(page);
  runtimes.set(page, runtime);
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(8);
});

test('narrow tab strip keeps controls reachable and preserves terminal focus', async ({ shelfApp: { page: shell } }) => {
  const page = runtimes.get(shell)!;
  await page.setViewportSize({ width: 520, height: 420 });
  const add = page.locator('.tab-add');
  await expect(add).toBeInViewport({ ratio: 1 });
  const label = page.locator('.tab-label').first();
  await expect(label).toHaveAttribute('title', longName);
  expect(await label.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  const last = page.locator('.tab-bar .tab').last();
  const strip = page.locator('.tab-bar .tab-strip');
  // Each background terminal's first output adds an unread badge and widens its tab.
  await expect(strip.locator('.tab:not(.active) .tab-badge')).toHaveCount(7);
  await label.hover();
  const remainingDistance = () => strip.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft);
  const distance = await remainingDistance();
  expect(distance).toBeGreaterThan(0);
  await page.mouse.wheel(Math.ceil(distance), 0);
  // The browser rounds the scroll limit to whole pixels.
  await expect.poll(remainingDistance).toBeLessThanOrEqual(1);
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
});

test('tab and add menus stay inside the Electron viewport', async ({ shelfApp: { page: shell } }) => {
  const page = runtimes.get(shell)!;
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
  await expect(page.locator('.tab-add')).toHaveAccessibleDescription('Tab limit reached (9 of 9 tabs)');
  await page.locator('.tab-add').hover();
  await expect(page.getByRole('tooltip', { name: 'Tab limit reached (9 of 9 tabs)' })).toBeInViewport({ ratio: 1 });
  await page.locator('.tab-add').evaluate(button => button.click());
  await expect(menu).toHaveCount(0);
});

test('keyboard opens project, tab and new tab menus and Escape returns focus', async ({ shelfApp: { page: shell } }) => {
  const page = runtimes.get(shell)!;
  const project = shell.locator('.sidebar-item').first();
  const tab = page.locator('.tab-bar .tab-activate').first();
  const add = page.getByRole('button', { name: 'New tab', exact: true });
  for (const [trigger, key, owner, surface] of [
    [project, 'Shift+F10', '.sidebar', shell],
    [tab, 'Shift+F10', '.tab-bar', page],
    [add, 'Enter', '.tab-bar', page],
  ] as const) {
    await trigger.focus();
    await surface.keyboard.press(key);
    const actions = surface.locator(owner).locator('.context-menu');
    await expect(actions.locator('button:not(:disabled)').first()).toBeFocused();
    await surface.keyboard.press('End');
    await expect(actions.locator('button:not(:disabled)').last()).toBeFocused();
    await surface.keyboard.press('Escape');
    await expect(actions).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
});
