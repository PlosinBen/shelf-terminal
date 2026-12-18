import type { ElectronApplication, Page } from '@playwright/test';
import { IPC } from '../src/shared/ipc-channels';
import { connectToProject, expect, openAgentTab, projectContents, sendAgentPrompt, test } from './helpers';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

test.use({ homeProjectDirectories: false, electronActivation: 'native' });
test.skip(
  process.platform === 'darwin' && process.env.SHELF_E2E_NATIVE_FOCUS !== '1',
  'Set SHELF_E2E_NATIVE_FOCUS=1 to allow the app to take macOS foreground focus',
);

async function connectProject(shell: Page, cwd: string) {
  await shell.evaluate(async (directory) => {
    await window.shelfApi.project.add({
      name: 'Window Focus', cwd: directory, connection: { type: 'local' }, maxTabs: 5,
    });
  }, cwd);
  await shell.reload();
  await shell.locator('.sidebar-item').click();
  return connectToProject(shell);
}

async function showWindow(app: ElectronApplication, shell: Page) {
  const window = await app.browserWindow(shell);
  await window.evaluate((win) => {
    win.show();
    win.focus();
  });
  // macOS can show the window while leaving a different app active.
  if (process.platform === 'darwin') {
    await app.evaluate(({ app: electronApp }) => electronApp.focus({ steal: true }));
  }
}

async function useNativeWindowFocus(app: ElectronApplication, shell: Page, page: Page) {
  // Playwright keeps the document focused by default, even when its native
  // window is hidden. Let Chromium report Electron's actual focus changes.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  await showWindow(app, shell);
  if (page !== shell) {
    await (await projectContents(app, page)).evaluate(contents => contents.focus());
  }
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
}

async function awayAndBack(app: ElectronApplication, shell: Page, page: Page, whileAway?: () => Promise<void>) {
  const window = await app.browserWindow(shell);
  await window.evaluate((win) => win.hide());
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false);
  await whileAway?.();
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false);
  const returned = await page.evaluateHandle(() => {
    const state = { focused: false };
    window.addEventListener('focus', () => { state.focused = true; }, { once: true });
    return state;
  });
  await showWindow(app, shell);
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
  await expect.poll(() => returned.evaluate(state => state.focused)).toBe(true);
  await returned.dispose();
  // Let the focus event and any deferred application focus handler finish.
  await page.evaluate(() => new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

for (const target of ['Notes', 'composer', 'Command Picker'] as const) {
  test(`window return preserves the ${target} input and caret`, async ({ shelfApp: { app, page: shell, userDataDir } }) => {
    const project = await connectProject(shell, userDataDir);
    const page = target === 'composer' ? project : shell;
    if (target === 'composer') {
      await openAgentTab(page);
      await expect(page.locator('.agent-textarea')).toBeEnabled();
    }
    await useNativeWindowFocus(app, shell, page);

    if (target === 'composer') {
      await page.keyboard.press(`${modifier}+Shift+\\`);
      await page.locator('.tab-bar .tab-agent').click();
    } else if (target === 'Notes') {
      await page.locator('.right-tab-btn', { hasText: 'Notes' }).click();
      await page.getByRole('button', { name: 'New note' }).click();
      await page.getByRole('dialog', { name: 'New note' }).getByRole('button', { name: 'Blank note' }).click();
    } else {
      await page.keyboard.press(`${modifier}+p`);
    }

    const input = page.locator({
      Notes: '.notes-textarea',
      composer: '.agent-textarea',
      'Command Picker': '.command-picker-input',
    }[target]);
    await expect(input).toBeFocused();
    await input.fill('stay here');
    await page.keyboard.press('ArrowLeft');
    await awayAndBack(app, shell, page);
    await page.keyboard.type('!');
    await expect(input).toHaveValue('stay her!e');
    if (target === 'Command Picker') {
      await page.keyboard.press('Escape');
      await expect(input).toBeHidden();
      await expect(project.locator('.xterm-helper-textarea')).toBeFocused();
    }
  });
}

test('window return sends the next key to the previously focused split terminal', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  const page = await connectProject(shell, userDataDir);
  await useNativeWindowFocus(app, shell, page);
  await page.keyboard.press(`${modifier}+Shift+\\`);
  await page.locator('.tab-bar .tab').first().click();
  const terminals = page.locator('.split-pane .xterm-helper-textarea');
  await expect(terminals).toHaveCount(2);
  await expect(terminals.first()).toBeFocused();
  const inputs = await app.evaluateHandle(({ ipcMain }, channel) => {
    const received: { tabId: string; data: string }[] = [];
    ipcMain.on(channel, (_event, input: { tabId: string; data: string }) => received.push(input));
    return received;
  }, IPC.PTY_INPUT);
  const recipients = (data: string) => inputs.evaluate((received, key) =>
    received.filter((input) => input.data === key).map((input) => input.tabId), data);
  for (const pane of [1, 0]) {
    const terminal = terminals.nth(pane);
    await terminal.focus();
    const before = pane === 1 ? 'a' : 'b';
    const after = pane === 1 ? 'c' : 'd';
    await page.keyboard.type(before);
    await expect.poll(() => recipients(before)).toHaveLength(1);
    const expected = await recipients(before);
    await awayAndBack(app, shell, page);
    await page.keyboard.type(after);
    await expect.poll(() => recipients(after)).toEqual(expected);
  }
});

test('window return preserves keyboard input in a native dialog', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  const page = await connectProject(shell, userDataDir);
  await openAgentTab(page);
  await sendAgentPrompt(page, 'text:keep this history');
  await useNativeWindowFocus(app, shell, page);
  const clear = page.getByRole('button', { name: 'Clear History', exact: true });
  await expect(clear).toBeEnabled();
  await page.keyboard.press(`${modifier}+Shift+\\`);
  await page.locator('.tab-bar .tab-agent').click();
  await expect(page.locator('.split-pane .xterm')).toBeVisible();
  await clear.click();

  const dialog = page.getByRole('dialog', { name: 'Clear history?' });
  const cancel = dialog.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeFocused();
  await awayAndBack(app, shell, page);
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.locator('.agent-msg-reply').last()).toContainText('keep this history');
});

test('window return clears unread only on the tab active at the time', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  const page = await connectProject(shell, userDataDir);
  await useNativeWindowFocus(app, shell, page);
  const tabs = page.locator('.tab-bar .tab');
  const inputs = await app.evaluateHandle(({ ipcMain }, channel) => {
    const ids: string[] = [];
    ipcMain.on(channel, (_event, { tabId }: { tabId: string }) => ids.push(tabId));
    return ids;
  }, IPC.PTY_INPUT);
  for (let count = 1; count <= 3; count++) {
    if (count > 1) await page.keyboard.press(`${modifier}+t`);
    await expect(tabs).toHaveCount(count);
    await expect(page.locator('.xterm:visible .xterm-helper-textarea')).toBeFocused();
    await page.keyboard.type('x');
    await expect.poll(() => inputs.evaluate(ids => new Set(ids).size)).toBe(count);
  }

  const [first, second] = [...new Set(await inputs.jsonValue())];
  await awayAndBack(app, shell, page, async () => {
    await (await projectContents(app, page)).evaluate((contents, { channel, ids }) => {
      for (const tabId of ids) contents.send(channel, { tabId, data: '\r\nbackground output\r\n' });
    }, { channel: IPC.PTY_DATA, ids: [first, second] });
    await expect(page.locator('.tab-badge')).toHaveCount(2);
    // Closing the active last tab selects its predecessor without reading it.
    await tabs.last().locator('.tab-close').evaluate(button => button.click());
    await expect(tabs.nth(1)).toHaveClass(/\bactive\b/);
    await expect(tabs.nth(1).locator('.tab-badge')).toBeVisible();
  });
  await expect(tabs.nth(1).locator('.tab-badge')).toHaveCount(0);
  await expect(tabs.first().locator('.tab-badge')).toBeVisible();
});
