import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import { SSH_CONNECT_FAILURE } from '../src/shared/ssh-connect-failure';
import { IPC } from '../src/shared/ipc-channels';
import { getTheme } from '../src/renderer/themes';
import { connectToProject, expect, openAgentTab, projectContents, test } from './helpers';

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });

function nativeViews(app: ElectronApplication) {
  return app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().map(win => ({
    id: win.id,
    layers: win.contentView.children.length,
  })));
}

for (const { trigger, theme, fail } of [
  { trigger: 'click', theme: 'catppuccin-mocha', fail: false },
  { trigger: 'Enter', theme: 'catppuccin-latte', fail: true },
] as const) {
  test(`shows Connecting immediately on ${trigger} and clears it after ${fail ? 'failure' : 'success'}`, async ({ shelfApp: { app, page, userDataDir } }, testInfo) => {
    const name = 'SSH Workspace';
    await page.evaluate(async ({ cwd, name, theme }) => {
      const settings = await window.shelfApi.settings.load();
      await window.shelfApi.settings.save({ ...settings, themeName: theme });
      await window.shelfApi.project.add({ name, cwd, connection: { type: 'ssh', host: 'localhost', port: 22, user: 'fixture' },
        maxTabs: 5, defaultTabs: [{ name: 'Startup', kind: 'web' }] });
    }, { cwd: userDataDir, name, theme });
    await page.reload();
    await expect(page.locator('html')).toHaveCSS('--bg', getTheme(theme).ui.bg);
    const initialViews = await nativeViews(app);
    expect(initialViews).toHaveLength(1);

    const fixture = await app.evaluateHandle(({ ipcMain }, { connect, reason, fail }) => {
      let calls = 0;
      let release = () => {};
      const waiting = new Promise<void>(resolve => { release = resolve; });
      ipcMain.removeHandler(connect);
      ipcMain.handle(connect, async () => {
        calls++;
        await waiting;
        if (fail && calls === 1) throw new Error(reason);
      });
      return { release, calls: () => calls };
    }, { connect: IPC.CONNECTOR_ESTABLISH, reason: SSH_CONNECT_FAILURE.AUTHENTICATION, fail });

    const row = page.getByRole('group', { name, exact: true });
    await row.click();
    const prompt = page.getByText(`Click or press Enter to connect to ${name}`);
    if (trigger === 'click') await prompt.click();
    else await prompt.press('Enter');

    const status = page.getByRole('status').filter({ hasText: `Connecting to ${name}...` });
    await expect(status).toBeVisible({ timeout: 1_000 });
    await expect(status).toHaveAttribute('aria-live', 'polite');
    await expect(prompt).toBeHidden();
    await status.click();
    await page.keyboard.press('Enter');
    await page.screenshot({ path: testInfo.outputPath(`connecting-${theme}.png`) });
    await row.click({ button: 'right' });
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    expect(await fixture.evaluate(state => state.calls())).toBe(1);

    await fixture.evaluate(state => state.release());
    await expect(status).toBeHidden();
    if (fail) {
      await expect(page.getByLabel('SSH password')).toBeVisible();
      await page.getByLabel('SSH password').fill('fixture');
      await page.locator('.ssh-project-connect-error').getByRole('button', { name: 'Connect' }).click();
    }
    await expect(page.locator('.tab-bar .tab')).toHaveCount(1);
    await expect(status).toBeHidden();
    await expect(prompt).toBeHidden();
    expect(await fixture.evaluate(state => state.calls())).toBe(fail ? 2 : 1);
    expect(await nativeViews(app)).toEqual(initialViews);
  });
}

test('switching to a disconnected project fills the shell and hides the previous tab in the same document', async ({ shelfApp: { app, page, userDataDir } }) => {
  const names = ['Connected Project', 'Disconnected Project'];
  const projects = names.map(name => ({ name, cwd: path.join(userDataDir, name) }));
  for (const project of projects) mkdirSync(project.cwd);
  await page.evaluate(async projects => {
    for (const project of projects) {
      await window.shelfApi.project.add({ ...project, connection: { type: 'local' }, maxTabs: 5 });
    }
  }, projects);
  await page.reload();
  const initialViews = await nativeViews(app);
  expect(initialViews).toHaveLength(1);
  const connected = page.getByRole('group', { name: names[0], exact: true });
  await connected.click();
  const project = await connectToProject(page);
  expect(project).toBe(page);
  const terminal = page.locator('.terminal-container');
  await expect(terminal).toBeVisible();
  await page.getByRole('group', { name: names[1], exact: true }).click();
  await expect(terminal).toBeHidden();
  await expect(page.locator('.tab-add')).toBeVisible();
  await expect(page.locator('.connect-prompt strong')).toHaveText(names[1]);
  const geometry = await page.locator('.terminal-section').evaluate(section => {
    const bounds = section.getBoundingClientRect();
    const tabs = section.querySelector('.tab-bar')!.getBoundingClientRect();
    const prompt = section.querySelector('.connect-prompt')!.getBoundingClientRect();
    const promptText = section.querySelector('.connect-prompt strong')!.getBoundingClientRect();
    return {
      tabTopGap: Math.round(tabs.top - bounds.top),
      promptTopGap: Math.round(prompt.top - tabs.bottom),
      promptBottomGap: Math.round(bounds.bottom - prompt.bottom),
      promptTextCenterOffset: Math.round((promptText.top + promptText.bottom - tabs.bottom - bounds.bottom) / 2),
    };
  });
  expect(geometry).toEqual({ tabTopGap: 0, promptTopGap: 0, promptBottomGap: 0, promptTextCenterOffset: 0 });

  await connected.click();
  await expect(terminal).toBeVisible();
  expect(await nativeViews(app)).toEqual(initialViews);
  await expect(project.locator('.tab-bar .tab.active')).toBeVisible();
});

test('reactivation returns input to the original Project pane and composer caret', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  test.skip(process.platform !== 'darwin', 'Replays the macOS Electron focus event order');
  await shell.evaluate(async cwd => {
    await window.shelfApi.project.add({ name: 'Reactivation', cwd, connection: { type: 'local' }, maxTabs: 5 });
  }, userDataDir);
  await shell.reload();
  await shell.locator('.sidebar-item').click();
  const project = await connectToProject(shell);
  expect(project).toBe(shell);
  const contents = await projectContents(app, project);
  const contentsId = await contents.evaluate(contents => contents.id);
  const simulateActivation = () => app.evaluate(({ BrowserWindow, webContents }, id) => {
    const shellWindow = BrowserWindow.fromWebContents(webContents.fromId(id)!)!;
    const contents = shellWindow.webContents;
    const getFocused = webContents.getFocusedWebContents;
    try {
      webContents.getFocusedWebContents = () => null;
      contents.emit('blur');
      shellWindow.emit('blur');
      webContents.getFocusedWebContents = () => contents;
      contents.emit('focus');
      shellWindow.emit('focus');
    } finally {
      webContents.getFocusedWebContents = getFocused;
    }
  }, contentsId);

  const inputs = await app.evaluateHandle(({ ipcMain }, channel) => {
    const received: { tabId: string; data: string }[] = [];
    ipcMain.on(channel, (_event, input: { tabId: string; data: string }) => received.push(input));
    return received;
  }, IPC.PTY_INPUT);
  const recipients = (key: string) => inputs.evaluate((received, data) => received.filter(input => input.data === data).map(input => input.tabId), key);

  await project.keyboard.press('Meta+Shift+\\');
  await project.locator('.tab-bar .tab').first().click();
  const terminals = project.locator('.split-pane .xterm-helper-textarea');
  await expect(terminals).toHaveCount(2);
  for (const [index, before, after] of [[0, 'a', 'x'], [1, 'b', 'y']] as const) {
    const terminal = terminals.nth(index);
    await terminal.focus();
    await project.keyboard.type(before);
    await expect.poll(() => recipients(before)).toHaveLength(1);
    await simulateActivation();
    await expect(terminal).toBeFocused();
    await project.keyboard.type(after);
    await expect.poll(() => recipients(after)).toEqual(await recipients(before));
  }
  expect(await recipients('a')).not.toEqual(await recipients('b'));

  await openAgentTab(project);
  const composer = project.locator('.agent-textarea:visible');
  await composer.fill('stay here');
  await composer.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(8, 8));
  await simulateActivation();
  await expect(composer).toBeFocused();
  await project.keyboard.type('!');
  await expect(composer).toHaveValue('stay her!e');
  expect(await composer.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(9);

  await project.keyboard.press('Meta+n');
  const modal = project.locator('.quick-note-overlay');
  const note = modal.getByRole('textbox');
  await expect(note).toBeFocused();
  await simulateActivation();
  await note.press('x');
  await expect(note).toHaveValue('x');
  await project.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await simulateActivation();
  await expect(composer).toBeFocused();
  expect(await composer.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(9);
});
