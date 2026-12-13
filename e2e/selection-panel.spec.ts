import { AUTHORIZATION_IPC, type AuthorizationRequest } from '../src/shared/authorization';
import fs from 'node:fs';
import path from 'node:path';
import { IPC } from '../src/shared/ipc-channels';
import { connectToProject, projectContents, test, expect, openAgentTab, globalRequestPanel, modalDismissed } from './helpers';

test.use({ homeProjectDirectories: false });

test('DecisionPanel shows effort descriptions and resets the cursor when changing controls', async ({
  shelfApp: { app, page: shell, userDataDir },
}) => {
  const cwd = path.join(userDataDir, 'selection-workspace');
  fs.mkdirSync(cwd);
  await shell.evaluate(cwd => window.shelfApi.project.add({
    name: 'Selection fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), cwd);
  await shell.reload();
  await shell.locator('.sidebar-item', { hasText: 'Selection fixture' }).click();
  const page = await connectToProject(shell);

  await app.evaluate(({ ipcMain }, channel) => {
    const original = (ipcMain as any)._invokeHandlers.get(channel);
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (event, payload) => {
      Object.assign(globalThis, { selectionFixtureTabId: payload.tabId });
      return original(event, payload);
    });
  }, IPC.AGENT_INIT);
  await openAgentTab(page);
  await expect(page.locator('.agent-status-bar:visible').getByText('ask', { exact: true })).toBeVisible();
  await (await projectContents(app, page)).evaluate((contents, channel) => {
    const tabId = (globalThis as typeof globalThis & { selectionFixtureTabId: string }).selectionFixtureTabId;
    contents.send(channel, tabId, {
      currentModel: 'fake-model',
      models: [
        { value: 'fake-model', displayName: 'fake-model' },
        { value: 'fake-model-pro', displayName: 'fake-model-pro' },
      ],
      effortLevels: [
        { value: 'low', displayName: 'low' },
        { value: 'medium', displayName: 'medium', description: 'Balance speed and reasoning.' },
        { value: 'high', displayName: 'high' },
      ],
      permissionModes: [],
    });
  }, IPC.AGENT_CAPABILITIES);

  const effort = page.locator('.agent-status-interactive:visible', { hasText: 'effort:' });
  const model = page.getByRole('button', { name: 'fake-model', exact: true });
  const effortPanel = page.getByRole('group', { name: 'Select effort' });
  const modelPanel = page.getByRole('group', { name: 'Select model' });
  const selected = '.agent-perm-option.selected';
  const composer = page.locator('.agent-textarea:visible');
  await composer.focus();
  await effort.click();
  await expect(composer).toBeFocused();
  await expect.soft(effortPanel.locator(selected).getByText('Balance speed and reasoning.')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(effortPanel.locator(selected)).toContainText('high');

  await model.click();
  await expect.soft(modelPanel.locator(selected)).toContainText('fake-model');
  await expect.soft(composer).toBeFocused();
  await effort.click();
  await expect.soft(effortPanel.locator(selected)).toContainText('medium');
  await page.keyboard.press('Escape');
  await expect(effortPanel).toBeHidden();
  await expect(page.locator('.agent-textarea:visible')).toBeFocused();
  await expect(effort).toContainText('medium');
  await expect(model).toHaveText('fake-model');

  const tabs = page.locator('.tab-bar .tab');
  const originalTab = tabs.nth(await tabs.count() - 1);
  await openAgentTab(page);
  await expect(composer).toBeEnabled();
  await originalTab.click();
  await model.click();
  await expect(modelPanel.locator(selected)).toBeVisible();
  await expect(composer).toBeFocused();
  await tabs.last().click();
  await expect(composer).toBeFocused();
  await originalTab.click();
  await expect(modelPanel).toHaveCount(0);
  await expect(composer).toBeFocused();
});

for (const { name, kind, resolveChannel, defaultLabel, defaultDecision } of [
  { name: 'WebPermission', kind: 'web-fetch' as const, resolveChannel: IPC.WEB_PERMISSION_RESOLVE,
    defaultLabel: 'Allow once', defaultDecision: 'once' },
  { name: 'BrowserOpen', kind: 'browser-open' as const, resolveChannel: IPC.WEB_BROWSER_OPEN_RESOLVE,
    defaultLabel: 'Open', defaultDecision: 'open' },
]) {
  test(`${name} gives the next queued request its own default and waits for fresh confirmation`, async ({
    shelfApp: { app, page, userDataDir },
  }) => {
    const { id: projectId } = await page.evaluate(cwd => window.shelfApi.project.add({
      name: 'Prompt fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
    }), userDataDir);
    await page.reload();
    await expect(page.locator('.sidebar-item', { hasText: 'Prompt fixture' })).toBeVisible();

    await app.evaluate(({ BrowserWindow, ipcMain }, { projectId, kind, resolveChannel, auth }) => {
      const submissions: { requestId: string; decision: string }[] = [];
      Object.assign(globalThis, { selectionFixtureSubmissions: submissions });
      const shell = BrowserWindow.getAllWindows()[0].webContents;
      let requests = ['first', 'next'].map(requestId => {
        const origin = `https://${requestId}.example.invalid`;
        const meta = { projectId, origin, method: 'GET', url: `${origin}/login`, registrableDomain: null };
        return { requestId, kind, projectId, meta, expiresAt: Date.now() + 300_000 } as AuthorizationRequest;
      });
      ipcMain.removeHandler(auth.current);
      ipcMain.handle(auth.current, () => requests);
      ipcMain.removeHandler(resolveChannel);
      ipcMain.handle(resolveChannel, (_event, payload) => {
        submissions.push(payload);
        requests = requests.filter(item => item.requestId !== payload.requestId);
        shell.send(auth.changed);
      });
      shell.send(auth.changed);
    }, { projectId, kind, resolveChannel, auth: AUTHORIZATION_IPC });

    const submissions = () => app.evaluate(() => (globalThis as typeof globalThis & {
      selectionFixtureSubmissions: { requestId: string; decision: string }[];
    }).selectionFixtureSubmissions);
    const popup = await globalRequestPanel(page);
    const selected = popup.locator('.agent-perm-option.selected');
    await expect(popup).toContainText('https://first.example.invalid');
    await expect(selected).toHaveText(`▶${defaultLabel}`);
    await page.keyboard.press('ArrowUp');
    await expect(selected).toContainText('Deny');
    expect(await submissions()).toEqual([]);
    await page.keyboard.down('Enter');
    try {
      await expect(popup).toContainText('https://next.example.invalid');
      await expect.soft(selected).toHaveText(`▶${defaultLabel}`);
      expect(await submissions()).toEqual([{ requestId: 'first', decision: 'deny' }]);
      await page.keyboard.down('Enter');
      await expect(popup).toBeVisible();
      expect(await submissions()).toEqual([{ requestId: 'first', decision: 'deny' }]);
    } finally {
      await page.keyboard.up('Enter');
    }
    await page.keyboard.press('Enter');
    await modalDismissed(popup);
    await expect.poll(submissions).toEqual([
      { requestId: 'first', decision: 'deny' },
      { requestId: 'next', decision: defaultDecision },
    ]);
    await expect(page.locator('.connect-prompt')).toBeVisible();
    await expect(page.locator('.tab-bar .tab')).toHaveCount(0);
  });
}
