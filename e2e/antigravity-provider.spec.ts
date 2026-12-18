import { connectToProject, selectedProjectPage, test, expect, sendAgentPrompt, worktreePanel, modalDismissed, findGlobalRequestPanel } from './helpers';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { AUTOPILOT, AUTOPILOT_WORKER_ROLE } from '../src/shared/autopilot';
import { AUTOPILOT_FOLD_LABEL, DELEGATION } from '../src/shared/agent-delegation';
import { PROJECT_EDIT_FIELD, PROJECT_MUTATION } from '../src/shared/project-mutations';
import { ANTIGRAVITY } from '../src/shared/antigravity';
import { antigravityArtifact } from '../src/shared/antigravity-runtime';
import { ANTIGRAVITY_PROVIDER, CODEX_PROVIDER } from '../src/shared/agent-providers';
import { shelfPlacement, ShelfFileTypeMcp } from '../src/shared/shelf-paths';
import { ANTIGRAVITY_TEST_GATE as GATE, ANTIGRAVITY_TEST_MCP as CUSTOM_MCP, ANTIGRAVITY_TEST_QUOTA as QUOTA, ANTIGRAVITY_TEST_MANUAL_LOGIN as MANUAL } from '../src/agent-server/providers/antigravity/test-fixture';
import { ANTIGRAVITY_TEST_STREAM as STREAM } from '../src/agent-server/providers/antigravity/test-fixture';
import { ANTIGRAVITY_TEST_PLAN_PROMPT } from '../src/agent-server/providers/antigravity/test-fixture';
import { UPDATE_STEPS_TITLE } from '../src/agent-server/providers/antigravity/plan';
import { AGENT_STREAM_LOG_TAG } from '../src/shared/agent-stream-diagnostics';

test.use({ homeProjectDirectories: false });
const isolatedHomeTest = test.extend({ isolatedLocalHome: true });

isolatedHomeTest('Antigravity correlates ACP, wire and renderer stream decisions in the log file', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  test.skip(!antigravityArtifact(process.platform, process.arch), ANTIGRAVITY.platformError);
  const cwd = path.join(userDataDir, 'stream-diagnostics');
  fs.mkdirSync(cwd);
  const logsPath = await page.evaluate(async cwd => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, logLevel: 'info' });
    await window.shelfApi.project.add({
      name: 'Antigravity stream fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
    });
    return window.shelfApi.app.logsPath();
  }, cwd);
  await page.reload();
  await page.locator('.sidebar-item', { hasText: 'Antigravity stream fixture' }).click();
  const runtime = await connectToProject(page);
  await runtime.locator('.tab-add').click({ button: 'right' });
  await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Antigravity', exact: true }).click();
  await runtime.locator('.agent-auth-pane:visible').getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(runtime.locator('.agent-textarea:visible')).toBeEnabled();

  const tag = `[INFO][${AGENT_STREAM_LOG_TAG}] `;
  const readLines = () => fs.readdirSync(logsPath, { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.log'))
    .flatMap(file => fs.readFileSync(path.join(logsPath, file), 'utf8').split('\n'))
    .filter(line => line.includes(tag));
  const readEntries = () => readLines().map(line => {
    const entry = line.slice(line.indexOf(tag) + tag.length);
    const separator = entry.indexOf(' ');
    return { stage: entry.slice(0, separator), ...JSON.parse(entry.slice(separator + 1)) };
  });

  const assertRoute = (providerMsgId: string, streamType: 'thinking' | 'text', targetType: string, runId: string) => {
    const entries = readEntries();
    const acp = entries.find(entry => entry.stage === 'acp' && entry.providerMsgId === providerMsgId
      && entry.streamType === streamType && entry.runId === runId);
    const length = (streamType === 'thinking' ? STREAM.THINKING : STREAM.TEXT).length;
    expect(acp).toMatchObject({ providerMsgId, streamType, runId: expect.any(String), sessionId: expect.any(String),
      msgId: expect.any(String), outcome: 'translated', length,
      updateType: streamType === 'thinking' ? 'agent_thought_chunk' : 'agent_message_chunk' });
    const route = { msgId: acp.msgId, streamType, runId: acp.runId, sessionId: acp.sessionId };
    const tx = entries.find(entry => entry.stage === 'wire-tx' && entry.msgId === acp.msgId && entry.runId === acp.runId);
    expect(tx).toMatchObject({ ...route, executionId: expect.any(String), length });
    for (const stage of ['received', 'buffered', 'applied-create']) {
      const entry = entries.find(entry => entry.stage === stage && entry.runId === acp.runId && entry.msgId === acp.msgId);
      expect(entry).toMatchObject({
        ...route, stage, executionId: tx.executionId, tabId: expect.any(String),
        ...(stage === 'applied-create' ? { targetType } : {}),
      });
      const lengths = stage === 'applied-create' && streamType === 'text' ? [length, length + STREAM.TEXT_TAIL.length] : [length];
      expect(lengths).toContain(entry.length);
    }
    return tx;
  };

  const thoughts = runtime.locator('.fold-label:visible', { hasText: /^Thinking$/ });
  const replies = runtime.locator('.agent-msg-reply:visible');
  const tools = runtime.locator('.agent-msg-fold:visible').filter({ hasText: STREAM.TOOL_TITLE });
  const orderedCards = runtime.locator('.agent-msg-fold:visible').filter({
    has: runtime.locator('.fold-label', { hasText: /^Thinking$/ }),
  }).or(replies).or(tools);
  const assertCards = async (count: number) => {
    await expect(orderedCards).toHaveCount(count * 3);
    for (let index = 0; index < count; index++) {
      await expect(orderedCards.nth(index * 3).locator('.fold-label')).toHaveText('Thinking');
      await expect(orderedCards.nth(index * 3 + 1)).toHaveText(STREAM.TEXT + STREAM.TEXT_TAIL);
      await expect(orderedCards.nth(index * 3 + 2).locator('.fold-subtitle')).toHaveText(STREAM.TOOL_TITLE);
    }
  };
  const runIds = new Set<string>();
  const cardIds = new Set<string>();
  for (const [index, prompt] of [STREAM.SAME_ID, STREAM.BATCHED, STREAM.DISTINCT_IDS].entries()) {
    const runCount = index + 1;
    await sendAgentPrompt(runtime, prompt);
    if (prompt === STREAM.SAME_ID) {
      await expect(thoughts).toHaveCount(1);
      fs.writeFileSync(path.join(cwd, STREAM.RELEASE), '');
    }
    await expect(replies).toHaveCount(runCount);
    await expect(runtime.locator('.agent-status-label:visible')).toHaveText('idle');
    await assertCards(runCount);
    const [thoughtId, replyId] = prompt === STREAM.DISTINCT_IDS
      ? [STREAM.THINKING_ID, STREAM.TEXT_ID] : [STREAM.COLLISION_ID, STREAM.COLLISION_ID];
    await expect.poll(() => readEntries().filter(entry => entry.stage === 'applied-create' && entry.streamType === 'text').length)
      .toBe(runCount);
    const runId = readEntries().filter(entry => entry.stage === 'acp' && entry.providerMsgId === replyId
      && entry.streamType === 'text' && entry.outcome === 'translated').at(-1).runId;
    const thought = assertRoute(thoughtId, 'thinking', 'fold_text', runId);
    const reply = assertRoute(replyId, 'text', 'reply', runId);
    expect(thought.executionId).toBe(reply.executionId);
    if (prompt !== STREAM.DISTINCT_IDS) {
      const entries = readEntries().filter(entry => entry.runId === runId);
      const thoughtApplied = entries.findIndex(entry => entry.stage === 'applied-create' && entry.msgId === thought.msgId);
      const replyReceived = entries.findIndex(entry => entry.stage === 'received' && entry.msgId === reply.msgId);
      if (prompt === STREAM.SAME_ID) expect(thoughtApplied).toBeLessThan(replyReceived);
      else expect(replyReceived).toBeLessThan(thoughtApplied);
    }
    expect(runIds.has(runId)).toBe(false);
    runIds.add(runId);
    cardIds.add(thought.msgId);
    cardIds.add(reply.msgId);
    if (index === 0) {
      await thoughts.first().click();
      await tools.first().locator('.fold-header').click();
      await expect(orderedCards.first().locator('.fold-body')).toHaveText(STREAM.THINKING);
      await expect(tools.first().locator('.fold-body-code')).toHaveText(STREAM.TOOL_OUTPUT);
      await runtime.screenshot({ path: testInfo.outputPath('acp-logical-cards.png'), animations: 'disabled' });
    }
  }
  expect(cardIds.size).toBe(6);
  expect(readEntries().filter(entry => ['apply-skipped-type', 'buffer-merged-type'].includes(entry.stage))).toEqual([]);
  const evidence = readLines().join('\n');
  for (const privateText of [STREAM.SAME_ID, STREAM.BATCHED, STREAM.DISTINCT_IDS, STREAM.THINKING, STREAM.TEXT, STREAM.TEXT_TAIL]) {
    expect(evidence).not.toContain(privateText);
  }
  const evidencePath = testInfo.outputPath('antigravity-stream.log');
  fs.writeFileSync(evidencePath, evidence);
  await testInfo.attach('Antigravity stream diagnostic log', { path: evidencePath, contentType: 'text/plain' });

  await runtime.locator('.tab-bar .tab.active').click({ button: 'right' });
  await runtime.locator('.context-menu-item', { hasText: 'Save to Default', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.shelfApi.project.getAll()))
    .find(project => project.cwd === cwd)?.defaultTabs.some(tab => tab.kind === 'agent')).toBe(true);
  const project = page.locator('.sidebar-item', { hasText: 'Antigravity stream fixture' });
  await project.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Disconnect', exact: true }).click();
  await expect(page.locator('.connect-prompt')).toBeVisible();
  await connectToProject(page);
  await runtime.locator('.tab-bar .tab').last().click();
  const login = runtime.locator('.agent-auth-pane:visible').getByRole('button', { name: 'Log in', exact: true });
  const composer = runtime.locator('.agent-textarea:visible:enabled');
  await expect(login.or(composer)).toBeVisible({ timeout: 10_000 });
  if (await login.isVisible()) await login.click();
  await expect(composer).toBeEnabled();
  await assertCards(3);
  for (let index = 0; index < 3; index++) {
    await thoughts.nth(index).click();
    await tools.nth(index).locator('.fold-header').click();
    await expect(orderedCards.nth(index * 3).locator('.fold-body')).toHaveText(STREAM.THINKING);
    await expect(tools.nth(index).locator('.fold-body-code')).toHaveText(STREAM.TOOL_OUTPUT);
  }
  await runtime.screenshot({ path: testInfo.outputPath('acp-reopened-history.png'), animations: 'disabled' });

  await sendAgentPrompt(runtime, STREAM.BATCHED);
  await assertCards(4);
  await expect(runtime.locator('.agent-status-label:visible')).toHaveText('idle');
});

isolatedHomeTest('Antigravity copies the manual sign-in URL and verifies the original View after code submission', async ({ shelfApp: { app, page, userDataDir } }) => {
  test.skip(!antigravityArtifact(process.platform, process.arch), ANTIGRAVITY.platformError);
  const cwd = path.join(userDataDir, 'manual-login');
  fs.mkdirSync(cwd);
  await page.evaluate(({ cwd, env }) => window.shelfApi.project.add({
    name: 'Antigravity manual sign-in', cwd, connection: { type: 'local' }, maxTabs: 5,
    envPlain: { [env]: '1' },
  }), { cwd, env: MANUAL.ENV });
  await page.reload();
  await page.locator('.sidebar-item', { hasText: 'Antigravity manual sign-in' }).click();
  const runtime = await connectToProject(page);
  await runtime.locator('.tab-add').click({ button: 'right' });
  await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Antigravity', exact: true }).click();
  await app.evaluate(({ shell }) => {
    (globalThis as any).__manualLoginExternalRequests = 0;
    shell.openExternal = async () => { (globalThis as any).__manualLoginExternalRequests++; };
  });
  const auth = runtime.locator('.agent-auth-pane:visible');
  const logIn = auth.getByRole('button', { name: 'Log in', exact: true });
  const copy = auth.getByRole('button', { name: 'Copy URL', exact: true });
  const code = auth.getByLabel('Authorization code');
  const submit = auth.getByRole('button', { name: 'Submit code', exact: true });
  await logIn.click();
  await copy.click();
  await expect(auth.getByRole('status')).toHaveText('URL copied');
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(MANUAL.URL);
  await expect.poll(async () => !!await findGlobalRequestPanel(page, '.external-url-intent-overlay')).toBe(false);
  await expect(auth.locator('a')).toHaveCount(0);
  await expect(runtime.locator('.agent-textarea:visible')).toHaveCount(0);
  await expect(code).toHaveAttribute('type', 'password');
  await expect(code).toHaveAttribute('maxlength', '2048');
  const window = await app.browserWindow(page);
  const resize = async (width: number) => {
    const actualWidth = await window.evaluate((window, width) => {
      window.setContentSize(width, 700);
      return window.getContentSize()[0];
    }, width);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(actualWidth);
  };
  const measureCode = () => code.evaluate(input => {
    input.scrollLeft = input.scrollWidth;
    const ancestors = ['label', 'form', '.agent-auth-login-progress', '.agent-auth-pane', '.agent-view'].map(selector => {
      const parent = input.closest(selector)!;
      return parent.scrollWidth - parent.clientWidth;
    });
    return { width: input.clientWidth, maskedTextOverflow: input.scrollLeft, ancestors };
  });
  const longFakeCode = 'fixture-90'.repeat(9);
  await resize(1100);
  await code.fill(longFakeCode);
  const wide = await measureCode();
  expect(wide.maskedTextOverflow).toBeLessThanOrEqual(1);
  await resize(370);
  await expect.poll(async () => (await measureCode()).width).toBeLessThan(wide.width);
  const narrow = await measureCode();
  expect(narrow.maskedTextOverflow).toBeGreaterThan(0);
  expect(narrow.ancestors).toEqual([0, 0, 0, 0, 0]);
  await expect(code).toHaveValue(longFakeCode);
  await resize(1100);
  await auth.getByRole('button', { name: 'Cancel' }).click();
  await expect(logIn).toBeVisible();
  await expect(code).toHaveCount(0);
  await logIn.click();
  await code.fill('invalid-fixture-code');
  await submit.click();
  await expect(auth.getByRole('alert')).toContainText('sign-in failed');
  await logIn.click();
  await expect(code).toHaveValue('');
  await code.fill(MANUAL.CODE);
  await submit.click();
  await expect(auth).toHaveCount(0);
  await expect(runtime.locator('.agent-textarea:visible')).toBeEnabled();
  expect(await app.evaluate(() => (globalThis as any).__manualLoginExternalRequests)).toBe(0);
});

isolatedHomeTest('Antigravity Gemini quota loads before the first turn and reaches other Views', async ({ shelfApp: { page, userDataDir } }) => {
  test.skip(!antigravityArtifact(process.platform, process.arch), ANTIGRAVITY.platformError);
  const cwd = path.join(userDataDir, 'quota-workspace');
  fs.mkdirSync(cwd);
  await page.evaluate(({ cwd, signIn, control }) => window.shelfApi.project.add({
    name: 'Antigravity quota fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
    envPlain: { [signIn]: '1', [control]: cwd },
  }), { cwd, signIn: QUOTA.SIGNED_IN_ENV, control: QUOTA.CONTROL_DIR_ENV });
  await page.reload();
  await page.locator('.sidebar-item', { hasText: 'Antigravity quota fixture' }).click();
  const runtime = await connectToProject(page);
  const tabs = runtime.locator('.tab-bar .tab');
  const status = runtime.locator('.agent-status-bar:visible');
  const openView = async (tabCount: number) => {
    await runtime.locator('.tab-add').click({ button: 'right' });
    await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Antigravity', exact: true }).click();
    await expect(tabs).toHaveCount(tabCount);
    await expect(runtime.locator('.agent-textarea:visible')).toBeEnabled();
  };
  await expect(tabs).toHaveCount(1);
  await openView(2);
  const usageCalls = () => {
    const file = path.join(cwd, QUOTA.STARTED);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  };
  await expect.poll(usageCalls).toBe('usage\n');
  await openView(3);
  const quotaSegments = status.locator('.agent-status-seg').filter({ hasText: /^(5h|1w):/ });
  await expect(quotaSegments).toHaveCount(0);
  await expect(runtime.locator('.agent-msg-user:visible')).toHaveCount(0);
  fs.writeFileSync(path.join(cwd, QUOTA.RELEASE), '');
  const expectGeminiQuota = async () => {
    await expect(quotaSegments.locator('> span:first-child')).toHaveText(['5h: 73%', '1w: 86%']);
    await expect(runtime.locator('.agent-status-label:visible')).toHaveText('idle');
  };
  await expectGeminiQuota();
  const tooltip = quotaSegments.first().locator('[role="tooltip"]');
  await expect(tooltip).toBeHidden();
  await quotaSegments.first().hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText('Percent remaining');
  await tabs.nth(1).click();
  await expectGeminiQuota();
  await openView(4);
  await expectGeminiQuota();
  expect(usageCalls()).toBe('usage\n');
  await sendAgentPrompt(runtime, QUOTA.PROMPT);
  await expect(status).toContainText('ctx: 42%');
  await expectGeminiQuota();
  await tabs.nth(1).click();
  await expect(status).not.toContainText('ctx: 42%');
});

isolatedHomeTest('Antigravity requests quota after login and keeps the composer usable on failure', async ({ shelfApp: { page, userDataDir } }) => {
  test.skip(!antigravityArtifact(process.platform, process.arch), ANTIGRAVITY.platformError);
  const cwd = path.join(userDataDir, 'quota-login-workspace');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, QUOTA.FAIL), '');
  await page.evaluate(async ({ cwd, key }) => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, logLevel: 'warn' });
    await window.shelfApi.project.add({
      name: 'Antigravity quota login', cwd, connection: { type: 'local' }, maxTabs: 5, envPlain: { [key]: cwd },
    });
  }, { cwd, key: QUOTA.CONTROL_DIR_ENV });
  await page.reload();
  await page.locator('.sidebar-item', { hasText: 'Antigravity quota login' }).click();
  const runtime = await connectToProject(page);
  await runtime.locator('.tab-add').click({ button: 'right' });
  await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Antigravity', exact: true }).click();
  const auth = runtime.locator('.agent-auth-pane:visible');
  await expect(auth).toBeVisible();
  expect(fs.existsSync(path.join(cwd, QUOTA.STARTED))).toBe(false);
  await auth.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect.poll(() => fs.existsSync(path.join(cwd, QUOTA.STARTED))).toBe(true);
  const composer = runtime.locator('.agent-textarea:visible');
  await expect(composer).toBeEnabled();
  fs.writeFileSync(path.join(cwd, QUOTA.RELEASE), '');
  await expect.poll(() => {
    const logRoot = path.join(userDataDir, 'logs');
    return fs.readdirSync(logRoot, { recursive: true, encoding: 'utf8' })
      .filter(file => file.endsWith('.log'))
      .some(file => fs.readFileSync(path.join(logRoot, file), 'utf8').includes('Usage query failed'));
  }).toBe(true);
  await composer.fill('Draft after quota failure');
  await expect(composer).toHaveValue('Draft after quota failure');
  await expect(runtime.locator('.agent-status-bar:visible')).not.toContainText(/(?:5h|1w):/);
  await expect(runtime.locator('.agent-msg-user:visible')).toHaveCount(0);
});

isolatedHomeTest('Antigravity calls the same App MCP with each Project environment', async ({ shelfApp: { page, userDataDir } }) => {
  test.skip(!antigravityArtifact(process.platform, process.arch), ANTIGRAVITY.platformError);
  const projects = ['First MCP project', 'Second MCP project'].map((name, index) => {
    const cwd = path.join(userDataDir, `mcp-${index}`);
    fs.mkdirSync(cwd);
    return { name, cwd, marker: `project-mcp-value-${index}` };
  });
  await page.evaluate(async ({ projects, server, command, args }) => {
    for (const { name, cwd, marker } of projects) {
      await window.shelfApi.project.add({ name, cwd, connection: { type: 'local' }, maxTabs: 5,
        envPlain: { AGY_FIXTURE_MCP_VALUE: marker } });
    }
    const saved = await window.shelfApi.mcp.add(server, {
      type: 'stdio', command, args, env: { FIXTURE_MARKER: '${AGY_FIXTURE_MCP_VALUE}' },
    });
    if (!saved.ok) throw new Error(saved.error);
    const unresolved = await window.shelfApi.mcp.add('unresolved-fixture', {
      type: 'stdio', command, args, env: { FIXTURE_MARKER: '${AGY_FIXTURE_MISSING_VALUE}' },
    });
    if (!unresolved.ok) throw new Error(unresolved.error);
  }, { projects, server: CUSTOM_MCP.SERVER, command: process.execPath,
    args: [path.join(__dirname, 'fixtures', 'antigravity-custom-mcp.mjs'), CUSTOM_MCP.TOOL] });
  const appId = fs.readFileSync(path.join(userDataDir, 'app-instance-id'), 'utf8').trim();
  const projection = path.join(userDataDir, 'home', shelfPlacement(ShelfFileTypeMcp, { appId }).rel);
  expect(JSON.parse(fs.readFileSync(projection, 'utf8'))[CUSTOM_MCP.SERVER].env).toEqual({
    FIXTURE_MARKER: '${AGY_FIXTURE_MCP_VALUE}',
  });
  await page.reload();
  for (const { name, marker } of projects) {
    await page.locator('.sidebar-item', { hasText: name }).click();
    const runtime = await connectToProject(page);
    await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1);
    await runtime.locator('.tab-add').click({ button: 'right' });
    await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Antigravity', exact: true }).click();
    await runtime.locator('.agent-auth-pane:visible').getByRole('button', { name: 'Log in', exact: true }).click();
    await sendAgentPrompt(runtime, CUSTOM_MCP.PROMPT);
    await expect(runtime.locator('.agent-msg-reply:visible').last()).toHaveText(JSON.stringify([{ type: 'text', text: marker }]));
    await sendAgentPrompt(runtime, 'permission');
    await runtime.locator('.agent-permission:visible .agent-perm-option', { hasText: 'Allow once' }).click();
    await expect(runtime.locator('.agent-msg-reply:visible').last()).toContainText('Permission outcome: yes');
  }
});
isolatedHomeTest('Antigravity reads the uploaded file from the composer through ACP', async ({ shelfApp: { page, userDataDir } }) => {
  test.skip(!antigravityArtifact(process.platform, process.arch), ANTIGRAVITY.platformError);
  const cwd = path.join(userDataDir, 'attachment-workspace');
  fs.mkdirSync(cwd);
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Antigravity attachment fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), cwd);
  await page.reload();
  await page.locator('.sidebar-item', { hasText: 'Antigravity attachment fixture' }).click();
  const runtime = await connectToProject(page);
  await runtime.locator('.tab-add').click({ button: 'right' });
  await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Antigravity', exact: true }).click();
  await runtime.locator('.agent-auth-pane:visible').getByRole('button', { name: 'Log in', exact: true }).click();
  const input = runtime.locator('.agent-textarea:visible');
  await expect(input).toBeEnabled();
  await input.evaluate(target => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['fixture attachment marker'], 'report #1%.txt', { type: 'text/plain' }));
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  await expect(runtime.locator('.agent-attachment-chip')).toContainText('report #1%.txt');
  await sendAgentPrompt(runtime, 'read uploaded fixture');
  await expect(runtime.locator('.agent-msg-reply:visible')).toHaveText('report #1%.txt: fixture attachment marker');
});

// Exercises renderer → main → actual adapter → ACP SDK fixture, not real OAuth/billing.
isolatedHomeTest('Antigravity manual View streams, shows the plan, restores Shelf MCP, discovers native skills and clears context', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  test.skip(!antigravityArtifact(process.platform, process.arch), ANTIGRAVITY.platformError);
  const cwd = path.join(userDataDir, 'workspace');
  const otherCwd = path.join(userDataDir, 'other-workspace');
  fs.mkdirSync(cwd);
  fs.mkdirSync(otherCwd);
  await page.evaluate(async ({ cwd, otherCwd }) => {
    const owner = await window.shelfApi.project.add({ name: 'Antigravity fixture', cwd, connection: { type: 'local' }, maxTabs: 5 });
    const other = await window.shelfApi.project.add({ name: 'Other fixture project', cwd: otherCwd, connection: { type: 'local' }, maxTabs: 5 });
    await window.shelfApi.notes.quickCreate(owner.id, '# Current project MCP marker');
    await window.shelfApi.notes.quickCreate(other.id, '# Other project MCP marker');
  }, { cwd, otherCwd });
  await page.reload();
  await page.locator('.sidebar-item', { hasText: 'Antigravity fixture' }).click();
  const runtime = await connectToProject(page);
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1);
  await runtime.locator('.tab-add').click({ button: 'right' });
  await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Antigravity', exact: true }).click();
  const auth = runtime.locator('.agent-auth-pane:visible');
  await expect(auth).toContainText('personal Google account');
  await expect(auth).toContainText('local macOS on Apple Silicon or Intel');
  await expect(runtime.locator('.agent-textarea:visible')).toHaveCount(0);
  await auth.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(auth).not.toBeVisible();
  await expect(runtime.locator('.agent-textarea:visible')).toBeEnabled();
  const input = runtime.locator('.agent-textarea:visible');
  const skillRow = runtime.locator('.agent-slash-item', { hasText: '/my-skill' });
  await input.fill('/');
  await expect(runtime.locator('.agent-slash-item', { hasText: '/fixture-help' })).toBeVisible();
  await expect(skillRow).toHaveCount(0);
  await page.evaluate(async () => {
    const skill = await window.shelfApi.skills.create();
    const saved = await window.shelfApi.skills.saveEditor({
      name: skill.name, activeFile: 'SKILL.md',
      content: '---\nname: my-skill\ndescription: Shelf fixture skill\n---\nFixture body: SHELF_SKILL_BODY\n',
      commandDraft: { alias: 'fixture-app-alias', description: 'Shelf App Skill alias' },
    });
    if (!saved.ok) throw new Error(saved.error);
  });
  await expect(skillRow).toContainText('Shelf fixture skill');
  await expect(runtime.locator('.agent-slash-item', { hasText: '/fixture-app-alias' })).toHaveCount(0);
  await input.fill('');
  await expect(runtime.locator('.agent-msg-reply:visible')).toHaveCount(0);
  const preview = await page.evaluate(async provider => {
    const [project] = await window.shelfApi.project.getAll();
    return window.shelfApi.worktree.queryPrefs({ requestId: 'interactive-view-preview', projectId: project.id, provider, draft: {} });
  }, ANTIGRAVITY_PROVIDER);
  expect(preview).toMatchObject({ model: { state: 'unavailable' }, effort: { state: 'unavailable' } });
  await expect(auth).not.toBeVisible();
  await expect(runtime.locator('.agent-msg-reply:visible')).toHaveCount(0);
  await expect(runtime.locator('.agent-status-label:visible')).toHaveText('idle');
  await expect(runtime.locator('.agent-status-bar:visible')).not.toContainText('premium:');
  // The default model exposes only Low. High becomes valid in the model
  // setter's returned snapshot and must also survive a load from defaults.
  await runtime.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'effort:' }).click();
  await expect(runtime.locator('.agent-perm-option:visible', { hasText: 'High' })).toHaveCount(0);
  await runtime.locator('.agent-perm-option:visible', { hasText: 'Low' }).click();
  await runtime.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'fixture-default' }).click();
  await runtime.locator('.agent-perm-option:visible', { hasText: 'Fixture chosen' }).click();
  await runtime.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'effort:' }).click();
  await runtime.locator('.agent-perm-option:visible', { hasText: 'High' }).click();
  await runtime.locator('[data-config-key="nativeMode"]:visible').click();
  await runtime.locator('.agent-perm-option:visible', { hasText: 'Plan' }).click();
  await expect.poll(() => {
    const document = JSON.parse(fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf8'));
    return (Object.values(document.projects[0].agentViews) as Array<{ provider: string; prefs: unknown }>).find(view => view.provider === 'antigravity')?.prefs;
  }).toMatchObject({ model: 'fixture-chosen', effort: 'high', nativeMode: 'plan' });
  await sendAgentPrompt(runtime, ANTIGRAVITY_TEST_PLAN_PROMPT);
  await expect(runtime.locator('.agent-msg-reply:visible')).toHaveText('Antigravity protocol fixture reply 1 (fixture-chosen/high/plan)');
  const plan = runtime.locator('.agent-plan-panel:visible');
  await expect(plan.locator('pre')).toHaveJSProperty('textContent', '- [x] Inspect workspace\n- [~] Verify result');
  await expect(runtime.locator('.agent-msg-fold').filter({ hasText: UPDATE_STEPS_TITLE })).toHaveCount(0);
  await plan.screenshot({ path: testInfo.outputPath('antigravity-update-steps-plan.png') });
  const reply = runtime.locator('.agent-msg-reply:visible').last();
  await sendAgentPrompt(runtime, '/my-skill');
  await expect(reply).toContainText(/SHELF_SKILL_BODY from .*\.shelf\/apps\/[^/]+\/skills\/skills\/my-skill\/SKILL\.md/);
  async function checkPermission(choice: string, outcome: string, whilePending?: () => Promise<void>) {
    await sendAgentPrompt(runtime, 'permission');
    const panel = runtime.locator('.agent-permission:visible');
    await expect(panel).toContainText('Read fixture');
    await whilePending?.();
    await panel.locator('.agent-perm-option', { hasText: choice }).click();
    await expect(reply).toContainText(`Permission outcome: ${outcome}`);
    if (outcome === 'yes') await expect(reply).toContainText('Current project MCP marker');
    else await expect(reply).not.toContainText('Current project MCP marker');
    await expect(reply).not.toContainText('Other project MCP marker');
    await expect(runtime.locator('.agent-status-label:visible')).toHaveText('idle');
  }
  const reloadNotice = runtime.getByText('Skills reloaded', { exact: true });
  const previousReloads = await reloadNotice.count();
  await checkPermission('Allow once', 'yes', async () => {
    await page.evaluate(async () => {
      const saved = await window.shelfApi.skills.saveEditor({
        name: 'my-skill', activeFile: 'SKILL.md',
        content: '---\nname: my-skill\ndescription: Updated live fixture skill\n---\nFixture body: SHELF_SKILL_BODY\n',
      });
      if (!saved.ok) throw new Error(saved.error);
    });
    await expect(reloadNotice).toHaveCount(previousReloads);
  });
  await input.fill('/');
  await expect(skillRow).toContainText('Updated live fixture skill');
  await input.fill('');
  const shadow = path.join(cwd, '.agents', 'skills', 'my-skill', 'SKILL.md');
  fs.mkdirSync(path.dirname(shadow), { recursive: true });
  fs.writeFileSync(shadow, '---\nname: my-skill\ndescription: Workspace fixture skill\n---\nFixture body: WORKSPACE_SKILL_BODY\n');
  await sendAgentPrompt(runtime, 'wait-for-stop');
  await expect(runtime.locator('.agent-loading')).toBeVisible();
  await runtime.locator('.agent-textarea:visible').focus();
  await runtime.keyboard.press('Escape');
  await runtime.keyboard.press('Escape');
  const mode = runtime.locator('[data-config-key="nativeMode"]:visible');
  const status = runtime.locator('.agent-status-label:visible');
  const stopped = runtime.locator('.agent-msg-system:visible', { hasText: 'Stopped by user' });
  const execute = runtime.locator('.agent-perm-option:visible', { hasText: 'Execute' });
  const modeRequested = path.join(cwd, GATE.EXECUTE_REQUESTED);
  await expect.poll(() => fs.existsSync(path.join(cwd, GATE.CANCEL_REQUESTED))).toBe(true);
  await expect(status).toHaveText('running');
  await expect(stopped).toHaveCount(0);
  await mode.click();
  await execute.click();
  await expect(mode).toContainText('Plan');
  expect(fs.existsSync(modeRequested)).toBe(false);
  fs.writeFileSync(path.join(cwd, GATE.CONFIRM_CANCEL), '');
  await expect(stopped).toHaveCount(1);
  await expect(status).toHaveText('idle');
  const reconnect = runtime.getByRole('button', { name: 'Reconnect', exact: true });
  await expect(reconnect).toHaveCount(0);
  await expect.poll(() => fs.existsSync(modeRequested)).toBe(true);
  await expect(mode).toContainText('Plan');
  await expect(status).toHaveText('idle');
  fs.writeFileSync(path.join(cwd, GATE.CONFIRM_EXECUTE), '');
  await expect(mode).toContainText('Execute');
  await expect(status).toHaveText('idle');
  await expect(reconnect).toHaveCount(0);
  await sendAgentPrompt(runtime, 'hello again');
  await expect(auth).not.toBeVisible();
  await expect(reply).toHaveText('Antigravity protocol fixture reply 5 (fixture-chosen/high/execute)');
  await input.fill('/');
  await expect(skillRow).toContainText('Workspace fixture skill');
  await expect(runtime.locator('.agent-slash-item', { hasText: '/fixture-app-alias' })).toHaveCount(0);
  await sendAgentPrompt(runtime, '/my-skill');
  await expect(reply).toContainText(`WORKSPACE_SKILL_BODY from ${fs.realpathSync(shadow)}`);
  await checkPermission('Allow once', 'yes');
  await checkPermission('Deny', 'no');
  await sendAgentPrompt(runtime, 'wait-for-stop-failure');
  await expect(runtime.locator('.agent-loading')).toBeVisible();
  await input.focus();
  await runtime.keyboard.press('Escape');
  await runtime.keyboard.press('Escape');
  await expect(runtime.locator('.agent-msg-error:visible').last()).toContainText('expected cancelled, received end_turn');
  await expect(stopped).toHaveCount(1);
  await expect(status).toHaveText('idle');
  await expect(mode).toContainText('Execute');
  await sendAgentPrompt(runtime, 'continue after failed stop');
  await expect(reply).toHaveText('Antigravity protocol fixture reply 10 (fixture-chosen/high/execute)');

  await sendAgentPrompt(runtime, 'wait before clear');
  await expect(runtime.locator('.agent-loading')).toBeVisible();
  await input.fill('/cle');
  await expect(runtime.locator('.agent-slash-item', { hasText: '/clear' })).toContainText('Start a fresh conversation');
  await sendAgentPrompt(runtime, '/clear');
  await sendAgentPrompt(runtime, 'after queued clear');
  const queue = runtime.locator('.agent-msg-queued');
  await expect(queue).toHaveCount(2);
  await expect(queue.first()).toContainText('/clear');
  const cleared = runtime.locator('.agent-msg-system:visible', { hasText: 'Antigravity context cleared.' });
  await expect(cleared).toHaveCount(0);
  fs.writeFileSync(path.join(cwd, GATE.RELEASE_PROMPT_BEFORE_CLEAR), '');
  await expect(reply).toHaveText('Antigravity protocol fixture reply 12 (fixture-chosen/high/execute) [antigravity-renderer-session-2]');
  await expect(cleared).toHaveCount(1);
  await expect(queue).toHaveCount(0);
  await expect(auth).not.toBeVisible();
  await expect(runtime.getByText('Antigravity protocol fixture reply 10 (fixture-chosen/high/execute)', { exact: true })).toBeVisible();

  const failure = path.join(cwd, GATE.FAIL_REPLACEMENT);
  fs.writeFileSync(failure, '');
  await sendAgentPrompt(runtime, '/clear');
  await expect(runtime.locator('.agent-msg-error:visible').last()).toContainText('Antigravity could not create an ACP session');
  await expect(cleared).toHaveCount(1);
  fs.unlinkSync(failure);
  await sendAgentPrompt(runtime, 'after failed clear');
  await expect(reply).toHaveText('Antigravity protocol fixture reply 13 (fixture-chosen/high/execute) [antigravity-renderer-session-3]');
  await mode.click();
  await runtime.locator('.agent-perm-option:visible', { hasText: 'Auto' }).click();
  await expect(mode).toContainText('Auto');
  await sendAgentPrompt(runtime, 'permission');
  await expect(reply).toContainText('Permission outcome: yes');
  await expect(reply).toContainText('Current project MCP marker');
  await expect(reply).not.toContainText('Other project MCP marker');
  await expect(runtime.locator('.agent-permission:visible')).toHaveCount(0);
});


test('Antigravity Worktree Create previews cached choices and confirms them in the signed-in child', async ({ shelfApp: { page, userDataDir } }) => {
  test.skip(process.platform !== 'darwin' || process.arch !== 'arm64', 'Initial runtime supports local macOS arm64 only');
  test.setTimeout(60_000);
  const cwd = path.join(userDataDir, 'create-repository');
  fs.mkdirSync(cwd);
  execFileSync('git', ['init', '-b', 'main'], { cwd });
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'Initial'], { cwd });
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Antigravity Create fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), cwd);
  await page.reload();
  const parent = page.locator('.sidebar-item', { hasText: 'Antigravity Create fixture' });
  await parent.click();
  let runtime = await connectToProject(page);
  await runtime.locator('.tab-add').click({ button: 'right' });
  await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Antigravity', exact: true }).click();
  const auth = () => runtime.locator('.agent-auth-pane:visible');
  await expect(auth()).toBeVisible();
  const openCreate = async () => {
    await parent.click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'New Worktree' }).click();
    const dialog = await worktreePanel(page);
    await dialog.locator('.worktree-startup-tabs-override').selectOption(ANTIGRAVITY_PROVIDER);
    return dialog;
  };
  const preview = await openCreate();
  await expect(preview).toContainText('No cached options are available');
  await expect(preview.getByLabel('Model', { exact: true }).locator('option:checked')).toHaveText('Use provider default');
  await expect(preview.getByLabel('Effort', { exact: true }).locator('option:checked')).toHaveText('Use provider default');
  await preview.getByRole('button', { name: 'Cancel', exact: true }).click();
  await modalDismissed(preview);
  await expect(auth()).toBeVisible();
  await auth().getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(runtime.locator('.agent-textarea:visible')).toBeEnabled();
  await runtime.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'fixture-default' }).click();
  await runtime.locator('.agent-perm-option:visible', { hasText: 'Fixture chosen' }).click();
  await runtime.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'effort:' }).click();
  await runtime.locator('.agent-perm-option:visible', { hasText: 'High' }).click();
  await expect.poll(() => page.evaluate(async () => {
    const [project] = await window.shelfApi.project.getAll();
    return Object.values(project.agentViews).find(view => view.provider === 'antigravity')?.prefs;
  })).toMatchObject({ model: 'fixture-chosen', effort: 'high' });

  const dialog = await openCreate();
  const model = dialog.getByLabel('Model', { exact: true });
  const effort = dialog.getByLabel('Effort', { exact: true });
  await expect(model.locator('option:checked')).toHaveText('Inherit fixture-chosen');
  await expect(effort.locator('option:checked')).toHaveText('Inherit high');
  await model.selectOption({ label: 'Fixture default' });
  await expect(effort.getByRole('option', { name: 'Low', exact: true })).toHaveCount(1);
  await expect(effort.getByRole('option', { name: 'High', exact: true })).toHaveCount(0);
  await model.selectOption({ label: 'Fixture chosen' });
  await effort.selectOption({ label: 'High' });
  const branch = 'feature/ag-create-prefs';
  await dialog.locator('.worktree-input').fill(branch);
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await modalDismissed(dialog, 30_000);
  const child = page.locator('.sidebar-item.worktree-child', { hasText: branch });
  await child.click();
  runtime = await selectedProjectPage(page);
  await expect(auth()).toBeVisible();
  const childView = () => page.evaluate(async branch => {
    const project = (await window.shelfApi.project.getAll()).find(project => project.worktreeBranch === branch);
    return project && Object.values(project.agentViews)[0];
  }, branch);
  const prefs = { model: 'fixture-chosen', effort: 'high' };
  expect(await childView()).toMatchObject({ pendingWorktreePrefs: prefs, prefs: {} });
  await auth().getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(runtime.locator('.agent-textarea:visible')).toBeEnabled();
  await expect.poll(async () => {
    const view = await childView();
    return { provider: view?.provider, model: view?.prefs.model, effort: view?.prefs.effort, pending: view?.pendingWorktreePrefs };
  }).toEqual({ provider: ANTIGRAVITY_PROVIDER, ...prefs, pending: undefined });
  await sendAgentPrompt(runtime, 'confirm Create choices');
  await expect(runtime.locator('.agent-msg-reply:visible')).toHaveText('Antigravity protocol fixture reply 1 (fixture-chosen/high/ask)');
});

for (const selection of ['omitted', 'same', 'cross', 'profile'] as const) {
  test(`automatic Antigravity worker waits for sign-in, runs and reports once (provider ${selection})`, async ({ shelfApp: { page, userDataDir } }) => {
    test.skip(!antigravityArtifact(process.platform, process.arch), ANTIGRAVITY.platformError);
    const cwd = path.join(userDataDir, 'repository');
    fs.mkdirSync(cwd);
    execFileSync('git', ['init', '-b', 'main'], { cwd });
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'Initial'], { cwd });
    const projectId = await page.evaluate(async ({ cwd, provider }) => {
      const project = await window.shelfApi.project.add({ name: 'Antigravity Autopilot fixture', cwd, connection: { type: 'local' }, maxTabs: 5 });
      const settings = await window.shelfApi.settings.load();
      await window.shelfApi.settings.save({ ...settings, agentProfiles: [{ id: 'fixture', name: 'Fixture', provider, model: 'fixture-chosen', effort: 'high', worker: true, consultant: false }] });
      return project.id;
    }, { cwd, provider: ANTIGRAVITY_PROVIDER });
    await page.reload();
    const parent = page.locator('.sidebar-item', { hasText: 'Antigravity Autopilot fixture' });
    await parent.click();
    let runtime = await connectToProject(page);
    await runtime.locator('.tab-add').click({ button: 'right' });
    const cross = selection === 'cross';
    await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: cross ? 'Codex' : 'Antigravity', exact: true }).click();
    const auth = () => runtime.locator('.agent-auth-pane:visible');
    const login = async () => {
      await expect(auth()).toContainText('personal Google account');
      await auth().getByRole('button', { name: 'Log in', exact: true }).click();
      await expect(auth()).not.toBeVisible();
    };
    if (!cross) await login();
    await expect(runtime.locator('.agent-textarea:visible')).toBeEnabled();
    if (cross) {
      await runtime.locator('.tab-bar .tab').last().click({ button: 'right' });
      await runtime.getByRole('button', { name: 'Save to Default', exact: true }).click();
    }
    const branch = 'feature/ag-worker';
    const createArgs = JSON.stringify({ branch, content: 'Report fixture work',
      ...(selection === 'profile' ? { profile: ' Fixture ' } : selection === 'omitted' ? {} : { provider: ANTIGRAVITY_PROVIDER }) });
    const create = () => sendAgentPrompt(runtime, cross ? `apptool:${AUTOPILOT.OP.CREATE}:${createArgs}`
      : `fixture-tool ${AUTOPILOT.TOOL.CREATE} ${createArgs}`);
    const replies = () => runtime.locator('.agent-msg-reply:visible');
    await create();
    await expect(replies().last()).toContainText('permission required: create');
    await expect(page.locator('.sidebar-item.worktree-child')).toHaveCount(0);
    const mutation = await page.evaluate(({ projectId, kind, toggle, allowlist, providers }) => window.shelfApi.project.update(projectId, {
      kind, edits: [{ field: toggle, before: undefined, value: true }, { field: allowlist, before: undefined, value: providers }],
    }), { projectId, kind: PROJECT_MUTATION.EDIT, toggle: PROJECT_EDIT_FIELD.AUTOPILOT_CREATE_WORKTREES,
      allowlist: PROJECT_EDIT_FIELD.ALLOWED_AGENT_PROVIDERS, providers: cross ? [CODEX_PROVIDER, ANTIGRAVITY_PROVIDER] : [ANTIGRAVITY_PROVIDER] });
    expect(mutation.ok).toBe(true);
    await create();
    await expect(replies().filter({ hasText: 'Child Agent requires authentication' })).toHaveCount(1, { timeout: 20_000 });
    const child = page.locator('.sidebar-item.worktree-child', { hasText: branch });
    await expect(child).toHaveCount(1);
    const assignment = async () => (await page.evaluate(() => window.shelfApi.delegation.current()))[0];
    expect(await assignment()).toMatchObject({
      main: { provider: cross ? CODEX_PROVIDER : ANTIGRAVITY_PROVIDER }, spike: { provider: ANTIGRAVITY_PROVIDER }, autopilot: { waiting: true },
    });
    await child.click();
    runtime = await selectedProjectPage(page);
    await expect(auth()).toBeVisible();
    await expect(replies()).toHaveCount(0);
    await login();
    const workerReply = 'Antigravity protocol fixture reply 1 (fixture-chosen/high/auto)';
    const persisted = await page.evaluate(async branch => {
      const project = (await window.shelfApi.project.getAll()).find(item => item.worktreeBranch === branch)!;
      return { cwd: project.cwd, view: Object.values(project.agentViews)[0] };
    }, branch);
    expect(persisted.view).toMatchObject({ role: AUTOPILOT_WORKER_ROLE, provider: ANTIGRAVITY_PROVIDER });
    await expect(replies()).toHaveText([workerReply]);
    expect(fs.readFileSync(path.join(persisted.cwd, 'worker-fixture.txt'), 'utf8')).toBe('autopilot worker\n');
    await expect.poll(async () => (await assignment()).autopilot?.reports.filter(report => report.summary === workerReply)).toHaveLength(1);
    await parent.click();
    runtime = await selectedProjectPage(page);
    const reminder = runtime.locator('.agent-messages:visible .agent-msg-fold').filter({
      has: runtime.locator('.fold-label').getByText(AUTOPILOT_FOLD_LABEL, { exact: true }),
    });
    await expect(reminder.locator('.fold-subtitle')).toHaveText(`1 report ready · ${branch}`);
    await expect(reminder.locator('.fold-body')).toContainText(
      `${branch} — Worktree Agent initialization failed in ${branch}: Child Agent requires authentication.`,
    );
    const reportId = (await assignment()).autopilot!.reports.find(report => report.summary === workerReply)!.reportId;
    const reportArgs = JSON.stringify({ reportId });
    await sendAgentPrompt(runtime, cross ? `apptool:${DELEGATION.OP.GET}:${reportArgs}` : `fixture-tool ${DELEGATION.TOOL.GET} ${reportArgs}`);
    await expect(replies().last()).toContainText(workerReply);
    if (cross) {
      const { id, main, spike } = await assignment();
      for (const project of [parent, child]) {
        await project.click({ button: 'right' });
        await page.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
      }
      await parent.click();
      runtime = await connectToProject(page);
      await runtime.locator('.tab-bar .tab').last().click();
      await expect.poll(async () => (await page.evaluate(() => window.shelfApi.autopilot.current())).tasks[0])
        .toMatchObject({ active: true, workers: [{ delegationId: id }] });
      await child.click();
      runtime = await connectToProject(page);
      await runtime.locator('.tab-bar .tab').last().click();
      await login();
      await expect.poll(async () => (await assignment()).spike.available).toBe(true);
      await expect(runtime.locator('.agent-textarea:visible')).not.toBeEditable();
      await parent.click();
      runtime = await selectedProjectPage(page);
      const followUp = JSON.stringify({ delegationId: id, content: 'Confirm restored worker session' });
      await sendAgentPrompt(runtime, `apptool:${DELEGATION.OP.SEND}:${followUp}`);
      await expect(replies().last()).toContainText('"state":"received"');
      const restored = await assignment();
      expect(restored).toMatchObject({ id, main: { agentViewId: main.agentViewId },
        spike: { agentViewId: spike.agentViewId, provider: ANTIGRAVITY_PROVIDER }, autopilot: { waiting: false, ended: false } });
      expect(restored.autopilot!.reports.filter(report => report.summary === workerReply)).toHaveLength(1);
      const view = await page.evaluate(async ({ projectId, agentViewId }) =>
        (await window.shelfApi.project.getAll()).find(project => project.id === projectId)?.agentViews[agentViewId], spike);
      expect(view).toMatchObject({ role: AUTOPILOT_WORKER_ROLE, provider: ANTIGRAVITY_PROVIDER });
      await child.click();
      runtime = await selectedProjectPage(page);
      await expect(replies()).toHaveCount(2);
      await expect(replies().last()).toContainText('(fixture-chosen/high/auto)');
      await expect(runtime.locator('.agent-msg-user:visible', { hasText: 'Report fixture work' })).toHaveCount(1);
      await expect(runtime.locator('.agent-msg-user:visible', { hasText: 'Confirm restored worker session' })).toHaveCount(1);
      return;
    }
    await child.click();
    runtime = await selectedProjectPage(page);
    await expect(replies()).toHaveText([workerReply]);
  });
}

for (const failure of ['sign-in', 'capabilities'] as const) {
  const capsFail = failure === 'capabilities';
  const recoveryTest = isolatedHomeTest.extend({ capsFail });
  recoveryTest(`Shelf MCP reports saved worker recovery failure with Autopilot evidence (${failure})`, async ({ shelfApp: { page, userDataDir } }, info) => {
    info.setTimeout(90_000);
    test.skip(!antigravityArtifact(process.platform, process.arch), ANTIGRAVITY.platformError);
    await page.setViewportSize({ width: 1260, height: 900 });
    const cwd = path.join(userDataDir, 'recovery-repository');
    fs.mkdirSync(cwd);
    execFileSync('git', ['init', '-b', 'main'], { cwd });
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'Initial'], { cwd });
    const project = await page.evaluate(cwd => window.shelfApi.project.add({
      name: 'MCP recovery fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
    }), cwd);
    const grant = await page.evaluate(({ id, kind, toggle, allowlist, providers }) => window.shelfApi.project.update(id, {
      kind, edits: [{ field: toggle, before: undefined, value: true }, { field: allowlist, before: undefined, value: providers }],
    }), { id: project.id, kind: PROJECT_MUTATION.EDIT, toggle: PROJECT_EDIT_FIELD.AUTOPILOT_CREATE_WORKTREES,
      allowlist: PROJECT_EDIT_FIELD.ALLOWED_AGENT_PROVIDERS, providers: capsFail ? [ANTIGRAVITY_PROVIDER, CODEX_PROVIDER] : [ANTIGRAVITY_PROVIDER] });
    expect(grant.ok).toBe(true);
    await page.reload();
    await page.locator('.sidebar-item', { hasText: 'MCP recovery fixture' }).click();
    const parent = await connectToProject(page);
    await parent.locator('.tab-add').click({ button: 'right' });
    await parent.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Antigravity', exact: true }).click();
    await parent.locator('.agent-auth-pane:visible').getByRole('button', { name: 'Log in', exact: true }).click();
    await expect(parent.locator('.agent-textarea:visible')).toBeEditable();

    const calls: { tool: string; arguments: object; reply: string | null }[] = [];
    const call = async (tool: string, args: object, result: string) => {
      const replies = parent.locator('.agent-msg-reply:visible').filter({ hasText: result });
      const start = await replies.count();
      await sendAgentPrompt(parent, `fixture-tool ${tool} ${JSON.stringify(args)}`);
      const reply = replies.nth(start);
      await expect(reply).toBeVisible({ timeout: 30_000 });
      calls.push({ tool, arguments: args, reply: await reply.textContent() });
    };
    const reason = capsFail ? 'fake init failure (SHELF_TEST_CAPS_FAIL)' : 'Child Agent requires authentication';
    const pickerOpen = () => page.getByRole('dialog', { name: 'Select delegated Agent' }).isVisible();
    await call(DELEGATION.TOOL.SELECT, {}, 'No worktree Agent candidates in this project');
    expect(await pickerOpen()).toBe(false);
    const branch = 'test-worker-recovery';
    await call(AUTOPILOT.TOOL.CREATE, { branch, content: 'Held test assignment', ...(capsFail ? { provider: CODEX_PROVIDER } : {}) }, reason);
    const [task] = (await page.evaluate(() => window.shelfApi.autopilot.current())).tasks;
    const [{ delegationId, projectId, agentViewId }] = task.workers;
    await call(AUTOPILOT.TOOL.LIST, {}, delegationId);
    const listing = calls.at(-1)?.reply?.replaceAll('\\"', '"');
    expect(listing).toContain('"hasDispatchedWork":false');
    expect(listing).toContain(`"initError":"${reason}"`);
    await call(DELEGATION.TOOL.SELECT, {}, DELEGATION.ERROR.OCCUPIED);
    expect(await pickerOpen()).toBe(false);
    await call(AUTOPILOT.TOOL.ATTACH, { projectId, agentViewId, content: 'Different task' }, DELEGATION.ERROR.OCCUPIED);
    expect(await pickerOpen()).toBe(false);
    await call(AUTOPILOT.TOOL.ATTACH, { taskId: task.id, projectId, agentViewId }, reason);
    expect(await pickerOpen()).toBe(false);
    await call(DELEGATION.TOOL.STATUS, { delegationId }, delegationId);
    expect(calls.at(-1)?.reply?.replaceAll('\\"', '"')).toContain('"delivery":null');

    const sidebar = page.getByRole('complementary', { name: 'Autopilot' });
    const row = sidebar.locator('.autopilot-worker').filter({ hasText: branch });
    await expect(sidebar.locator('.autopilot-worker-total')).toHaveText('1 worker');
    await expect(row.locator('.autopilot-worker-status')).toHaveText('Error');
    const details = row.getByRole('button', { name: /Details for/ });
    await expect(details).toHaveAttribute('aria-expanded', 'false');
    await expect(sidebar.getByRole('alert').filter({ hasText: reason })).toBeHidden();
    await expect(row.getByRole('button', { name: /Stop delegation for/ })).toBeEnabled();
    await expect(row.getByRole('button', { name: 'Intervene' })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('autopilot-collapsed.png') });

    await details.click();
    await expect(row.getByRole('alert').filter({ hasText: reason })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Send this report' })).toBeEnabled();
    await expect(parent.locator('.agent-textarea:visible')).toBeEditable();
    await page.screenshot({ path: info.outputPath('autopilot-expanded.png') });
    await parent.screenshot({ path: info.outputPath('parent-mcp-conversation.png') });
    fs.writeFileSync(info.outputPath('shelf-mcp-calls.json'), JSON.stringify(calls, null, 2));

    const child = page.locator('.sidebar-item.worktree-child', { hasText: branch });
    await child.click();
    const worker = await selectedProjectPage(page);
    if (capsFail) {
      await expect(worker.locator('.agent-conn-reason:visible')).toContainText(reason);
    } else {
      await worker.locator('.agent-auth-pane:visible').getByRole('button', { name: 'Log in', exact: true }).click();
      await expect.poll(async () => (await page.evaluate(() => window.shelfApi.delegation.current()))[0].spike.available).toBe(true);
      await expect(row.locator('.autopilot-worker-status')).toHaveText(/Idle|Running/);
      await expect(row.getByRole('alert').filter({ hasText: reason })).toHaveCount(0);
      await expect(row.getByRole('button', { name: 'Send this report' })).toBeEnabled();
      await page.screenshot({ path: info.outputPath('autopilot-recovered.png') });
    }
    await expect(worker.locator('.agent-msg-user:visible')).toHaveCount(0);
  });
}
