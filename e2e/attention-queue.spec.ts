import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { AUTOPILOT, developmentGrants, type AutopilotSnapshot } from '../src/shared/autopilot';
import { DELEGATION, type DelegationSnapshot } from '../src/shared/agent-delegation';
import { IPC } from '../src/shared/ipc-channels';
import { connectToProject, expect, openAgentTab, projectContents, test } from './helpers';

test.use({ homeProjectDirectories: false });

const entry = (page: Page) => page.locator('.attention-queue-entry');
const queue = (page: Page) => page.getByRole('dialog', { name: '本視窗待處理清單' });
const selected = (page: Page) => queue(page).locator('[aria-current="true"]');
const foreground = (page: Page) => page.locator('.agent-textarea:visible');
const terminal = (page: Page) => page.locator('.terminal-container:visible .xterm-helper-textarea');
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const shortcut = modifier + '+Shift+J';

async function seed(page: Page, root: string, names: string[]) {
  for (const name of names) {
    const cwd = fs.mkdtempSync(path.join(root, name + '-'));
    await page.evaluate(({ name, cwd }) => window.shelfApi.project.add({
      name, cwd, connection: { type: 'local' }, maxTabs: 5,
    }), { name, cwd });
  }
  await page.evaluate(async () => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({
      ...settings, keybindings: { ...settings.keybindings, toggleAttentionQueue: 'mod+shift+j' },
    });
  });
  await page.reload();
}

async function selectProject(page: Page, name: string) {
  await page.locator('.sidebar-item').getByText(name, { exact: true }).click();
}

async function connectAgent(page: Page, name: string) {
  await selectProject(page, name);
  await connectToProject(page);
  await openAgentTab(page);
  await expect(foreground(page)).toBeEnabled();
  const pane = page.locator('.agent-view:visible');
  return {
    tabId: (await pane.getAttribute('data-link-view-id'))!,
    projectId: (await pane.getAttribute('data-link-project-id'))!,
  };
}

const permission = (toolName: string) => ({ toolUseId: 'same-id', toolName, input: {} });
const question = { id: 'question', prompts: [{
  question: 'Which branch?', multiSelect: false, options: [{ label: 'Main' }, { label: 'Next' }],
}] };

test('tracks background blockers, preserves terminal focus and captures the three product states', async ({
  shelfApp: { page, app, userDataDir },
}, info) => {
  await seed(page, userDataDir, ['API', 'Workspace']);
  const api = await connectAgent(page, 'API');
  await selectProject(page, 'Workspace');
  await connectToProject(page);
  await terminal(page).focus();
  const rightButton = page.getByRole('button', { name: 'Autopilot', exact: true });
  const rightPosition = (await rightButton.boundingBox())?.x;
  const contents = await projectContents(app, page);
  await contents.evaluate((wc, { ipc, tab, request }) => wc.send(ipc, tab, request),
    { ipc: IPC.AGENT_PERMISSION_REQUEST, tab: api.tabId, request: permission('Write') });
  await expect(entry(page)).toHaveText('本視窗 1 待處理');
  await expect(terminal(page)).toBeFocused();
  expect((await rightButton.boundingBox())?.x).toBe(rightPosition);
  const button = (await entry(page).boundingBox())!;
  const version = (await page.locator('.bottom-bar-version').boundingBox())!;
  expect(button.x + button.width).toBeLessThanOrEqual(version.x);

  await openAgentTab(page);
  await expect(foreground(page)).toBeEnabled();
  const otherTabId = (await page.locator('.agent-view:visible').getAttribute('data-link-view-id'))!;
  await page.locator('.tab-bar .tab').first().click();
  await expect(terminal(page)).toBeFocused();
  await contents.evaluate((wc, { ipc, tab, request }) => wc.send(ipc, tab, request),
    { ipc: IPC.AGENT_PICKER_REQUEST, tab: otherTabId, request: question });
  await expect(entry(page)).toHaveText('本視窗 2 待處理');
  await page.screenshot({ path: info.outputPath('01-bottom-bar.png'), animations: 'disabled' });
  await entry(page).click();
  await expect(selected(page)).toContainText('API');
  await expect(queue(page).locator('.attention-queue-row')).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('02-selected-queue.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(terminal(page)).toBeFocused();

  await page.keyboard.press(shortcut);
  await expect(queue(page)).toBeVisible();
  await queue(page).locator('.attention-queue').evaluate(element => {
    for (const key of ['Enter', 'Escape', 'ArrowDown']) {
      element.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true }));
    }
  });
  await expect(selected(page)).toContainText('API');
  await contents.evaluate((wc, { ipc, tabs }) => {
    for (const tab of tabs) wc.send(ipc, tab, { state: 'idle' });
  }, { ipc: IPC.AGENT_STATUS, tabs: [api.tabId, otherTabId] });
  await expect(queue(page)).toContainText('本視窗目前沒有待處理項目');
  await expect(entry(page)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('03-empty-queue.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(terminal(page)).toBeFocused();
});

test('invalidates selection after same-ID replacement and guards held Enter across projects and into a split', async ({
  shelfApp: { page, app, userDataDir },
}) => {
  await seed(page, userDataDir, ['API', 'Workspace']);
  const api = await connectAgent(page, 'API');
  await page.keyboard.press(modifier + '+Shift+\\');
  await page.locator('.tab-bar .tab-agent').click();
  await expect(page.locator('.split-pane:visible')).toHaveCount(2);
  const other = await connectAgent(page, 'Workspace');
  const composer = foreground(page);
  await composer.fill('Draft for the foreground');
  await composer.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(2, 7, 'backward'));

  await app.evaluate(({ ipcMain }, channels) => {
    const calls = { count: 0 };
    Object.assign(globalThis, { attentionCalls: calls });
    for (const channel of channels) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => { calls.count++; });
    }
  }, [IPC.AGENT_RESOLVE_PERMISSION, IPC.AGENT_RESOLVE_PICKER, IPC.AGENT_SEND]);
  const contents = await projectContents(app, page);
  const push = (tab: string, toolName: string) => contents.evaluate((wc, { ipc, tab, request }) =>
    wc.send(ipc, tab, request), { ipc: IPC.AGENT_PERMISSION_REQUEST, tab, request: permission(toolName) });
  await push(api.tabId, 'First');
  await push(other.tabId, 'Second');
  await expect(composer).toBeFocused();
  await entry(page).click();
  await expect(selected(page)).toContainText('First');
  await contents.evaluate((wc, { status, request, tab, payload }) => {
    wc.send(status, tab, { settledPermissionIds: [payload.toolUseId] });
    wc.send(request, tab, payload);
  }, { status: IPC.AGENT_STATUS, request: IPC.AGENT_PERMISSION_REQUEST, tab: api.tabId, payload: permission('Replaced') });
  await expect(queue(page).locator('.attention-queue-row').first()).toContainText('Second');
  await expect(selected(page)).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(queue(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(composer).toBeFocused();
  expect(await composer.evaluate((field: HTMLTextAreaElement) =>
    [field.selectionStart, field.selectionEnd, field.selectionDirection])).toEqual([2, 7, 'backward']);

  await page.keyboard.press(shortcut);
  await page.keyboard.press('ArrowDown');
  await expect(selected(page)).toContainText('Replaced');
  const submissions = () => app.evaluate(() =>
    (globalThis as typeof globalThis & { attentionCalls: { count: number } }).attentionCalls.count);
  await page.keyboard.down('Enter');
  try {
    const panel = page.getByRole('group', { name: 'Allow Replaced?' });
    await expect(panel).toBeFocused();
    await expect(page.locator('.split-pane:visible')).toHaveCount(2);
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await expect(panel).toBeVisible();
    expect(await submissions()).toBe(0);
  } finally {
    await page.keyboard.up('Enter');
  }
  await contents.evaluate((wc, { status, request, first, second, question }) => {
    wc.send(status, first, { state: 'idle' });
    wc.send(status, second, { state: 'idle' });
    wc.send(request, second, question);
  }, { status: IPC.AGENT_STATUS, request: IPC.AGENT_PICKER_REQUEST, first: api.tabId, second: other.tabId, question });
  await expect(entry(page)).toHaveText('本視窗 1 待處理');
  await page.keyboard.press(shortcut);
  await expect(selected(page)).toContainText('Which branch?');
  await page.keyboard.down('Enter');
  try {
    const picker = page.locator('.picker-panel:visible');
    await expect(picker).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await expect(picker).toBeVisible();
    expect(await submissions()).toBe(0);
  } finally {
    await page.keyboard.up('Enter');
  }
});

test('reveals the selected parent worker row and drops workers owned by a detached project', async ({
  shelfApp: { page, app, userDataDir },
}) => {
  await seed(page, userDataDir, ['Parent', 'Worker']);
  const parent = await connectAgent(page, 'Parent');
  await selectProject(page, 'Worker');
  await connectToProject(page);
  await selectProject(page, 'Parent');
  const owner = { projectId: parent.projectId, agentViewId: 'parent-view' };
  const { id: workerProject } = await page.evaluate(async () =>
    (await window.shelfApi.project.getAll()).find(project => project.name === 'Worker')!);
  const worker = { projectId: workerProject, agentViewId: 'closed-worker' };
  const snapshot: AutopilotSnapshot = {
    parents: [{ parent: owner, displayName: 'Claude', grants: developmentGrants(),
      parentAvailable: true, reportState: AUTOPILOT.REPORT_STATE.NORMAL }],
    tasks: [{ id: 'task', goal: 'Recover a worker', active: true, parent: owner,
      workers: [{ ...worker, delegationId: 'broken-worker', label: 'Worker' }] }],
  };
  const row: DelegationSnapshot = {
    id: 'broken-worker', intervening: false, progress: '', resultState: null, delivery: null,
    main: { ...owner, tabId: parent.tabId, displayName: 'Claude', projectName: 'Parent', cwd: userDataDir,
      provider: 'claude', worktree: false, available: true },
    spike: { ...worker, tabId: 'closed-tab', displayName: 'Claude', projectName: 'Worker', cwd: userDataDir,
      provider: 'claude', worktree: true, available: false },
    autopilot: { waiting: true, paused: false, ended: false, reports: [], initError: 'Handshake failed' },
  };
  const contents = await projectContents(app, page);
  const publish = (entry: DelegationSnapshot) => contents.evaluate((wc, args) => {
    wc.send(args.autopilotChannel, args.snapshot);
    wc.send(args.delegationChannel, [args.entry]);
  }, { autopilotChannel: AUTOPILOT.IPC.UPDATE, delegationChannel: DELEGATION.IPC.UPDATE, snapshot, entry });
  await publish(row);
  await expect(entry(page)).toHaveText('本視窗 1 待處理');
  const side = page.getByRole('complementary', { name: 'Autopilot' });
  if (!(await side.isVisible())) await page.getByRole('button', { name: 'Autopilot', exact: true }).click();
  await side.locator('.autopilot-list-toggle').click();
  await entry(page).click();
  await page.keyboard.press('Enter');
  const workerToggle = side.getByRole('button', { name: 'Details for Worker' });
  await expect(workerToggle).toBeFocused();
  await expect(workerToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(side.getByText('Handshake failed')).toBeVisible();

  await publish({ ...row, autopilot: { ...row.autopilot!, initError: undefined } });
  await expect(entry(page)).toHaveCount(0);
  await publish(row);
  await expect(entry(page)).toBeVisible();
  await selectProject(page, 'Worker');
  const opening = app.waitForEvent('window');
  await page.locator('.sidebar-item.active').click({ button: 'right' });
  await page.getByRole('button', { name: 'Open in Project Window' }).click();
  const detached = await opening;
  await expect(detached.locator('.terminal-container:visible')).toBeVisible();
  await expect(entry(page)).toHaveCount(0);
  await expect(entry(detached)).toHaveCount(0);
});

test('revalidates reconnect after wake and restores composer on empty, mouse and shortcut dismissal', async ({
  shelfApp: { page, app, userDataDir },
}) => {
  await seed(page, userDataDir, ['API']);
  const { tabId } = await connectAgent(page, 'API');
  const composer = foreground(page);
  const contents = await projectContents(app, page);
  const health = (state: 'dead' | 'healthy') => contents.evaluate((wc, { ipc, tabId, state }) =>
    wc.send(ipc, tabId, { state }), { ipc: IPC.AGENT_CONNECTION_HEALTH, tabId, state });
  await composer.fill('Preserve this draft');
  await composer.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(3, 6));

  await page.keyboard.press(shortcut);
  await expect(queue(page)).toContainText('本視窗目前沒有待處理項目');
  await page.keyboard.press(shortcut);
  await expect(composer).toBeFocused();
  expect(await composer.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd])).toEqual([3, 6]);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.keyboard.press(shortcut);
  await expect(queue(page)).toHaveCount(0);
  await page.keyboard.press('Escape');

  await health('dead');
  await expect(entry(page)).toBeVisible();
  await entry(page).click();
  await health('healthy');
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('resume'); });
  await expect(queue(page)).toContainText('本視窗目前沒有待處理項目');
  await page.keyboard.press('Enter');
  await expect(queue(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(composer).toBeFocused();

  await app.evaluate(({ ipcMain }, channel) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => new Promise(() => {}));
  }, IPC.AGENT_INIT);
  await health('dead');
  await entry(page).click();
  await page.keyboard.press('Enter');
  const reconnect = page.getByRole('button', { name: 'Reconnect', exact: true });
  await expect(reconnect).toBeFocused();
  await reconnect.click();
  await expect(page.getByText('Reconnecting…')).toBeVisible();
  await expect(entry(page)).toHaveCount(0);
  await contents.evaluate((wc, { ipc, tabId }) => wc.send(ipc, tabId, { state: 'failed', reason: 'Fixture offline' }),
    { ipc: IPC.AGENT_INIT_STATUS, tabId });
  await expect(reconnect).toBeVisible();
  await expect(entry(page)).toHaveText('本視窗 1 待處理');
});
