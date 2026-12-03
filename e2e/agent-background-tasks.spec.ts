import { connectToProject, test, expect, openAgentTab, sendAgentPrompt } from './helpers';
import type { Page } from '@playwright/test';
import { FAKE_ACP_PLAN_PREFIX } from '../agent-server/providers/fake/test-env';
import type { SessionUpdate } from '@agentclientprotocol/sdk/unstable';

/**
 * Background-tasks panel — end-to-end over the fake provider (SHELF_TEST_MODE=1).
 * Exercises the executionId-less task_event lane all the way to the renderer:
 * a running task shows in the "N tasks" panel, a completed task exposes its
 * output via read_task_output, tasks can be dismissed, and a cleanly-completed
 * card auto-dismisses after a countdown (shrunk via a window override) while a
 * failed/engaged card does not. Scenarios:
 *   task:<id>     → running background task_event
 *   taskdone:<id> → completed task_event + stashed output (fetchTaskOutput)
 *   taskfail:<id> → failed (errored) terminal task_event
 * See background-tasks#2 / #4 and agent-server/providers/fake/index.ts.
 */

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

async function setupProject(page: Page) {
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  await expect(page.locator('.folder-picker-overlay')).toBeVisible({ timeout: 5_000 });
  await page.locator('.conn-btn-next').click();
  await expect(page.locator('.fp-header')).toContainText('Open Project', { timeout: 5_000 });
  await expect(page.locator('.fp-browser-path')).toContainText('/', { timeout: 5_000 });
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.locator('.folder-picker-overlay')).not.toBeVisible({ timeout: 3_000 });

  const prompt = page.locator('.connect-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });
  return connectToProject(page);
}

test.describe('background tasks panel via fake provider', () => {
  test.use({ homeProjectDirectories: false });

  test('running task appears in the panel (auto-expanded)', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'task:t1');

    const panel = page.locator('.agent-tasks-panel:visible');
    await expect(panel).toBeVisible({ timeout: 5_000 });
    await expect(panel.locator('.agent-tasks-label')).toContainText('1 running');
    // Auto-expanded while running → the item + label render.
    const item = panel.locator('.agent-task-item.agent-task-running');
    await expect(item).toBeVisible();
    await expect(item.locator('.agent-task-label')).toContainText('bg t1');
  });

  test('auto-resume prose stays visible in the linear message timeline', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);

    // serverexecution: drives the M3 server-initiated execution end-to-end (wire
    // execution_started → dispatcher registers → main forwarder → renderer.
    // The transport execution must not create or gate a renderer display block.
    await sendAgentPrompt(page, 'serverexecution:the sleep finished');

    const timelineMessages = page.locator('.agent-messages > .agent-msg');
    await expect(timelineMessages).toHaveCount(2, { timeout: 5_000 });
    await expect(timelineMessages.nth(0)).toContainText('serverexecution:the sleep finished');
    await expect(timelineMessages.nth(1)).toContainText('the sleep finished');
    await expect(page.locator('.agent-execution')).toHaveCount(0);
  });

  test('completed task: read output + dismiss', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);

    // Start it running, then complete it (two executions).
    await sendAgentPrompt(page, 'task:t1');
    await expect(page.locator('.agent-tasks-panel:visible')).toBeVisible({ timeout: 5_000 });
    await sendAgentPrompt(page, 'taskdone:t1');

    const panel = page.locator('.agent-tasks-panel:visible');
    // Completed → no "running", panel auto-collapses; expand via header.
    await expect(panel.locator('.agent-tasks-label')).toHaveText('1 task', { timeout: 5_000 });
    const header = panel.getByRole('button', { name: '1 task', exact: true });
    await expect(header).toHaveAttribute('aria-expanded', 'false');
    await header.focus();
    await page.keyboard.press('Space');
    await expect(header).toHaveAttribute('aria-expanded', 'true');

    const item = panel.locator('.agent-task-item.agent-task-completed');
    await expect(item).toBeVisible();
    // Collapsed shows only the description — summary is hidden until expanded.
    await expect(item.locator('.agent-task-summary')).toHaveCount(0);

    // Expanding reveals the summary and fetches the output.
    const disclosure = item.getByRole('button', { name: 'bg t1', exact: true });
    await disclosure.focus();
    await page.keyboard.press('Enter');
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    await expect(item.locator('.agent-task-summary')).toContainText('completed (exit 0)', { timeout: 5_000 });
    await expect(item.locator('.agent-task-output')).toContainText('output of t1', { timeout: 5_000 });

    // Dismiss the only task → panel disappears.
    await item.locator('.agent-task-dismiss').click();
    await expect(page.locator('.agent-tasks-panel')).toHaveCount(0, { timeout: 5_000 });
  });

  test('a completed task keeps its countdown and expiry when the panel reopens', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const now = new Date();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(new Date(now.getTime() + 1000));
    await sendAgentPrompt(page, 'taskdone:t1');

    const panel = page.locator('.agent-tasks-panel:visible');
    await expect(panel.locator('.agent-tasks-label')).toHaveText('1 task', { timeout: 5_000 });
    const header = panel.locator('.agent-tasks-header');
    await header.click();

    const bar = panel.locator('.agent-task-countdown > span');
    const scale = () => bar.evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).a);
    await expect(bar).toBeVisible();
    expect(await scale()).toBeGreaterThan(0.95);
    await header.click();
    await expect(bar).toHaveCount(0);

    await page.clock.fastForward(15_000);
    await header.click();
    await expect(bar).toBeVisible();
    expect(await scale()).toBeCloseTo(0.5, 1);

    await page.clock.fastForward(14_999);
    await expect(bar).toBeVisible();
    await page.clock.fastForward(1);
    await expect(page.locator('.agent-tasks-panel')).toHaveCount(0, { timeout: 5_000 });
  });

  test('a failed task is NOT auto-dismissed and shows no countdown', async ({ shelfApp: { page: shell } }) => {
    await shell.evaluate(() => { (window as { __SHELF_TASK_AUTO_REMOVE_MS__?: number }).__SHELF_TASK_AUTO_REMOVE_MS__ = 600; });

    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'taskfail:t1');

    const panel = page.locator('.agent-tasks-panel:visible');
    await expect(panel.locator('.agent-tasks-label')).toHaveText('1 task', { timeout: 5_000 });
    await panel.locator('.agent-tasks-header').click();

    const item = panel.locator('.agent-task-item.agent-task-failed');
    await expect(item).toBeVisible();
    // A failed card never gets a countdown bar...
    await expect(item.locator('.agent-task-countdown')).toHaveCount(0);
    // ...and is still there well after the (shrunk) countdown would have fired —
    // the user must see the failure. It only leaves via an explicit dismiss.
    await page.waitForTimeout(1500);
    await expect(item).toBeVisible();
    await item.locator('.agent-task-dismiss').click();
    await expect(page.locator('.agent-tasks-panel')).toHaveCount(0, { timeout: 5_000 });
  });

  test('expanding a completed task cancels its auto-dismiss', async ({ shelfApp: { page: shell } }) => {
    await shell.evaluate(() => { (window as { __SHELF_TASK_AUTO_REMOVE_MS__?: number }).__SHELF_TASK_AUTO_REMOVE_MS__ = 600; });

    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'taskdone:t1');

    const panel = page.locator('.agent-tasks-panel:visible');
    await expect(panel.locator('.agent-tasks-label')).toHaveText('1 task', { timeout: 5_000 });
    await panel.locator('.agent-tasks-header').click();

    const item = panel.locator('.agent-task-item.agent-task-completed');
    await expect(item).toBeVisible();
    // Engage: expand the row → countdown is cancelled (and the bar disappears).
    await item.locator('.agent-task-row').click();
    await expect(item.locator('.agent-task-countdown')).toHaveCount(0);
    // Survives well past when the countdown would have removed it.
    await page.waitForTimeout(1500);
    await expect(item).toBeVisible();
  });

  test('running task: two-step Stop kills it through the SDK, then removes the card on confirmation', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'task:t1');

    const panel = page.locator('.agent-tasks-panel:visible');
    await expect(panel).toBeVisible({ timeout: 5_000 });
    const item = panel.locator('.agent-task-item.agent-task-running');
    await expect(item).toBeVisible();

    // A RUNNING task has a distinct danger "Stop" button (not the × dismiss) and
    // a two-step confirm so an accidental click can't kill live work. First click
    // arms ("Stop?"); second click sends stopTask to the backend, which echoes a
    // terminal 'stopped' task_event. The panel keeps the card ("stopping…") until
    // that confirmation arrives, then removes it — so the panel only disappears
    // once the stop round-tripped through the SDK.
    const stop = item.locator('.agent-task-stop');
    await expect(stop).toHaveText(/^Stop$/);
    await stop.click();                       // arm
    await expect(stop).toHaveText(/^Stop\?$/); // armed
    await stop.click();                       // confirm → stopTask
    await expect(page.locator('.agent-tasks-panel')).toHaveCount(0, { timeout: 5_000 });
  });
});

test.describe('plan/todo vs background tasks — distinct surfaces', () => {
  test.use({ homeProjectDirectories: false });

  test('ACP draft plans replace by ID and removals preserve other plans before hiding the panel', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const send = (update: SessionUpdate) => sendAgentPrompt(page, FAKE_ACP_PLAN_PREFIX + JSON.stringify(update));
    const panel = page.locator('.agent-plan-panel');
    const body = panel.locator('.agent-plan-body');
    await send({ sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'a', entries: [
      { content: 'Inspect', priority: 'high', status: 'in_progress' },
    ] } });
    await expect(body).toHaveText('- [~] Inspect');
    await send({ sessionUpdate: 'plan_update', plan: { type: 'markdown', planId: 'b', content: 'Verify output' } });
    await expect(body).toHaveText('- [~] Inspect\n\nVerify output');
    await send({ sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'a', entries: [
      { content: 'Inspect', priority: 'high', status: 'completed' },
    ] } });
    await expect(body).toHaveText('- [x] Inspect\n\nVerify output');
    await send({ sessionUpdate: 'plan_removed', planId: 'a' });
    await expect(body).toHaveText('Verify output');
    await send({ sessionUpdate: 'plan_removed', planId: 'b' });
    await expect(panel).toHaveCount(0);
  });

  test('plan snapshots replace progress and an empty snapshot hides the panel', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const panel = page.locator('.agent-plan-panel');
    await sendAgentPrompt(page, 'plan:- [~] Inspect\n- [ ] Verify');
    await expect(panel.locator('.agent-plan-body')).toHaveText('- [~] Inspect\n- [ ] Verify');
    await sendAgentPrompt(page, 'plan:- [x] Inspect\n- [~] Verify');
    await expect(panel.locator('.agent-plan-body')).toHaveText('- [x] Inspect\n- [~] Verify');
    await expect(panel).toHaveCount(1);
    await sendAgentPrompt(page, 'plan:');
    await expect(panel).toHaveCount(0);
  });

  test('plan-panel renders the todo list independently of the timeline', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'plan:PLAN_MARKER_ONE');

    const plan = page.locator('.agent-plan-panel:visible');
    await expect(plan).toBeVisible({ timeout: 5_000 });
    await expect(plan.locator('.agent-plan-header')).toContainText('Plan');
    await expect(plan.locator('.agent-plan-body')).toContainText('PLAN_MARKER_ONE');
    // The plan is a side-channel panel, NOT an agent timeline message — the only
    // place the marker appears in the timeline is the user's own prompt echo, so
    // there is no agent reply / fold card carrying it.
    await expect(page.locator('.agent-messages > .agent-msg:not(.agent-msg-user)').getByText('PLAN_MARKER_ONE')).toHaveCount(0);
  });

  test('plan-panel and background-tasks-panel render side by side as separate panels', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    // One execution emits BOTH a plan/todo update and a running background task.
    await sendAgentPrompt(page, 'plan:PLAN_MARKER_TWO|task:bgjob');

    const plan = page.locator('.agent-plan-panel:visible');
    const tasks = page.locator('.agent-tasks-panel:visible');
    // Both surfaces render, distinctly — the todo list in the plan panel, the
    // live job in the tasks panel (with its running spinner + Stop affordance).
    await expect(plan).toBeVisible({ timeout: 5_000 });
    await expect(plan.locator('.agent-plan-body')).toContainText('PLAN_MARKER_TWO');
    await expect(tasks).toBeVisible({ timeout: 5_000 });
    await expect(tasks.locator('.agent-task-item.agent-task-running')).toBeVisible();
    await expect(tasks.locator('.agent-task-label')).toContainText('bg bgjob');
    // They are two different DOM panels (not one shared list).
    await expect(plan).not.toHaveClass(/agent-tasks-panel/);
  });
});
