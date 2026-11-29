import { test, expect, sendAgentPrompt } from './helpers';

test.use({ homeProjectDirectories: false });
// Exercises renderer → main → actual adapter → ACP SDK fixture, not real OAuth/billing.
test('Antigravity requires personal sign-in, streams manual input and cancels work', async ({ shelfApp: { page } }) => {
  test.skip(process.platform !== 'darwin' || process.arch !== 'arm64', 'Initial runtime supports local macOS arm64 only');
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  await page.locator('.conn-btn-next').click();
  await expect(page.locator('.fp-browser-path')).toContainText('/');
  await page.keyboard.press('Meta+Enter');
  await page.locator('.connect-prompt').click();
  await expect(page.locator('.tab-bar .tab')).toHaveCount(1);
  await page.locator('.tab-add').click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Agent (Antigravity)' }).click();
  const auth = page.locator('.agent-auth-pane:visible');
  await expect(auth).toContainText('personal Google account');
  await expect(page.locator('.agent-textarea:visible')).toHaveCount(0);
  await auth.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(auth).not.toBeVisible();
  await expect(page.locator('.agent-textarea:visible')).toBeEnabled();
  await sendAgentPrompt(page, 'hello');
  await expect(page.locator('.agent-msg-reply:visible')).toContainText('Antigravity protocol fixture reply');
  await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
  await expect(page.locator('.agent-status-bar:visible')).not.toContainText('premium:');
  await sendAgentPrompt(page, 'wait-for-stop');
  await expect(page.locator('.agent-loading')).toBeVisible();
  await page.locator('.agent-textarea:visible').focus();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
  await sendAgentPrompt(page, 'hello again');
  await expect(page.locator('.agent-msg-reply:visible')).toHaveCount(2);
  for (const [choice, outcome] of [['Allow once', 'yes'], ['Deny', 'no']]) {
    await sendAgentPrompt(page, 'permission');
    const panel = page.locator('.agent-permission:visible');
    await expect(panel).toContainText('Read fixture');
    await panel.locator('.agent-perm-option', { hasText: choice }).click();
    await expect(page.locator('.agent-messages:visible')).toContainText(`Permission outcome: ${outcome}`);
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
  }
});
