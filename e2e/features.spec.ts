import type { Page } from '@playwright/test';
import { connectToProject, modalDismissed, openAgentTab, shelfModalPanel, selectedProjectPage, test as shelfTest, expect, selectTheme, stubLocalFonts, readActiveTerminalText, selectFolderFromPicker } from './helpers';
import { CLAUDE_PROVIDER } from '../src/shared/agent-providers';
import { IPC } from '../src/shared/ipc-channels';
import { PROJECT_NOTICE_AUTO_DISMISS_MS } from '../src/renderer/project-notice';
import fs from 'fs';
import path from 'path';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const projectNames = ['shelf-test-a', 'shelf-test-b', 'shelf-test-c'];

const test = shelfTest.extend({
  shelfApp: async ({ shelfApp }, use) => {
    for (const name of projectNames) {
      fs.mkdirSync(path.join(shelfApp.userDataDir, 'home', name));
    }
    await use(shelfApp);
  },
});

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });

// Helper: create a project and connect (opens a terminal tab)
async function setupProject(page: Page) {
  const projectIndex = await page.locator('.sidebar-item').count();
  const projectName = projectNames[projectIndex];
  if (!projectName) throw new Error(`No test directory available for project ${projectIndex + 1}`);

  await selectFolderFromPicker(page, projectName);

  const prompt = page.locator('.connect-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });
  return connectToProject(page);
}

// Resolve the selected project's existing Page, or connect through the usual prompt.
async function ensureConnected(page: Page) {
  if (await page.locator('.sidebar-item').count() === 0) return setupProject(page);
  const prompt = page.locator('.connect-prompt');
  if (await prompt.isVisible()) return connectToProject(page);

  return selectedProjectPage(page);
}

// ── Search ──

test('search bar opens with mod+F and closes with Escape', async ({ shelfApp: { page } }) => {
  const runtime = await setupProject(page);

  await runtime.keyboard.press(`${modifier}+f`);
  await expect(page.getByRole('button', { name: 'Open a project folder' })).toHaveCount(0);
  const searchBar = runtime.locator('.search-bar');
  await expect(searchBar).toBeVisible({ timeout: 3_000 });

  await runtime.keyboard.press('Escape');
  await expect(searchBar).not.toBeVisible();
});

test('downloaded update uses the current theme success color', async ({ shelfApp: { app, page } }) => {
  await selectTheme(page, 'saffron');
  await app.evaluate(({ BrowserWindow }, channel) => {
    BrowserWindow.getAllWindows()[0].webContents.send(channel, { state: 'downloaded', version: '9.9.9' });
  }, IPC.UPDATE_STATUS);
  const install = page.getByTitle('Install v9.9.9', { exact: true });
  await expect(install).toBeVisible();
  await expect(install).toHaveCSS('color', 'rgb(50, 78, 32)');
});

// ── Settings ──

test('settings panel opens with mod+comma', async ({ shelfApp: { page } }) => {
  await stubLocalFonts(page);
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New project', exact: true })).toBeVisible();
  await page.keyboard.press(`${modifier}+,`);
  const panel = page.locator('.settings-panel');
  await expect(panel).toBeVisible({ timeout: 3_000 });

  await expect(panel.locator('.settings-tab.active')).toHaveText('General');
  await panel.getByRole('tab', { name: 'Appearance', exact: true }).click();
  const theme = panel.getByRole('combobox', { name: 'Theme' });
  const themeBorder = await theme.evaluate(element => getComputedStyle(element).borderTopColor);
  await panel.getByText('Theme', { exact: true }).click();
  await expect(theme).toBeFocused();
  await expect(theme).toHaveCSS('outline-style', 'none');
  await expect(theme).not.toHaveCSS('border-top-color', themeBorder);

  await panel.getByRole('tab', { name: 'General', exact: true }).click();
  const maxTabs = panel.getByRole('spinbutton', { name: 'Max Tabs', exact: true });
  const maxTabsBorder = await maxTabs.evaluate(element => getComputedStyle(element).borderTopColor);
  await maxTabs.focus();
  await expect(maxTabs).toBeFocused();
  await expect(maxTabs).toHaveCSS('outline-style', 'none');
  await expect(maxTabs).not.toHaveCSS('border-top-color', maxTabsBorder);
  const path = panel.getByPlaceholder('~ (home directory)');
  await path.fill('/nonexistent-shelf-settings-test/directory');
  await panel.getByRole('tab', { name: 'Worktree' }).click();
  await expect(panel.getByRole('tabpanel', { name: 'Worktree' })).toBeVisible();
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.locator('.settings-tab.active')).toHaveText('General');
  await expect(panel.locator('.settings-path-error')).toContainText(await path.inputValue());
  await expect(path).toBeFocused();
  await expect(path).toHaveAccessibleDescription(await panel.locator('.settings-path-error').innerText());
  await panel.getByRole('tab', { name: 'Agent', exact: true }).click();
  await expect(panel.locator('.settings-section-title')).toHaveText([
    'History', 'Idle Sessions', 'Agent Profiles', 'Worker Permissions',
  ]);

  // Keybindings are on Shortcuts tab
  await page.locator('.settings-tab', { hasText: 'Shortcuts' }).click();
  const keybindingBtn = page.locator('.keybinding-btn').first();
  await expect(keybindingBtn).toBeVisible();

  await panel.getByRole('button', { name: 'Close settings' }).click();
  await expect(panel).not.toBeVisible();
});

test('saved themes apply button, label and validation colors in Settings', async ({ shelfApp: { page } }) => {
  await stubLocalFonts(page);
  await page.keyboard.press(`${modifier}+,`);
  const panel = page.locator('.settings-panel');
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toHaveCSS('color', 'rgb(30, 30, 46)');
  const appearance = panel.getByRole('tab', { name: 'Appearance', exact: true });
  await appearance.click();
  for (const [theme, ink, muted] of [
    ['nord', 'rgb(32, 37, 46)', 'rgb(164, 176, 194)'],
    ['fern', 'rgb(48, 35, 13)', 'rgb(184, 207, 168)'],
    ['saffron', 'rgb(255, 241, 209)', 'rgb(92, 68, 38)'],
    ['orchid', 'rgb(16, 54, 44)', 'rgb(216, 175, 208)'],
    ['catppuccin-latte', 'rgb(255, 255, 255)', 'rgb(83, 87, 108)'],
  ]) {
    await panel.getByRole('combobox', { name: 'Theme' }).selectOption(theme);
    await save.click();
    await expect(panel).not.toBeVisible();
    await page.keyboard.press(`${modifier}+,`);
    await expect(save).toHaveCSS('color', ink);
    await appearance.click();
    await expect(panel.getByText('Theme', { exact: true })).toHaveCSS('color', muted);
  }
  await panel.getByRole('tab', { name: 'General', exact: true }).click();
  await panel.getByPlaceholder('~ (home directory)').fill('/nonexistent-shelf-test/dir');
  await save.click();
  await expect(panel.locator('.settings-path-error')).toHaveCSS('color', 'rgb(153, 33, 57)');
});

test('General saves the default local path in the existing settings file', async ({ shelfApp: { page, userDataDir } }) => {
  await stubLocalFonts(page);
  await page.keyboard.press(`${modifier}+,`);
  const panel = page.locator('.settings-panel');
  const localPath = panel.getByPlaceholder('~ (home directory)');
  await localPath.fill(userDataDir);
  await panel.getByRole('tab', { name: 'Appearance', exact: true }).click();
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel).not.toBeVisible();
  const settingsFile = path.join(userDataDir, 'settings.json');
  await expect.poll(() => fs.existsSync(settingsFile) && JSON.parse(fs.readFileSync(settingsFile, 'utf8')).settings.defaultLocalPath).toBe(userDataDir);
  await page.keyboard.press(`${modifier}+,`);
  await expect(localPath).toHaveValue(userDataDir);
});

test('General validates and persists Max Project Windows', async ({ shelfApp: { page } }) => {
  await stubLocalFonts(page);
  await page.keyboard.press(`${modifier}+,`);
  const panel = await shelfModalPanel(page, '.settings-panel');
  const limit = panel.getByLabel('Max Project Windows', { exact: true });
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  await limit.fill('0');
  await save.click();
  await expect(limit).toHaveAttribute('aria-invalid', 'true');
  await limit.fill('2');
  await save.click();
  await modalDismissed(panel);

  await page.keyboard.press(`${modifier}+,`);
  await expect(limit).toHaveValue('2');
  expect(await page.evaluate(async () => (await window.shelfApi.settings.load()).maxProjectWindows)).toBe(2);
});

test('Appearance font pickers apply interface and monospace settings independently', async ({ shelfApp: { page } }) => {
  await stubLocalFonts(page, ['Courier']);
  const runtime = await ensureConnected(page);
  const openSettings = async () => {
    await page.keyboard.press(`${modifier}+,`);
    const settings = await shelfModalPanel(page, '.settings-panel');
    await settings.getByRole('tab', { name: 'Appearance', exact: true }).click();
    return settings;
  };
  let panel = await openSettings();
  let ui = panel.getByLabel('Interface Font', { exact: true });
  await ui.selectOption('custom');
  const interfaceStack = panel.getByLabel('Interface Font stack', { exact: true });
  await interfaceStack.fill('');
  await panel.getByRole('tab', { name: 'General', exact: true }).click();
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(interfaceStack).toBeFocused();
  await expect(interfaceStack).toHaveAttribute('aria-invalid', 'true');
  await interfaceStack.fill('Georgia, serif');
  let picker = panel.getByLabel('Monospace Font', { exact: true });
  const installed = picker.locator('optgroup option');
  await expect.poll(() => installed.count(), { timeout: 20_000 }).toBeGreaterThan(0);
  const value = await installed.first().getAttribute('value');
  await picker.selectOption(value!);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(panel);
  panel = await openSettings();
  ui = panel.getByLabel('Interface Font', { exact: true });
  picker = panel.getByLabel('Monospace Font', { exact: true });
  await expect(picker).toHaveValue(value!);
  await expect(ui).toHaveCSS('font-family', 'Georgia, serif');
  await expect(page.locator('html')).toHaveCSS('--font-interface', 'Georgia, serif');
  await expect(runtime.locator('html')).toHaveCSS('--font-interface', 'Georgia, serif');
  await picker.selectOption('custom');
  const stack = panel.getByLabel('Monospace Font stack', { exact: true });
  await stack.fill('My Font, monospace');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(panel);
  await expect.poll(() => runtime.evaluate(() =>
    (window as any).__shelfTerminalCache__.values().next().value.term.options.fontFamily
  )).toBe('My Font, monospace');
  await expect(page.locator('html')).toHaveCSS('--font-mono', 'My Font, monospace');
  await expect(runtime.locator('html')).toHaveCSS('--font-mono', 'My Font, monospace');
  panel = await openSettings();
  await expect(panel.getByLabel('Monospace Font stack', { exact: true })).toHaveValue('My Font, monospace');
});

test('settings cancel discards changes', async ({ shelfApp: { page } }) => {
  await stubLocalFonts(page);
  await page.keyboard.press(`${modifier}+,`);
  const panel = page.locator('.settings-panel');
  await expect(panel).toBeVisible({ timeout: 3_000 });

  await panel.getByRole('tab', { name: 'Appearance', exact: true }).click();
  // Change font size
  const fontInput = panel.getByLabel('Font Size');
  const originalValue = await fontInput.inputValue();
  const idleBorder = await fontInput.evaluate(element => getComputedStyle(element).borderTopColor);
  await fontInput.click();
  await expect(fontInput).toBeFocused();
  await expect(fontInput).not.toHaveCSS('border-top-color', idleBorder);
  await expect.soft(fontInput).toHaveCSS('outline-style', 'none', { timeout: 1000 });
  await fontInput.fill('20');

  // Cancel
  await panel.locator('.conn-btn-cancel', { hasText: 'Cancel' }).click();
  await expect(panel).not.toBeVisible();

  // Reopen and check value is unchanged
  await page.keyboard.press(`${modifier}+,`);
  await expect(panel).toBeVisible({ timeout: 3_000 });
  await panel.getByRole('tab', { name: 'Appearance', exact: true }).click();
  const currentValue = await panel.getByLabel('Font Size').inputValue();
  expect(currentValue).toBe(originalValue);

  await page.locator('.settings-close').click();
});

// ── Project Edit ──

test('project edit panel opens from context menu', async ({ shelfApp: { page } }) => {
  await ensureConnected(page);

  const item = page.locator('.sidebar-item').first();
  await item.click({ button: 'right' });

  const menu = page.locator('.context-menu');
  await expect(menu).toBeVisible({ timeout: 3_000 });

  await page.locator('.context-menu-item', { hasText: 'Edit' }).click();

  const editPanel = await shelfModalPanel(page, '.project-edit-panel');
  await expect(editPanel).toBeVisible({ timeout: 3_000 });

  await editPanel.getByText('Init Script', { exact: true }).click();
  await expect(editPanel.getByRole('textbox', { name: 'Init Script' })).toBeFocused();

  await expect(editPanel.getByRole('textbox', { name: 'Feature Note Directory' })).toHaveCount(0);

  // Has default tabs section (auto-wait for React effect to populate)
  await expect(editPanel.locator('.default-tab-row').first()).toBeVisible({ timeout: 3_000 });

  await editPanel.getByRole('button', { name: 'Close project editor' }).click();
  await modalDismissed(editPanel);
});

test('project edit default tabs can add and remove', async ({ shelfApp: { page } }) => {
  await ensureConnected(page);

  const item = page.locator('.sidebar-item').first();
  await item.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Edit' }).click();

  const editPanel = await shelfModalPanel(page, '.project-edit-panel');
  await expect(editPanel).toBeVisible({ timeout: 3_000 });

  // Wait for default tabs to populate (React effect race)
  const rows = editPanel.locator('.default-tab-row');
  await expect(rows.first()).toBeVisible({ timeout: 3_000 });
  const initialCount = await rows.count();

  // Add tab
  await editPanel.locator('.default-tab-add', { hasText: 'Add Terminal' }).click();
  await expect(rows).toHaveCount(initialCount + 1);

  // Remove last tab
  const removeButtons = editPanel.locator('.default-tab-remove');
  await removeButtons.last().click();
  await expect(rows).toHaveCount(initialCount);

  await editPanel.getByRole('button', { name: 'Close project editor' }).click();
  await modalDismissed(editPanel);
});

test('project edit adds Agent startup rows with separate same-provider bindings across reconnect', async ({ shelfApp: { page, userDataDir } }) => {
  await ensureConnected(page);

  const item = page.locator('.sidebar-item').first();
  await item.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Edit' }).click();
  const editPanel = await shelfModalPanel(page, '.project-edit-panel');
  await expect(editPanel).toBeVisible({ timeout: 3_000 });

  const addAgent = editPanel.locator('.default-tab-add', { hasText: 'Add Agent' });
  await addAgent.click();
  await addAgent.click();
  const agentRows = editPanel.locator('.default-tab-row', {
    has: editPanel.page().locator('.default-tab-kind-agent'),
  });
  await expect(agentRows).toHaveCount(2);
  const names = ['Startup Implementer', 'Startup Reviewer'];
  for (const [index, name] of names.entries()) {
    await agentRows.nth(index).locator('.default-tab-provider').selectOption(CLAUDE_PROVIDER);
    await agentRows.nth(index).locator('.default-tab-name').fill(name);
  }
  await editPanel.locator('.project-edit-footer .conn-btn-next').click();
  await modalDismissed(editPanel, 3_000);

  // Same-provider startup Views own separate stable sessions. Review the Project
  // and persistence contracts if this changes: visible tabs alone cannot prove
  // their bindings survive Save and reconnect without sharing or replacing a session.
  const saved = (await page.evaluate(() => window.shelfApi.project.getAll()))[0];
  const savedAgents = saved.defaultTabs.filter(tab => tab.kind === 'agent');
  expect(savedAgents.map(tab => tab.name)).toEqual(names);
  for (const tab of savedAgents) {
    expect(tab.provider).toBe(CLAUDE_PROVIDER);
    expect(tab.sessionId).toEqual(expect.stringMatching(/\S/));
    expect(saved.agentViews[tab.sessionId!].provider).toBe(CLAUDE_PROVIDER);
  }
  expect(savedAgents[0].sessionId).not.toBe(savedAgents[1].sessionId);
  await expect.poll(() => {
    const document = JSON.parse(fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf-8'));
    const project = document.projects.find((project: { id: string }) => project.id === saved.id);
    return { defaultTabs: project?.defaultTabs, agentViews: project?.agentViews };
  }).toEqual({ defaultTabs: saved.defaultTabs, agentViews: saved.agentViews });

  await item.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
  await expect(page.locator('.connect-prompt')).toBeVisible({ timeout: 5_000 });
  const runtime = await connectToProject(page);
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(3, { timeout: 8_000 });
  for (const name of names) {
    await expect(runtime.locator('.tab-bar .tab', { hasText: name })).toBeVisible();
  }
  const reconnected = (await page.evaluate(() => window.shelfApi.project.getAll()))[0];
  expect(reconnected.defaultTabs).toEqual(saved.defaultTabs);
  for (const tab of savedAgents) {
    expect(reconnected.agentViews[tab.sessionId!].provider).toBe(CLAUDE_PROVIDER);
  }
});

test('project edit: a web default tab is added, persists, and opens as a web tab on connect', async ({ shelfApp: { page } }) => {
  await ensureConnected(page);

  const item = page.locator('.sidebar-item').first();
  await item.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Edit' }).click();

  const editPanel = await shelfModalPanel(page, '.project-edit-panel');
  await expect(editPanel).toBeVisible({ timeout: 3_000 });
  await expect(editPanel.locator('.default-tab-row').first()).toBeVisible({ timeout: 3_000 });

  // Add a Web default tab via the dedicated button → a row tagged "web".
  await editPanel.locator('.default-tab-add', { hasText: 'Add Web' }).click();
  const webRow = editPanel.locator('.default-tab-row', { has: editPanel.page().locator('.default-tab-kind-web') });
  await expect(webRow).toHaveCount(1);
  // Its second field is a URL input (not a command) — set a starting URL.
  await webRow.locator('.default-tab-cmd').fill('https://example.com');
  await editPanel.locator('.project-edit-footer .conn-btn-next').click();
  await modalDismissed(editPanel, 3_000);

  // Reopen → the web row + its URL round-tripped through persistence.
  await item.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Edit' }).click();
  const reopenedPanel = await shelfModalPanel(page, '.project-edit-panel');
  await expect(reopenedPanel).toBeVisible({ timeout: 3_000 });
  const reopenedWebRow = reopenedPanel.locator('.default-tab-row', {
    has: reopenedPanel.page().locator('.default-tab-kind-web'),
  });
  await expect(reopenedWebRow).toHaveCount(1);
  await expect(reopenedWebRow.locator('.default-tab-cmd')).toHaveValue('https://example.com');
  await reopenedPanel.getByRole('button', { name: 'Close project editor' }).click();
  await modalDismissed(reopenedPanel);

  // Disconnect + reconnect → the web default tab opens alongside the terminal.
  await item.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
  const prompt = page.locator('.connect-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });
  const runtime = await connectToProject(page);
  // Two tabs now open on connect (terminal + the web default); the web one is
  // labelled "Web". Activating it shows the web tab's toolbar/address bar.
  const webTab = runtime.locator('.tab-bar .tab', { hasText: 'Web' });
  await expect(webTab).toBeVisible({ timeout: 5_000 });
  await webTab.click();
  await expect(runtime.locator('.web-tab-toolbar:visible')).toBeVisible({ timeout: 5_000 });
});

test('Save to Default preserves Terminal, Web, and Agent runtime kinds', async ({ shelfApp: { page, userDataDir } }) => {
  await ensureConnected(page);
  const projectItem = page.locator('.sidebar-item').first();

  await projectItem.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Edit' }).click();
  const panel = await shelfModalPanel(page, '.project-edit-panel');
  const terminalRow = panel.locator('.default-tab-row').first();
  await terminalRow.locator('.default-tab-name').fill('Base Terminal');
  await terminalRow.locator('.default-tab-cmd').fill('printf saved-terminal');
  await panel.locator('.default-tab-add', { hasText: 'Add Web' }).click();
  const webRow = panel.locator('.default-tab-row', { has: panel.page().locator('.default-tab-kind-web') });
  await webRow.locator('.default-tab-name').fill('Portal');
  await webRow.locator('.default-tab-cmd').fill('https://example.com');
  await panel.locator('.project-edit-footer .conn-btn-next').click();
  await modalDismissed(panel);

  await projectItem.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
  const runtime = await connectToProject(page);
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(2, { timeout: 5_000 });

  const saveRuntimeTab = async (label: string) => {
    await runtime.locator('.tab-bar .tab', { hasText: label }).click({ button: 'right' });
    await runtime.locator('.context-menu-item', { hasText: 'Save to Default' }).click();
  };
  await saveRuntimeTab('Base Terminal');
  await saveRuntimeTab('Portal');

  await runtime.locator('.tab-add').click();
  await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Claude', exact: true }).click();
  await expect(runtime.locator('.tab-bar .tab', { hasText: 'Claude' })).toBeVisible({ timeout: 5_000 });
  await saveRuntimeTab('Claude');

  const readDefaultTabs = () => {
    const document = JSON.parse(fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf-8'));
    return document.projects[0]?.defaultTabs;
  };
  await expect.poll(readDefaultTabs).toEqual([
    { name: 'Base Terminal', cmd: 'printf saved-terminal' },
    { name: 'Portal', kind: 'web', url: 'https://example.com' },
    { name: 'Base Terminal', cmd: 'printf saved-terminal' },
    { name: 'Portal', kind: 'web', url: expect.stringMatching(/^https:\/\/example\.com\/?$/) },
    { name: 'Claude', kind: 'agent', provider: CLAUDE_PROVIDER, sessionId: expect.any(String) },
  ]);

  await runtime.locator('.tab-bar .tab', { hasText: 'Claude' }).click({ button: 'right' });
  const duplicateAction = runtime.locator('.context-menu-item', { hasText: 'Already saved as Claude' });
  await expect(duplicateAction).toBeDisabled();
  await expect(duplicateAction).toHaveAttribute('title', 'Claude already starts this Agent View');
});

test('Quick Commands list only Terminal targets and visibly refuse the current Agent tab', async ({ shelfApp: { app, page } }) => {
  const runtime = await ensureConnected(page);
  const projectItem = page.locator('.sidebar-item').first();
  await projectItem.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Edit' }).click();
  const panel = await shelfModalPanel(page, '.project-edit-panel');

  await panel.locator('.default-tab-add', { hasText: 'Add Agent' }).click();
  await panel.locator('.default-tab-row', { has: panel.page().locator('.default-tab-kind-agent') })
    .locator('.default-tab-name').fill('Startup Agent');
  await panel.locator('.default-tab-add', { hasText: 'Add Web' }).click();
  await panel.locator('.default-tab-add', { hasText: 'Add Command' }).click();
  const commandRow = panel.locator('.quick-command-row');
  await commandRow.locator('.quick-command-label').fill('Run checks');
  await commandRow.locator('.quick-command-cmd').fill('echo must-not-reach-pty');
  await expect(commandRow.locator('.quick-command-target option')).toHaveText([
    'Current tab',
    'Terminal',
  ]);
  await panel.locator('.project-edit-footer .conn-btn-next').click();
  await modalDismissed(panel);

  await runtime.locator('.tab-add').click();
  await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Claude', exact: true }).click();
  await expect(runtime.locator('.agent-view:visible')).toBeVisible({ timeout: 5_000 });

  await app.evaluate(({ ipcMain }, channel) => {
    (globalThis as any).__quickCommandPtyInputs = 0;
    ipcMain.prependListener(channel, () => {
      (globalThis as any).__quickCommandPtyInputs++;
    });
  }, IPC.PTY_INPUT);

  await runtime.keyboard.press(`${modifier}+p`);
  const picker = runtime.locator('.command-picker');
  await expect(picker).toBeVisible({ timeout: 3_000 });
  const selected = picker.locator('.command-picker-item.selected', { hasText: 'Run checks' });
  await expect(selected).toBeVisible();
  await expect(selected).not.toBeFocused();
  await expect(selected).toHaveCSS('outline-style', 'none');
  await expect(selected).not.toHaveCSS('border-left-color', 'rgba(0, 0, 0, 0)');
  const now = new Date();
  await runtime.clock.install({ time: now });
  await runtime.clock.pauseAt(new Date(now.getTime() + 1000));
  await picker.locator('.command-picker-item', { hasText: 'Run checks' }).click();
  await expect(picker).not.toBeVisible();
  const banner = runtime.locator('.project-notice-banner');
  await expect(banner).toHaveText(
    /Current tab "Claude" is an Agent tab, not a Terminal\./,
  );
  const elapsedBeforeHover = 2000;
  await runtime.clock.fastForward(elapsedBeforeHover);
  await banner.hover();
  await runtime.clock.fastForward(PROJECT_NOTICE_AUTO_DISMISS_MS);
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute('data-severity', 'warning');
  const dismiss = banner.getByRole('button', { name: 'Dismiss notice' });
  await dismiss.focus();
  await runtime.mouse.move(0, 0);
  await runtime.clock.fastForward(PROJECT_NOTICE_AUTO_DISMISS_MS);
  await expect(dismiss).toBeFocused();
  await dismiss.blur();
  const remainingAfterBlur = PROJECT_NOTICE_AUTO_DISMISS_MS - elapsedBeforeHover;
  await runtime.clock.fastForward(remainingAfterBlur - 1);
  await expect(banner).toBeVisible();
  await runtime.clock.fastForward(1);
  await expect(banner).toHaveCount(0);
  const ptyInputs = await app.evaluate(() => (globalThis as any).__quickCommandPtyInputs);
  expect(ptyInputs).toBe(0);
});

// ── Sidebar ──

test('sidebar collapse and expand', async ({ shelfApp: { page } }) => {
  const sidebar = page.locator('.sidebar');
  await expect(sidebar).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Search Everywhere' })).toHaveCount(0);

  // Collapse via mod+Shift+B (project list toggle)
  await page.keyboard.press(`${modifier}+Shift+b`);
  await expect(sidebar).not.toBeVisible();

  // Expand via the footer Projects toggle (always visible)
  const projectsToggle = page.locator('.right-tab-btn', { hasText: 'Projects' });
  await expect(projectsToggle).toBeVisible();
  await projectsToggle.click();
  await expect(sidebar).toBeVisible();
});

// ── Tab Management ──

test('tab rename via double click keeps the editor focused without a frame', async ({ shelfApp: { page } }, info) => {
  await selectTheme(page, 'catppuccin-mocha');
  const runtime = await ensureConnected(page);

  const tab = runtime.locator('.tab-bar .tab').first();
  const label = tab.locator('.tab-label');
  const originalName = await label.innerText();
  await tab.dblclick();

  const input = tab.getByRole('textbox', { name: 'Tab name', exact: true });
  await expect(input).toBeFocused({ timeout: 3_000 });
  await expect(input).toHaveValue(originalName);
  expect(await input.evaluate((element: HTMLInputElement) => [
    element.selectionStart, element.selectionEnd,
  ])).toEqual([0, originalName.length]);
  await runtime.locator('.tab-bar').screenshot({ path: info.outputPath('tab-rename-dark.png') });
  await expect(input).toHaveCSS('outline-style', 'none');
  await expect(input).toHaveCSS('box-shadow', 'none');
  for (const side of ['top', 'right', 'bottom', 'left']) {
    await expect(input).toHaveCSS(`border-${side}-color`, 'rgba(0, 0, 0, 0)');
    await expect(input).toHaveCSS(`border-${side}-width`, '1px');
  }

  const editingBounds = await tab.boundingBox();
  const draft = 'Discard this draft';
  await runtime.keyboard.insertText(draft);
  await expect(input).toHaveValue(draft);
  await runtime.keyboard.press('ArrowLeft');
  const cursorIndex = draft.length - 1;
  expect(await input.evaluate((element: HTMLInputElement) => [
    element.selectionStart, element.selectionEnd,
  ])).toEqual([cursorIndex, cursorIndex]);
  expect(await tab.boundingBox()).toEqual(editingBounds);
  await runtime.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
  await expect(label).toHaveText(originalName);

  await tab.dblclick();
  await expect(input).toBeFocused();
  await runtime.keyboard.insertText('My Custom Tab');
  await expect(input).toHaveValue('My Custom Tab');
  await runtime.keyboard.press('Enter');
  await expect(input).toHaveCount(0);
  await expect(label).toHaveText('My Custom Tab');
});

for (const entry of ['button', 'context menu'] as const) {
  test(`close tab via ${entry} removes the selected tab`, async ({ shelfApp: { page } }) => {
    const runtime = await ensureConnected(page);

    const tabs = runtime.locator('.tab-bar .tab');
    const countBefore = await tabs.count();
    await runtime.keyboard.press(`${modifier}+t`);
    await expect(tabs).toHaveCount(countBefore + 1, { timeout: 5_000 });

    await tabs.last().dblclick();
    const input = runtime.locator('.tab-rename-input');
    await input.fill('Tab to close');
    await input.press('Enter');
    const target = tabs.filter({ has: runtime.getByText('Tab to close', { exact: true }) });
    await expect(target).toBeVisible();

    if (entry === 'button') {
      await target.locator('.tab-close').click();
    } else {
      await target.click({ button: 'right' });
      await runtime.getByRole('button', { name: 'Close', exact: true }).click();
    }
    await expect(target).toHaveCount(0);
    await expect(tabs).toHaveCount(countBefore);
  });
}

// ── Project Disconnect / Reconnect ──

test('disconnect removes tabs, reconnect restores', async ({ shelfApp: { page } }) => {
  const runtime = await ensureConnected(page);

  const tabs = runtime.locator('.tab-bar .tab');
  await expect(tabs.first()).toBeVisible({ timeout: 3_000 });

  // Disconnect via context menu
  const item = page.locator('.sidebar-item').first();
  await item.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Disconnect' }).click();

  // Tabs should be gone, connect prompt appears
  const prompt = page.locator('.connect-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });

  // Reconnect
  const reconnected = await connectToProject(page);
  await expect(reconnected.locator('.tab-bar .tab')).toHaveCount(1, { timeout: 5_000 });
});

// ── Project Switch ──

test('switching between projects preserves each visible terminal buffer', async ({ shelfApp: { page } }) => {
  const first = await setupProject(page);
  const second = await setupProject(page);
  const items = page.locator('.sidebar-item');
  await expect(items).toHaveCount(2);

  const projects = [
    { row: items.nth(0), runtime: first, output: 'SHELF_TEST_P1' },
    { row: items.nth(1), runtime: second, output: 'SHELF_TEST_P2' },
  ];

  for (const { row, runtime, output } of projects) {
    await row.click();
    await expect(row).toHaveClass(/active/);
    const terminal = runtime.locator('.terminal-container:visible');
    await expect(terminal).toBeVisible();
    await terminal.locator('.xterm-helper-textarea').focus();
    await runtime.keyboard.type(`echo ${output}`);
    await runtime.keyboard.press('Enter');
    // Match a whole buffer line so the echoed command cannot satisfy the check.
    await expect.poll(async () => (await readActiveTerminalText(runtime)).split('\n')).toContain(output);
  }

  for (const { row, runtime, output } of projects) {
    await row.click();
    await expect(row).toHaveClass(/active/);
    const active = await selectedProjectPage(page);
    expect(active).toBe(runtime);
    await expect(active.locator('.terminal-container:visible')).toBeVisible();
    const lines = (await readActiveTerminalText(active)).split('\n');
    expect(lines.filter(line => /^SHELF_TEST_P[12]$/.test(line))).toEqual([output]);
  }
});

test('switching tabs within a project shows correct terminal', async ({ shelfApp: { page } }) => {
  const runtime = await ensureConnected(page);

  const tabs = runtime.locator('.tab-bar .tab');
  if (await tabs.count() < 2) {
    await runtime.keyboard.press(`${modifier}+t`);
    await expect(tabs).toHaveCount(2, { timeout: 5_000 });
    await runtime.waitForTimeout(1000);
  }

  await tabs.nth(0).click();
  let visibleTerminal = runtime.locator('.terminal-container:visible');
  await expect(visibleTerminal).toBeVisible({ timeout: 3_000 });

  await tabs.nth(1).click();
  visibleTerminal = runtime.locator('.terminal-container:visible');
  await expect(visibleTerminal).toBeVisible({ timeout: 3_000 });

  await tabs.nth(0).click();
  visibleTerminal = runtime.locator('.terminal-container:visible');
  await expect(visibleTerminal).toBeVisible({ timeout: 3_000 });
});

test('dragging a tab title preserves the active terminal and its contents', async ({ shelfApp: { page } }, info) => {
  const runtime = await ensureConnected(page);
  const labels = runtime.locator('.tab-bar .tab-label');
  const activeLabel = runtime.locator('.tab-bar .tab.active .tab-label');
  const input = runtime.locator('.xterm-helper-textarea:visible');
  const rename = async (index: number, name: string) => {
    await labels.nth(index).dblclick();
    const field = runtime.getByRole('textbox', { name: 'Tab name' });
    await field.fill(name);
    await field.press('Enter');
    await expect(labels.nth(index)).toHaveText(name);
  };
  await rename(0, 'First terminal');
  await runtime.keyboard.press(`${modifier}+t`);
  await expect(labels).toHaveCount(2);
  await rename(1, 'Second terminal');
  await expect(activeLabel).toHaveText('Second terminal');
  await input.focus();
  await expect(input).toBeFocused();
  await runtime.keyboard.type('echo ACTIVE_TAB_CONTENT');
  await runtime.keyboard.press('Enter');
  await expect.poll(() => readActiveTerminalText(runtime)).toMatch(/^ACTIVE_TAB_CONTENT$/m);

  await labels.nth(1).dragTo(labels.nth(0));
  await expect(labels).toHaveText(['Second terminal', 'First terminal']);
  await expect(activeLabel).toHaveText('Second terminal');
  await expect(input).toBeFocused();
  await expect.poll(() => readActiveTerminalText(runtime)).toMatch(/^ACTIVE_TAB_CONTENT$/m);

  await labels.nth(0).dblclick();
  await runtime.getByRole('textbox', { name: 'Tab name' }).fill('Renamed by clicking away');
  await runtime.locator('.terminal-container:visible .xterm-screen').click({ position: { x: 10, y: 40 } });
  await expect(labels).toHaveText(['Renamed by clicking away', 'First terminal']);
  await labels.nth(1).click();
  await expect(activeLabel).toHaveText('First terminal');
  await expect(input).toBeFocused();
  await runtime.keyboard.press(`${modifier}+1`);
  await expect(activeLabel).toHaveText('Renamed by clicking away');
  await expect.poll(() => readActiveTerminalText(runtime)).toMatch(/^ACTIVE_TAB_CONTENT$/m);
  await runtime.screenshot({ path: info.outputPath('tab-drag-terminal.png') });
});

// ── Project Switch via Keyboard ──

test('mod+ArrowDown/ArrowUp switches active project', async ({ shelfApp: { page } }) => {
  // Ensure 2 projects exist
  const items = page.locator('.sidebar-item');
  while (await items.count() < 2) {
    await setupProject(page);
  }

  // Activate first project
  await items.nth(0).click();
  await expect(items.nth(0)).toHaveClass(/active/, { timeout: 3_000 });

  // mod+ArrowDown → second project
  await page.keyboard.press(`${modifier}+ArrowDown`);
  await expect(items.nth(1)).toHaveClass(/active/, { timeout: 3_000 });

  // mod+ArrowUp → back to first project
  await page.keyboard.press(`${modifier}+ArrowUp`);
  await expect(items.nth(0)).toHaveClass(/active/, { timeout: 3_000 });
});

// ── Project Reorder ──

test('terminal content preserved after project reorder', async ({ shelfApp: { page } }) => {
  // Ensure 2 connected projects
  const items = page.locator('.sidebar-item');
  while (await items.count() < 2) {
    await setupProject(page);
  }

  // Connect project 1 and produce identifiable output
  await items.nth(0).click();
  const first = await ensureConnected(page);
  await page.waitForTimeout(500);
  let terminal = first.locator('.terminal-container:visible');
  await terminal.locator('.xterm-helper-textarea').focus();
  await first.keyboard.type('echo REORDER_P1\n');
  await page.waitForTimeout(1000);

  // Connect project 2 and produce identifiable output
  await items.nth(1).click();
  const second = await ensureConnected(page);
  await page.waitForTimeout(500);
  terminal = second.locator('.terminal-container:visible');
  await terminal.locator('.xterm-helper-textarea').focus();
  await second.keyboard.type('echo REORDER_P2\n');
  await page.waitForTimeout(1000);

  // Reorder: dispatch drag events to swap project 0 and 1
  const srcItem = items.nth(0);
  const dstItem = items.nth(1);
  const srcBox = await srcItem.boundingBox();
  const dstBox = await dstItem.boundingBox();
  if (!srcBox || !dstBox) throw new Error('Cannot get bounding boxes for sidebar items');

  await page.evaluate(({ srcSel, dstSel }) => {
    const src = document.querySelectorAll('.sidebar-item')[srcSel];
    const dst = document.querySelectorAll('.sidebar-item')[dstSel];

    const dt = new DataTransfer();
    dt.setData('text/plain', '0');

    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: dt }));
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true }));
  }, { srcSel: 0, dstSel: 1 });
  await page.waitForTimeout(500);

  // Check active project terminal is still visible and has content
  terminal = second.locator('.terminal-container:visible');
  await expect(terminal).toBeVisible({ timeout: 5_000 });
  expect((await readActiveTerminalText(second)).length).toBeGreaterThan(0);

  // Switch to the other project and verify its terminal too
  await items.nth(0).click();
  await page.waitForTimeout(500);
  terminal = first.locator('.terminal-container:visible');
  await expect(terminal).toBeVisible({ timeout: 5_000 });
  expect((await readActiveTerminalText(first)).length).toBeGreaterThan(0);
});

// ── Dev Tools ──

test('mod+Shift+D toggles dev tools panel', async ({ shelfApp: { page } }) => {
  const panel = page.locator('.devtools-panel');
  const collapsed = page.locator('.right-tab-btn', { hasText: 'Dev Tools' });

  // Initially footer toggle visible (inactive), panel hidden
  await expect(collapsed).toBeVisible({ timeout: 3_000 });
  await expect(collapsed).not.toHaveClass(/active/);
  await expect(panel).not.toBeVisible();

  // Open via keyboard — toggle stays visible but becomes active
  await page.keyboard.press(`${modifier}+Shift+d`);
  await expect(panel).toBeVisible({ timeout: 3_000 });
  await expect(collapsed).toBeVisible();
  await expect(collapsed).toHaveClass(/active/);

  // Close via keyboard — active class removed
  await page.keyboard.press(`${modifier}+Shift+d`);
  await expect(panel).not.toBeVisible();
  await expect(collapsed).toBeVisible();
  await expect(collapsed).not.toHaveClass(/active/);
});

test('dev tools panel opens via footer toggle click', async ({ shelfApp: { page } }) => {
  const panel = page.locator('.devtools-panel');
  const collapsed = page.locator('.right-tab-btn', { hasText: 'Dev Tools' });

  await expect(collapsed).toBeVisible({ timeout: 3_000 });
  await collapsed.click();
  await expect(panel).toBeVisible({ timeout: 3_000 });

  // Close via × button
  await panel.getByRole('button', { name: 'Close Dev Tools' }).click();
  await expect(panel).not.toBeVisible();
});

test('dev tools accordion expands and collapses', async ({ shelfApp: { page } }) => {
  await page.keyboard.press(`${modifier}+Shift+d`);
  const panel = page.locator('.devtools-panel');
  await expect(panel).toBeVisible({ timeout: 3_000 });

  // Base64 should be expanded by default
  const base64Header = panel.locator('.devtools-section-header', { hasText: 'Base64' });
  const base64Body = base64Header.locator('..').locator('.devtools-section-body');
  await expect(base64Body).toBeVisible();

  // Collapse Base64
  await base64Header.click();
  await expect(base64Body).not.toBeVisible();

  // Expand JSON
  const jsonHeader = panel.locator('.devtools-section-header', { hasText: 'JSON' });
  await jsonHeader.click();
  const jsonBody = jsonHeader.locator('..').locator('.devtools-section-body');
  await expect(jsonBody).toBeVisible();

  // Close panel
  await page.keyboard.press(`${modifier}+d`);
});

// ── Command Picker ──

test('mod+P toggles command picker', async ({ shelfApp: { page } }, testInfo) => {
  const runtime = await ensureConnected(page);

  const picker = runtime.locator('.command-picker-overlay');
  await expect(picker).not.toBeVisible();

  await runtime.keyboard.press(`${modifier}+p`);
  await expect(picker).toBeVisible({ timeout: 3_000 });
  const filter = picker.locator('input');
  await expect(filter).toBeFocused();
  await runtime.keyboard.type('draft filter');
  await expect(filter).toHaveValue('draft filter');
  await runtime.screenshot({ path: testInfo.outputPath('command-picker-focus.png') });
  await expect.soft(filter).toHaveCSS('outline-style', 'none', { timeout: 1000 });

  await runtime.keyboard.press('Escape');
  await expect(picker).not.toBeVisible();
  await expect(runtime.locator('.xterm-helper-textarea').first()).toBeFocused();

  await runtime.keyboard.press(`${modifier}+p`);
  await expect(filter).toHaveValue('');
  await filter.fill('draft filter');
  const bounds = (await filter.boundingBox())!;
  await runtime.mouse.move(bounds.x + 20, bounds.y + bounds.height / 2);
  await runtime.mouse.down();
  await runtime.mouse.move(2, 2, { steps: 5 });
  await runtime.mouse.up();
  await expect(filter).toHaveValue('draft filter');
  await runtime.mouse.click(2, 2);
  await expect(picker).toBeHidden();
  await expect(runtime.locator('.xterm-helper-textarea').first()).toBeFocused();
});

// ── New Project via Keyboard ──

test('empty workspace action and mod+O open the folder picker', async ({ shelfApp: { page } }) => {
  const picker = page.getByRole('dialog', { name: 'New Project', exact: true });
  const search = picker.getByRole('textbox', { name: 'Search folders or enter a path' });
  const cancel = picker.getByRole('button', { name: 'Cancel', exact: true });
  await expect(picker).not.toBeVisible();

  await page.getByRole('button', { name: 'Open a project folder' }).click();
  await expect(search).toBeFocused();
  await cancel.click();
  await expect(picker).not.toBeVisible();

  await page.keyboard.press(`${modifier}+o`);
  await expect(search).toBeFocused();

  await cancel.click();
  await expect(picker).not.toBeVisible();
});

// ── Split View ──

test('mod+shift+backslash toggles split view', async ({ shelfApp: { page } }) => {
  const runtime = await ensureConnected(page);

  const tabs = runtime.locator('.tab-bar .tab');
  const before = await tabs.count();

  // Open split — adds a new tab
  await runtime.keyboard.press(`${modifier}+Shift+\\`);
  await expect(tabs).toHaveCount(before + 1, { timeout: 5_000 });

  // Close split — removes the split tab
  await runtime.keyboard.press(`${modifier}+Shift+\\`);
  await expect(tabs).toHaveCount(before, { timeout: 5_000 });
});

// ── Tab Switch via Keyboard ──

test('mod+Shift+brackets switches tabs', async ({ shelfApp: { page } }) => {
  const runtime = await ensureConnected(page);

  const tabs = runtime.locator('.tab-bar .tab');
  if (await tabs.count() < 2) {
    await runtime.keyboard.press(`${modifier}+t`);
    await expect(tabs).toHaveCount(2, { timeout: 5_000 });
    await runtime.waitForTimeout(500);
  }

  // Activate first tab
  await tabs.nth(0).click();
  await expect(tabs.nth(0)).toHaveClass(/active/, { timeout: 3_000 });

  // mod+Shift+] → next tab
  await runtime.keyboard.press(`${modifier}+Shift+]`);
  await expect(tabs.nth(1)).toHaveClass(/active/, { timeout: 3_000 });

  // mod+Shift+[ → prev tab
  await runtime.keyboard.press(`${modifier}+Shift+[`);
  await expect(tabs.nth(0)).toHaveClass(/active/, { timeout: 3_000 });
});

// ── Close Project ──

test('mod+W closes active project', async ({ shelfApp: { page } }) => {
  // Ensure at least 2 projects so closing one still leaves another
  while (await page.locator('.sidebar-item').count() < 2) {
    await setupProject(page);
  }

  const items = page.locator('.sidebar-item');
  const before = await items.count();

  await page.keyboard.press(`${modifier}+w`);
  const modal = page.getByRole('dialog', { name: 'Remove Project' });
  await modal.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(items).toHaveCount(before - 1, { timeout: 5_000 });
});

test('close project via context menu removes it', async ({ shelfApp: { page } }) => {
  // Ensure at least 1 project
  if (await page.locator('.sidebar-item').count() === 0) {
    await setupProject(page);
  }

  const items = page.locator('.sidebar-item');
  const before = await items.count();

  const openRemove = async () => {
    await items.last().click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Remove' }).click();
    return page.getByRole('dialog', { name: 'Remove Project' });
  };
  const modal = await openRemove();
  const confirm = modal.getByRole('button', { name: 'Remove', exact: true });
  await expect(confirm).toBeVisible();
  const bounds = (await confirm.boundingBox())!;
  await modal.page().mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await modal.page().mouse.down();
  await modal.page().mouse.move(2, 2, { steps: 5 });
  await modal.page().mouse.up();
  await expect(confirm).toBeVisible();
  await modal.page().mouse.click(2, 2);
  await modalDismissed(confirm);
  await expect(items).toHaveCount(before);

  const reopenedModal = await openRemove();
  await reopenedModal.getByRole('button', { name: 'Remove', exact: true }).click();

  await expect(items).toHaveCount(before - 1, { timeout: 5_000 });
});

// ── BottomBar grouping ──

// The right cluster is split into three divider-separated groups —
// version | Projects and Search Everywhere | right sidebar controls.
// No project needed: the bottom bar is always mounted.
test('bottom bar groups the right cluster with dividers', async ({ shelfApp: { page } }) => {
  const groups = page.locator('.bottom-bar-right > .bottom-bar-group');
  const seps = page.locator('.bottom-bar-right > .bottom-bar-vsep');
  await expect(groups).toHaveCount(3);
  await expect(seps).toHaveCount(2);

  const projectButtons = groups.nth(1).getByRole('button');
  await expect(projectButtons).toHaveCount(2);
  await expect(projectButtons.nth(0)).toHaveAccessibleName('Projects');
  await expect(projectButtons.nth(1)).toHaveAccessibleName('Search Everywhere');

  const rightButtons = groups.nth(2).getByRole('button');
  const expected = ['Autopilot', 'Notes', 'Git', 'Skills', 'MCP', 'Backup', 'Dev Tools'];
  await expect(rightButtons).toHaveCount(expected.length);
  for (const [index, name] of expected.entries()) {
    await expect(rightButtons.nth(index)).toHaveAccessibleName(name);
  }
});

// The grouped MCP icon opens the MCP right-sidebar view (it lives in group 3).
test('bottom bar MCP icon toggles the MCP view', async ({ shelfApp: { page } }) => {
  const mcpBtn = page.locator('.bottom-bar-right .right-tab-btn', { hasText: 'MCP' });
  const view = page.locator('.mcp-view');

  await expect(mcpBtn).toBeVisible({ timeout: 3_000 });
  await expect(mcpBtn).not.toHaveClass(/active/);
  await expect(view).not.toBeVisible();

  await mcpBtn.click();
  await expect(view).toBeVisible({ timeout: 3_000 });
  await expect(mcpBtn).toHaveClass(/active/);

  // Close via the panel's × — toggle goes inactive.
  await view.locator('.notes-close').click();
  await expect(view).not.toBeVisible();
  await expect(mcpBtn).not.toHaveClass(/active/);
});

test('Notes offers creation only after a project is selected', async ({ shelfApp: { page } }) => {
  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  const notes = page.locator('.notes-view');
  await expect(notes).toContainText('No project selected');
  await expect(notes.getByRole('button', { name: 'New note', exact: true })).toHaveCount(0);
});

test('Copy Note ID keeps a blank note and its edit draft on the current tab', async ({ shelfApp: { app, page } }) => {
  await setupProject(page);
  await openAgentTab(page);
  const terminal = page.locator('.tab-bar .tab').first();
  await terminal.click();
  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  const notes = page.getByRole('complementary', { name: 'Notes' });
  await notes.getByRole('button', { name: 'New note' }).click();
  await notes.getByRole('dialog', { name: 'New note' }).getByRole('button', { name: 'Blank note' }).click();
  const copy = notes.getByRole('button', { name: 'Copy Note ID', exact: true });
  const editor = notes.getByRole('textbox', { name: 'Markdown body' });
  await expect(editor).toHaveValue('');
  const readNotes = () => page.evaluate(async () => {
    const [project] = await window.shelfApi.project.getAll();
    return window.shelfApi.notes.listRoot(project.id);
  });
  const [blank] = await readNotes();
  const readClipboard = () => app.evaluate(({ clipboard }) => clipboard.readText());
  await copy.click();
  await expect.poll(readClipboard).toBe(blank.id);

  // Freeze renderer time so a write here can only come from the action itself.
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await editor.fill('Review the local project changes');
  await app.evaluate(({ clipboard }) => clipboard.writeText('sentinel'));
  await copy.click();
  await expect.poll(readClipboard).toBe(blank.id);
  expect(await readNotes()).toEqual([blank]);
  await expect(terminal).toHaveClass(/active/);
  await expect(editor).toHaveValue('Review the local project changes');
  await expect(notes.getByRole('button', { name: 'Preview', exact: true })).toBeVisible();
});

test('destructive confirmation uses the dark and light theme button pairs', async ({ shelfApp: { page } }, info) => {
  await setupProject(page);
  for (const [theme, foreground, background, hover] of [
    ['catppuccin-mocha', 'rgb(30, 30, 46)', 'rgb(247, 168, 189)', 'rgb(255, 194, 209)'],
    ['catppuccin-latte', 'rgb(255, 255, 255)', 'rgb(153, 33, 57)', 'rgb(125, 24, 47)'],
  ]) {
    await selectTheme(page, theme);
    await page.locator('.sidebar-item').last().click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Remove' }).click();
    const modal = page.getByRole('dialog', { name: 'Remove Project' });
    const button = modal.getByRole('button', { name: 'Remove', exact: true });
    await expect(button).toHaveCSS('color', foreground);
    await modal.page().mouse.move(0, 0);
    await expect(button).toHaveCSS('background-color', background);
    const screenshot = info.outputPath(`${theme}-remove.png`);
    await modal.page().screenshot({ path: screenshot });
    await info.attach(theme, { path: screenshot, contentType: 'image/png' });
    await button.hover();
    await expect(button).toHaveCSS('background-color', hover);
    await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
    await modalDismissed(button);
  }
});
