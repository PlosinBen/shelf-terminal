import { expect, stubLocalFonts, test } from './helpers';
import type { Page } from '@playwright/test';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const memoryValue = /\d+(?:\.\d)? (?:MiB|GiB)/;

test.setTimeout(60_000);

async function setupProject(page: Page): Promise<void> {
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  await expect(page.locator('.folder-picker-overlay')).toBeVisible({ timeout: 5_000 });
  await page.locator('.conn-btn-next').click();
  await expect(page.locator('.fp-browser-path')).toContainText('/', { timeout: 5_000 });
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.locator('.folder-picker-overlay')).not.toBeVisible({ timeout: 3_000 });

  const prompt = page.locator('.connect-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });
  await prompt.click();
  await expect(page.locator('.tab-bar .tab')).toHaveCount(1, { timeout: 5_000 });
}

test('memory display defaults off and can be enabled and disabled for both status bars', async ({ shelfApp: { page } }) => {
  await stubLocalFonts(page);
  const footer = page.locator('.bottom-bar-memory');
  const agentMemory = page.locator('.agent-status-memory');
  await expect(footer).toHaveCount(0);
  await setupProject(page);
  await page.locator('.tab-add').click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Agent (Claude)' }).click();

  await expect(page.locator('.agent-status-bar:visible')).toBeVisible();
  await expect(agentMemory).toHaveCount(0);

  const settings = page.locator('.settings-panel');
  const checkbox = settings.getByRole('checkbox', { name: 'Show memory usage' });
  const save = settings.getByRole('button', { name: 'Save', exact: true });
  await page.keyboard.press(`${modifier}+,`);
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await save.click();
  await expect(footer).toBeVisible();

  await expect(page.locator('.bottom-bar-memory-app')).toContainText(memoryValue, { timeout: 45_000 });
  await expect(page.locator('.bottom-bar-memory-runtime')).toContainText(memoryValue, { timeout: 45_000 });
  await expect(page.locator('.bottom-bar-memory-agents')).toContainText(memoryValue, { timeout: 45_000 });
  await expect(agentMemory).toContainText(memoryValue, { timeout: 45_000 });
  await page.reload();
  await expect(footer).toBeVisible();
  await stubLocalFonts(page);
  await page.keyboard.press(`${modifier}+,`);
  await expect(checkbox).toBeChecked();
  await checkbox.uncheck();
  await save.click();
  await expect(footer).toHaveCount(0);
  await expect(agentMemory).toHaveCount(0);
});
