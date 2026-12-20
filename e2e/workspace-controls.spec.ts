import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect, stubLocalFonts, connectToProject } from './helpers';
import { launchElectron } from './launch-electron';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const focusControls = `${modifier}+Shift+F6`;

test('workspace control shortcut reaches both separators and every toolbar toggle', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  const header = page.locator('.sidebar-header');
  await header.click({ position: { x: 40, y: 5 } });
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toHaveCount(0);
  await page.keyboard.press(focusControls);
  const sidebar = page.getByRole('separator', { name: 'Resize Projects' });
  await expect(sidebar).toBeFocused();
  await expect(sidebar).toHaveAttribute('aria-orientation', 'vertical');
  await expect(sidebar).toHaveCSS('opacity', '1');
  await expect(sidebar).toHaveCSS('outline-style', 'solid');
  await expect(sidebar).toHaveCSS('outline-width', '2px');
  await page.screenshot({ path: testInfo.outputPath('sidebar-separator-focus.png') });
  const before = Number(await sidebar.getAttribute('aria-valuenow'));
  await page.keyboard.press('ArrowRight');
  await expect(sidebar).toHaveAttribute('aria-valuenow', String(before + 16));
  await expect(page.locator('.sidebar')).toHaveCSS('width', `${before + 16}px`);
  await expect.poll(async () => {
    return JSON.parse(await fs.readFile(path.join(userDataDir, 'settings.json'), 'utf8')).settings.sidebarWidth;
  }).toBe(before + 16);
  await page.keyboard.press('Tab');
  await expect(sidebar).toBeFocused();

  const footerControls = page.locator('.bottom-bar .right-tab-btn');
  await expect(footerControls).toHaveCount(9);
  for (const control of await footerControls.all()) {
    await page.keyboard.press(focusControls);
    await expect(control).toBeFocused();
    await expect(control).toHaveCSS('outline-style', 'solid');
    await expect(control).toHaveAttribute('tabindex', '-1');
  }
  await expect(page.locator('.bottom-bar .right-tab-btn[aria-pressed]')).toHaveCount(8);
  await page.keyboard.press('Escape');
  await expect(page.locator(':focus')).toHaveCount(0);

  await page.getByRole('button', { name: 'Notes', exact: true }).press('Enter');
  const notes = page.getByRole('separator', { name: /^Resize Notes/ });
  await expect(notes).toBeVisible();
  // The right-side separator appears in workspace order before the footer.
  for (let i = 0; i < 12 && !(await notes.evaluate(node => node === document.activeElement)); i++) {
    await page.keyboard.press(focusControls);
  }
  await expect(notes).toBeFocused();
  await expect(notes).toHaveCSS('opacity', '1');
  await expect(notes).toHaveCSS('outline-style', 'solid');
  await expect(notes).toHaveCSS('outline-width', '2px');
  await page.screenshot({ path: testInfo.outputPath('panel-separator-focus.png') });
  await expect(notes).toHaveAttribute('aria-valuenow', '400');
  await page.keyboard.press('ArrowLeft');
  await expect(notes).toHaveAttribute('aria-valuenow', '416');
  await page.keyboard.press('Home');
  await expect(notes).toHaveAttribute('aria-valuenow', '280');
});

test('blank panel shortcuts can be assigned and cleared with the keyboard', async ({ shelfApp: { page } }) => {
  await stubLocalFonts(page);
  await page.keyboard.press(`${modifier}+,`);
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings.getByRole('tab', { name: 'Shortcuts' })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  const shortcuts = settings.getByRole('tab', { name: 'Shortcuts' });
  await expect(shortcuts).toBeFocused();
  await page.keyboard.press('Enter');
  const skills = settings.getByRole('button', { name: 'Skills', exact: true });
  for (const panel of ['Skills', 'MCP', 'Backup', 'Autopilot']) {
    await expect(settings.getByRole('button', { name: panel, exact: true })).toHaveText('Unbound');
  }
  for (let i = 0; i < 25 && !(await skills.evaluate(node => node === document.activeElement)); i++) {
    await page.keyboard.press('ArrowDown');
  }
  await expect(skills).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(skills).toHaveCSS('animation-name', 'pulse');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(skills).toHaveCSS('animation-name', 'none');
  await page.keyboard.press(`${modifier}+Shift+F7`);
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(settings).toBeHidden();
  await page.keyboard.press(`${modifier}+Shift+F7`);
  await expect(page.locator('.bottom-bar').getByRole('button', { name: 'Skills' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press(`${modifier}+,`);
  await settings.getByRole('tab', { name: 'Shortcuts' }).click();
  await skills.click();
  await expect(skills).toBeFocused();
  await page.keyboard.press('Backspace');
  await expect(skills).toHaveText('Unbound');
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(settings).toBeHidden();
  await page.keyboard.press(`${modifier}+Shift+F7`);
  await expect(page.locator('.bottom-bar').getByRole('button', { name: 'Skills' })).toHaveAttribute('aria-pressed', 'true');
});

test('New Project keeps Tab in its input and restores the opener on Escape', async ({ shelfApp: { page } }) => {
  const trigger = page.getByRole('button', { name: 'Settings', exact: true });
  await trigger.focus();
  await page.keyboard.press(`${modifier}+o`);
  const picker = page.getByRole('dialog', { name: 'New Project' });
  const query = picker.getByRole('textbox', { name: 'Search folders or enter a path' });
  await expect(query).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(query).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('terminal keyboard can reach workspace controls in the shell', async ({ shelfApp: { page, userDataDir } }) => {
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Workspace controls', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await page.getByRole('group', { name: 'Workspace controls', exact: true }).click();
  const runtime = await connectToProject(page);
  await expect(runtime.locator('.xterm-helper-textarea')).toBeFocused();
  await runtime.keyboard.press(focusControls);
  await expect(page.getByRole('separator', { name: 'Resize Projects' })).toBeFocused();
});

test('v0 settings retain custom bindings and upgrade to v1 on save', async ({ shelfApp: { app, userDataDir } }) => {
  await app.close();
  await fs.writeFile(path.join(userDataDir, 'settings.json'), JSON.stringify({
    keybindings: { toggleDevTools: 'mod+shift+F6', togglePm: 'mod+shift+m' },
    pmActive: true,
    telegram: { botToken: 'retired-fixture', chatId: '1' },
    providerModels: { claude: [{ id: 'custom' }], openai: [{ id: 'retired-model' }] },
  }));
  const restarted = await launchElectron({
    args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
    env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' },
  });
  try {
    const page = await restarted.firstWindow();
    const devTools = page.locator('.bottom-bar').getByRole('button', { name: 'Dev Tools', exact: true });
    await expect(devTools).toHaveAttribute('title', /F6/);
    await page.locator('.sidebar-header').click({ position: { x: 40, y: 5 } });
    await page.keyboard.press(focusControls);
    await expect(devTools).toHaveAttribute('aria-pressed', 'true');
    await stubLocalFonts(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings.getByRole('tab', { name: 'Model Catalog' })).toHaveCount(0);
    await expect(settings.getByRole('tab', { name: 'PM Agent' })).toHaveCount(0);
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(settings).toHaveCount(0);
    const stored = JSON.parse(await fs.readFile(path.join(userDataDir, 'settings.json'), 'utf8'));
    expect(stored).toMatchObject({
      schemaVersion: 1,
      settings: { keybindings: { toggleDevTools: 'mod+shift+F6', focusWorkspaceControls: '' } },
    });
    expect(stored.settings).not.toHaveProperty('pmActive');
    expect(stored.settings).not.toHaveProperty('telegram');
    expect(stored.settings.keybindings).not.toHaveProperty('togglePm');
    expect(stored.settings).not.toHaveProperty('providerModels');
  } finally {
    await restarted.close();
  }
});

test('sidebar pointer activation clears row focus while keyboard activation retains it', async ({ shelfApp: { page, userDataDir } }) => {
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Focus Project', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  const row = page.getByRole('group', { name: 'Focus Project', exact: true });
  await row.click();
  await expect(row).toHaveClass(/\bactive\b/);
  await page.keyboard.press('Escape');
  await expect(row).not.toBeFocused();
  await expect(row).toHaveCSS('outline-style', 'none');

  await row.focus();
  await page.keyboard.press('Enter');
  await expect(row).toBeFocused();
  await page.keyboard.press('Space');
  await expect(row).toBeFocused();
  await expect(row).toHaveCSS('outline-style', 'solid');
});
