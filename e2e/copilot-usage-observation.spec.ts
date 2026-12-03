import fs from 'node:fs';
import path from 'node:path';
import { connectToProject, test, expect, sendAgentPrompt } from './helpers';

test.use({ copilotUsage: true });

test('Copilot displays validated context usage and keeps normal replies', async ({ shelfApp: { page: shell, userDataDir } }) => {
  await shell.locator('.sidebar-btn', { hasText: '+' }).click();
  await shell.locator('.conn-btn-next').click();
  await expect(shell.locator('.fp-browser-path')).toContainText('/');
  await shell.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+Enter`);

  const page = await connectToProject(shell);
  await expect(page.locator('.tab-bar .tab')).toHaveCount(1);
  await page.locator('.tab-add').click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Agent (Copilot)' }).click();
  await expect(page.locator('.agent-textarea:visible')).toBeEnabled();

  await sendAgentPrompt(page, 'Observe token usage');
  await expect(page.locator('.agent-msg-reply:visible')).toContainText('Copilot usage observed');
  await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
  await expect(page.locator('.agent-status-bar:visible')).toContainText('ctx: 10%');
  await expect(page.locator('.agent-status-bar:visible')).not.toContainText('premium:');

  // Logs prove both valid and invalid usage reached the actual Copilot provider.
  const readLogs = () => {
    const dir = path.join(userDataDir, 'logs');
    return fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).filter((name) => name.endsWith('.log'))
      .map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n') : '';
  };
  await expect.poll(readLogs).toContain('[copilot-usage]');
  const logs = readLogs();
  expect(logs).toContain('invalid_size');
  expect(logs).toContain('"value":1000');
  expect(logs).toContain('session_started');
  expect(logs).toContain('session_settled');
  expect(logs).toContain('prompt_started');
  expect(logs).toContain('prompt_settled');
  await sendAgentPrompt(page, '/clear');
  await expect(page.locator('.agent-msg-system:visible').filter({ hasText: 'Copilot context cleared.' })).toBeVisible();
  await expect(page.locator('.agent-status-bar:visible')).not.toContainText('ctx:');
});
