import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WORKTREE_STARTUP_MESSAGE } from '../src/shared/autopilot';
import { IPC } from '../src/shared/ipc-channels';
import { CODEX_WORKER_PERMISSION } from '../src/shared/codex-worker-permission';
import { ANTIGRAVITY_PROVIDER, visibleAgentProviderEntries } from '../src/shared/agent-providers';
import { test, expect } from './helpers';

test.use({ homeProjectDirectories: false });

test('Agent settings save and clear per-provider consultation defaults', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  await page.evaluate(() => Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true }));
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  const openAgentSettings = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await panel.getByRole('tab', { name: 'Agent', exact: true }).click();
  };
  const table = panel.getByRole('table', { name: 'Read-only consultation defaults' });
  const codex = table.getByRole('textbox', { name: 'Codex consultation model' });
  const effort = table.getByRole('textbox', { name: 'Codex consultation effort' });
  const claude = table.getByRole('textbox', { name: 'Claude consultation model' });
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  const persisted = async () => JSON.parse(await readFile(join(userDataDir, 'settings.json'), 'utf8')).settings.consultationDefaults;
  await openAgentSettings();
  await expect(codex).toHaveValue('');
  await expect(effort).toHaveValue('');
  await codex.fill('custom-codex');
  await effort.fill('high');
  await claude.fill('custom-claude');
  await table.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('consultation-defaults.png') });
  await save.click();
  await expect(panel).toBeHidden();
  expect(await persisted()).toEqual({ codex: { model: 'custom-codex', effort: 'high' }, claude: { model: 'custom-claude' } });

  await openAgentSettings();
  await expect(codex).toHaveValue('custom-codex');
  await expect(effort).toHaveValue('high');
  await expect(claude).toHaveValue('custom-claude');
  await codex.clear();
  await effort.fill(' ');
  await save.click();
  await expect(panel).toBeHidden();
  expect(await persisted()).toEqual({ claude: { model: 'custom-claude' } });
  await openAgentSettings();
  await expect(codex).toHaveValue('');
  await expect(effort).toHaveValue('');
});

test('Settings confines Tab and supports keyboard tab selection', async ({ shelfApp: { page } }) => {
  await page.evaluate(() => Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true }));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  const general = dialog.getByRole('tab', { name: 'General' });
  await expect(general).toHaveAttribute('aria-selected', 'true');
  await save.focus();
  await page.keyboard.press('Tab');
  await expect(save).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(save).toBeFocused();
  await general.focus();
  await page.keyboard.press('End');
  const shortcuts = dialog.getByRole('tab', { name: 'Shortcuts' });
  await expect(shortcuts).toBeFocused();
  await expect(shortcuts).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByRole('tabpanel', { name: 'Shortcuts' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Toggle Project List' })).toBeVisible();
});

test('Worktree settings show all product providers and save Antigravity preferences', async ({ shelfApp: { page, userDataDir } }) => {
  await page.evaluate(() => Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true }));
  const panel = page.locator('.settings-panel');
  const openWorktreeSettings = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await panel.getByRole('tab', { name: 'Worktree', exact: true }).click();
  };
  await openWorktreeSettings();
  const table = panel.getByRole('table', { name: 'New Autopilot worker defaults' });
  // The Electron test build enables Vite's internal provider visibility.
  const providers = visibleAgentProviderEntries(true);
  await expect(table.getByRole('rowheader')).toHaveCount(providers.length);
  for (const [, { label }] of providers) {
    await expect(table.getByRole('rowheader', { name: label, exact: true })).toBeVisible();
  }
  const row = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Antigravity', exact: true }) });
  const model = row.getByRole('textbox', { name: 'Antigravity worker model' });
  const effort = row.getByRole('textbox', { name: 'Antigravity worker effort' });
  const codexModel = table.getByRole('textbox', { name: 'Codex worker model' });
  const permission = table.getByRole('combobox', { name: 'Codex worker permission' });
  await expect(table.getByRole('cell', { name: '—', exact: true })).toHaveCount(providers.length - 1);
  await expect(permission).toHaveValue(CODEX_WORKER_PERMISSION.WORKSPACE);
  await permission.selectOption({ label: 'Full Access' });
  await expect(permission).toHaveAccessibleDescription(/newly created Codex workers across this Shelf app.*outside the workspace and to local services/);
  await model.fill('antigravity-model');
  await effort.fill('high');
  await codexModel.fill('codex-model');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel).toBeHidden();

  const savedFile = JSON.parse(await readFile(join(userDataDir, 'settings.json'), 'utf8'));
  expect(savedFile.schemaVersion).toBe(1);
  const persisted = savedFile.settings;
  expect(persisted.workerDefaults).toMatchObject({
    [ANTIGRAVITY_PROVIDER]: { model: 'antigravity-model', effort: 'high' },
    codex: { model: 'codex-model', nativePermission: CODEX_WORKER_PERMISSION.FULL_ACCESS },
  });

  await openWorktreeSettings();
  await expect(model).toHaveValue('antigravity-model');
  await expect(effort).toHaveValue('high');
  await expect(codexModel).toHaveValue('codex-model');
  await expect(permission).toHaveValue(CODEX_WORKER_PERMISSION.FULL_ACCESS);
  await permission.selectOption({ label: 'Workspace' });
  await model.fill('discard-model');
  await effort.clear();
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  await openWorktreeSettings();
  await expect(permission).toHaveValue(CODEX_WORKER_PERMISSION.FULL_ACCESS);
  await expect(model).toHaveValue('antigravity-model');
  await expect(effort).toHaveValue('high');
});

test('Worktree settings use themed controls and fit at normal and narrow widths', async ({ shelfApp: { page } }, testInfo) => {
  await page.evaluate(() => Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true }));
  const openSettings = () => page.getByRole('button', { name: 'Settings', exact: true }).click();
  const panel = page.locator('.settings-panel');
  const worktree = panel.getByRole('tab', { name: 'Worktree', exact: true });
  const enabled = panel.getByRole('checkbox', { name: 'Send automatically when the Agent is ready' });
  const message = panel.getByRole('textbox', { name: 'Default message' });
  const reset = panel.getByRole('button', { name: 'Reset to built-in' });
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  const model = panel.getByRole('textbox', { name: 'Claude worker model', exact: true });
  const effort = panel.getByRole('textbox', { name: 'Claude worker effort', exact: true });

  for (const theme of ['catppuccin-mocha', 'catppuccin-latte']) {
    await page.setViewportSize({ width: 1000, height: 900 });
    await openSettings();
    await panel.locator('.settings-select').first().selectOption(theme);
    await save.click();
    await openSettings();
    const background = await panel.locator('.settings-select').first().evaluate(el => getComputedStyle(el).backgroundColor);
    await worktree.click();
    await panel.screenshot({ path: testInfo.outputPath(`${theme}-normal.png`) });
    await expect(model).toHaveCSS('background-color', background);
    await expect(effort).toHaveCSS('background-color', background);
    await expect(message).toHaveCSS('background-color', background);
    for (const header of ['Provider', 'Model ID', 'Effort', 'Permission']) {
      await expect(panel.getByRole('columnheader', { name: header, exact: true })).toBeVisible();
    }

    for (const width of [1000, 420]) {
      await page.setViewportSize({ width, height: 900 });
      const body = panel.locator('.settings-body');
      const [modelBox, effortBox, checkboxBox, messageBox, resetBox, bodyBox] = await Promise.all(
        [model, effort, enabled, message, reset, body].map(async locator => (await locator.boundingBox())!),
      );
      expect(modelBox.y).toBe(effortBox.y);
      expect(modelBox.x + modelBox.width).toBeLessThan(effortBox.x);
      expect(effortBox.x + effortBox.width).toBeLessThanOrEqual(bodyBox.x + bodyBox.width);
      expect(checkboxBox.y + checkboxBox.height).toBeLessThan(messageBox.y);
      expect(messageBox.width).toBeGreaterThan(bodyBox.width - 50);
      expect(messageBox.y + messageBox.height).toBeLessThan(resetBox.y);
      expect(await body.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(await body.evaluate(el => el.clientWidth));
    }
    await panel.screenshot({ path: testInfo.outputPath(`${theme}-narrow.png`) });
    await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  }

  await openSettings();
  await worktree.click();
  await model.fill('test-model');
  await page.keyboard.press('Tab');
  await expect(effort).toBeFocused();
  await effort.fill('high');
  await enabled.focus();
  await page.keyboard.press('Space');
  await expect(enabled).not.toBeChecked();
  await page.keyboard.press('Tab');
  await expect(message).toBeFocused();
  await message.fill('Custom startup instructions');
  await save.click();

  await openSettings();
  await worktree.click();
  await expect(model).toHaveValue('test-model');
  await expect(effort).toHaveValue('high');
  await expect(enabled).not.toBeChecked();
  await expect(message).toHaveValue('Custom startup instructions');
  await reset.focus();
  await page.keyboard.press('Enter');
  await expect(message).toHaveValue(WORKTREE_STARTUP_MESSAGE);
  await save.click();
  await openSettings();
  await worktree.click();
  await expect(message).toHaveValue(WORKTREE_STARTUP_MESSAGE);
});

test('background sidebar save preserves the open Settings draft and tab', async ({ shelfApp: { page } }) => {
  await page.evaluate(() => Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true }));
  const open = page.getByRole('button', { name: 'Settings', exact: true });
  const panel = page.locator('.settings-panel');
  const worktree = panel.getByRole('tab', { name: 'Worktree', exact: true });
  const model = panel.getByRole('textbox', { name: 'Claude worker model', exact: true });
  await open.click();
  await worktree.click();
  await model.fill('draft-model');

  // Complete a sidebar resize through its document listeners while Settings is open.
  await page.locator('.sidebar-resize-handle').dispatchEvent('mousedown');
  await page.locator('body').dispatchEvent('mouseup', { clientX: 310 });
  await expect.poll(() => page.evaluate(async () => (await window.shelfApi.settings.load()).sidebarWidth)).toBe(310);
  await expect(worktree).toHaveClass(/active/);
  await expect(model).toHaveValue('draft-model');
  await expect(model).toBeFocused();

  await page.evaluate(async () => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, workerDefaults: { claude: { model: 'saved-in-background' } } });
  });
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  await open.click();
  await worktree.click();
  await expect(model).toHaveValue('saved-in-background');
  await expect.poll(() => page.evaluate(async () => (await window.shelfApi.settings.load()).sidebarWidth)).toBe(310);
});

test('Settings saves only submitted fields against updates received during validation', async ({ shelfApp: { app, page, userDataDir } }) => {
  await page.evaluate(async () => {
    Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true });
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({
      ...settings,
      workerDefaults: { claude: { model: 'original-model', effort: 'high' } },
      worktreeStartupText: 'Original startup instructions',
    });
  });

  type ProbeGlobal = typeof globalThis & { releaseSettingsPath?: () => void };
  await app.evaluate(({ ipcMain }, channel) => {
    const original = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers.get(channel)!;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (...args) => {
      await new Promise<void>(resolve => { (globalThis as ProbeGlobal).releaseSettingsPath = resolve; });
      return original(...args);
    });
  }, IPC.CONNECTOR_LIST_DIR);

  const open = page.getByRole('button', { name: 'Settings', exact: true });
  const panel = page.locator('.settings-panel');
  const worktree = panel.getByRole('tab', { name: 'Worktree', exact: true });
  const model = panel.getByRole('textbox', { name: 'Claude worker model', exact: true });
  const effort = panel.getByRole('textbox', { name: 'Claude worker effort', exact: true });
  const save = panel.getByRole('button', { name: 'Save', exact: true });

  await open.click();
  await panel.getByLabel('Default Local Path').fill(userDataDir);
  await worktree.click();
  await expect(model).toHaveValue('original-model');
  await model.fill('submitted-model');
  await effort.clear();
  await panel.getByRole('button', { name: 'Reset to built-in' }).click();
  await panel.getByRole('tab', { name: 'Shortcuts', exact: true }).click();
  await panel.locator('.settings-group').filter({ hasText: 'Quick Note' }).getByRole('button').click();
  await page.keyboard.press('Shift+F8');
  await save.click();
  await expect.poll(() => app.evaluate(() => !!(globalThis as ProbeGlobal).releaseSettingsPath)).toBe(true);

  await page.evaluate(async () => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({
      ...settings,
      defaultMaxTabs: 17,
      keybindings: { ...settings.keybindings, search: 'shift+F9', quickNote: 'shift+F7' },
      workerDefaults: {
        claude: { model: 'background-model', effort: 'low' },
        codex: { model: 'background-codex' },
      },
      worktreeStartupText: 'Background startup instructions',
    });
  });
  await app.evaluate(() => (globalThis as ProbeGlobal).releaseSettingsPath?.());
  await expect(panel).toBeHidden();

  const savedFile = JSON.parse(await readFile(join(userDataDir, 'settings.json'), 'utf8'));
  expect(savedFile.schemaVersion).toBe(1);
  const persisted = savedFile.settings;
  expect(persisted).toMatchObject({
    defaultMaxTabs: 17,
    defaultLocalPath: userDataDir,
    keybindings: { search: 'shift+F9', quickNote: 'shift+F8' },
    workerDefaults: { claude: { model: 'submitted-model' }, codex: { model: 'background-codex' } },
  });
  expect(persisted.workerDefaults.claude).not.toHaveProperty('effort');
  expect(persisted).not.toHaveProperty('worktreeStartupText');

  await open.click();
  await expect(panel.getByLabel('Max Tabs', { exact: true })).toHaveValue('17');
  await worktree.click();
  await expect(model).toHaveValue('submitted-model');
  await expect(effort).toHaveValue('');
  await expect(panel.getByRole('textbox', { name: 'Default message' })).toHaveValue(WORKTREE_STARTUP_MESSAGE);
});

test('Settings brings invalid fields on other tabs into focus without saving', async ({ shelfApp: { page } }) => {
  await page.evaluate(() => Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true }));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const panel = page.locator('.settings-panel');
  const tab = (name: string) => panel.getByRole('tab', { name, exact: true });
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  const idle = panel.getByLabel('Idle Teardown (min)');
  const startup = panel.getByLabel('Default message');

  await tab('Agent').click();
  await idle.fill('');
  await expect(idle).toHaveValue('');
  await tab('General').click();
  await save.click();
  await expect(panel.getByRole('alert')).toContainText('Agent · Idle Teardown (min)');
  await expect(idle).toBeFocused();
  await expect(idle).toHaveAttribute('aria-invalid', 'true');
  await idle.fill('0');

  await tab('Worktree').click();
  await startup.fill('   ');
  await tab('Terminal').click();
  await panel.getByLabel('Font Size').fill('33');
  await save.click();
  await expect(startup).toBeFocused();
  await panel.getByRole('button', { name: 'Reset to built-in', exact: true }).click();
  await save.click();
  const fontSize = panel.getByLabel('Font Size');
  await expect(fontSize).toBeFocused();
  await fontSize.fill('15');
  await save.click();
  await expect(panel).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => (await window.shelfApi.settings.load()).fontSize)).toBe(15);
});

test('Model Catalog keeps Claude custom models editable after removal of PM providers', async ({ shelfApp: { page } }) => {
  await page.evaluate(async () => {
    Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true });
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({
      ...settings,
      providerModels: { ...settings.providerModels, claude: [{ id: 'existing-model', contextWindow: 42000 }] },
    });
  });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const panel = page.locator('.settings-panel');
  await panel.getByRole('tab', { name: 'Model Catalog' }).click();
  const claude = panel.locator('.settings-group').filter({ hasText: /^Claude/ });
  await expect(claude.getByText('existing-model', { exact: true })).toBeVisible();
  await claude.getByRole('button', { name: '+ Add Model' }).click();
  const id = claude.getByLabel('Model ID', { exact: true });
  const context = claude.getByLabel('Context window', { exact: true });
  const add = claude.getByRole('button', { name: 'Add', exact: true });
  const cancel = claude.getByRole('button', { name: 'Cancel', exact: true });
  await id.fill('existing-model');
  await id.press('Enter');
  await expect(id).toBeFocused();
  await expect(claude.getByRole('alert')).toHaveCount(0);
  await claude.getByRole('checkbox', { name: 'Reasoning' }).press('Tab');
  await expect(id).toBeFocused();
  await expect.poll(async () => (await cancel.boundingBox())!.x < (await add.boundingBox())!.x).toBe(true);
  await page.keyboard.press('Tab');
  await expect(context).toBeFocused();
  await cancel.press('Enter');
  await expect(id).toHaveCount(0);
  await claude.getByRole('button', { name: '+ Add Model' }).click();
  await id.fill('my-model');
  await context.fill('');
  await add.click();
  await expect(context).toBeFocused();
  await context.fill('10.5');
  await add.click();
  await expect(context).toHaveAttribute('aria-invalid', 'true');
  await context.fill('64000');
  await add.click();
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => (await window.shelfApi.settings.load()).providerModels?.claude)).toEqual([
    { id: 'existing-model', contextWindow: 42000 },
    { id: 'my-model', contextWindow: 64000 },
  ]);
});
