import { test, expect } from './helpers';
import { IPC } from '../src/shared/ipc-channels';
import type { UpdateStatus } from '../src/shared/types';

test.use({ homeProjectDirectories: false });

test('footer distinguishes update states and sends only explicit actions in a narrow window', async ({ shelfApp: { app, page } }) => {
  type FixtureGlobal = typeof globalThis & { updateActions: string[] };
  await app.evaluate(({ ipcMain, BrowserWindow }, channels) => {
    const actions: string[] = [];
    (globalThis as FixtureGlobal).updateActions = actions;
    for (const channel of channels) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => { actions.push(channel); });
    }
    BrowserWindow.getAllWindows()[0].setContentSize(320, 700);
  }, [IPC.UPDATE_CHECK, IPC.UPDATE_DOWNLOAD, IPC.UPDATE_INSTALL]);

  const win = await app.browserWindow(page);
  const publish = (status: UpdateStatus) => win.evaluate((window, { channel, status }) => {
    window.webContents.send(channel, status);
  }, { channel: IPC.UPDATE_STATUS, status });
  const footer = page.locator('.bottom-bar');
  const action = async (name: string) => {
    const button = footer.getByRole('button', { name, exact: true });
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect(button).toHaveJSProperty('tabIndex', -1);
    await button.click();
  };

  await footer.getByRole('button', { name: 'Projects', exact: true }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(footer.getByRole('button', { name: 'Check for updates' })).not.toBeFocused();
  await action('Check for updates');
  await publish({ state: 'checking' });
  await expect(footer.getByText('Checking…', { exact: true })).toBeVisible();
  await expect(footer.getByRole('button', { name: 'Checking for updates' })).toBeDisabled();
  await publish({ state: 'latest' });
  await expect(footer.getByText('Up to date', { exact: true })).toBeVisible();
  await action('Check for updates');
  await publish({ state: 'check-failed' });
  await expect(footer.getByText('Check failed', { exact: true })).toBeVisible();
  await action('Retry update check');

  await publish({ state: 'available', version: '99.0.0' });
  await action('Download v99.0.0');
  await publish({ state: 'downloading', version: '99.0.0', percent: 50, transferred: 10, total: 20 });
  const progress = footer.getByRole('progressbar', { name: 'Downloading v99.0.0' });
  await expect(progress).toHaveJSProperty('value', 50);
  await expect(footer.getByText('50%', { exact: true })).toBeVisible();

  await publish({ state: 'downloaded', version: '99.0.0' });
  const actions = () => app.evaluate(() => (globalThis as FixtureGlobal).updateActions);
  await expect.poll(actions).toEqual([IPC.UPDATE_CHECK, IPC.UPDATE_CHECK, IPC.UPDATE_CHECK, IPC.UPDATE_DOWNLOAD]);
  await action('Install v99.0.0');
  await expect.poll(actions).toEqual([IPC.UPDATE_CHECK, IPC.UPDATE_CHECK, IPC.UPDATE_CHECK, IPC.UPDATE_DOWNLOAD, IPC.UPDATE_INSTALL]);
  for (const control of await footer.locator('.right-tab-btn').all()) {
    await expect(control).toBeInViewport({ ratio: 1 });
  }
});
