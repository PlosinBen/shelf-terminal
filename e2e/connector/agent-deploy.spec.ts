import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WEB_DOWNLOAD } from '../../src/shared/web-session';
import { makeShelfAppFixture, assertPickerRoundTrip, containerHasNode, expect } from './agent-deploy-helpers';
import { execFileSync } from 'child_process';
import { NODE_VERSION } from '../../src/main/agent/agent-runtime-versions';
import { connectToProject, globalRequestPanel, openAgentTab, selectedProjectPage, sendAgentPrompt, stubFocusedShelfWindow } from '../helpers';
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

test('browser download writes to the bound Docker project', async ({ shelfApp: { app, page } }, info) => {
  const bytes = Buffer.from([0, 128, 255, 13, 10]);
  const server = createServer((_request, response) => {
    response.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="docker-report.bin"',
    }).end(bytes);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await stubFocusedShelfWindow(app, page);
    const connect = page.locator('.connect-prompt');
    await expect(connect.or(page.locator('.tab-add:visible')).first()).toBeVisible();
    const project = await (await connect.isVisible() ? connectToProject(page) : selectedProjectPage(page));
    if (!(await project.locator('.agent-textarea:visible').isVisible())) await openAgentTab(project);
    await expect(project.locator('.agent-textarea:visible')).toBeEditable({ timeout: 120_000 });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await sendAgentPrompt(project, `${WEB_DOWNLOAD.tool}:${origin}/report`);
    const prompt = await globalRequestPanel(page);
    await expect(prompt).toContainText('Docker shelf-agent-test · /tmp');
    await page.screenshot({ path: info.outputPath('docker-download-authorization.png'), animations: 'disabled' });
    await prompt.getByRole('button', { name: 'Allow once', exact: true }).click();
    const reply = project.locator('.agent-msg-reply').last();
    await expect(reply).toContainText('"size":5');
    const receipt = JSON.parse((await reply.innerText()).split(`${WEB_DOWNLOAD.tool} `)[1]);
    expect(receipt.ok).toBe(true);
    expect(receipt.data.path).toMatch(/^\/tmp\/\.tmp\/shelf\/[a-z0-9]+-docker-report\.bin$/);
    expect(execFileSync('docker', ['exec', 'shelf-agent-test', 'cat', receipt.data.path])).toEqual(bytes);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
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
