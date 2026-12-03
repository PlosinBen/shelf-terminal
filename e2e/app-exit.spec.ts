import { test, expect, connectToProject, openAgentTab, sendAgentPrompt } from './helpers';
import { type ElectronApplication, type Page } from '@playwright/test';
import { launchElectron } from './launch-electron';
import path from 'node:path';
import { IPC } from '../src/shared/ipc-channels';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

async function setup(shell: Page) {
  await shell.locator('.sidebar-btn', { hasText: '+' }).click();
  await shell.locator('.conn-btn-next').click();
  await expect(shell.locator('.fp-browser-path')).toContainText('/');
  await shell.keyboard.press(`${modifier}+Enter`);
  await expect(shell.locator('.folder-picker-overlay')).not.toBeVisible();
  const page = await connectToProject(shell);
  await openAgentTab(page);
  await page.locator('.tab-bar .tab').last().click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Save to Default', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.shelfApi.project.getAll()))[0].defaultTabs.length).toBe(2);
  return page;
}

async function quit(app: ElectronApplication, windowClose = false) {
  const closed = app.waitForEvent('close');
  await app.evaluate(({ app, BrowserWindow }, closeWindow) => {
    if (closeWindow) BrowserWindow.getAllWindows()[0].close();
    else app.quit();
  }, windowClose);
  await closed;
}

async function restored(userDataDir: string, verify: (page: Page) => Promise<void>) {
  const app = await launchElectron({ args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`], env: { ...process.env, NODE_ENV: 'test', SHELF_TEST_MODE: '1' } });
  try {
    const shell = await app.firstWindow();
    await shell.waitForSelector('.app');
    await shell.locator('.sidebar-item').first().click();
    const page = await connectToProject(shell);
    await page.locator('.tab-bar .tab').nth(1).click();
    await verify(page);
  } finally { await app.close(); }
}

test('Quit can finish while a new project renderer is still loading', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  await shell.evaluate(cwd => window.shelfApi.project.add({
    name: 'Starting project', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await shell.reload();
  await shell.getByRole('group', { name: 'Starting project', exact: true }).click();
  await app.evaluate(({ app }) => {
    const testState = globalThis as typeof globalThis & { releaseProjectLoad?: () => void };
    app.on('web-contents-created', (_event, contents) => {
      const load = contents.loadURL.bind(contents);
      contents.loadURL = (url, options) => {
        if (!new URL(url).searchParams.has('projectWindow')) return load(url, options);
        return new Promise<void>((resolve, reject) => {
          testState.releaseProjectLoad = () => { void load(url, options).then(resolve, reject); };
        });
      };
    });
  });
  await shell.locator('.connect-prompt').click();
  await expect.poll(() => app.evaluate(() => (
    typeof (globalThis as typeof globalThis & { releaseProjectLoad?: () => void }).releaseProjectLoad
  ))).toBe('function');
  try {
    await Promise.all([
      app.waitForEvent('close', { timeout: 5_000 }),
      app.evaluate(({ app }) => app.quit()),
    ]);
  } catch (error) {
    await app.evaluate(() => (globalThis as typeof globalThis & { releaseProjectLoad?: () => void }).releaseProjectLoad?.());
    throw error;
  }
});

test('Quit persists recent messages without waiting for the history throttle', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  const page = await setup(shell);
  await sendAgentPrompt(page, 'text:immediate-quit-history');
  await expect(page.locator('.agent-msg:visible').last()).toContainText('immediate-quit-history');
  // No five-second sleep or durable-history polling: exit itself owns the flush.
  await quit(app);
  await restored(userDataDir, async next => {
    await expect(next.locator('.agent-msg:visible', { hasText: 'immediate-quit-history' }).last()).toBeVisible();
  });
});

test('window close snapshots an active stream as interrupted without waiting for the model', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  const page = await setup(shell);
  await sendAgentPrompt(page, 'chunk:partial-before-close|delay:60000');
  await expect(page.locator('.agent-msg:visible', { hasText: 'partial-before-close' }).last()).toBeVisible();
  await expect(page.locator('.agent-status-label:visible')).not.toHaveText('idle');
  await quit(app, true);
  await restored(userDataDir, async next => {
    const reply = next.locator('.agent-msg-reply:visible', { hasText: 'partial-before-close' });
    await expect(reply).toContainText('Interrupted when Shelf exited');
    await expect(reply.locator('.agent-cursor')).toHaveCount(0);
  });
});

test('cancel after save failure keeps the same View usable and retains retry data', async ({ shelfApp: { app, page: shell } }) => {
  const page = await setup(shell);
  await shell.locator('.sidebar-item.active').click({ button: 'right' });
  await shell.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
  await expect(shell.getByRole('button', { name: 'Go to Project Window' })).toBeVisible();
  await sendAgentPrompt(page, 'chunk:before-cancel|delay:2500|text:continued-after-cancel');
  await expect(page.locator('.agent-msg:visible').last()).toContainText('before-cancel');
  await app.evaluate(({ dialog }) => {
    (globalThis as any).__exitPrompts = 0;
    (dialog as any).showMessageBox = async (options: { title?: string; defaultId?: number }) => {
      if (options.title === 'Could not save Agent history') {
        (globalThis as any).__exitPrompts++;
        if (options.defaultId !== 0) throw new Error('Exit failure must default to cancellation');
      }
      return { response: 0, checkboxChecked: false };
    };
  });
  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction;
    (window as any).__restoreExitWrites = () => { IDBDatabase.prototype.transaction = original; };
    IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>) {
      if (this.name === 'shelf-agent-history' && args[1] === 'readwrite') throw new Error('simulated exit save failure');
      return original.apply(this, args);
    };
  });
  try {
    await app.evaluate(({ app }) => app.quit());
    await expect.poll(() => app.evaluate(() => (globalThis as any).__exitPrompts)).toBe(1);
  } finally { await page.evaluate(() => (window as any).__restoreExitWrites()); }
  await expect(page.locator('.app-exit-overlay')).toHaveCount(0);
  await expect(shell.getByRole('button', { name: 'Go to Project Window' })).toBeVisible();
  await expect(page.locator('.tab-bar .tab')).toHaveCount(2);
  await expect(page.locator('.agent-msg-reply:visible', { hasText: 'continued-after-cancel' }).last()).toBeVisible();
  await sendAgentPrompt(page, 'text:usable-after-cancel');
  await expect(page.locator('.agent-msg-reply:visible', { hasText: 'usable-after-cancel' }).last()).toBeVisible();
  await expect(page.locator('.agent-msg:visible', { hasText: 'before-cancel' }).last()).toBeVisible();
});

test('Retry performs a new save and only then permits Quit', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  const page = await setup(shell);
  await sendAgentPrompt(page, 'text:retry-exit-history');
  await expect(page.locator('.agent-msg:visible').last()).toContainText('retry-exit-history');
  await app.evaluate(({ dialog }) => {
    (dialog as any).showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction;
    let fail = true;
    IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>) {
      if (fail && this.name === 'shelf-agent-history' && args[1] === 'readwrite') {
        fail = false;
        throw new Error('simulated transient exit save failure');
      }
      return original.apply(this, args);
    };
  });
  await quit(app);
  await restored(userDataDir, async next => {
    await expect(next.locator('.agent-msg:visible', { hasText: 'retry-exit-history' }).last()).toBeVisible();
  });
});

test('missing renderer acknowledgement defaults to Cancel and requires explicit Exit anyway', async ({ shelfApp: { app, page: shell } }) => {
  test.setTimeout(60_000);
  const page = await setup(shell);
  await app.evaluate(({ ipcMain, dialog }, channel) => {
    ipcMain.removeAllListeners(channel);
    (globalThis as any).__exitTimeoutPrompts = 0;
    (dialog as any).showMessageBox = async (options: { title?: string; buttons?: string[]; defaultId?: number; detail?: string }) => {
      if (options.title !== 'Could not save Agent history') throw new Error('Unexpected dialog');
      if (options.defaultId !== 0 || options.buttons?.[2] !== 'Exit anyway' || !options.detail?.includes('may lose unsaved content')) throw new Error('Missing explicit loss warning');
      (globalThis as any).__exitTimeoutPrompts++;
      return { response: (globalThis as any).__exitTimeoutPrompts === 1 ? 0 : 2, checkboxChecked: false };
    };
  }, IPC.APP_EXIT_RESULT);
  await app.evaluate(({ app }) => app.quit());
  await expect.poll(() => app.evaluate(() => (globalThis as any).__exitTimeoutPrompts), { timeout: 15_000 }).toBe(1);
  await expect(page.locator('.app-exit-overlay')).toHaveCount(0);
  await expect(page.locator('.agent-view:visible')).toBeVisible();
  await quit(app);
});
