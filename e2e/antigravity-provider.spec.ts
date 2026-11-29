import { test, expect, sendAgentPrompt } from './helpers';
import fs from 'node:fs';
import path from 'node:path';
import { ANTIGRAVITY_PROVIDER } from '../src/shared/agent-providers';

test.use({ homeProjectDirectories: false });
// Exercises renderer → main → actual adapter → ACP SDK fixture, not real OAuth/billing.
test('Antigravity manual View streams, restores Shelf MCP and discovers native skills', async ({ shelfApp: { page, userDataDir } }) => {
  test.skip(process.platform !== 'darwin' || process.arch !== 'arm64', 'Initial runtime supports local macOS arm64 only');
  const cwd = path.join(userDataDir, 'workspace');
  const otherCwd = path.join(userDataDir, 'other-workspace');
  fs.mkdirSync(cwd);
  fs.mkdirSync(otherCwd);
  await page.evaluate(async ({ cwd, otherCwd }) => {
    const owner = await window.shelfApi.project.add({ name: 'Antigravity fixture', cwd, connection: { type: 'local' }, maxTabs: 5 });
    const other = await window.shelfApi.project.add({ name: 'Other fixture project', cwd: otherCwd, connection: { type: 'local' }, maxTabs: 5 });
    await window.shelfApi.notes.quickCreate(owner.id, '# Current project MCP marker');
    await window.shelfApi.notes.quickCreate(other.id, '# Other project MCP marker');
    const skill = await window.shelfApi.skills.create();
    await window.shelfApi.skills.update(skill.name,
      '---\nname: my-skill\ndescription: Shelf fixture skill\n---\nFixture body: SHELF_SKILL_BODY\n');
  }, { cwd, otherCwd });
  await page.reload();
  await page.locator('.sidebar-item', { hasText: 'Antigravity fixture' }).click();
  await page.locator('.connect-prompt').click();
  await expect(page.locator('.tab-bar .tab')).toHaveCount(1);
  await page.locator('.tab-add').click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Agent (Antigravity)' }).click();
  const auth = page.locator('.agent-auth-pane:visible');
  await expect(auth).toContainText('personal Google account');
  await expect(auth).toContainText('Local macOS Apple Silicon only');
  await expect(page.locator('.agent-textarea:visible')).toHaveCount(0);
  await auth.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(auth).not.toBeVisible();
  await expect(page.locator('.agent-textarea:visible')).toBeEnabled();
  const input = page.locator('.agent-textarea:visible');
  const skillRow = page.locator('.agent-slash-item', { hasText: '/my-skill' });
  await input.fill('/');
  await expect(page.locator('.agent-slash-item', { hasText: '/fixture-help' })).toBeVisible();
  await expect(skillRow).toContainText('Shelf fixture skill');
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
  const reply = page.locator('.agent-msg-reply:visible').last();
  await sendAgentPrompt(page, '/my-skill');
  await expect(reply).toContainText(/SHELF_SKILL_BODY from .*\.shelf\/apps\/[^/]+\/skills\/skills\/my-skill\/SKILL\.md/);
  async function checkPermission(choice: string, outcome: string) {
    await sendAgentPrompt(page, 'permission');
    const panel = page.locator('.agent-permission:visible');
    await expect(panel).toContainText('Read fixture');
    await panel.locator('.agent-perm-option', { hasText: choice }).click();
    await expect(reply).toContainText(`Permission outcome: ${outcome}`);
    if (outcome === 'yes') await expect(reply).toContainText('Current project MCP marker');
    else await expect(reply).not.toContainText('Current project MCP marker');
    await expect(reply).not.toContainText('Other project MCP marker');
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
  }
  await checkPermission('Allow once', 'yes');
  const shadow = path.join(cwd, '.agents', 'skills', 'my-skill', 'SKILL.md');
  fs.mkdirSync(path.dirname(shadow), { recursive: true });
  fs.writeFileSync(shadow, '---\nname: my-skill\ndescription: Workspace fixture skill\n---\nFixture body: WORKSPACE_SKILL_BODY\n');
  await sendAgentPrompt(page, 'wait-for-stop');
  await expect(page.locator('.agent-loading')).toBeVisible();
  await page.locator('.agent-textarea:visible').focus();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
  await sendAgentPrompt(page, 'hello again');
  await expect(auth).not.toBeVisible();
  await expect(reply).toContainText('fixture-chosen/high/plan');
  await input.fill('/');
  await expect(skillRow).toContainText('Workspace fixture skill');
  await sendAgentPrompt(page, '/my-skill');
  await expect(reply).toContainText(`WORKSPACE_SKILL_BODY from ${fs.realpathSync(shadow)}`);
  await checkPermission('Allow once', 'yes');
  await checkPermission('Deny', 'no');
});
