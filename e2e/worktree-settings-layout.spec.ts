import { WORKTREE_STARTUP_MESSAGE } from '../src/shared/autopilot';
import { test, expect } from './helpers';

test.use({ homeProjectDirectories: false });

test('Worktree settings use themed controls and fit at normal and narrow widths', async ({ shelfApp: { page } }, testInfo) => {
  await page.evaluate(() => Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true }));
  const openSettings = () => page.getByRole('button', { name: 'Settings', exact: true }).click();
  const panel = page.locator('.settings-panel');
  const worktree = panel.getByRole('button', { name: 'Worktree', exact: true });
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
    for (const header of ['Provider', 'Model ID', 'Effort']) {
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
