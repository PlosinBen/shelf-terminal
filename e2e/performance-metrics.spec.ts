import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { DAY_MS, METRICS_TITLE } from '../src/shared/performance-metrics';
import { connectToProject, expect, openAgentTab, sendAgentPrompt, test } from './helpers';

test.setTimeout(60_000);

function readMetrics(userDataDir: string, sql: string) {
  const db = new DatabaseSync(join(userDataDir, 'metrics.sqlite'), { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

async function enableMemory(page: Page, agentIdleTeardownMinutes = 0) {
  await page.evaluate(async idleMinutes => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, showMemoryUsage: true, agentIdleTeardownMinutes: idleMinutes });
  }, agentIdleTeardownMinutes);
}

async function openMetrics(app: ElectronApplication, page: Page): Promise<Page> {
  const opened = app.waitForEvent('window');
  await page.getByRole('button', { name: 'Open Performance Metrics' }).click();
  const metrics = await opened;
  await expect(metrics.getByRole('tab', { name: 'Response Latency' })).toHaveAttribute('aria-selected', 'true');
  expect(await metrics.title()).toBe(METRICS_TITLE);
  return metrics;
}

test('records live fake Agent timings, permissions, tool calls, hibernate and wake without content', async ({ shelfApp: { app, page, userDataDir } }) => {
  const project = await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Private metrics fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await enableMemory(page, .025);
  await page.locator('.sidebar-item', { hasText: project.name }).click();
  const runtime = await connectToProject(page);
  await openAgentTab(runtime);
  await sendAgentPrompt(runtime, 'permission:Bash|tool:Read|delay:90|text:private-metrics-reply');
  await expect(runtime.locator('.agent-permission:visible')).toBeVisible();
  await runtime.locator('.agent-permission:visible .agent-perm-option', { hasText: 'Allow once' }).click();
  await expect(runtime.locator('.agent-msg-reply')).toContainText('private-metrics-reply');
  const turnRows = () => readMetrics(userDataDir, 'SELECT * FROM agent_turns ORDER BY id');
  const lifecycleRows = () => readMetrics(userDataDir, 'SELECT event, outcome FROM agent_lifecycle ORDER BY id');
  await expect.poll(turnRows).toHaveLength(1);
  const [row] = turnRows();
  expect(row).toMatchObject({
    provider: 'claude', provider_version: expect.stringMatching(/^\d+\.\d+/),
    connection_type: 'local', role: 'view', outcome: 'ok', tool_calls: 1,
  });
  expect(Number(row.permission_wait_ms)).toBeGreaterThan(0);
  expect(Number(row.first_event_ms)).toBeLessThan(Number(row.first_text_ms));
  expect(Number(row.first_text_ms)).toBeLessThanOrEqual(Number(row.total_ms));
  expect(JSON.stringify(row)).not.toMatch(/Private metrics fixture|private-metrics-reply|permission:Bash|\/Users\//);

  await expect.poll(lifecycleRows).toEqual(expect.arrayContaining([
    { event: 'cold_start', outcome: 'ok' }, { event: 'hibernate', outcome: 'ok' },
  ]));
  await sendAgentPrompt(runtime, 'text:woken metrics fixture');
  await expect(runtime.locator('.agent-msg-reply').last()).toContainText('woken metrics fixture');
  await expect.poll(turnRows).toHaveLength(2);
  expect(turnRows()[1].wake_ms).toEqual(expect.any(Number));
  await expect.poll(lifecycleRows).toContainEqual({ event: 'wake', outcome: 'ok' });

  const metrics = await openMetrics(app, page);
  await expect(metrics.getByRole('row', { name: /Claude.*fake-model/ })).toBeVisible();
  await (await app.browserWindow(metrics)).evaluate(window => window.close());
});

function seedComparisons(userDataDir: string) {
  const now = Date.now();
  const db = new DatabaseSync(join(userDataDir, 'metrics.sqlite'));
  try {
    const addTurn = db.prepare(`INSERT INTO agent_turns (
      ts, provider, provider_version, model, effort, connection_type, role, app_version,
      wake_ms, first_event_ms, first_text_ms, total_ms, permission_wait_ms, outcome, output_tokens
    ) VALUES (?, ?, '1.0.0', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok', ?)`);
    const addLifecycle = db.prepare(`INSERT INTO agent_lifecycle (
      ts, provider, provider_version, connection_type, role, app_version, event, duration_ms, outcome
    ) VALUES (?, ?, '1.0.0', ?, ?, ?, ?, ?, 'ok')`);
    const addMemory = db.prepare(`INSERT INTO memory_samples (
      ts, app_kib, runtime_kib, agents_kib, by_provider_json, provider_sessions_json, active_tabs, app_version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const rows = [
      { provider: 'claude', model: 'claude-sonnet-4-6', effort: 'medium', connection: 'local', role: 'view', ver: '3.0.1', days: 2, wake: 480, first: 820, text: 1450, total: 11400, tokens: 736 },
      { provider: 'claude', model: 'claude-opus-4-6', effort: 'high', connection: 'local', role: 'consultant', ver: '3.0.1', days: 4, wake: 610, first: 1380, text: 4850, total: 28600, tokens: 1012 },
      { provider: 'codex', model: 'gpt-6.2-sol', effort: 'low', connection: 'local', role: 'worker', ver: '3.0.1', days: 6, wake: 380, first: 540, text: 890, total: 6800, tokens: 568 },
      { provider: 'codex', model: 'gpt-6.2-sol', effort: 'medium', connection: 'local', role: 'worker', ver: '3.0.1', days: 9, wake: 410, first: 690, text: 2100, total: 19200, tokens: 1505 },
      { provider: 'copilot', model: 'gpt-5.4-mini', effort: 'default', connection: 'ssh', role: 'view', ver: '3.0.0', days: 15, wake: 700, first: 1120, text: 1980, total: 14100, tokens: 764 },
      { provider: 'antigravity', model: 'gemini-4-neon', effort: 'medium', connection: 'local', role: 'view', ver: '3.0.1', days: 22, wake: 510, first: 780, text: 1620, total: 12900, tokens: 1173 },
      { provider: 'codex', model: 'gpt-6.2-astra', effort: 'high', connection: 'ssh', role: 'consultant', ver: '3.0.0', days: 39, wake: 920, first: 1650, text: 6400, total: 36400, tokens: 1560 },
    ];
    db.exec('BEGIN');
    rows.forEach((row, index) => {
      const ts = now - row.days * DAY_MS;
      for (const factor of [.7, .9, 1, 1.2, 1.9]) {
        addTurn.run(ts, row.provider, row.model, row.effort, row.connection, row.role, row.ver,
          Math.round(row.wake * factor), Math.round(row.first * factor), Math.round(row.text * factor),
          Math.round(row.total * factor), index * 300, row.tokens);
        addLifecycle.run(ts, row.provider, row.connection, row.role, row.ver, 'cold_start', Math.round(row.wake * factor * 3));
        addLifecycle.run(ts, row.provider, row.connection, row.role, row.ver, 'wake', Math.round(row.wake * factor));
      }
      for (let count = 0; count <= index; count++) {
        addLifecycle.run(ts, row.provider, row.connection, row.role, row.ver, 'hibernate', 20);
      }
      if (index % 2) addLifecycle.run(ts, row.provider, row.connection, row.role, row.ver, 'reconnect', 1100);
    });
    for (let index = 0; index < 96; index++) {
      const app = 320 + Math.round(24 * Math.sin(index * .17));
      const codex = 180 + Math.round(35 * Math.cos(index * .14));
      const claude = 220 + Math.round(64 * Math.sin(index * .22));
      const copilot = index % 18 < 10 ? 126 : 0;
      const totals = { claude: claude * 1024, codex: codex * 1024, ...(copilot ? { copilot: copilot * 1024 } : {}) };
      const sessions = Object.fromEntries(Object.entries(totals).map(([provider, kib]) => [provider, { count: 1, peak: kib }]));
      addMemory.run(now - (95 - index) * 300_000, app * 1024, (40 + index % 17) * 1024,
        (codex + claude + copilot) * 1024, JSON.stringify(totals), JSON.stringify(sessions), Object.keys(sessions).length, '3.0.1');
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

test('opens one metrics window, compares filtered groups, shows memory and confirms reset', async ({ shelfApp: { app, page, userDataDir } }, info) => {
  await enableMemory(page);
  seedComparisons(userDataDir);
  const metrics = await openMetrics(app, page);
  const win = await app.browserWindow(metrics);
  await win.evaluate(window => {
    const focus = window.focus.bind(window);
    window.focus = () => { window.emit('metrics-test-focus'); focus(); };
    window.on('metrics-test-focus', () => { window.setTitle('Performance Metrics · focus called'); });
  });
  await page.getByRole('button', { name: 'Open Performance Metrics' }).click();
  await expect.poll(() => win.evaluate(window => window.getTitle())).toBe('Performance Metrics · focus called');
  expect(app.windows()).toHaveLength(2);
  if (process.platform === 'darwin') {
    const invoked = await app.evaluate(({ Menu, BrowserWindow }) => {
      const item = Menu.getApplicationMenu()?.items.find(item => item.label === 'Window')?.submenu?.items.find(item => item.label === 'Performance Metrics');
      if (!item) return false;
      item.click(item, BrowserWindow.getAllWindows()[0], {});
      return true;
    });
    expect(invoked).toBe(true);
    expect(app.windows()).toHaveLength(2);
  }

  const rows = metrics.locator('.metrics-data-row');
  const fastest = rows.filter({ hasText: 'gpt-6.2-sol' }).filter({ hasText: 'low' });
  const slowest = rows.filter({ hasText: 'claude-opus-4-6' });
  await expect(rows).toHaveCount(6);
  await expect(fastest.locator('td').nth(3).locator('.col-best')).toHaveText('540ms');
  await expect(slowest.locator('td').nth(4).locator('.col-worst')).toHaveText('4.85s');
  await expect(slowest.locator('td').last().locator('.col-best, .col-worst')).toHaveCount(0);
  await slowest.getByRole('button').click();
  await expect(metrics.getByRole('heading', { name: 'P95' })).toBeVisible();
  await expect(metrics.locator('.metrics-detail .col-best, .metrics-detail .col-worst')).toHaveCount(0);
  await metrics.screenshot({ path: info.outputPath('performance-metrics-latency.png') });

  await metrics.getByRole('button', { name: '7d', exact: true }).click();
  await expect(rows).toHaveCount(3);
  await metrics.getByRole('button', { name: 'All', exact: true }).click();
  await expect(rows).toHaveCount(7);
  await metrics.getByRole('combobox', { name: 'Connection' }).selectOption('ssh');
  await expect(rows).toHaveCount(2);
  await metrics.getByRole('combobox', { name: 'Role' }).selectOption('consultant');
  await expect(rows).toHaveCount(1);
  await expect(rows.locator('.col-best, .col-worst')).toHaveCount(0);
  await metrics.getByRole('combobox', { name: 'App Version' }).selectOption('3.0.1');
  await expect(metrics.getByText('No turns match the current filters.')).toBeVisible();

  await metrics.getByRole('combobox', { name: 'Connection' }).selectOption('');
  await metrics.getByRole('combobox', { name: 'Role' }).selectOption('');
  await metrics.getByRole('combobox', { name: 'App Version' }).selectOption('');
  await metrics.getByRole('tab', { name: 'Lifecycle & Stability' }).click();
  await expect(metrics.getByRole('columnheader', { name: 'Hibernates' })).toBeVisible();
  await expect(rows).toHaveCount(5);
  await expect(rows.filter({ hasText: 'Codex' }).filter({ hasText: 'local' }).locator('td').nth(4).locator('.col-best')).toHaveText('7');
  await expect(rows.filter({ hasText: 'Claude' }).locator('td').nth(4).locator('.col-worst')).toHaveText('3');
  await metrics.screenshot({ path: info.outputPath('performance-metrics-lifecycle.png') });

  await metrics.getByRole('tab', { name: 'Memory Trend' }).click();
  const chart = metrics.getByRole('img', { name: 'Process memory over time' });
  await expect(chart).toBeVisible();
  await chart.hover({ position: { x: 520, y: 80 } });
  await expect(metrics.getByRole('tooltip')).toContainText('Active sessions');
  await expect(rows).toHaveCount(3);
  await metrics.screenshot({ path: info.outputPath('performance-metrics-memory.png') });
  await metrics.getByRole('combobox', { name: 'App Version' }).selectOption('3.0.0');
  await expect(metrics.getByText('No memory samples match the current filters.')).toBeVisible();

  await metrics.getByRole('button', { name: 'Reset Metrics' }).click();
  await expect(metrics.getByRole('button', { name: 'Confirm Reset?' })).toBeVisible();
  await metrics.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(readMetrics(userDataDir, 'SELECT id FROM agent_turns')).toHaveLength(35);
  await metrics.getByRole('button', { name: 'Reset Metrics' }).click();
  await metrics.getByRole('button', { name: 'Confirm Reset?' }).click();
  await expect(metrics.getByText(/0 turns/)).toBeVisible();
  for (const table of ['agent_turns', 'agent_lifecycle', 'memory_samples']) {
    expect(readMetrics(userDataDir, `SELECT id FROM ${table}`)).toHaveLength(0);
  }
  await win.evaluate(window => window.close());
});
