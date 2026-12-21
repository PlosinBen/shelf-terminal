import type { Locator } from '@playwright/test';
import { expect, selectTheme, shelfModalPanel, stubLocalFonts, test } from './helpers';
import { expectPanelContrast, withPanelThemes } from './fixtures/panel-contrast';
import { themes } from '../src/renderer/themes';

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });

test('Theme preserves native selection and previews every palette in the draft', async ({ shelfApp: { page } }, info) => {
  await stubLocalFonts(page);
  await selectTheme(page, 'dracula');
  const open = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = await shelfModalPanel(page, '.settings-panel');
    await settings.getByRole('tab', { name: 'Appearance', exact: true }).click();
    return settings;
  };
  const settings = await open();
  const select = settings.getByRole('combobox', { name: 'Theme' });
  await expect(select).toHaveCSS('height', '34px');
  const screenshot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });
  const swatchStyle = (element: Locator) => element.evaluate(node => {
    const style = getComputedStyle(node, '::before');
    return [style.width, style.height, style.borderTopWidth, style.backgroundClip, style.backgroundRepeat,
      style.getPropertyValue('--theme-swatch-bg'), style.getPropertyValue('--theme-swatch-accent')];
  });
  for (const theme of themes) {
    const expected = ['22px', '16px', '1px', 'padding-box', 'no-repeat', theme.ui.bg, theme.ui.accent];
    await select.selectOption(theme.name);
    expect(await swatchStyle(select)).toEqual(expected);
    const option = select.locator(`option[value="${theme.name}"]`);
    expect(await swatchStyle(option)).toEqual(expected);
  }

  for (const name of ['dracula', 'catppuccin-latte']) {
    await select.selectOption(name);
    if (name === 'dracula') await screenshot('dracula-theme-closed');
    await select.click();
    await expect(page.locator('#settings-theme:open')).toHaveCount(1);
    if (name === 'dracula') {
      await withPanelThemes(page, async label => {
        for (const theme of themes) {
          await expectPanelContrast(select.getByRole('option', { name: theme.label, exact: true }), `${label} · ${theme.label}`);
        }
      });
      await screenshot('dracula-theme-open');
    }
    await page.keyboard.press('Escape');
    await expect(page.locator('#settings-theme:open')).toHaveCount(0);
    await expect(select).toHaveValue(name);
  }

  await select.press('Space');
  await expect(page.locator('#settings-theme:open')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(select).not.toHaveValue('catppuccin-latte');
  await expect(select).toBeFocused();
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  const reopened = await open();
  const saved = reopened.getByRole('combobox', { name: 'Theme' });
  await expect(saved).toHaveValue('dracula');
  await saved.click();
  await saved.getByRole('option', { name: 'Catppuccin Latte', exact: true }).click();
  await expect(saved).toHaveValue('catppuccin-latte');
  await reopened.getByRole('button', { name: 'Save', exact: true }).click();
  const latte = (await open()).getByRole('combobox', { name: 'Theme' });
  await expect(latte).toHaveValue('catppuccin-latte');
  await screenshot('latte-theme-closed');
  await latte.click();
  await screenshot('latte-theme-open');
});

function fieldStyle(field: Locator) {
  return field.evaluate(element => {
    const style = getComputedStyle(element);
    return {
      background: style.backgroundColor,
      border: style.borderTop,
      radius: style.borderTopLeftRadius,
      fontSize: style.fontSize,
      padding: style.padding,
    };
  });
}

for (const theme of ['tokyo-night', 'catppuccin-latte']) {
  test(`standard form controls in Settings, Backup and MCP use the same tokens in ${theme}`, async ({ shelfApp: { page } }, testInfo) => {
    await page.setViewportSize({ width: 1050, height: 900 });
    await selectTheme(page, theme);
    const screenshot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${theme}-${name}.png`), animations: 'disabled' });
    const radius = (value: string) => page.evaluate(value => {
      document.documentElement.style.setProperty('--radius-control', value);
    }, value);
    const originalRadius = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--radius-control'));

    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.locator('.settings-panel');
    const path = settings.getByRole('textbox', { name: 'Default Local Path' });
    const standard = await fieldStyle(path);
    const placeholder = await path.evaluate(element => getComputedStyle(element, '::placeholder').color);
    expect(standard).toMatchObject({ radius: '4px', fontSize: '14px', padding: '8px' });
    await radius('11px');
    await expect(path).toHaveCSS('border-radius', '11px');
    await radius(originalRadius);
    await screenshot('settings');
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click();

    await page.getByRole('button', { name: 'Backup', exact: true }).click();
    const backup = page.getByRole('complementary', { name: 'Backup' });
    const url = backup.getByRole('textbox', { name: 'Backup URL' });
    expect(await fieldStyle(url)).toEqual(standard);
    await radius('11px');
    await expect(url).toHaveCSS('border-radius', '11px');
    await radius(originalRadius);
    const saveSettings = backup.getByRole('button', { name: 'Save settings' });
    await expect(saveSettings).toBeDisabled();
    await expect(saveSettings).toHaveCSS('opacity', '0.5');
    await expect(saveSettings).toHaveCSS('cursor', 'default');
    await expect(saveSettings).toHaveCSS('height', '34px');
    const disabledBackground = await saveSettings.evaluate(element => getComputedStyle(element).backgroundColor);
    await saveSettings.hover();
    await expect(saveSettings).toHaveCSS('background-color', disabledBackground);
    await screenshot('backup-disabled');
    await backup.getByRole('button', { name: 'Close Backup' }).click();

    await page.getByRole('button', { name: 'MCP', exact: true }).click();
    const mcp = page.getByRole('complementary', { name: 'MCP' });
    await mcp.getByRole('button', { name: 'Add server' }).click();
    const name = mcp.getByRole('textbox', { name: 'Name', exact: true });
    const command = mcp.getByRole('textbox', { name: 'Command', exact: true });
    await expect(mcp.getByRole('combobox', { name: 'Transport' })).toHaveCSS('height', '34px');
    expect(await fieldStyle(command)).toEqual(standard);
    expect(await command.evaluate(element => getComputedStyle(element, '::placeholder').color)).toBe(placeholder);
    await radius('11px');
    await expect(command).toHaveCSS('border-radius', '11px');
    await radius(originalRadius);
    await name.fill('docs');
    await mcp.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(command).toHaveAccessibleDescription('Command is required for a stdio server');
    const errorBorder = await command.evaluate(element => getComputedStyle(element).borderTopColor);
    await screenshot('mcp-invalid');
    await command.click();
    await expect(command).toHaveCSS('outline-style', 'none');
    await expect(command).not.toHaveCSS('border-top-color', errorBorder);
    await expect(command).toHaveAccessibleDescription('Command is required for a stdio server');
    await screenshot('mcp-invalid-focused');
    await command.press('Tab');
    await expect(command).toHaveCSS('border-top-color', errorBorder);
    await command.fill('node');
    await expect(command).not.toHaveAttribute('aria-invalid');
    await screenshot('mcp');

    const handle = mcp.locator('.right-panel-resize-handle');
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 25);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 120, box.y + 25, { steps: 3 });
    await page.mouse.up();
    await expect(mcp).toHaveCSS('width', '280px');
    await expect.poll(() => mcp.locator('.mcp-form').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await screenshot('mcp-narrow');
  });
}
