import { connectToProject, test, expect } from './helpers';
import { IPC } from '../src/shared/ipc-channels';

test.use({ homeProjectDirectories: false });

test('Web toolbar and footer actions fit after narrowing the native window', async ({ shelfApp: { app, page: shell, userDataDir } }, info) => {
  await shell.evaluate(async cwd => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, showMemoryUsage: true });
    await window.shelfApi.project.add({
      name: 'Shell layout', cwd, connection: { type: 'local' }, maxTabs: 5,
    });
  }, userDataDir);
  await shell.reload();
  await shell.locator('.sidebar-item', { hasText: 'Shell layout' }).click();

  const page = await connectToProject(shell);
  await page.locator('.tab-add').click();
  await page.locator('.context-menu-item', { hasText: 'Web' }).click();

  const win = await app.browserWindow(shell);
  await win.evaluate((window, channel) => {
    window.webContents.send(channel, { state: 'downloading', version: '99.0.0', percent: 50 });
  }, IPC.UPDATE_STATUS);

  const toolbar = page.locator('.web-tab-toolbar');
  const address = toolbar.getByRole('textbox');
  const footer = shell.locator('.bottom-bar');
  const controls = footer.locator('.right-tab-btn');
  const path = footer.locator('.bottom-bar-path');
  await expect(footer.locator('.bottom-bar-memory')).toBeVisible();
  await expect(footer.locator('.bottom-bar-update-progress')).toBeVisible();

  for (const requestedWidth of [1000, 600, 421, 400, 320]) {
    const width = await win.evaluate((window, requested) => {
      window.setContentSize(requested, 700);
      return window.getContentSize()[0];
    }, requestedWidth);
    await expect.poll(() => shell.evaluate(() => innerWidth)).toBe(width);

    await expect.soft(toolbar).toBeInViewport({ ratio: 1 });
    expect.soft(await toolbar.evaluate(el => el.scrollWidth - el.clientWidth), `Web toolbar at ${width}px`).toBeLessThanOrEqual(1);
    await expect.soft(address).toBeInViewport({ ratio: 1, timeout: 1000 });
    expect.soft((await address.boundingBox())!.width).toBeGreaterThanOrEqual(64);
    for (const nav of await toolbar.getByRole('button').all()) {
      await expect.soft(nav).toBeInViewport({ ratio: 1, timeout: 1000 });
    }
    await expect.soft(footer.locator('.bottom-bar-update-progress')).toBeInViewport({ ratio: 1, timeout: 1000 });
    expect.soft(await footer.evaluate(el => el.scrollWidth - el.clientWidth), `Footer at ${width}px`).toBeLessThanOrEqual(1);
    for (const control of await controls.all()) {
      await expect.soft(control).toBeInViewport({ ratio: 1, timeout: 1000 });
    }
    await expect(footer.locator('.bottom-bar-memory-app')).toBeInViewport({ ratio: 1 });
    await expect(footer.locator('.bottom-bar-memory-agents')).toBeInViewport({ ratio: 1 });
  }
  await footer.screenshot({ path: info.outputPath('narrow-search-bottom-bar.png') });

  await expect.poll(() => path.evaluate(element => ({
    ellipsis: getComputedStyle(element).textOverflow,
    truncated: element.scrollWidth > element.clientWidth,
  }))).toEqual({ ellipsis: 'ellipsis', truncated: true });

  await address.fill('https://example.test/');
  await expect(address).toBeFocused();
  await expect(address).toHaveValue('https://example.test/');
  await controls.filter({ hasText: 'Dev Tools' }).click();
  await expect(controls.filter({ hasText: 'Dev Tools' })).toHaveClass(/active/);
});

test('memory display follows saved settings and hydrates after reload', async ({ shelfApp: { page } }) => {
  const appMemory = page.locator('.bottom-bar-memory-app');
  const numericMemory = /App \d+(?:\.\d+)? (?:MiB|GiB)/;
  const setMemoryVisibility = (showMemoryUsage: boolean) => page.evaluate(async enabled => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, showMemoryUsage: enabled });
  }, showMemoryUsage);

  await setMemoryVisibility(false);
  await expect(appMemory).toHaveCount(0);
  expect(await page.evaluate(() => window.shelfApi.agent.getMemoryUsage())).toBeNull();

  await setMemoryVisibility(true);
  await expect(appMemory).toHaveText(numericMemory, { timeout: 5000 });

  await page.reload();
  await expect(appMemory).toHaveText(numericMemory, { timeout: 5000 });

  await setMemoryVisibility(false);
  await expect(appMemory).toHaveCount(0);
  expect(await page.evaluate(() => window.shelfApi.agent.getMemoryUsage())).toBeNull();

  await setMemoryVisibility(true);
  await expect(appMemory).toHaveText(numericMemory, { timeout: 5000 });
});
