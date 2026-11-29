import { test, expect, sendAgentPrompt } from './helpers';
import fs from 'node:fs';
import path from 'node:path';
import { ANTIGRAVITY_PROVIDER } from '../src/shared/agent-providers';

test.use({ homeProjectDirectories: false });
// Exercises renderer → main → actual adapter → ACP SDK fixture, not real OAuth/billing.
test('Antigravity requires personal sign-in, streams manual input and cancels work', async ({ shelfApp: { page, userDataDir } }) => {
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
  await expect(auth).toContainText('Local macOS Apple Silicon only');
  await expect(auth).toContainText('Shelf MCP and app skills are not connected');
  await expect(page.locator('.agent-textarea:visible')).toHaveCount(0);
  await auth.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(auth).not.toBeVisible();
  await expect(page.locator('.agent-textarea:visible')).toBeEnabled();
  await page.locator('.right-tab-btn', { hasText: 'Skills' }).click();
  await page.locator('.skills-view .notes-new-btn').click();
  await expect(page.locator('.skills-view .notes-textarea')).toHaveValue(/name: my-skill/);
  await page.locator('.skills-view .notes-close').click();
  const input = page.locator('.agent-textarea:visible');
  await input.fill('/');
  await expect(page.locator('.agent-slash-item', { hasText: '/fixture-help' })).toBeVisible();
  await expect(page.locator('.agent-slash-item', { hasText: '/my-skill' })).toHaveCount(0);
  await input.fill('');
  await expect(page.locator('.agent-msg-reply:visible')).toHaveCount(0);
  const preview = await page.evaluate(async provider => {
    const [project] = await window.shelfApi.project.getAll();
    return window.shelfApi.worktree.queryPrefs({ requestId: 'interactive-view-preview', projectId: project.id, provider, draft: {} });
  }, ANTIGRAVITY_PROVIDER);
  expect(preview).toMatchObject({ model: { state: 'unavailable' }, effort: { state: 'unavailable' } });
  await expect(auth).not.toBeVisible();
  await expect(page.locator('.agent-msg-reply:visible')).toHaveCount(0);
  await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
  await expect(page.locator('.agent-status-bar:visible')).not.toContainText('premium:');
  // The default model exposes only Low. High becomes valid in the model
  // setter's returned snapshot and must also survive a load from defaults.
  await page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'effort:' }).click();
  await expect(page.locator('.agent-perm-option:visible', { hasText: 'High' })).toHaveCount(0);
  await page.locator('.agent-perm-option:visible', { hasText: 'Low' }).click();
  await page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'fixture-default' }).click();
  await page.locator('.agent-perm-option:visible', { hasText: 'Fixture chosen' }).click();
  await page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'effort:' }).click();
  await page.locator('.agent-perm-option:visible', { hasText: 'High' }).click();
  await page.locator('[data-config-key="nativeMode"]:visible').click();
  await page.locator('.agent-perm-option:visible', { hasText: 'Plan' }).click();
  await expect.poll(() => {
    const document = JSON.parse(fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf8'));
    return (Object.values(document.projects[0].agentViews) as Array<{ provider: string; prefs: unknown }>).find(view => view.provider === 'antigravity')?.prefs;
  }).toMatchObject({ model: 'fixture-chosen', effort: 'high', nativeMode: 'plan' });
  await sendAgentPrompt(page, 'hello');
  await expect(page.locator('.agent-msg-reply:visible')).toHaveText('Antigravity protocol fixture reply 1 (fixture-chosen/high/plan)');
  await sendAgentPrompt(page, 'wait-for-stop');
  await expect(page.locator('.agent-loading')).toBeVisible();
  await page.locator('.agent-textarea:visible').focus();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
  await sendAgentPrompt(page, 'hello again');
  await expect(page.locator('.agent-msg-reply:visible')).toHaveCount(2);
  await expect(auth).not.toBeVisible();
  await expect(page.locator('.agent-msg-reply:visible').last()).toContainText('fixture-chosen/high/plan');
  for (const [choice, outcome] of [['Allow once', 'yes'], ['Deny', 'no']]) {
    await sendAgentPrompt(page, 'permission');
    const panel = page.locator('.agent-permission:visible');
    await expect(panel).toContainText('Read fixture');
    await panel.locator('.agent-perm-option', { hasText: choice }).click();
    await expect(page.locator('.agent-messages:visible')).toContainText(`Permission outcome: ${outcome}`);
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
  }
});
