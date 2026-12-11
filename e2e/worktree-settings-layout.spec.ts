import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WORKTREE_STARTUP_MESSAGE } from '../src/shared/autopilot';
import { IPC } from '../src/shared/ipc-channels';
import { CODEX_WORKER_PERMISSION } from '../src/shared/codex-worker-permission';
import { ANTIGRAVITY_PROVIDER, visibleAgentProviderEntries } from '../src/shared/agent-providers';
import { test, expect, stubLocalFonts } from './helpers';

test.use({ homeProjectDirectories: false });

test('Settings organizes display controls under Appearance', async ({ shelfApp: { page } }, testInfo) => {
  await stubLocalFonts(page, ['Courier']);
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  const sections = panel.locator('.settings-section-title');
  const capture = (name: string) => panel.screenshot({ path: testInfo.outputPath(name), animations: 'disabled' });

  await expect(panel.getByRole('tab')).toHaveText([
    'General', 'Appearance', 'Agent', 'Worktree', 'Model Catalog', 'Web', 'Shortcuts',
  ]);
  await expect(sections).toHaveText(['Project Defaults', 'File Uploads', 'Diagnostics']);
  await capture('settings-general.png');

  await panel.getByRole('tab', { name: 'General', exact: true }).press('ArrowDown');
  const appearance = panel.getByRole('tab', { name: 'Appearance', exact: true });
  await expect(appearance).toBeFocused();
  await expect(appearance).toHaveAttribute('aria-selected', 'true');
  await expect(sections).toHaveText(['Theme & Fonts', 'Terminal', 'Agent Chat']);
  for (const divider of await panel.locator('.settings-divider').all()) {
    await expect(divider).toHaveCSS('height', '1px');
  }
  await expect(panel.locator('#interface-font optgroup option')).toHaveText('Courier');
  await expect(panel.getByLabel('Font Size')).toBeInViewport();
  await capture('settings-appearance-top.png');

  await panel.getByLabel('File Diff', { exact: true }).scrollIntoViewIfNeeded();
  await expect(panel.getByLabel('File Diff', { exact: true })).toBeInViewport();
  await capture('settings-appearance-bottom.png');

  await panel.getByRole('tab', { name: 'Agent', exact: true }).click();
  await expect(sections).toHaveText([
    'History', 'Idle Sessions', 'Agent Profiles', 'Worker Permissions',
  ]);
  await panel.getByRole('tabpanel', { name: 'Agent' }).evaluate(el => { el.scrollTop = 0; });
  await expect(panel.getByText('History', { exact: true })).toBeInViewport();
  await capture('settings-agent.png');
  await panel.getByLabel('Codex sandbox').scrollIntoViewIfNeeded();
  await capture('settings-agent-bottom.png');
});

test('Agent Profiles edit, collapse, persist and remove shared profiles', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  await stubLocalFonts(page, []);
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.evaluate(async () => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({
      ...settings, themeName: 'catppuccin-mocha',
      agentProfiles: [
        { id: 'neon', name: 'gemini-neon', provider: 'antigravity', model: 'gemini-3.1-pro', effort: 'high', description: 'Complex implementation and architecture reviews', worker: true, consultant: true },
        { id: 'codex', name: 'codex-review', provider: 'codex', model: 'gpt-5.4', effort: 'medium', description: 'Review correctness and test coverage', worker: false, consultant: true },
        { id: 'copilot', name: 'copilot-fast', provider: 'copilot', description: 'Small changes and targeted tests', worker: true, consultant: false },
      ],
    });
  });
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  const open = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await panel.getByRole('tab', { name: 'Agent', exact: true }).click();
  };
  const persisted = async () => JSON.parse(await readFile(join(userDataDir, 'settings.json'), 'utf8')).settings;
  await open();
  const neon = panel.getByRole('button', { name: /gemini-neon/ });
  await expect(neon).toHaveAttribute('aria-expanded', 'false');
  await panel.getByLabel('Codex sandbox').scrollIntoViewIfNeeded();
  await expect(neon).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('agent-profiles-collapsed.png'), animations: 'disabled' });
  await neon.click();
  await expect(panel.getByLabel('Model ID', { exact: true })).toHaveValue('gemini-3.1-pro');
  await expect(panel.getByRole('checkbox', { name: 'Read-only Consultant' })).toBeChecked();
  await panel.getByRole('button', { name: 'Done', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('agent-profile-expanded.png'), animations: 'disabled' });
  await panel.getByLabel('Profile name').fill(' codex-review ');
  await expect(panel.getByRole('button', { name: 'Done', exact: true })).toBeDisabled();
  await panel.getByLabel('Profile name').fill(' gemini-review ');
  await panel.getByRole('button', { name: 'Done', exact: true }).click();
  await panel.getByLabel('Codex sandbox').selectOption(CODEX_WORKER_PERMISSION.FULL_ACCESS);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel).toBeHidden();
  expect(await persisted()).toMatchObject({
    codexWorkerPermission: CODEX_WORKER_PERMISSION.FULL_ACCESS,
    agentProfiles: expect.arrayContaining([expect.objectContaining({ id: 'neon', name: 'gemini-review' })]),
  });

  await open();
  await panel.getByRole('button', { name: /gemini-review/ }).click();
  await panel.getByRole('button', { name: 'Remove', exact: true }).click();
  await panel.getByRole('button', { name: '+ Add Agent Profile', exact: true }).click();
  const provider = panel.getByRole('combobox', { name: 'Provider', exact: true });
  await expect(provider.locator('option')).toHaveText(visibleAgentProviderEntries(true).map(([, meta]) => meta.label));
  await provider.selectOption(ANTIGRAVITY_PROVIDER);
  await panel.getByLabel('Model ID', { exact: true }).fill('new-model');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel).toBeHidden();
  const saved = await persisted();
  expect(saved.agentProfiles).not.toContainEqual(expect.objectContaining({ id: 'neon' }));
  expect(saved.agentProfiles).toContainEqual(expect.objectContaining({ provider: ANTIGRAVITY_PROVIDER, model: 'new-model' }));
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

test('Agent and Worktree settings use themed controls and fit at normal and narrow widths', async ({ shelfApp: { page } }, testInfo) => {
  await page.evaluate(() => Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true }));
  const openSettings = () => page.getByRole('button', { name: 'Settings', exact: true }).click();
  const panel = page.locator('.settings-panel');
  const agent = panel.getByRole('tab', { name: 'Agent', exact: true });
  const worktree = panel.getByRole('tab', { name: 'Worktree', exact: true });
  const enabled = panel.getByRole('checkbox', { name: 'Send automatically when the Agent is ready' });
  const message = panel.getByRole('textbox', { name: 'Default message' });
  const reset = panel.getByRole('button', { name: 'Reset to built-in' });
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  const model = panel.getByRole('textbox', { name: 'Model ID', exact: true });
  const effort = panel.getByRole('textbox', { name: 'Effort', exact: true });

  for (const theme of ['catppuccin-mocha', 'catppuccin-latte']) {
    await page.setViewportSize({ width: 1000, height: 900 });
    await openSettings();
    await panel.getByRole('tab', { name: 'Appearance', exact: true }).click();
    await panel.getByRole('combobox', { name: 'Theme' }).selectOption(theme);
    await save.click();
    await openSettings();
    await panel.getByRole('tab', { name: 'Appearance', exact: true }).click();
    const background = await panel.getByRole('combobox', { name: 'Theme' }).evaluate(el => getComputedStyle(el).backgroundColor);
    await agent.click();
    await panel.getByRole('button', { name: '+ Add Agent Profile', exact: true }).click();
    await model.scrollIntoViewIfNeeded();
    await panel.screenshot({ path: testInfo.outputPath(`${theme}-normal.png`) });
    await expect(model).toHaveCSS('background-color', background);
    await expect(effort).toHaveCSS('background-color', background);

    for (const width of [1000, 420]) {
      await page.setViewportSize({ width, height: 900 });
      const body = panel.locator('.settings-body');
      const [modelBox, effortBox, bodyBox] = await Promise.all(
        [model, effort, body].map(async locator => (await locator.boundingBox())!),
      );
      expect(modelBox.x + modelBox.width).toBeLessThanOrEqual(bodyBox.x + bodyBox.width);
      expect(effortBox.x + effortBox.width).toBeLessThanOrEqual(bodyBox.x + bodyBox.width);
      expect(await body.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(await body.evaluate(el => el.clientWidth));
    }
    await panel.screenshot({ path: testInfo.outputPath(`${theme}-narrow.png`) });

    await worktree.click();
    await expect(panel.getByRole('heading', { name: 'Agent Profiles' })).toHaveCount(0);
    await expect(message).toHaveCSS('background-color', background);
    const [checkboxBox, messageBox, resetBox, bodyBox] = await Promise.all(
      [enabled, message, reset, panel.locator('.settings-body')].map(async locator => (await locator.boundingBox())!),
    );
    expect(checkboxBox.y + checkboxBox.height).toBeLessThan(messageBox.y);
    expect(messageBox.width).toBeGreaterThan(bodyBox.width - 50);
    expect(messageBox.y + messageBox.height).toBeLessThan(resetBox.y);
    await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  }

  await openSettings();
  await agent.click();
  await panel.getByRole('button', { name: '+ Add Agent Profile', exact: true }).click();
  await model.fill('test-model');
  await page.keyboard.press('Tab');
  await expect(effort).toBeFocused();
  await effort.fill('high');
  await worktree.click();
  await enabled.focus();
  await page.keyboard.press('Space');
  await expect(enabled).not.toBeChecked();
  await page.keyboard.press('Tab');
  await expect(message).toBeFocused();
  await message.fill('Custom startup instructions');
  await save.click();

  await openSettings();
  await agent.click();
  await panel.getByRole('button', { name: /^new-profile/ }).click();
  await expect(model).toHaveValue('test-model');
  await expect(effort).toHaveValue('high');
  await worktree.click();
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
  const agent = panel.getByRole('tab', { name: 'Agent', exact: true });
  const model = panel.getByRole('textbox', { name: 'Model ID', exact: true });
  await open.click();
  await agent.click();
  await panel.getByRole('button', { name: '+ Add Agent Profile', exact: true }).click();
  await model.fill('draft-model');

  // Complete a sidebar resize through its document listeners while Settings is open.
  await page.locator('.sidebar-resize-handle').dispatchEvent('mousedown');
  await page.locator('body').dispatchEvent('mouseup', { clientX: 310 });
  await expect.poll(() => page.evaluate(async () => (await window.shelfApi.settings.load()).sidebarWidth)).toBe(310);
  await expect(agent).toHaveClass(/active/);
  await expect(model).toHaveValue('draft-model');
  await expect(model).toBeFocused();

  await page.evaluate(async () => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, agentProfiles: [{ id: 'saved', name: 'Saved', provider: 'claude', model: 'saved-in-background', worker: true, consultant: false }] });
  });
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  await open.click();
  await agent.click();
  await panel.getByRole('button', { name: /^Saved/ }).click();
  await expect(model).toHaveValue('saved-in-background');
  await expect.poll(() => page.evaluate(async () => (await window.shelfApi.settings.load()).sidebarWidth)).toBe(310);
});

test('Settings saves only submitted fields against updates received during validation', async ({ shelfApp: { app, page, userDataDir } }) => {
  await page.evaluate(async () => {
    Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true });
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({
      ...settings,
      agentProfiles: [{ id: 'claude', name: 'Claude Worker', provider: 'claude', model: 'original-model', effort: 'high', worker: true, consultant: false }],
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
  const agent = panel.getByRole('tab', { name: 'Agent', exact: true });
  const worktree = panel.getByRole('tab', { name: 'Worktree', exact: true });
  const model = panel.getByRole('textbox', { name: 'Model ID', exact: true });
  const effort = panel.getByRole('textbox', { name: 'Effort', exact: true });
  const save = panel.getByRole('button', { name: 'Save', exact: true });

  await open.click();
  await panel.getByLabel('Default Local Path').fill(userDataDir);
  await agent.click();
  await panel.getByRole('button', { name: /^Claude Worker/ }).click();
  await expect(model).toHaveValue('original-model');
  await model.fill('submitted-model');
  await effort.clear();
  await worktree.click();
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
      agentProfiles: [
        { id: 'claude', name: 'Claude Worker', provider: 'claude', model: 'background-model', effort: 'low', worker: true, consultant: false },
        { id: 'codex', name: 'Codex Worker', provider: 'codex', model: 'background-codex', worker: true, consultant: false },
      ],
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
    agentProfiles: [expect.objectContaining({ id: 'claude', model: 'submitted-model' }), expect.objectContaining({ id: 'codex', model: 'background-codex' })],
  });
  expect(persisted.agentProfiles[0]).not.toHaveProperty('effort');
  expect(persisted).not.toHaveProperty('worktreeStartupText');

  await open.click();
  await expect(panel.getByLabel('Max Tabs', { exact: true })).toHaveValue('17');
  await agent.click();
  await panel.getByRole('button', { name: /^Claude Worker/ }).click();
  await expect(model).toHaveValue('submitted-model');
  await expect(effort).toHaveValue('');
  await worktree.click();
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
  await tab('Appearance').click();
  await panel.getByLabel('Font Size').fill('33');
  await save.click();
  await expect(startup).toBeFocused();
  await panel.getByRole('button', { name: 'Reset to built-in', exact: true }).click();
  await save.click();
  await expect(tab('Appearance')).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByRole('alert')).toContainText('Appearance · Font Size');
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

test('Shortcuts leaves space between rows and keeps the Connected Filter label on one line', async ({ shelfApp: { page } }, testInfo) => {
  await page.evaluate(() => Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true }));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  await panel.getByRole('tab', { name: 'Shortcuts' }).click();
  const rows = panel.locator('.settings-group');
  const [first, second] = await Promise.all([rows.nth(0).boundingBox(), rows.nth(1).boundingBox()]);
  expect(second!.y - (first!.y + first!.height)).toBe(8);
  const label = panel.locator('label').filter({ hasText: /^Toggle Connected Filter$/ });
  expect(await label.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  })).toBe(1);
  await label.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: testInfo.outputPath('settings-shortcuts.png') });
});

test('Web uses the shared Settings section title and hint styles', async ({ shelfApp: { page } }, testInfo) => {
  await page.evaluate(() => Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true }));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true });
  const titleColor = await panel.getByText('Project Defaults', { exact: true }).evaluate(el => getComputedStyle(el).color);
  await panel.getByRole('tab', { name: 'Web', exact: true }).click();
  for (const name of ['Logged-in sessions', 'Agent web access']) {
    const title = panel.getByRole('heading', { name });
    await expect(title).toHaveClass('settings-section-title');
    await expect(title).toHaveCSS('font-size', '14px');
    await expect(title).toHaveCSS('font-weight', '600');
    await expect(title).toHaveCSS('color', titleColor);
  }
  await expect(panel.getByText('Deleting sessions and revoking access take effect immediately.')).toHaveCSS('font-size', '12px');
  await panel.screenshot({ path: testInfo.outputPath('settings-web.png') });
});
