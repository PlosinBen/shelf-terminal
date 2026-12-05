import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect, stubLocalFonts, connectToProject } from './helpers';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const focusControls = `${modifier}+Shift+F6`;

test('workspace control shortcut reaches both separators and every toolbar toggle', async ({ shelfApp: { page, userDataDir } }) => {
  const header = page.locator('.sidebar-header');
  await header.click({ position: { x: 40, y: 5 } });
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toHaveCount(0);
  await page.keyboard.press(focusControls);
  const sidebar = page.getByRole('separator', { name: 'Resize Projects' });
  await expect(sidebar).toBeFocused();
  await expect(sidebar).toHaveAttribute('aria-orientation', 'vertical');
  const before = Number(await sidebar.getAttribute('aria-valuenow'));
  await page.keyboard.press('ArrowRight');
  await expect(sidebar).toHaveAttribute('aria-valuenow', String(before + 16));
  await expect(page.locator('.sidebar')).toHaveCSS('width', `${before + 16}px`);
  await expect.poll(async () => {
    return JSON.parse(await fs.readFile(path.join(userDataDir, 'settings.json'), 'utf8')).sidebarWidth;
  }).toBe(before + 16);
  await page.keyboard.press('Tab');
  await expect(sidebar).toBeFocused();

  const toggles = page.locator('.bottom-bar .right-tab-btn');
  await expect(toggles).toHaveCount(8);
  for (const toggle of await toggles.all()) {
    await page.keyboard.press(focusControls);
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-pressed', /^(true|false)$/);
    await expect(toggle).toHaveAttribute('tabindex', '-1');
  }
  await page.keyboard.press('Escape');
  await expect(page.locator(':focus')).toHaveCount(0);

  await page.keyboard.press(`${modifier}+Shift+m`);
  const pm = page.getByRole('separator', { name: /^Resize PM/ });
  await expect(pm).toBeVisible();
  // The right-side separator appears in workspace order before the footer.
  for (let i = 0; i < 12 && !(await pm.evaluate(node => node === document.activeElement)); i++) {
    await page.keyboard.press(focusControls);
  }
  await expect(pm).toBeFocused();
  await expect(pm).toHaveAttribute('aria-valuenow', '400');
  await page.keyboard.press('ArrowLeft');
  await expect(pm).toHaveAttribute('aria-valuenow', '416');
  await page.keyboard.press('Home');
  await expect(pm).toHaveAttribute('aria-valuenow', '280');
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

test('terminal keyboard can reach shell controls across the project renderer boundary', async ({ shelfApp: { page, userDataDir } }) => {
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
