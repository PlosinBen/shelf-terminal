import fs from 'node:fs';
import path from 'node:path';
import { AGENT_WAKE_LOG_TAG } from '../src/main/agent/wake-diagnostics';
import { connectToProject, expect, openAgentTab, sendAgentPrompt, test } from './helpers';

test.use({ isolatedLocalHome: true, homeProjectDirectories: false });

test('logs simulated system wake for overlapping default-dispatcher turns and a manual Stop', async ({ shelfApp: { app, page: shell, userDataDir } }, info) => {
  test.setTimeout(100_000);
  await shell.evaluate(async () => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, logLevel: 'debug' });
  });
  const cwd = path.join(userDataDir, 'wake-fixture');
  fs.mkdirSync(cwd);
  await shell.evaluate(cwd => window.shelfApi.project.add({
    name: 'Wake fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), cwd);
  await shell.reload();
  await shell.locator('.sidebar-item', { hasText: 'Wake fixture' }).click();
  const page = await connectToProject(shell);

  const logDir = path.join(userDataDir, 'logs');
  const appLog = () => fs.readdirSync(logDir, { recursive: true }).filter(name => String(name).endsWith('.log'))
    .map(name => fs.readFileSync(path.join(logDir, String(name)), 'utf8')).join('\n');
  const marker = `[DEBUG][${AGENT_WAKE_LOG_TAG}] `;
  const diagnostics = () => appLog().split('\n').filter(line => line.includes(marker));
  const records = (event: string) => diagnostics().flatMap(line => {
    const detail = line.split(marker)[1];
    return detail.startsWith(`${event} `) ? JSON.parse(detail.slice(event.length + 1)) : [];
  });

  await openAgentTab(page);
  await sendAgentPrompt(page, 'delay:90000|text:fixture-private-silent');
  await expect.poll(() => records('submitted').length).toBe(1);
  const silent = records('submitted')[0];

  const tabs = page.locator('.tab-bar .tab');
  const count = await tabs.count();
  await page.locator('.tab-add').click({ button: 'right' });
  await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Codex', exact: true }).click();
  await expect(tabs).toHaveCount(count + 1);
  await sendAgentPrompt(page, 'delay:4000|running-detail:Retrying request (1/5)|chunk:fixture-private-delta|running-detail:|tool:fixture-private-tool|delay:90000');
  await expect.poll(() => records('submitted').length).toBe(2);
  const progressing = records('submitted')[1];

  await app.evaluate(({ powerMonitor }) => {
    if (process.env.SHELF_USE_DISPATCHER === '0') throw new Error('This case requires the default dispatcher');
    powerMonitor.emit('suspend');
    powerMonitor.emit('resume');
  });
  const [suspend] = records('suspend');
  const [resume] = records('resume');
  expect(suspend).toMatchObject({ activeCount: 2, active: [
    { turnId: silent.turnId, provider: 'claude' }, { turnId: progressing.turnId, provider: 'codex' },
  ] });
  expect(resume).toMatchObject({ cycleId: suspend.cycleId, sleepMs: expect.any(Number), activeCount: 2 });

  await expect.poll(() => records('checkpoint').length, { timeout: 38_000 }).toBe(1);
  expect(records('checkpoint')[0]).toMatchObject({
    delayMs: 30_000, original: [
      { turnId: silent.turnId, progressSinceResume: false },
      { turnId: progressing.turnId, progressSinceResume: true, retry: 'cleared', lastProgress: { kind: 'fold-content' } },
    ],
  });
  expect(records('provider-retry-reported')).toContainEqual(expect.objectContaining({ turnId: progressing.turnId }));
  expect(records('fold-content')).toContainEqual(expect.objectContaining({ executionId: progressing.executionId }));

  await tabs.nth(count - 1).click();
  const agent = page.locator('.agent-view:visible');
  await agent.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(agent.getByText('Stopped by user', { exact: true })).toBeVisible();
  await sendAgentPrompt(page, 'text:fixture-private-next');
  await expect(agent.locator('.agent-msg-reply').last()).toHaveText('fixture-private-next');
  await expect.poll(() => records('submitted').length).toBe(3);
  const next = records('submitted')[2];
  const [stop] = records('stop-requested');
  expect(stop).toMatchObject({ origin: 'manual-stop', active: [{ turnId: silent.turnId }] });
  expect(records('stop-result')[0]).toMatchObject({ stopId: stop.stopId, confirmed: true });
  expect(next.tabId).toBe(silent.tabId);
  expect(next.sessionId).toBe(silent.sessionId);
  expect(next.executionId).not.toBe(silent.executionId);
  expect(records('session-idle')).toContainEqual(expect.objectContaining({ tabId: silent.tabId }));

  await expect.poll(() => records('checkpoint').length, { timeout: 38_000 }).toBe(2);
  expect(records('checkpoint')[1]).toMatchObject({ delayMs: 60_000, original: [
    { turnId: silent.turnId, phase: 'ended', progressSinceResume: false },
    { turnId: progressing.turnId, phase: 'submitted', progressSinceResume: true },
  ] });
  const raw = diagnostics().join('\n');
  expect(raw).not.toMatch(/fixture-private|Retrying request|wake-fixture/);
  const ids = new Map<string, string>();
  const evidence = raw.replace(/(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|e-[a-f0-9]{8})/gi, id => {
    const replacement = ids.get(id) ?? `fixture-id-${ids.size + 1}`;
    ids.set(id, replacement);
    return replacement;
  });
  await info.attach('deidentified-agent-wake', { body: evidence, contentType: 'text/plain' });
  fs.writeFileSync(info.outputPath('deidentified-agent-wake.log'), evidence + '\n');
});
