import type { Locator } from '@playwright/test';
import { expect, selectTheme, test } from './helpers';

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });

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
