import { shelfModalPanel, modalDismissed, connectToProject, expect, stubLocalFonts, test } from './helpers';
import type { Page } from '@playwright/test';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const memoryValue = /\d+(?:\.\d)? (?:MiB|GiB)/;

test.setTimeout(60_000);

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

test('memory display defaults off and can be enabled and disabled for both status bars', async ({ shelfApp: { page: shell } }) => {
  await stubLocalFonts(shell);
  const footer = shell.locator('.bottom-bar-memory');
  await expect(footer).toHaveCount(0);
  const page = await setupProject(shell);
  const agentMemory = page.locator('.agent-status-memory');
  await page.locator('.tab-add').click({ button: 'right' });
  await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Claude', exact: true }).click();

  await expect(page.locator('.agent-status-bar:visible')).toBeVisible();
  await expect(agentMemory).toHaveCount(0);

  await page.keyboard.press(`${modifier}+,`);
  const settings = await shelfModalPanel(shell, '.settings-panel');
  const checkbox = settings.getByRole('checkbox', { name: 'Show memory usage' });
  const save = settings.getByRole('button', { name: 'Save', exact: true });
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await save.click();
  await modalDismissed(settings);
  await expect(footer).toBeVisible();

  await expect(shell.locator('.bottom-bar-memory-app')).toContainText(memoryValue, { timeout: 45_000 });
  await expect(shell.locator('.bottom-bar-memory-runtime')).toContainText(memoryValue, { timeout: 45_000 });
  await expect(shell.locator('.bottom-bar-memory-agents')).toContainText(memoryValue, { timeout: 45_000 });
  await expect(agentMemory).toContainText(memoryValue, { timeout: 45_000 });
  await shell.reload();
  await expect(footer).toBeVisible();
  await stubLocalFonts(shell);
  await page.keyboard.press(`${modifier}+,`);
  const reopened = await shelfModalPanel(shell, '.settings-panel');
  const reopenedCheckbox = reopened.getByRole('checkbox', { name: 'Show memory usage' });
  await expect(reopenedCheckbox).toBeChecked();
  await reopenedCheckbox.uncheck();
  await reopened.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(reopened);
  await expect(footer).toHaveCount(0);
  await expect(agentMemory).toHaveCount(0);
});
