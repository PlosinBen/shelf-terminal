import { captureRightPanelDetail } from './fixtures/right-panel-detail';
import { connectToProject, test, expect, openAgentTab, selectTheme, sendAgentPrompt, stubNativeConfirmation } from './helpers';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

async function setupProject(page: Page) {
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  await expect(page.locator('.folder-picker-overlay')).toBeVisible({ timeout: 5_000 });
  await expect(page.locator('.fp-browser-path')).toContainText('/', { timeout: 5_000 });
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.locator('.folder-picker-overlay')).not.toBeVisible({ timeout: 3_000 });
  const prompt = page.locator('.connect-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });
  return connectToProject(page);
}

async function addMcpServerViaView(page: Page, name: string) {
  await page.locator('.right-tab-btn', { hasText: 'MCP' }).click();
  await expect(page.locator('.mcp-view')).toBeVisible();
  await page.locator('.mcp-add-btn').click();
  await page.locator('.mcp-form-row', { hasText: 'Name' }).locator('input').fill(name);
  await page.locator('.mcp-form-row', { hasText: 'Command' }).locator('input').fill('npx');
  await page.locator('.mcp-form-save').click();
  await expect(page.locator('.mcp-list-item', { hasText: name })).toBeVisible();
  // Close the panel (toggle off) so it doesn't sit over the agent view assertions.
  await page.locator('.mcp-view .notes-close').click();
}

// The app-level MCP manager, now a right-sidebar view (opened from the BottomBar,
// sibling to Skills). Pure renderer/IPC/store CRUD — no agent needed. Verifies
// add → list → edit(rename) → remove round-trips through the real mcp-store
// (writes the test userDataDir's mcp-servers.json).
//
// Server names are kept distinct from the args summary (and from each other) so
// `.mcp-list-item` hasText filters match on the NAME, not the command string.

test('MCP detail keeps the form and its actions accessible in a short window', async ({ shelfApp: { page, app } }, testInfo) => {
  await selectTheme(page, 'tokyo-night');
  await page.getByRole('button', { name: 'MCP', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'MCP' });
  const add = panel.getByRole('button', { name: '+ Add server' });
  await add.click();
  await expect(add).toBeHidden();
  await expect(panel.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await panel.getByLabel('Name').fill('docs-search');
  await panel.getByLabel('Transport').selectOption('http');
  await panel.getByLabel('URL').fill('https://docs.example.org/mcp');
  await panel.getByLabel('Headers').fill('Authorization=Bearer ${DOCS_TOKEN}');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  const edit = panel.getByRole('button', { name: 'Edit', exact: true });
  await edit.click();
  await captureRightPanelDetail(panel, 'mcp-detail', testInfo);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 400));
  const scroll = panel.locator('.right-detail-scroll');
  await scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(panel.getByRole('button', { name: 'Back to top: docs-search' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Save', exact: true })).toBeInViewport({ ratio: 1 });
  await panel.screenshot({ path: testInfo.outputPath('mcp-detail-compact-280.png'), scale: 'css' });
  const info = panel.getByRole('button', { name: 'Details', exact: true });
  await info.press('Enter');
  const details = panel.getByRole('dialog', { name: 'Details' });
  await expect(details).toContainText('Transport: http');
  await expect(details).not.toContainText(/docs.example.org|DOCS_TOKEN/);
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(edit).toBeFocused();
});

test('mcp: add, edit (rename), and remove a server via the MCP view', async ({ shelfApp }, testInfo) => {
  const { page, app } = shelfApp;

  // Open the MCP view from the BottomBar.
  await page.locator('.right-tab-btn', { hasText: 'MCP' }).click();
  await expect(page.locator('.mcp-view')).toBeVisible();
  await expect(page.locator('.mcp-view .right-panel-title', { hasText: 'MCP' })).toBeVisible();
  await expect(page.locator('.mcp-view').getByText('No MCP servers configured.', { exact: true })).toBeVisible();

  // Add a stdio server named "alpha".
  await page.locator('.mcp-add-btn').click();
  const panel = page.getByRole('complementary', { name: 'MCP' });
  await expect(panel).toHaveCSS('width', '400px');
  await expect.poll(() => panel.locator('.mcp-form').evaluate(form => form.scrollWidth <= form.clientWidth)).toBe(true);
  await page.locator('.mcp-form-row', { hasText: 'Name' }).locator('input').fill('alpha');
  await page.locator('.mcp-form-row', { hasText: 'Command' }).locator('input').fill('npx');
  await page.locator('.mcp-form-row', { hasText: 'Args' }).locator('textarea')
    .fill('-y\n@modelcontextprotocol/server-everything');
  const form = panel.locator('.mcp-form');
  const nameInput = form.locator('.mcp-form-row', { hasText: 'Name' }).locator('input');
  const cancel = panel.getByRole('button', { name: 'Cancel' });
  const save = panel.getByRole('button', { name: 'Save' });
  const env = form.getByPlaceholder('GITHUB_TOKEN=${GITHUB_TOKEN}');
  await env.press('Enter');
  await expect(env).toHaveValue('\n');
  await env.fill('');
  await env.press('Tab');
  await expect(nameInput).toBeFocused();
  await expect(nameInput).toHaveCSS('outline-style', 'solid');
  await expect(nameInput).toHaveCSS('outline-width', '2px');
  await expect.poll(async () => (await cancel.boundingBox())!.x < (await save.boundingBox())!.x).toBe(true);
  await page.keyboard.press('Shift+Tab');
  await expect(env).toBeFocused();
  await expect(env).toHaveCSS('outline-style', 'solid');
  await expect(env).toHaveCSS('outline-width', '2px');
  await page.screenshot({ path: testInfo.outputPath('mcp-form-env-focused.png') });
  await save.click();

  // It shows in the list with type + summary.
  const alpha = page.locator('.mcp-list-item', { hasText: 'alpha' });
  await expect(alpha).toBeVisible();
  await expect(alpha.locator('.panel-status-badge')).toHaveText('stdio');
  await expect(alpha.locator('.mcp-list-summary')).toContainText('npx -y @modelcontextprotocol/server-everything');

  // Edit → rename to "beta" (uses nextName under the hood).
  await alpha.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(nameInput).toHaveValue('alpha');
  await nameInput.fill('beta');
  await nameInput.press('Enter');
  await expect(form).toBeVisible();
  await cancel.click();
  await expect(form).toHaveCount(0);
  await expect(alpha).toBeVisible();
  await alpha.getByRole('button', { name: 'Edit' }).click();
  await expect(nameInput).toHaveValue('alpha');
  await nameInput.fill('beta');
  await page.locator('.mcp-form-save').click();
  await expect(page.locator('.mcp-list-item', { hasText: 'beta' })).toBeVisible();
  await expect(page.locator('.mcp-list-item', { hasText: 'alpha' })).toHaveCount(0);

  // Validation surfaces inline: a stdio server with no command can't be saved.
  await page.locator('.mcp-add-btn').click();
  await page.locator('.mcp-form-row', { hasText: 'Name' }).locator('input').fill('broken');
  await page.locator('.mcp-form-save').click();
  const command = page.getByRole('textbox', { name: 'Command', exact: true });
  await expect(command).toHaveAttribute('aria-invalid', 'true');
  await expect(command).toHaveAccessibleDescription('Command is required for a stdio server');
  await command.fill('node');
  await expect(command).not.toHaveAttribute('aria-invalid');
  await expect(page.locator('.mcp-form-error')).toHaveCount(0);
  await page.locator('.mcp-form-cancel').click();

  const beta = page.locator('.mcp-list-item', { hasText: 'beta' });
  const remove = beta.getByRole('button', { name: 'Remove' });
  const confirmation = await stubNativeConfirmation(app, false);
  await remove.click();
  await expect.poll(confirmation).toMatchObject({ message: expect.stringContaining('beta') });
  await expect(beta).toBeVisible();
  expect(await page.evaluate(() => window.shelfApi.mcp.get('beta'))).toBeTruthy();

  await stubNativeConfirmation(app, true);
  await remove.click();
  await expect(panel.getByText('No MCP servers configured.', { exact: true })).toBeVisible();
});

for (const { transport, field, configKey, requiredField, requiredValue } of [
  { transport: 'stdio', field: 'Env', configKey: 'env', requiredField: 'Command', requiredValue: 'node' },
  { transport: 'http', field: 'Headers', configKey: 'headers', requiredField: 'URL', requiredValue: 'https://example.com/mcp' },
]) {
  test(`mcp: validates ${field} drafts on add and edit`, async ({ shelfApp: { page, userDataDir } }) => {
    await page.locator('.right-tab-btn', { hasText: 'MCP' }).click();
    const view = page.locator('.mcp-view');
    const configFile = path.join(userDataDir, 'mcp-servers.json');
    const name = view.locator('.mcp-form-row', { hasText: 'Name' }).locator('input');
    const values = view.locator('.mcp-form-row', { hasText: field }).locator('textarea');
    const save = view.locator('.mcp-form-save');

    await view.locator('.mcp-add-btn').click();
    await name.fill('draft-server');
    await view.locator('.mcp-form select').selectOption(transport);
    await view.locator('.mcp-form-row', { hasText: requiredField }).locator('input').fill(requiredValue);
    const invalidAdd = 'TOKEN=abc==\n  \nMISSING_EQUALS\nEMPTY=';
    await values.fill(invalidAdd);
    await save.click();
    await expect(view.locator('.mcp-form-error')).toContainText(`${field} line 3`);
    await expect(values).toHaveValue(invalidAdd);
    await expect(name).toHaveValue('draft-server');
    await expect(view.locator('.mcp-list-item')).toHaveCount(0);
    expect(fs.existsSync(configFile)).toBe(false);

    await values.fill('TOKEN=abc==\n  \nEMPTY=');
    await save.click();
    const row = view.locator('.mcp-list-item', { hasText: 'draft-server' });
    await expect(row).toBeVisible();
    const before = fs.readFileSync(configFile, 'utf-8');
    expect(JSON.parse(before)['draft-server'][configKey]).toEqual({ TOKEN: 'abc==', EMPTY: '' });

    await row.getByRole('button', { name: 'Edit' }).click();
    await expect(values).toHaveValue('TOKEN=abc==\nEMPTY=');
    await name.fill('renamed-server');
    const invalidEdit = 'TOKEN=def==\n =missing-key';
    await values.fill(invalidEdit);
    await save.click();
    await expect(view.locator('.mcp-form-error')).toContainText(`${field} line 2`);
    await expect(values).toHaveValue(invalidEdit);
    await expect(name).toHaveValue('renamed-server');
    expect(fs.readFileSync(configFile, 'utf-8')).toBe(before);

    await values.fill('TOKEN=def==');
    await save.click();
    await expect(view.locator('.mcp-list-name')).toHaveText('renamed-server');
    const saved = JSON.parse(fs.readFileSync(configFile, 'utf-8'));
    expect(Object.keys(saved)).toEqual(['renamed-server']);
    expect(saved['renamed-server'][configKey]).toEqual({ TOKEN: 'def==' });
  });
}

for (const [theme, color] of [
  ['catppuccin-mocha', 'rgb(224, 108, 117)'],
  ['dracula', 'rgb(255, 161, 161)'],
  ['nord', 'rgb(240, 160, 168)'],
  ['catppuccin-latte', 'rgb(153, 33, 57)'],
  ['saffron', 'rgb(129, 41, 28)'],
]) {
  test(`mcp: validation uses the error color for ${theme}`, async ({ shelfApp: { page } }) => {
    await selectTheme(page, theme);
    await page.locator('.right-tab-btn', { hasText: 'MCP' }).click();
    await page.locator('.mcp-add-btn').click();
    await page.locator('.mcp-form-row', { hasText: 'Name' }).locator('input').fill('broken');
    await page.locator('.mcp-form-save').click();
    const error = page.locator('.mcp-form-error');
    await expect(error).toHaveText('Command is required for a stdio server');
    await expect(error).toHaveCSS('color', color);
  });
}

test('mcp: blocks the exact shelf name on add and rename while allowing shelf-tools', async ({ shelfApp: { page, userDataDir } }) => {
  await page.locator('.right-tab-btn', { hasText: 'MCP' }).click();
  const view = page.locator('.mcp-view');
  await expect(view).toBeVisible();
  await view.locator('.mcp-add-btn').click();
  const name = view.locator('.mcp-form-row', { hasText: 'Name' }).locator('input');
  await name.fill('shelf');
  await view.locator('.mcp-form-row', { hasText: 'Command' }).locator('input').fill('node');
  await view.locator('.mcp-form-save').click();
  await expect(view.locator('.mcp-form-error')).toContainText('reserved by Shelf');
  await expect(view.locator('.mcp-list-item')).toHaveCount(0);

  await name.fill('shelf-tools');
  await view.locator('.mcp-form-save').click();
  const row = view.locator('.mcp-list-item', { hasText: 'shelf-tools' });
  await expect(row).toBeVisible();
  const configFile = path.join(userDataDir, 'mcp-servers.json');
  const before = fs.readFileSync(configFile, 'utf-8');
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
  await name.fill('shelf');
  await view.locator('.mcp-form-save').click();
  await expect(view.locator('.mcp-form-error')).toContainText('reserved by Shelf');
  expect(fs.readFileSync(configFile, 'utf-8')).toBe(before);

  await name.fill('Shelf');
  await view.locator('.mcp-form-save').click();
  await expect(view.locator('.mcp-list-name')).toHaveText('Shelf');
  expect(Object.keys(JSON.parse(fs.readFileSync(configFile, 'utf-8')))).toEqual(['Shelf']);
});

for (const action of ['rename', 'remove'] as const) {
  test(`mcp: keeps a legacy shelf entry visible for ${action}`, async ({ shelfApp: { app, page, userDataDir } }) => {
    fs.writeFileSync(path.join(userDataDir, 'mcp-servers.json'), JSON.stringify({
      shelf: { type: 'stdio', command: 'legacy-command' },
    }));
    await page.locator('.right-tab-btn', { hasText: 'MCP' }).click();
    const view = page.locator('.mcp-view');
    const row = view.locator('.mcp-list-item', { hasText: 'shelf' });
    await expect(row).toBeVisible();
    if (action === 'remove') {
      await stubNativeConfirmation(app, true);
      await row.getByRole('button', { name: 'Remove', exact: true }).click();
      await expect(view.locator('.mcp-list-item')).toHaveCount(0);
    } else {
      await row.getByRole('button', { name: 'Edit', exact: true }).click();
      await view.locator('.mcp-form-row', { hasText: 'Name' }).locator('input').fill('my-shelf');
      await view.locator('.mcp-form-save').click();
      await expect(view.locator('.mcp-list-name')).toHaveText('my-shelf');
    }
    const saved = JSON.parse(fs.readFileSync(path.join(userDataDir, 'mcp-servers.json'), 'utf-8'));
    expect(saved).not.toHaveProperty('shelf');
    expect(saved).toEqual(action === 'rename' ? { 'my-shelf': { type: 'stdio', command: 'legacy-command' } } : {});
  });
}

// T2.3: an MCP config change on a LIVE agent session surfaces a per-tab
// "reconnect to apply" system line (MCP can't hot-reload). Mirrors the skill
// reload feedback test, inverted. Fake provider (SHELF_TEST_MODE=1).
test('mcp: a config change surfaces a "reconnect to apply" line in the live agent view', async ({ shelfApp }) => {
  const { page: shell } = shelfApp;
  const page = await setupProject(shell);
  await openAgentTab(page);

  // Make the session live (a no-op notice with no live session emits nothing).
  await sendAgentPrompt(page, 'text:hello');
  await expect(page.locator('.agent-messages')).toContainText('hello', { timeout: 8_000 });

  // Add an MCP server → onMcpChanged → subscriber emits the notice to this tab.
  await addMcpServerViaView(shell, 'gamma');

  await expect(page.locator('.agent-msg-system', { hasText: 'reconnect this project to apply' }))
    .toBeVisible({ timeout: 8_000 });
});
