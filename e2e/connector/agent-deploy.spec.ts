import { makeShelfAppFixture, assertPickerRoundTrip, containerHasNode, expect } from './agent-deploy-helpers';
import { execFileSync } from 'child_process';
import { NODE_VERSION } from '../../src/main/agent/agent-runtime-versions';
import { connectToProject, selectedProjectPage, sendAgentPrompt } from '../helpers';
import { COPILOT_PROVIDER, CLAUDE_PROVIDER } from '../../src/shared/agent-providers';
import { expectWorkerReplyImage, replyImagePng } from '../fixtures/reply-image';

/**
 * R1 glibc path E2E: ship our own Node to a node-less glibc container
 * (`shelf-agent-test`, debian) → docker cp {node,index.mjs,claude} → run
 * `<root>/node index.mjs` → fake picker round-trip.
 *
 * First run downloads node + claude (cached in SHELF_RUNTIME_CACHE_DIR).
 */
const test = makeShelfAppFixture('shelf-agent-test');
test.setTimeout(180_000);

test('glibc: ships our own Node and runs agent-server (no node on the remote)', async ({ shelfApp: { page } }) => {
  expect(containerHasNode('shelf-agent-test')).toBe(false); // proves we run on ours
  const runtime = await assertPickerRoundTrip(page);
  expect(execFileSync('docker', ['exec', 'shelf-agent-test', 'sh', '-c',
    '/root/.shelf/agent-server/*/node --version'], { encoding: 'utf8' }).trim()).toBe(NODE_VERSION);
  await runtime.locator('.picker-panel:visible .picker-option').first().click();
  await runtime.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(runtime.locator('.picker-panel:visible')).toHaveCount(0);
  execFileSync('docker', ['exec', '-i', 'shelf-agent-test', 'sh', '-c',
    'cat > /tmp/reply-image.png && ln -sf /tmp/reply-image.png /tmp/reply-alias.png'], { input: replyImagePng });
  await expectWorkerReplyImage(runtime, '/tmp');
});

test('glibc: Copilot quota follows the dispatcher across Projects', async ({ shelfApp: { page } }) => {
  execFileSync('docker', ['exec', 'shelf-agent-test', 'mkdir', '-p', '/tmp/quota-a', '/tmp/quota-b', '/tmp/quota-c']);
  await page.evaluate(async ({ copilot, claude }) => {
    for (const suffix of ['a', 'b', 'c']) {
      await window.shelfApi.project.add({
        name: `Quota ${suffix}`, cwd: `/tmp/quota-${suffix}`,
        connection: { type: 'docker', container: 'shelf-agent-test' },
        maxTabs: 4,
        defaultTabs: [
          { kind: 'agent', provider: copilot, name: 'Quota Copilot' },
          ...(suffix === 'b' ? [{ kind: 'agent' as const, provider: claude, name: 'Quota Claude' }] : []),
        ],
      });
    }
  }, { copilot: COPILOT_PROVIDER, claude: CLAUDE_PROVIDER });
  await page.reload();

  const bar = () => runtime.locator('.agent-status-bar:visible');
  const tab = (name: string) => runtime.locator('.tab-bar .tab').filter({ hasText: name });
  async function select(suffix: string, connect = false) {
    await page.getByRole('group', { name: `Quota ${suffix}`, exact: true }).click();
    const target = connect ? await connectToProject(page) : await selectedProjectPage(page);
    await target.locator('.tab-bar .tab', { hasText: 'Quota Copilot' }).click();
    await expect(target.locator('.agent-textarea:visible')).toBeEnabled({ timeout: 90_000 });
    return target;
  }

  let runtime = await select('b', true);
  await tab('Quota Claude').click();
  await expect(runtime.locator('.agent-textarea:visible')).toBeEnabled({ timeout: 90_000 });
  runtime = await select('a', true);
  await sendAgentPrompt(runtime, 'usage|credit');
  await expect(bar()).toContainText('ctx: 42%');
  await expect(bar()).toContainText('quota: 7%');
  await expect(bar()).toContainText('premium: 3/10 (30%)');

  runtime = await select('b');
  await expect(bar()).toContainText('quota: 7%');
  await expect(bar()).toContainText('premium: 3/10 (30%)');
  await expect(bar()).not.toContainText('ctx:');
  await expect(bar().locator('.agent-status-dot.idle')).toBeVisible();
  await tab('Quota Claude').click();
  await expect(bar()).not.toContainText(/quota:|premium:/);

  runtime = await select('c', true);
  await expect(bar()).toContainText('quota: 7%');
  await expect(bar()).toContainText('premium: 3/10 (30%)');
  const cdp = await runtime.context().newCDPSession(runtime);
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Taipei' });
  await runtime.clock.setFixedTime(new Date('2099-12-31T15:00:00Z'));
  const rateLimit = bar().locator('.agent-quota-seg').filter({ hasText: 'quota: 7%' });
  await rateLimit.hover();
  await expect(rateLimit.getByRole('tooltip')).toHaveText('Percent remaining · Resets 2100-01-01 00:05');
  const credit = bar().locator('.agent-quota-seg').filter({ hasText: 'premium: 3/10 (30%)' });
  await credit.hover();
  await expect(credit.getByRole('tooltip')).toHaveText('Used / limit (percent used) · Resets 12-31 23:30');
  await sendAgentPrompt(runtime, 'account-logout');
  await expect(bar()).not.toContainText(/quota:|premium:/);
  runtime = await select('a');
  await expect(bar()).not.toContainText(/quota:|premium:/);
  await expect(bar()).toContainText('ctx: 42%');
});
