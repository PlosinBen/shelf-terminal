import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { launchElectron } from './launch-electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeTestApp, connectToProject, projectContents, projectPage, selectedProjectPage, openAgentTab, selectTheme, sendAgentPrompt, stubNativeConfirmation, stopDelegationDialog, stubFocusedShelfWindow, worktreePanel } from './helpers';
import { FAKE_STOP, FAKE_TEST_ENV } from '../src/agent-server/providers/fake/test-env';
import { DELEGATION } from '../src/shared/agent-delegation';
import { CONSULTATION_OP } from '../src/shared/agent-consultation';
import { AUTOPILOT } from '../src/shared/autopilot';
import { LOCAL_DOCUMENT_SCHEME } from '../src/shared/link-open-intent';
import { PROJECT_EDIT_FIELD, PROJECT_MUTATION } from '../src/shared/project-mutations';
import { NOTE_ASSIGNMENT, type WorkNoteSelection } from '../src/shared/note-assignment';
import { AutopilotTasks } from '../src/main/agent/autopilot-tasks';
import { NOTES_OP } from '../src/shared/markdown-note';
import { IPC } from '../src/shared/ipc-channels';
import { expectPanelContrast, withPanelThemes } from './fixtures/panel-contrast';

async function holdNativeConfirmation(app: ElectronApplication) {
  return app.evaluateHandle(({ dialog }) => {
    const show = dialog.showMessageBox;
    const state = { pending: false, accept: () => {} };
    dialog.showMessageBox = async (windowOrOptions, options?: Electron.MessageBoxOptions) => {
      if (options?.type !== 'question') return options
        ? show(windowOrOptions as Electron.BrowserWindow, options)
        : show(windowOrOptions as Electron.MessageBoxOptions);
      dialog.showMessageBox = show;
      state.pending = true;
      await new Promise<void>(resolve => { state.accept = resolve; });
      return { response: 0, checkboxChecked: false };
    };
    return state;
  });
}

// Real main, IPC and queue; only the model is fake. Legacy result-slot and
// late-receipt compatibility remain covered by delegation.test.ts.
test.describe('unified Autopilot takeover', () => {
  test.describe.configure({ timeout: 90_000 });
  let root: string, userData: string, app: ElectronApplication, page: Page;
  const activeProject = () => selectedProjectPage(page);
  async function launch() {
    app = await launchElectron({ args: [path.join(__dirname, '..'), `--user-data-dir=${userData}`],
      env: { ...process.env, HOME: path.join(root, 'home'), NODE_ENV: 'test', SHELF_TEST_MODE: '1', [FAKE_TEST_ENV.CAPS_DELAY]: '1500' } });
    page = await app.firstWindow(); await page.waitForSelector('.app');
    await stubFocusedShelfWindow(app, page);
  }
  async function main() {
    await page.locator('.sidebar-item').filter({ hasText: 'Delegation Base' }).first().click();
    await (await activeProject()).locator('.tab-bar .tab').last().click();
  }
  async function spike() {
    await page.locator('.sidebar-item.worktree-child').first().click();
    await (await activeProject()).locator('.tab-bar .tab').last().click();
  }
  const sidebar = () => page.getByRole('complementary', { name: 'Autopilot' });
  const panel = () => sidebar().locator('.autopilot-panel');
  const openSidebar = () => page.getByRole('button', { name: 'Autopilot', exact: true }).click();
  const picker = () => page.getByRole('dialog', { name: 'Select delegated Agent' });
  test.beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-delegation-'));
    const repo = path.join(root, 'repo'), child = path.join(root, 'spike'); userData = path.join(root, 'data');
    fs.mkdirSync(repo); fs.mkdirSync(userData); fs.mkdirSync(path.join(root, 'home'));
    const env = { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com' };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env });
    git('init', '-b', 'main'); git('commit', '--allow-empty', '-m', 'init'); git('worktree', 'add', '-b', 'spike', child);
    const market = path.join(root, 'market');
    fs.mkdirSync(market);
    fs.writeFileSync(path.join(userData, 'projects.json'), JSON.stringify([
      { id: 'base', name: 'Delegation Base', cwd: repo, connection: { type: 'local' }, maxTabs: 5, defaultTabs: [{ name: 'Terminal' }] },
      { id: 'market', name: 'Market', cwd: market, connection: { type: 'local' }, maxTabs: 5, defaultTabs: [{ name: 'Terminal' }] },
    ]));
    await launch();
    const parent = await connectToProject(page);
    await expect(page.locator('.sidebar-item.worktree-child')).toHaveCount(1);
    await openAgentTab(parent);
    await expect(parent.locator('.agent-textarea:visible')).toBeEditable();
    await page.locator('.sidebar-item.worktree-child').click();
    const worker = await connectToProject(page);
    await openAgentTab(worker);
    await expect(worker.locator('.agent-textarea:visible')).toBeEditable();
    await main();
  });
  test.afterEach(async ({}, info) => {
    try {
      const logsRoot = path.join(userData, 'logs');
      if (info.status !== info.expectedStatus && fs.existsSync(logsRoot)) {
        for (const name of fs.readdirSync(logsRoot, { recursive: true }).filter(name => String(name).endsWith('.log'))) {
          await info.attach('main-log', { body: fs.readFileSync(path.join(logsRoot, String(name))), contentType: 'text/plain' });
        }
      }
    } finally {
      try { if (app) await closeTestApp(app); }
      finally { fs.rmSync(root, { recursive: true, force: true }); }
    }
  });
  async function selectAndStart(phase = 'A', notes?: WorkNoteSelection) {
    if (notes) {
      const target = await page.evaluate(async () => {
        const child = (await window.shelfApi.project.getAll()).find(project => project.parentProjectId === 'base')!;
        return { projectId: child.id, agentViewId: Object.keys(child.agentViews)[0] };
      });
      await sendAgentPrompt(await activeProject(), `apptool:${AUTOPILOT.OP.ATTACH}:${JSON.stringify({
        ...target, ...notes, content: 'delegation_auto:' + phase,
      })}`);
    } else {
      await sendAgentPrompt(await activeProject(), 'delegation_select');
    }
    const authorization = picker();
    const popup = authorization.page();
    await expect(authorization.locator('.settings-header')).toHaveText('Authorize Autopilot worker');
    await expect(authorization.locator('.delegation-target')).toHaveCount(1);
    await expect(authorization.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await popup.keyboard.press('Tab');
    await expect(authorization.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await popup.keyboard.press('ArrowDown');
    await expect(authorization.locator('.delegation-target')).toBeFocused();
    await popup.keyboard.press('Enter').catch(error => { if (!popup.isClosed()) throw error; });
    await expect(authorization).toBeHidden();
    if (!notes) {
      await expect((await activeProject()).locator('.agent-messages:visible')).toContainText('delegation selection');
      await sendAgentPrompt(await activeProject(), 'delegation_start:' + phase);
    }
    await expect(panel().locator('.autopilot-worker')).toHaveCount(1);
    return (await page.evaluate(() => window.shelfApi.delegation.current()))[0];
  }
  test('locates assigned Work Notes and Worker conversations without changing delegation', async ({}, info) => {
    await page.setViewportSize({ width: 1600, height: 840 });
    await selectTheme(page, 'tokyo-night');
    const notes = await page.evaluate(async () => {
      const first = (await window.shelfApi.notes.quickCreate('base',
        '# Backup comparison\n\n' + 'Review the current backup and verify the preview.\n\n'.repeat(80)))!;
      const second = (await window.shelfApi.notes.quickCreate('base', '# Sidebar spacing\n\nConfirm the sidebar row height.'))!;
      const reference = (await window.shelfApi.notes.quickCreate('base', '# Sidebar design\n\nReference layout.'))!;
      return [first, second, reference].map(({ id, revision }) => ({ id, revision }));
    });
    const [first, second, reference] = notes;
    const entry = await selectAndStart('structured-first', { workNote: first, referenceNotes: [reference] });
    await spike();
    const incoming = page.locator('.agent-view:visible').getByTestId('delegation-panel');
    const sidebarRow = page.locator('.sidebar-item.worktree-child');
    const notesPanel = page.getByRole('complementary', { name: 'Notes' });
    const heading = notesPanel.getByRole('heading', { name: 'Backup comparison' });
    const workerLink = notesPanel.getByRole('button', { name: 'spike' });
    const screenshot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png'), scale: 'css' });
    const snapshot = () => page.evaluate(async () => ({
      assignments: await window.shelfApi.autopilot.noteAssignments('base'),
      delegations: (await window.shelfApi.delegation.current()).map(({ id, intervening }) => ({ id, intervening })),
    }));
    await expect(panel().locator('.autopilot-report-count')).toHaveText('1 report');
    const before = await snapshot();
    const single = incoming.getByRole('button', { name: 'Backup comparison' });
    await expect(single).toBeVisible();
    await expect(incoming.locator('.delegation-card > :visible')).toHaveCount(2);
    await expect(single.locator('svg')).toBeVisible();
    await screenshot('tokyo-night-single');
    await single.press('Enter');
    await expect(heading).toBeFocused();
    await expect(workerLink).toBeVisible();
    const scroll = notesPanel.locator('.right-detail-scroll');
    await scroll.evaluate(el => { el.scrollTop = 300; });
    await single.click();
    await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBe(300);
    await scroll.evaluate(el => { el.scrollTop = 0; });
    await workerLink.click();
    await expect(page.locator('.tab.active .tab-activate')).toBeFocused();
    await expect(page.locator('.agent-textarea:visible')).toHaveAttribute('readonly', '');
    expect(await snapshot()).toEqual(before);

    await main();
    await sendAgentPrompt(await activeProject(), `apptool:${DELEGATION.OP.SEND}:${JSON.stringify({
      delegationId: entry.id, content: 'delegation_auto:structured-second', workNote: second, referenceNotes: [reference],
    })}`);
    await expect(panel().locator('.autopilot-report-count')).toHaveText('2 reports');
    await spike();
    const multi = incoming.getByRole('button', { name: '2 Work Notes' });
    await multi.press('Enter');
    const picker = incoming.getByRole('dialog', { name: '2 Work Notes' });
    await expect(picker.getByRole('button', { name: 'Backup comparison' })).toBeFocused();
    const checkPickerPosition = async () => {
      const { width, height } = page.viewportSize()!;
      const trigger = (await multi.boundingBox())!;
      const menu = (await picker.boundingBox())!;
      expect(menu.x + menu.width).toBeGreaterThan(trigger.x);
      expect(menu.x).toBeLessThan(trigger.x + trigger.width);
      expect(menu.x).toBeGreaterThanOrEqual(0);
      expect(menu.x + menu.width).toBeLessThanOrEqual(width);
      expect(menu.y).toBeGreaterThanOrEqual(0);
      expect(menu.y + menu.height).toBeLessThanOrEqual(height);
      const gap = Math.max(menu.y - trigger.y - trigger.height, trigger.y - menu.y - menu.height);
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(8);
    };
    await checkPickerPosition();
    await expect(incoming.locator('.delegation-card > :visible')).toHaveCount(2);
    await expect(multi.locator('svg')).toBeVisible();
    await screenshot('tokyo-night-multiple');
    await page.keyboard.press('Escape');
    await expect(multi).toBeFocused();
    await notesPanel.getByRole('button', { name: 'Close Notes' }).click();
    await expect(notesPanel).toBeHidden();
    await sidebar().getByRole('button', { name: 'Close Autopilot' }).click();
    await page.setViewportSize({ width: 640, height: 540 });
    await multi.press('Enter');
    await expect(picker.getByRole('button', { name: 'Backup comparison' })).toBeFocused();
    await checkPickerPosition();
    const narrowMenu = (await picker.boundingBox())!;
    expect(narrowMenu.x + narrowMenu.width).toBeCloseTo(632);
    await screenshot('tokyo-night-multiple-narrow');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1600, height: 840 });
    await openSidebar();
    await multi.press('Enter');
    await expect(picker.getByRole('button', { name: 'Backup comparison' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(notesPanel.getByRole('heading', { name: 'Sidebar spacing' })).toBeFocused();
    const row = panel().locator('.autopilot-worker');
    const toggle = row.locator('.autopilot-worker-toggle');
    await expect(row.locator('.autopilot-worker-status')).toBeVisible();
    await screenshot('tokyo-night-autopilot-collapsed');
    await toggle.click();
    await expect(row.locator('.delegation-progress')).toContainText('Checking structured-second');
    await row.getByRole('button', { name: /Worker information/ }).click();
    await expect(row.getByRole('button', { name: /Sidebar design/ })).toBeVisible();
    await screenshot('tokyo-night-worker-info');
    await page.keyboard.press('Escape');
    await panel().getByRole('button', { name: 'Autopilot permissions' }).click();
    await expect(panel().locator('.autopilot-facts')).toContainText('Worktree cleanup Off');
    await screenshot('tokyo-night-project-info');
    await panel().getByRole('button', { name: 'Cancel' }).click();

    const resize = async (pane: Locator, width: number) => {
      const handle = (await pane.getByRole('separator').boundingBox())!;
      const current = (await pane.boundingBox())!.width;
      await page.mouse.move(handle.x + handle.width / 2, handle.y + 25);
      await page.mouse.down();
      await page.mouse.move(handle.x + handle.width / 2 + current - width, handle.y + 25);
      await page.mouse.up();
      await expect(pane).toHaveCSS('width', width + 'px');
      await expect.poll(() => pane.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    };
    await row.getByRole('button', { name: 'Backup comparison' }).click();
    await expect(heading).toBeFocused();
    await screenshot('tokyo-night-autopilot-expanded');
    for (const width of [400, 340, 280]) {
      await resize(sidebar(), width);
      await resize(notesPanel, width);
      await screenshot('tokyo-night-expanded-' + width);
    }
    await page.getByRole('group', { name: 'Market', exact: true }).click();
    const marketConversation = await connectToProject(page);
    await openAgentTab(marketConversation);
    await sendAgentPrompt(marketConversation, 'text:Market workspace is ready');
    await expect(marketConversation.locator('.agent-msg-reply:visible')).toContainText('Market workspace is ready');
    const market = page.locator('.terminal-section');
    await expect(market).toHaveAttribute('data-active-project-id', 'market');
    await notesPanel.getByRole('button', { name: 'Close Notes' }).click();
    await expect(notesPanel).toBeHidden();
    const draftNote = await page.evaluate(() => window.shelfApi.notes.quickCreate('market', 'Market draft'));
    await page.getByRole('button', { name: 'Notes', exact: true }).click();
    await notesPanel.getByRole('button', { name: 'Market draft' }).click();
    await notesPanel.getByRole('button', { name: 'Edit', exact: true }).click();
    await app.evaluate(({ ipcMain }, { channel, noteId }) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, payload) => {
        if (payload.noteId === noteId && payload.patch.body === 'Keep my draft') throw new Error('Injected navigation save failure');
        return original(event, payload);
      });
    }, { channel: IPC.NOTES_UPDATE, noteId: draftNote!.id });
    const draft = notesPanel.getByRole('textbox', { name: 'Markdown body' });
    await draft.fill('Keep my draft');
    await row.getByRole('button', { name: 'Backup comparison' }).click();
    await expect(notesPanel.getByRole('alert')).toContainText('Injected navigation save failure');
    await expect(draft).toHaveValue('Keep my draft');
    await draft.fill('Persist and leave Market');
    await sidebarRow.click({ button: 'right' });
    const menu = page.getByRole('group', { name: 'Project actions' });
    const openFromMenu = menu.getByRole('button', { name: 'Open Work Note' });
    await expect(openFromMenu).toBeVisible();
    await screenshot('tokyo-night-worker-context-menu');
    await openFromMenu.click();
    await page.getByRole('group', { name: 'Work Notes' }).getByRole('button', { name: 'Backup comparison' }).click();
    await expect(heading).toBeFocused();
    await expect(market).toHaveAttribute('data-active-project-id', 'market');
    await expect(notesPanel.getByText('Delegation Base', { exact: true }).first()).toBeVisible();
    await expect.poll(() => page.evaluate(id => window.shelfApi.notes.getRoot('market', id), draftNote!.id))
      .toMatchObject({ body: 'Persist and leave Market' });
    await screenshot('tokyo-night-cross-project');
    const beforeReturn = await snapshot();
    await workerLink.click();
    await expect(sidebarRow).toHaveClass(/active/);
    await expect(page.locator('.tab.active .tab-activate')).toBeFocused();
    await screenshot('tokyo-night-worker-arrival');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await multi.click();
    await picker.getByRole('button', { name: 'Sidebar spacing' }).click();
    await expect(notesPanel.getByRole('heading', { name: 'Sidebar spacing' })).toBeFocused();
    expect(await scroll.evaluate(el => el.getAnimations().length)).toBe(0);
    expect(await notesPanel.evaluate(el => el.getAnimations().length)).toBe(1);
    expect(await snapshot()).toEqual(beforeReturn);
    await app.evaluate(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, original);
        return [];
      });
    }, AUTOPILOT.IPC.NOTE_ASSIGNMENTS);
    await workerLink.click();
    await expect(page.getByText('The Work Note assignment has changed.', { exact: false })).toBeVisible();
    await expect(notesPanel.getByRole('heading', { name: 'Sidebar spacing' })).toBeVisible();
    expect(await snapshot()).toEqual(beforeReturn);
    await page.getByRole('group', { name: 'Market', exact: true }).click();
    await notesPanel.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(notesPanel.getByRole('button', { name: /Market draft|Persist and leave Market/ })).toBeVisible();
    await page.setViewportSize({ width: 1600, height: 350 });
    const pilotScroll = sidebar().locator('.autopilot-sidebar-body');
    await pilotScroll.evaluate(el => { el.scrollTop = 40; });
    await expect.poll(() => pilotScroll.evaluate(el => el.scrollTop)).toBe(40);
    await row.getByRole('button', { name: 'Backup comparison' }).click();
    await expect(heading).toBeFocused();
    await expect.poll(() => pilotScroll.evaluate(el => el.scrollTop)).toBe(40);
  });
  test('delivers a waiting Consult before an Autopilot reminder', async () => {
    const entry = await selectAndStart();
    await expect(page.evaluate(({ projectId, kind, field }) => window.shelfApi.project.update(projectId, {
      kind, edits: [{ field, before: undefined, value: true }],
    }), { projectId: entry.main.projectId, kind: PROJECT_MUTATION.EDIT, field: PROJECT_EDIT_FIELD.ALLOW_CONSULTATION }))
      .resolves.toEqual({ ok: true });
    const parent = await activeProject();
    const timeline = parent.locator('.agent-messages:visible');
    const reminders = timeline.locator('.agent-msg-fold').filter({ has: parent.locator('.fold-label', { hasText: /^Autopilot$/ }) });
    await expect(reminders).toHaveCount(1);
    const start = `apptool:${CONSULTATION_OP.CONSULT}:${JSON.stringify({ provider: 'claude', prompt: 'Submit during owner work' })}`;
    await sendAgentPrompt(parent, `delegation_send:slow:B|${start}|delay:5000|text:Owner work drained`);
    const waiting = parent.getByRole('region', { name: 'Consultations' }).getByText('Waiting for current turn', { exact: false });
    await expect(waiting).toBeVisible();
    await expect(panel()).toContainText('Reports waiting for idle');
    const consult = timeline.locator('.agent-msg-fold').filter({ has: parent.getByText('Consult (Claude)', { exact: true }) });
    await expect(consult).toHaveCount(0);
    await expect(reminders).toHaveCount(1);
    await expect(consult).toHaveCount(1);
    await expect(reminders).toHaveCount(1);
    await expect(reminders).toHaveCount(2, { timeout: 20_000 });
    await expect(timeline.locator('.fold-label')).toHaveText(['Autopilot', 'Consult (Claude)', 'Autopilot']);
  });
  test('settles an accepted assignment once when the worker cannot restore its conversation', async () => {
    await spike();
    const worker = await activeProject();
    const gate = path.join(root, 'worker-restore');
    const workerMessages = worker.locator('.agent-messages:visible');
    await sendAgentPrompt(worker, [FAKE_STOP.RECOVER_FAIL_ONCE, FAKE_STOP.RECOVERY_GATE_PREFIX + gate, 'text:worker started', 'delay:15000'].join('|'));
    await expect(workerMessages.locator('.agent-msg-reply')).toHaveText('worker started');
    await worker.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(workerMessages.getByText('Stopped by user', { exact: true })).toBeVisible();
    await expect.poll(() => fs.existsSync(gate + FAKE_STOP.WAITING_SUFFIX)).toBe(true);

    await main();
    const { id } = await selectAndStart('during-restore');
    const snapshot = async () => (await page.evaluate(() => window.shelfApi.delegation.current())).find(entry => entry.id === id);
    await expect.poll(snapshot).toMatchObject({ delivery: { state: DELEGATION.DELIVERY.RECEIVED } });
    fs.writeFileSync(gate, '');
    await expect.poll(snapshot).toMatchObject({
      delivery: { state: DELEGATION.DELIVERY.FAILED, error: 'Fake Codex thread recovery failed' },
      autopilot: { reports: [{ delegationId: id, workId: expect.any(String), summary: expect.stringContaining('could not start') }] },
    });
    await spike();
    await expect(workerMessages.getByText('Fake Codex thread recovery failed', { exact: true })).toHaveCount(1);
    await expect(workerMessages.locator('.agent-msg-reply')).toHaveText('worker started');
  });
  test('can interrupt a specific accepted assignment awaiting worker restore', async () => {
    await spike();
    const worker = await activeProject();
    const gate = path.join(root, 'worker-restore-interrupt');
    const workerMessages = worker.locator('.agent-messages:visible');
    await sendAgentPrompt(worker, [FAKE_STOP.RECOVER, FAKE_STOP.RECOVERY_GATE_PREFIX + gate, 'text:worker before stop', 'delay:15000'].join('|'));
    await expect(workerMessages.locator('.agent-msg-reply')).toHaveText('worker before stop');
    await worker.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(workerMessages.getByText('Stopped by user', { exact: true })).toBeVisible();
    await expect.poll(() => fs.existsSync(gate + FAKE_STOP.WAITING_SUFFIX)).toBe(true);

    await main();
    const { id } = await selectAndStart('interrupted-restore');
    const parent = await activeProject();
    const replies = parent.locator('.agent-msg-reply:visible');
    await sendAgentPrompt(parent, `apptool:${DELEGATION.OP.STATUS}:${JSON.stringify({ delegationId: id })}`);
    const status = replies.filter({ hasText: `apptool ${DELEGATION.OP.STATUS}` });
    await expect(status).toContainText('"activeWorkId"');
    const result = JSON.parse((await status.innerText()).slice(`apptool ${DELEGATION.OP.STATUS} `.length));
    const workId = result.data[0].activeWorkId as string;
    await sendAgentPrompt(parent, `apptool:${DELEGATION.OP.CANCEL}:${JSON.stringify({ delegationId: id, workId })}`);
    await expect(replies.filter({ hasText: `apptool ${DELEGATION.OP.CANCEL}` })).toContainText('"interrupt_requested"');
    fs.writeFileSync(gate, '');
    const snapshot = async () => (await page.evaluate(() => window.shelfApi.delegation.current())).find(entry => entry.id === id);
    await expect.poll(snapshot).toMatchObject({
      delivery: { state: DELEGATION.DELIVERY.FAILED, error: expect.stringContaining('interrupted before provider dispatch') },
      autopilot: { reports: [{ delegationId: id, workId, summary: expect.stringContaining('could not start') }] },
    });
    await spike();
    await expect(workerMessages.locator('.agent-msg-reply')).toHaveText('worker before stop');
  });
  test('compatibility entry creates Autopilot with automatic reminders, pause and intervention', async ({}, testInfo) => {
    await page.setViewportSize({ width: 1200, height: 900 });
    const entry = await selectAndStart();
    expect(entry.autopilot).toBeDefined();
    await expect(panel().locator('.autopilot-report-count')).toHaveText('1 report');
    const messages = (await activeProject()).locator('.agent-messages:visible');
    const reminder = messages.locator('.agent-msg-fold').filter({ has: page.locator('.fold-label', { hasText: /^Autopilot$/ }) });
    await expect(reminder.locator('.fold-subtitle')).toHaveText('1 report ready · spike');
    await expect(reminder.locator('.fold-body')).toContainText('EXPERIMENT RESULT A');
    await expect(messages.locator('.agent-msg-reply', { hasText: 'list reports ready for automatic delivery' })).toBeVisible();
    await expect(messages.locator('.agent-msg-user', { hasText: '[Shelf Autopilot]' })).toHaveCount(0);
    await reminder.screenshot({ path: testInfo.outputPath('autopilot-report-fold.png'), animations: 'disabled' });
    await expect(panel().getByRole('button', { name: 'Collect result' })).toHaveCount(0);
    const state = await page.evaluate(() => window.shelfApi.autopilot.current());
    expect(state.parents[0].grants).toEqual({ attach: false, target: '', merge: false, close: false });
    expect(state.tasks[0].workers[0].delegationId).toBe(entry.id);
    const toggle = panel().locator('.autopilot-worker-toggle');
    const intervene = panel().getByRole('button', { name: 'Intervene', exact: true });
    const title = panel().locator('.autopilot-worker-title');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(intervene).toBeVisible();
    await expect(title).toHaveText('spike');
    const modelLabel = panel().locator('.autopilot-worker-agent');
    const workerInfo = panel().getByRole('button', { name: 'Worker information · spike' });
    await workerInfo.click();
    await expect(modelLabel).toContainText(entry.spike.displayName);
    const model = 'fake-runtime-worker-model-' + 'long-unbroken-model-'.repeat(5) + 'end';
    const workerPage = await projectPage(page, entry.spike.projectId);
    await expect(workerPage.locator('.agent-msg-user', { hasText: '[Shelf delegation' })).toHaveCount(1);
    await workerPage.evaluate(({ tabId, model }) => window.shelfApi.agent.configure(tabId, {
      requestId: 'worker-model-change', key: 'model', value: model,
    }), { tabId: entry.spike.tabId, model });
    await expect(modelLabel).toContainText(`(${model})`);
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const listToggle = panel().locator('.autopilot-list-toggle');
    const chevron = toggle.locator('.autopilot-chevron');
    const count = panel().locator('.autopilot-report-count');
    const details = panel().locator('.autopilot-worker-detail');
    expect((await chevron.boundingBox())!.x).toBeLessThan((await title.boundingBox())!.x);
    await expect(toggle).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(count).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(chevron).toHaveCSS('transform', 'none');
    await toggle.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveCSS('outline-width', '2px');
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await toggle.getAttribute('aria-controls')).toBe(await details.getAttribute('id'));
    await expect(chevron).toHaveCSS('transform', await listToggle.locator('.autopilot-chevron').evaluate(el => getComputedStyle(el).transform));
    await expect(details.getByText('EXPERIMENT RESULT A', { exact: false })).toBeVisible();
    await page.keyboard.press('Space');
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(details).toBeHidden();
    await toggle.click();
    await listToggle.click();
    await expect(toggle).toBeHidden();
    await sendAgentPrompt(await activeProject(), 'delegation_send:B');
    await expect(panel()).toContainText('Reports waiting for idle');
    await expect(panel().getByRole('button', { name: 'Pause reports' })).toBeVisible();
    await expect(panel().getByText('Reports paused')).toHaveCount(0);
    await expect(panel().getByText('Reports waiting for idle')).toHaveCount(0, { timeout: 20_000 });
    await panel().getByRole('button', { name: 'Pause reports' }).click();
    await expect(panel()).toContainText('Reports paused');
    await expect(panel().locator('.autopilot-report-count')).toHaveText('2 reports');
    await expect(listToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeHidden();
    await listToggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(panel().getByText('EXPERIMENT RESULT A', { exact: false }).first()).toBeVisible();
    expect((await page.evaluate(() => window.shelfApi.delegation.current()))[0].id).toBe(entry.id);
    await intervene.click();
    await expect(page.locator('.sidebar-item.active')).toContainText('spike');
    await expect((await activeProject()).locator('.agent-textarea:visible')).toBeEditable();
    const progressText = 'Reviewing ' + 'long-unbroken-path'.repeat(20);
    await sendAgentPrompt(await activeProject(), `apptool:${DELEGATION.OP.PROGRESS}:` + JSON.stringify({ delegationId: entry.id, content: progressText }));
    await main(); await sendAgentPrompt(await activeProject(), 'delegation_send:C');
    await expect((await activeProject()).locator('.agent-messages:visible')).toContainText('User intervention in progress');
    const endIntervention = panel().getByRole('button', { name: 'End intervention', exact: true });
    const line = panel().locator('.autopilot-worker-line');
    const summary = panel().locator('.autopilot-worker-summary');
    const status = panel().locator('.autopilot-worker-status');
    const progress = panel().locator('.autopilot-worker-detail .delegation-progress');
    await expect(progress).toContainText(progressText);
    const handle = (await sidebar().locator('.right-panel-resize-handle').boundingBox())!;
    const width = (await sidebar().boundingBox())!.width;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 25);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + width - 280, handle.y + 25);
    await page.mouse.up();
    await expect.poll(async () => (await sidebar().boundingBox())?.width).toBe(280);
    await expect(count).toBeHidden();
    await expect(toggle).toHaveAccessibleName(/2 reports/);
    const stop = panel().getByRole('button', { name: 'Stop delegation for spike' });
    const workerLayout = async (action: typeof intervene) => {
      const bounds = (await summary.boundingBox())!;
      const branch = (await title.boundingBox())!;
      const intervention = (await action.boundingBox())!;
      const state = (await status.boundingBox())!;
      const stopBox = (await stop.boundingBox())!;
      const right = (box: typeof bounds) => box.x + box.width;
      const middle = (box: typeof bounds) => box.y + box.height / 2;
      expect(right(branch)).toBeLessThan(intervention.x);
      expect(right(intervention)).toBeLessThan(state.x);
      expect(Math.abs(middle(intervention) - middle(state))).toBeLessThan(1);
      expect(right(state)).toBeLessThan(stopBox.x);
      expect(right(stopBox)).toBeCloseTo(right(bounds));
      expect(Math.abs(middle(stopBox) - middle(bounds))).toBeLessThan(1);
      expect(await summary.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      return stopBox;
    };
    const openStopBox = await workerLayout(endIntervention);
    expect(await line.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await progress.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await toggle.click();
    await expect(progress).toBeHidden();
    expect(await workerLayout(endIntervention)).toEqual(openStopBox);
    await endIntervention.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(endIntervention).toBeFocused();
    await expect(endIntervention).toHaveCSS('outline-width', '2px');
    await summary.screenshot({ path: testInfo.outputPath('worker-intervention-narrow.png') });
    await page.keyboard.press('Space');
    await spike(); await expect((await activeProject()).locator('.agent-textarea:visible')).toHaveAttribute('readonly', '');
    const workerControls = page.locator('.agent-view:visible').getByTestId('delegation-panel');
    await expect(workerControls.locator('.delegation-card > :visible')).toHaveCount(2);
    await expect(workerControls.locator('.delegation-note-links')).toHaveCount(0);
    await main();
    await expect(intervene).toBeVisible();
    const closedStopBox = await workerLayout(intervene);
    await toggle.click();
    await expect(progress).toBeVisible();
    expect(await workerLayout(intervene)).toEqual(closedStopBox);
    await toggle.click();
    await intervene.focus();
    await expect(intervene).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.sidebar-item.active')).toContainText('spike');
    await expect((await activeProject()).locator('.agent-textarea:visible')).toBeEditable();
    await main();
    await endIntervention.click();
    await stop.click();
    const confirmation = await stopDelegationDialog(page);
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirmation).toBeHidden();
    await panel().getByRole('button', { name: 'Resume reports' }).click();
    await expect(panel().getByRole('button', { name: 'Resume reports' })).toHaveCount(0);
    await spike();
    const contents = await projectContents(app, page);
    await contents.evaluate((wc, { channel, entry, progress }) => {
      wc.send(channel, [{ ...entry, autopilot: undefined, progress }]);
    }, { channel: DELEGATION.IPC.UPDATE, entry, progress: progressText });
    await expect(workerControls.getByText('Incoming delegation')).toBeVisible();
    await expect(workerControls.locator('.delegation-progress')).toHaveText(progressText);
    await expect(workerControls.getByRole('button', { name: 'Stop delegation' })).toBeVisible();
  });
  test('local document Web tab preserves the owner conversation and Autopilot panel', async () => {
    await selectAndStart();
    await expect(panel().locator('.autopilot-report-count')).toHaveText('1 report');
    fs.writeFileSync(path.join(root, 'repo', 'handoff.html'), '<h1>Worker handoff document</h1>');
    const listToggle = panel().locator('.autopilot-list-toggle');
    await listToggle.click();
    await sendAgentPrompt(await activeProject(), 'text:[Handoff document](./handoff.html)');
    const runtime = await activeProject();
    const messages = runtime.getByRole('region', { name: 'Agent messages' });
    const link = messages.getByRole('link', { name: 'Handoff document' });
    await link.click();
    const preview = runtime.getByRole('dialog', { name: 'Link preview' });
    await expect(preview).toContainText('Worker handoff document');
    await preview.getByRole('button', { name: 'Open in Web tab' }).click();
    await expect((await activeProject()).locator('.web-tab:visible')).toBeVisible();
    await expect(panel()).toBeVisible();
    await expect(messages).toBeHidden();
    await expect.poll(() => app.evaluate(({ webContents }, scheme) =>
      webContents.getAllWebContents().find(item => item.getURL() === scheme + '://preview/handoff.html')
        ?.executeJavaScript('document.querySelector("h1")?.textContent'), LOCAL_DOCUMENT_SCHEME)).toBe('Worker handoff document');
    await (await activeProject()).locator('.tab-bar .tab', { hasText: 'handoff.html' }).locator('.tab-close').click();
    await (await activeProject()).locator('.tab-bar .tab', { hasText: 'Claude' }).click();
    await expect(link).toBeVisible();
    await expect(listToggle).toHaveAttribute('aria-expanded', 'false');
    await listToggle.click();
    await panel().locator('.autopilot-worker-toggle').click();
    await expect(panel().locator('.autopilot-worker-detail')).toContainText('EXPERIMENT RESULT A');
    const input = (await activeProject()).locator('.agent-textarea:visible');
    await input.click();
    await input.pressSequentially('Back in the parent conversation');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('Back in the parent conversation');
  });

  test('direct attach asks for one-worker consent; cancellation creates nothing; reconnect dispatches once', async () => {
    // Only saved Views survive disconnect; transient tabs are deliberately collected.
    await spike();
    await (await activeProject()).locator('.tab-bar .tab').last().click({ button: 'right' });
    await (await activeProject()).getByRole('button', { name: 'Save to Default', exact: true }).click();
    await expect.poll(async () => (await page.evaluate(() => window.shelfApi.project.getAll()))
      .find(p => p.parentProjectId === 'base')?.defaultTabs.some(t => t.kind === 'agent')).toBe(true);
    const child = (await page.evaluate(() => window.shelfApi.project.getAll())).find(p => p.parentProjectId === 'base')!;
    const target = { projectId: child.id, agentViewId: child.defaultTabs.find(t => t.kind === 'agent')!.sessionId! };
    await main();
    await sendAgentPrompt(await activeProject(), 'apptool:' + AUTOPILOT.OP.ATTACH + ':' + JSON.stringify(target));
    await expect((await activeProject()).locator('.agent-messages:visible')).toContainText('Non-empty content is required for a new worktree attachment');
    expect(await page.getByRole('dialog', { name: 'Select delegated Agent' }).isVisible()).toBe(false);
    const command = 'apptool:' + AUTOPILOT.OP.ATTACH + ':' + JSON.stringify({ ...target, content: 'delegation_auto:direct' });
    await sendAgentPrompt(await activeProject(), command);
    const cancel = picker().getByRole('button', { name: 'Cancel', exact: true });
    await expect(cancel).toBeFocused();
    await page.evaluate(() => window.shelfApi.workerAuthorization.choose('stale-request', 0));
    await expect(cancel).toBeFocused();
    await cancel.page().keyboard.press('Escape').catch(error => { if (!cancel.page().isClosed()) throw error; });
    await expect(cancel).toBeHidden();
    await expect((await activeProject()).locator('.agent-messages:visible')).toContainText('"cancelled":true');
    expect((await page.evaluate(() => window.shelfApi.autopilot.current())).tasks).toEqual([]);
    await page.locator('.sidebar-item.worktree-child').click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
    await main(); await sendAgentPrompt(await activeProject(), command);
    await picker().locator('.delegation-target').click();
    await expect(panel().locator('.autopilot-report-count')).toHaveText('1 report', { timeout: 15_000 });
    expect((await page.evaluate(() => window.shelfApi.autopilot.current())).parents[0].grants.attach).toBe(false);
    await spike();
    await expect((await activeProject()).locator('.agent-msg-user:visible', { hasText: 'delegation_auto:direct' })).toHaveCount(1);
  });
  test('the original parent reconnects to its existing worker and assigns follow-up once', async () => {
    await (await activeProject()).locator('.tab-bar .tab').last().click({ button: 'right' });
    await (await activeProject()).getByRole('button', { name: 'Save to Default', exact: true }).click();
    await expect.poll(async () => (await page.evaluate(() => window.shelfApi.project.getAll()))
      .find(p => p.id === 'base')?.defaultTabs.some(t => t.kind === 'agent')).toBe(true);
    const entry = await selectAndStart();
    await expect(panel().locator('.autopilot-report-count')).toHaveText('1 report');
    const base = page.locator('.sidebar-item').filter({ hasText: 'Delegation Base' }).first();
    await base.click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
    await expect(page.locator('.connect-prompt')).toBeVisible();
    await expect.poll(async () => (await page.evaluate(() => window.shelfApi.autopilot.current())).tasks[0])
      .toMatchObject({ active: false, workers: [expect.objectContaining({ delegationId: entry.id })] });

    await connectToProject(page);
    await main();
    await expect.poll(async () => (await page.evaluate(() => window.shelfApi.autopilot.current())).tasks[0])
      .toMatchObject({ active: true, workers: [expect.objectContaining({ delegationId: entry.id })] });
    const command = 'apptool:' + DELEGATION.OP.SEND + ':' + JSON.stringify({ delegationId: entry.id, content: 'delegation_auto:follow-up' });
    await sendAgentPrompt(await activeProject(), command);
    await expect(panel().locator('.autopilot-report-count')).toHaveText('2 reports');
    await spike();
    await expect((await activeProject()).locator('.agent-msg-user:visible', { hasText: 'delegation_auto:A' })).toHaveCount(1);
    await expect((await activeProject()).locator('.agent-msg-user:visible', { hasText: 'delegation_auto:follow-up' })).toHaveCount(1);
  });
  test('saved parent grants alone leave the disconnected project empty', async () => {
    const entry = await selectAndStart();
    await app.close();
    const taskFile = path.join(userData, 'autopilot-tasks.json');
    const saved = JSON.parse(fs.readFileSync(taskFile, 'utf8'));
    expect(saved.schemaVersion).toBe(2);
    saved.state.tasks = [];
    fs.writeFileSync(taskFile, JSON.stringify(saved));
    await launch();
    await expect(page.locator('.connect-prompt')).toContainText('Delegation Base');
    expect((await page.evaluate(() => window.shelfApi.autopilot.current())).parents[0].parent)
      .toMatchObject({ projectId: entry.main.projectId, agentViewId: entry.main.agentViewId });
    await expect(page.locator('.autopilot-panel')).toHaveCount(0);
  });
  test('parent and worker continue a shared Note with its attachment after restart', async ({}, info) => {
    const note = await page.evaluate(() => {
      const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQMAAAAASUVORK5CYII='), c => c.charCodeAt(0));
      return window.shelfApi.notes.quickCreate('base', '# Handoff\nParent scope', [{ buffer: png.buffer, ext: 'png' }]);
    });
    expect(note).toBeTruthy();
    const { id, revision } = note!;
    await spike();
    const worker = await activeProject();
    await sendAgentPrompt(worker, `apptool:notes.get:${JSON.stringify({ id })}`);
    await expect(worker.locator('.agent-messages').getByText(/apptool notes\.get/).last()).toContainText('Parent scope');
    await sendAgentPrompt(worker, `apptool:notes.update:${JSON.stringify({
      id, expectedRevision: revision, body: { kind: 'append', text: '\n\nWorker verification' },
    })}`);
    await expect(worker.locator('.agent-messages').getByText(/apptool notes\.update/).last()).toContainText('"ok":true');
    await main();
    const reread = () => page.evaluate(noteId => window.shelfApi.notes.getRoot('base', noteId), id);
    const updated = await reread();
    expect(updated).toMatchObject({ revision: revision + 1, body: expect.stringContaining('Worker verification'), images: [expect.stringMatching(/\.png$/)] });
    await app.close();
    await launch();
    expect(await reread()).toEqual(updated);
    const filename = updated!.images[0];
    expect(await page.evaluate(async ({ id, filename }) =>
      (await window.shelfApi.notes.readImage('base', id, filename))?.byteLength, { id, filename })).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Notes', exact: true }).click();
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await panel.getByRole('button', { name: /^Handoff/ }).click();
    await expect(panel.getByText('Worker verification')).toBeVisible();
    await panel.screenshot({ path: info.outputPath('notes-handoff-after-restart.png') });
  });
  test('protects acceptance by Note and work round', async ({}, info) => {
    const { first, second } = await page.evaluate(async () => {
      const create = async (title: string) => {
        const note = (await window.shelfApi.notes.quickCreate('base', '# ' + title + '\n\n' + 'Review the terminal width after resizing the sidebar.\n\n'.repeat(20)))!;
        return { id: note.id, revision: note.revision };
      };
      return { first: await create('Running Work'), second: await create('Other Work') };
    });
    const gate = path.join(root, 'finish-acceptance-round');
    const entry = await selectAndStart('hold-after-report:' + gate, { workNote: first });
    const parent = await activeProject();
    const reports = panel().locator('.autopilot-report-count');
    await expect(reports).toHaveText('1 report');
    const read = () => page.evaluate(() => window.shelfApi.autopilot.noteAssignments('base'));
    const firstState = async () => (await read()).find(item => item.noteId === first.id)!;
    const acceptance = (state: Awaited<ReturnType<typeof firstState>>) => ({
      ...first, expectedWorkId: state.workId, assignmentId: state.assignmentId, delegationId: state.delegationId,
      action: NOTE_ASSIGNMENT.ACTION.ACCEPT,
    });
    const initial = acceptance(await firstState());
    const ipcAccept = (action: typeof initial) => page.evaluate(value => window.shelfApi.autopilot.changeNoteAssignment('base', value), action);
    const startRound = (workNote: typeof first, hold: string) => sendAgentPrompt(parent,
      `apptool:${DELEGATION.OP.SEND}:${JSON.stringify({ delegationId: entry.id, content: 'delegation_auto:hold-after-report:' + hold, workNote })}`);

    try {
      await expect(ipcAccept(initial)).rejects.toThrow(NOTE_ASSIGNMENT.ERROR.ROUND_ACTIVE);
      await sendAgentPrompt(parent, `apptool:${NOTE_ASSIGNMENT.OP.CHANGE}:${JSON.stringify(initial)}`);
      await expect(parent.locator('.agent-msg-reply:visible').last()).toContainText(NOTE_ASSIGNMENT.ERROR.ROUND_ACTIVE);
      expect(await page.evaluate(id => window.shelfApi.notes.getRoot('base', id), first.id)).toMatchObject({ isDone: false, revision: 1 });
      const row = panel().locator('.autopilot-worker');
      await row.locator('.autopilot-worker-toggle').click();
      const workerAccept = row.getByRole('button', { name: 'Accept & mark done' });
      await expect(workerAccept).toBeDisabled();
      await expect(workerAccept).toHaveCSS('opacity', '0.5');
      await expect(workerAccept).toHaveCSS('cursor', 'default');
      await expect(row.getByRole('button', { name: 'Reclaim assignment' })).toBeEnabled();
      await row.screenshot({ path: info.outputPath('worker-running.png'), scale: 'css', animations: 'disabled' });

      await selectTheme(page, 'tokyo-night');
      await page.getByRole('button', { name: 'Notes', exact: true }).click();
      const notes = page.getByRole('complementary', { name: 'Notes' });
      await notes.getByRole('button', { name: /^Running Work/ }).click();
      await notes.getByRole('separator', { name: 'Resize Notes' }).press('Home');
      await expect(notes.getByRole('button', { name: 'Accept & mark done' })).toBeDisabled();
      const accept = notes.getByRole('button', { name: 'Accept & mark done' });
      await expect(accept).toHaveAccessibleDescription(NOTE_ASSIGNMENT.ERROR.ROUND_ACTIVE);
      await expect(notes.locator('.right-detail-scroll')).not.toContainText(NOTE_ASSIGNMENT.ERROR.ROUND_ACTIVE);
      await expect(notes.locator('.right-detail-scroll')).not.toContainText('Move to Trash becomes available');
      await expect(notes.locator('.notes-preview')).toContainText('Review the terminal width');
      await notes.getByRole('button', { name: 'Edit', exact: true }).press('Tab');
      await expect(accept).toBeFocused();
      await expect(notes.getByRole('tooltip')).toHaveText(NOTE_ASSIGNMENT.ERROR.ROUND_ACTIVE);
      await notes.getByRole('heading', { name: 'Running Work' }).focus();
      await notes.getByRole('button', { name: 'More actions' }).press('Enter');
      const trash = notes.getByRole('button', { name: 'Move to Trash' });
      await page.keyboard.press('Tab');
      await expect(trash).toBeFocused();
      await expect(trash).toHaveAccessibleDescription('Move to Trash becomes available after the assignment ends.');
      await page.keyboard.press('Escape');
      await page.mouse.move(1, 1);
      await notes.getByRole('button', { name: 'More actions' }).evaluate(node => node.blur());
      await notes.screenshot({ path: info.outputPath('assigned-running-280.png'), scale: 'css', animations: 'disabled' });
      const scroll = notes.locator('.right-detail-scroll');
      await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await expect(notes.getByRole('button', { name: 'Back to top: Running Work' })).toBeVisible();
      const showDetails = notes.getByRole('button', { name: 'Details' });
      const detailsPopover = notes.getByRole('dialog', { name: 'Details' });
      await showDetails.press('Enter');
      await expect(detailsPopover).toContainText('spike · Running');
      await page.screenshot({ path: info.outputPath('assigned-running-compact-info-280.png'), scale: 'css' });
      await page.keyboard.press('Escape');
      await notes.getByRole('button', { name: 'Edit', exact: true }).click();
      await showDetails.press('Enter');
      await expect(detailsPopover).toContainText('spike · Running');
      await page.screenshot({ path: info.outputPath('assigned-running-edit-info-280.png'), scale: 'css' });
      await page.keyboard.press('Escape');
      await notes.getByRole('button', { name: 'Preview', exact: true }).click();
      fs.writeFileSync(gate, '');
      await expect(notes.getByRole('button', { name: 'Accept & mark done' })).toBeEnabled();
      await notes.screenshot({ path: info.outputPath('assigned-ready-280.png'), scale: 'css', animations: 'disabled' });
      await expect(row.getByRole('button', { name: 'Accept & mark done' })).toBeEnabled();
      await row.screenshot({ path: info.outputPath('worker-ready.png'), scale: 'css', animations: 'disabled' });
      const workerName = row.locator('.autopilot-worker-jump');
      const workLink = row.getByRole('button', { name: 'Running Work', exact: true });
      const workerReclaim = row.getByRole('button', { name: 'Reclaim assignment' });
      const send = row.getByRole('button', { name: 'Send this report' });
      const summary = row.locator('.autopilot-report > span');
      const capture = (name: string) => panel().screenshot({
        path: info.outputPath(name + '.png'), scale: 'css', animations: 'disabled',
      });
      await withPanelThemes(page, async label => {
        await page.mouse.move(1, 1);
        for (const control of [workerName, workLink, workerAccept, workerReclaim, send, summary]) {
          await expectPanelContrast(control, label + ' Autopilot resting');
        }
        if (label === 'Dracula') await capture('dracula-autopilot-expanded');
        for (const [name, control] of [['worker', workerName], ['note', workLink], ['accept', workerAccept],
          ['reclaim', workerReclaim], ['send', send]] as const) {
          await control.hover();
          await expectPanelContrast(control, label + ' hovered ' + name);
          await expect(control).toHaveCSS('cursor', 'pointer');
          if (name === 'worker' || name === 'note') await expect(control).toHaveCSS('text-decoration-line', 'none');
          if (label === 'Dracula' && (name === 'worker' || name === 'note')) await capture('dracula-hover-' + name);
        }
      });
      const stop = row.getByRole('button', { name: /^Stop delegation for/ });
      await expect(workLink).toHaveAttribute('tabindex', '-1');
      await expect(workLink).toContainText('↗');
      await stop.press('Tab');
      await expect(stop).toBeFocused();
      // The workspace handles bare Tab globally. Let Chromium exercise the
      // sequential order here without changing the production shortcut.
      const pressNativeTab = async (key: 'Tab' | 'Shift+Tab') => {
        await row.evaluate(el => el.addEventListener('keydown', function allowTab(event) {
          if ((event as KeyboardEvent).key !== 'Tab') return;
          event.stopPropagation();
          el.removeEventListener('keydown', allowTab);
        }));
        await page.keyboard.press(key);
      };
      await pressNativeTab('Tab');
      await expect(workerAccept).toBeFocused();
      await pressNativeTab('Shift+Tab');
      await expect(stop).toBeFocused();
      await workLink.evaluate(link => link.addEventListener('mouseup', () => {
        link.setAttribute('data-focus-preserved', String(document.activeElement?.getAttribute('aria-label')?.startsWith('Stop delegation for')));
      }, { once: true }));
      await workLink.click();
      await expect(workLink).toHaveAttribute('data-focus-preserved', 'true');
      await expect(notes.getByRole('heading', { name: 'Running Work', exact: true })).toBeVisible();

      const otherGate = path.join(root, 'finish-other-round');
      await startRound(second, otherGate);
      try {
        await expect(reports).toHaveText('2 reports');
        const details = row.locator('.autopilot-note-detail');
        await expect(details.filter({ hasText: 'Running Work' }).getByRole('button', { name: 'Accept & mark done' })).toBeEnabled();
        await expect(details.filter({ hasText: 'Other Work' }).getByRole('button', { name: 'Accept & mark done' })).toBeDisabled();
        await expect(notes.getByRole('button', { name: 'Accept & mark done' })).toBeEnabled();
        await row.screenshot({ path: info.outputPath('worker-independent-round.png'), scale: 'css', animations: 'disabled' });
        const other = (await read()).find(item => item.noteId === second.id)!;
        await expect(page.evaluate(({ note, assignment }) => window.shelfApi.autopilot.changeNoteAssignment('base', {
          ...note, assignmentId: assignment.assignmentId, delegationId: assignment.delegationId, action: 'reclaim',
        }), { note: second, assignment: other })).resolves.toEqual({ ok: true });
      } finally { fs.writeFileSync(otherGate, ''); }
      await expect(row.locator('.autopilot-worker-status')).toHaveText(/Idle/);

      const confirmation = await holdNativeConfirmation(app);
      try {
        await notes.getByRole('button', { name: 'Accept & mark done' }).click();
        await expect.poll(() => confirmation.evaluate(state => state.pending)).toBe(true);
        const newGate = path.join(root, 'finish-new-round');
        try {
          await startRound(first, newGate);
          await expect(reports).toHaveText('3 reports');
        } finally { fs.writeFileSync(newGate, ''); }
        await expect.poll(async () => (await firstState()).roundActive).toBe(false);
      } finally {
        await confirmation.evaluate(state => state.accept());
        await confirmation.dispose();
      }
      await expect(notes.getByRole('alert')).toContainText(NOTE_ASSIGNMENT.ERROR.ROUND_CHANGED);
      const latest = await firstState();
      expect(latest.assignmentId).toBe(initial.assignmentId);
      expect(latest.workId).not.toBe(initial.expectedWorkId);
    } finally { fs.writeFileSync(gate, ''); }

    await spike();
    const worker = await activeProject();
    await worker.getByTestId('delegation-panel').getByRole('button', { name: 'Intervene', exact: true }).click();
    await sendAgentPrompt(worker, 'text:Unrelated worker chat|delay:10000');
    await expect(worker.locator('.agent-msg-reply:visible').last()).toContainText('Unrelated worker chat');
    await expect.poll(() => page.evaluate(id => window.shelfApi.delegation.current().then(
      entries => entries.find(entry => entry.id === id)?.spike.running), entry.id)).toBe(true);
    await expect(ipcAccept(acceptance(await firstState()))).resolves.toEqual({ ok: true });
    expect(await page.evaluate(id => window.shelfApi.notes.getRoot('base', id), first.id)).toMatchObject({ isDone: true, revision: 2 });
  });

  test('persists structured Work Note rounds and lets the desktop accept or reclaim while the worker is offline', async ({}, info) => {
    test.setTimeout(150_000);
    const notes = await page.evaluate(async () => {
      const create = async (title: string) => {
        const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwAB/erUqhAAAAAASUVORK5CYII='), char => char.charCodeAt(0));
        const note = await window.shelfApi.notes.quickCreate('base', '# ' + title,
          title === 'First Work' ? [{ ext: 'png', buffer: png.buffer }] : []);
        return { id: note!.id, revision: note!.revision };
      };
      return { first: await create('First Work'), second: await create('Second Work'), reference: await create('Reference') };
    });
    const entry = await selectAndStart('structured-first', { workNote: notes.first, referenceNotes: [notes.reference] });
    await expect(panel().locator('.autopilot-report-count')).toHaveText('1 report');
    const parent = await activeProject();
    const send = (workNote: typeof notes.first, content: string) => sendAgentPrompt(parent,
      `apptool:${DELEGATION.OP.SEND}:${JSON.stringify({ delegationId: entry.id, content, workNote, referenceNotes: [notes.reference] })}`);
    const assignments = () => page.evaluate(() => window.shelfApi.autopilot.noteAssignments('base'));
    const rounds = () => page.evaluate(() => window.shelfApi.autopilot.noteRounds('base'));
    const runTool = async (target: Page, operation: string, args: object, expected: string) => {
      const replies = target.locator('.agent-messages:visible .agent-msg-reply').filter({ hasText: `apptool ${operation} ` });
      const count = await replies.count();
      await sendAgentPrompt(target, `apptool:${operation}:${JSON.stringify(args)}`);
      await expect(replies.nth(count)).toContainText(expected);
    };
    await runTool(parent, NOTES_OP.LIST, { textContains: 'first work' }, '"workerLabel"');
    await runTool(parent, NOTES_OP.UPDATE, { id: notes.first.id, expectedRevision: 1, title: 'Forbidden' }, 'Only the assigned Worker');
    const [original] = await rounds();
    await send(notes.first, 'delegation_auto:manual:review');
    await spike();
    const worker = await activeProject();
    await expect(worker.locator('.agent-messages:visible')).toContainText('Waiting for explicit Work Note submission');
    const [review] = await rounds();
    expect(review).toMatchObject({ assignmentId: original.assignmentId, workNote: notes.first, referenceNotes: [notes.reference] });
    expect(review.workId).not.toBe(original.workId);
    await main();
    await runTool(parent, NOTES_OP.UPDATE, { id: notes.first.id, expectedRevision: 1, body: { kind: 'append', text: '\nReview addendum' } }, '"ok":true');
    await spike();
    const incoming = worker.getByTestId('delegation-panel');
    await incoming.getByRole('button', { name: 'Intervene', exact: true }).click();
    const result = { delegationId: entry.id, content: 'Reviewed', workId: review.workId };
    await runTool(worker, DELEGATION.OP.RESULT, { delegationId: entry.id, content: 'Missing ID' }, 'Re-read');
    await runTool(worker, DELEGATION.OP.RESULT, { ...result, workId: original.workId, workNoteRevision: 2 }, 'Re-read');
    await runTool(worker, DELEGATION.OP.RESULT, { ...result, workNoteRevision: 1 }, 'Re-read');
    await runTool(worker, NOTES_OP.GET, { id: notes.first.id }, 'Review addendum');
    await runTool(worker, DELEGATION.OP.RESULT, { ...result, workNoteRevision: 2 }, '"submitted":true');
    await incoming.getByRole('button', { name: 'End intervention', exact: true }).click();
    await main();
    await send({ ...notes.second, revision: notes.second.revision + 1 }, 'delegation_auto:stale');
    await expect(parent.locator('.agent-messages').getByText(/apptool agent_delegation\.send/).last()).toContainText('Note changed or is unavailable');
    expect((await assignments()).map(assignment => assignment.noteId)).toEqual([notes.first.id]);
    await send(notes.second, 'delegation_auto:structured-second');
    await expect(panel().locator('.autopilot-report-count')).toHaveText('3 reports');
    expect((await assignments()).map(assignment => assignment.noteId)).toEqual([notes.first.id, notes.second.id]);
    await spike();
    await expect((await activeProject()).locator('.agent-msg-user', { hasText: `Work Note: ${notes.second.id}` })).toHaveCount(1);
    await main();
    const row = panel().locator('.autopilot-worker');
    await row.locator('.autopilot-worker-toggle').click();
    await row.getByRole('button', { name: /Worker information/ }).click();
    await expect(row.getByRole('button', { name: /Reference ↗/ })).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(row.getByText('First Work', { exact: true })).toBeVisible();
    await expect(row.getByText('Second Work', { exact: true })).toBeVisible();
    await row.screenshot({ path: info.outputPath('worker-multiple-notes.png') });
    const tasksPath = path.join(userData, 'autopilot-tasks.json');
    const beforeAccept = fs.readFileSync(tasksPath);
    const [assigned] = await assignments();
    await expect(page.evaluate(({ note, assignment }) => window.shelfApi.autopilot.changeNoteAssignment('base', {
      id: note.id, revision: 2, expectedWorkId: assignment.workId, assignmentId: assignment.assignmentId, delegationId: assignment.delegationId, action: 'accept',
    }), { note: notes.first, assignment: assigned })).resolves.toEqual({ ok: true });
    expect(await page.evaluate(id => window.shelfApi.notes.getRoot('base', id), notes.first.id)).toMatchObject({ isDone: true, revision: 3 });
    await closeTestApp(app);
    // Main's fault-injection unit tests cover the failed write. Reopen the same durable
    // state here by restoring the acceptance intent while leaving the real Done write in place.
    fs.writeFileSync(tasksPath, beforeAccept);
    const persistedTasks = new AutopilotTasks(tasksPath);
    persistedTasks.changeNoteAssignment(persistedTasks.noteAssignment('base', notes.first.id)!, 2);
    await launch();
    const [first, second] = await assignments();
    expect(first).toMatchObject({ noteId: notes.first.id, delegationId: entry.id, worker: { agentViewId: entry.spike.agentViewId } });
    const change = (note: typeof notes.first, assignment: typeof first, action: typeof NOTE_ASSIGNMENT.ACTION[keyof typeof NOTE_ASSIGNMENT.ACTION]) =>
      page.evaluate(request => window.shelfApi.autopilot.changeNoteAssignment('base', request),
        { ...note, action, assignmentId: assignment.assignmentId, delegationId: assignment.delegationId });
    await expect(page.evaluate(id => window.shelfApi.notes.update('base', id, { expectedRevision: 3, isDone: false }),
      notes.first.id)).rejects.toThrow('acceptance is pending');
    await expect(page.evaluate(id => window.shelfApi.notes.delete('base', id, 3), notes.first.id)).rejects.toThrow();
    await connectToProject(page);
    if (!(await sidebar().isVisible())) await openSidebar();
    const pendingWorker = panel().locator('.autopilot-worker');
    await pendingWorker.locator('.autopilot-worker-toggle').click();
    await expect(pendingWorker.getByRole('button', { name: 'Retry acceptance' })).toBeEnabled();
    await page.getByRole('button', { name: 'Notes', exact: true }).click();
    const notesPanel = page.getByRole('complementary', { name: 'Notes' });
    await expect(notesPanel.getByRole('button', { name: /^First Work/ })).toHaveAccessibleDescription(/^Assigned,/);
    await notesPanel.screenshot({ path: info.outputPath('assigned-list-400.png'), scale: 'css' });
    await notesPanel.getByRole('button', { name: /^First Work/ }).click();
    await notesPanel.screenshot({ path: info.outputPath('acceptance-retry-400.png'), scale: 'css' });
    await notesPanel.getByRole('button', { name: /Back/ }).click();
    await notesPanel.getByRole('separator', { name: 'Resize Notes' }).press('Home');
    await notesPanel.screenshot({ path: info.outputPath('assigned-list-280.png'), scale: 'css' });
    await notesPanel.getByRole('button', { name: /^First Work/ }).click();
    await notesPanel.getByRole('button', { name: 'More actions' }).click();
    await expect(notesPanel.getByRole('button', { name: 'Move to Trash' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(notesPanel.getByRole('button', { name: 'Mark active' })).toHaveCount(0);
    const retry = notesPanel.getByRole('button', { name: 'Retry acceptance' });
    await expect(retry).toBeEnabled();
    await notesPanel.screenshot({ path: info.outputPath('acceptance-retry-280.png'), scale: 'css' });
    const confirmRetry = await stubNativeConfirmation(app, true);
    await retry.click();
    await expect.poll(async () => (await assignments()).map(item => item.noteId)).toEqual([notes.second.id]);
    expect((await confirmRetry())?.message).toContain('First Work');
    if (!(await sidebar().isVisible())) await openSidebar();
    const offline = panel().locator('.autopilot-worker');
    const toggle = offline.locator('.autopilot-worker-toggle');
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    await expect(offline.getByText('Second Work', { exact: true })).toBeVisible();
    await expect(offline.getByText('First Work', { exact: true })).toHaveCount(0);
    await offline.getByRole('button', { name: 'Second Work', exact: true }).click();
    await notesPanel.getByRole('button', { name: 'spike', exact: true }).click();
    await expect(page.getByText('The assigned Worker conversation is unavailable in this window.')).toBeVisible();
    await expect(page.locator('.terminal-section')).toHaveAttribute('data-active-project-id', 'base');
    await offline.screenshot({ path: info.outputPath('offline-reclaim.png'), scale: 'css' });
    const staleConfirm = await holdNativeConfirmation(app);
    await offline.getByRole('button', { name: 'Reclaim assignment' }).click();
    await expect.poll(() => staleConfirm.evaluate(state => state.pending)).toBe(true);
    try {
      await expect(page.evaluate(({ id, revision }) => window.shelfApi.notes.update('base', id, {
        expectedRevision: revision, body: '# Second Work\nUpdated during confirmation',
      }), notes.second)).resolves.toMatchObject({ ok: true });
    } finally {
      await staleConfirm.evaluate(state => state.accept());
      await staleConfirm.dispose();
    }
    await expect(offline.getByRole('alert')).toContainText('Work Note changed');
    expect((await assignments()).map(item => item.noteId)).toEqual([notes.second.id]);
    const confirmReclaim = await stubNativeConfirmation(app, true);
    await offline.getByRole('button', { name: 'Reclaim assignment' }).click();
    await expect.poll(assignments).toEqual([]);
    expect((await confirmReclaim())?.message).toContain('does not guarantee');
    await expect(change({ ...notes.second, revision: notes.second.revision + 1 }, second, NOTE_ASSIGNMENT.ACTION.RECLAIM)).rejects.toThrow('assignment or caller changed');
    expect(await rounds()).toEqual([]);
    const states = await page.evaluate(ids => Promise.all(ids.map(id => window.shelfApi.notes.getRoot('base', id))),
      [notes.first.id, notes.second.id]);
    expect(states).toMatchObject([{ isDone: true, revision: 3 }, { isDone: false, revision: notes.second.revision + 1 }]);
    const worktree = page.locator('.sidebar-item.worktree-child');
    await worktree.click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Finish' }).click();
    const finish = await worktreePanel(page, '.worktree-close-dialog');
    await finish.getByRole('button', { name: 'Finish', exact: true }).click();
    await expect(worktree).toHaveCount(0);
    expect(await page.evaluate(async id => {
      const note = (await window.shelfApi.notes.getRoot('base', id))!;
      const image = await window.shelfApi.notes.readImage('base', id, note.images[0]);
      return { revision: note.revision, imageBytes: image?.byteLength };
    }, notes.first.id)).toEqual({ revision: 3, imageBytes: 68 });
  });
  test('a reconnected parent can send a retained report without resuming a task', async ({}, info) => {
    await selectAndStart();
    await expect(panel().locator('.autopilot-report-count')).toHaveText('1 report');
    const worker = panel().locator('.autopilot-worker');
    await worker.getByRole('button', { name: /Stop delegation for/ }).click();
    await (await stopDelegationDialog(page)).getByRole('button', { name: 'Stop delegation', exact: true }).click();
    await expect(sidebar().locator('.autopilot-worker-total')).toHaveText('0 workers');
    const base = page.locator('.sidebar-item').filter({ hasText: 'Delegation Base' }).first();
    await base.click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
    await expect(page.locator('.connect-prompt')).toBeVisible();

    const inbox = panel();
    await expect(inbox).toHaveCount(0);
    await spike();
    await expect(inbox).toHaveCount(0);
    await base.click();
    await connectToProject(page);
    await expect(inbox.getByText('Parent unavailable', { exact: true })).toBeVisible();
    await expect(inbox.locator('.autopilot-report-count')).toHaveText('1 report');
    await expect(inbox.getByRole('button', { name: /Pause reports|Autopilot permissions|Resume coordination|Intervene|Stop delegation/ })).toHaveCount(0);
    await expect(inbox.locator('.autopilot-worker-status')).toHaveCount(0);
    await inbox.locator('.autopilot-worker-toggle').click();
    await expect(inbox).toContainText('EXPERIMENT RESULT A');
    await inbox.getByRole('button', { name: 'Send this report' }).click();
    await expect(panel().getByRole('button', { name: 'Pause reports' })).toBeVisible();
    const messages = (await activeProject()).locator('.agent-messages:visible');
    const workerLabel = page.locator('.fold-label', { hasText: /^Worker \(spike\)$/ });
    const report = messages.locator('.agent-msg-fold').filter({ has: workerLabel });
    const label = report.locator('.fold-label');
    await expect(label).toHaveAttribute('title', 'Worker (spike)');
    await expect(label).toHaveCSS('max-width', '280px');
    await expect(label).toHaveCSS('text-overflow', 'ellipsis');
    await expect(report.locator('.fold-subtitle')).toHaveText('EXPERIMENT RESULT A');
    await expect(report.locator('.fold-body')).toContainText('EXPERIMENT RESULT A');
    await expect(messages.locator('.agent-msg-reply', { hasText: 'Read only report' })).toBeVisible();
    await expect(messages.locator('.agent-msg-user', { hasText: 'Read only report' })).toHaveCount(0);
    await report.screenshot({ path: info.outputPath('worker-report-fold.png'), animations: 'disabled' });
    expect((await page.evaluate(() => window.shelfApi.autopilot.current())).tasks.every(task => !task.active)).toBe(true);
    await (await activeProject()).locator('.tab-bar .tab').first().click();
    await expect(inbox).toBeVisible();
  });
  test('the worker can cancel or confirm Stop while preserving queued reports', async () => {
    const entry = await selectAndStart();
    await expect(panel().locator('.autopilot-report-count')).toHaveText('1 report');
    await spike();
    const runtime = await activeProject();
    const stop = runtime.locator('.agent-view:visible').getByRole('button', { name: 'Stop delegation', exact: true });
    const confirmation = await stubNativeConfirmation(app, false);
    await stop.focus();
    await expect(stop).toBeFocused();
    await runtime.keyboard.press('Enter');
    await expect.poll(confirmation).toMatchObject({
      title: 'Stop delegation?',
      message: expect.stringContaining('Pending reports will stay available'),
    });
    await expect(stop).toBeEnabled();
    expect((await page.evaluate(() => window.shelfApi.delegation.current()))[0].autopilot?.ended).toBe(false);
    await stubNativeConfirmation(app, true);
    await stop.focus();
    await runtime.keyboard.press('Space');
    await expect(stop).toHaveCount(0);
    await main();
    await expect(sidebar().locator('.autopilot-worker-total')).toHaveText('0 workers');
    const [ended] = await page.evaluate(() => window.shelfApi.delegation.current());
    expect(ended.id).toBe(entry.id);
    expect(ended.autopilot?.ended).toBe(true);
    expect(ended.autopilot?.reports).toHaveLength(1);
  });
  test('release retains late reports; fresh selection reattaches; MCP recovery resumes coordination after restart', async ({}, info) => {
    await (await activeProject()).locator('.tab-bar .tab').last().click({ button: 'right' });
    await (await activeProject()).getByRole('button', { name: 'Save to Default', exact: true }).click();
    const entry = await selectAndStart('slow:A');
    const row = panel().locator('.autopilot-worker');
    await row.getByRole('button', { name: 'Stop delegation for', exact: false }).click();
    await (await stopDelegationDialog(page)).getByRole('button', { name: 'Stop delegation', exact: true }).click();
    await expect(sidebar().locator('.autopilot-worker-total')).toHaveText('0 workers');
    await spike();
    await expect((await activeProject()).locator('.agent-messages:visible')).toContainText('worker submitted');
    await main();
    const ended = (await page.evaluate(() => window.shelfApi.delegation.current())).find(e => e.id === entry.id)!;
    expect(ended.autopilot?.ended).toBe(true);
    expect(ended.autopilot?.reports).toHaveLength(1);
    await sidebar().getByRole('button', { name: 'Close Autopilot' }).click();
    await sendAgentPrompt(await activeProject(), 'delegation_select');
    await picker().locator('.delegation-target').click();
    await sendAgentPrompt(await activeProject(), 'delegation_start:B');
    await expect.poll(async () => (await page.evaluate(() => window.shelfApi.delegation.current())).length).toBe(2);
    await expect(sidebar()).toHaveCount(0);
    await expect(page.locator('.autopilot-attention')).toHaveCount(0);
    await openSidebar();
    await expect(panel().locator('.autopilot-report-count')).toHaveCount(2);
    await app.close();
    const taskFile = path.join(userData, 'autopilot-tasks.json');
    const saved = JSON.parse(fs.readFileSync(taskFile, 'utf8'));
    const offlineWorker = { delegationId: 'saved-offline', projectId: 'offline-checkout', agentViewId: 'offline-agent', label: 'offline-worker' };
    const currentTask = saved.state.tasks.find((task: { workers: unknown[] }) => task.workers.length);
    currentTask.workers.push(offlineWorker);
    fs.writeFileSync(taskFile, JSON.stringify(saved));
    await launch();
    await expect(sidebar()).toHaveCount(0);
    await openSidebar();
    await expect(panel()).toHaveCount(0);
    await expect(panel().getByRole('button', { name: /Resume coordination/ })).toHaveCount(0);
    expect(await page.evaluate(() => window.shelfApi.delegation.current())).toEqual([]);
    const tasks = (await page.evaluate(() => window.shelfApi.autopilot.current())).tasks;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ active: false, workers: [expect.objectContaining({ projectId: entry.spike.projectId }), offlineWorker] });
    const [{ delegationId, projectId, agentViewId }] = tasks[0].workers;
    const savedRow = panel().locator(`[data-delegation-id="${delegationId}"]`);
    await connectToProject(page);
    await expect(panel().locator('.autopilot-worker')).toHaveCount(2);
    await expect(savedRow.locator('.autopilot-worker-status')).toHaveText('Awaiting resume');
    await expect(savedRow.getByRole('button', { name: /Stop delegation for/ })).toBeEnabled();
    await main();
    const parent = await activeProject();
    await expect(parent.locator('.agent-textarea:visible')).toBeEditable();
    expect(await page.evaluate(() => window.shelfApi.delegation.current())).toEqual([]);
    const offlineRow = panel().locator(`[data-delegation-id="${offlineWorker.delegationId}"]`);
    await offlineRow.getByRole('button', { name: /Details for/ }).click();
    await savedRow.getByRole('button', { name: /Details for/ }).click();
    const resume = savedRow.getByRole('button', { name: 'Resume coordination for 2 workers', exact: true });
    await expect(offlineRow.getByRole('button', { name: 'Resume coordination for 2 workers', exact: true })).toBeVisible();
    await app.evaluate(({ ipcMain }, { channel, resumeKind }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
      const original = handlers.get(channel)!;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, payload) => {
        if (payload.kind === resumeKind) throw new Error('Coordination rejected by fixture');
        return original(event, payload);
      });
    }, { channel: AUTOPILOT.IPC.CONTROL, resumeKind: AUTOPILOT.CONTROL.RESUME });
    await resume.click();
    await expect(savedRow.getByRole('alert')).toContainText('Coordination rejected by fixture');
    await expect(offlineRow.getByRole('alert')).toHaveCount(0);
    expect((await page.evaluate(() => window.shelfApi.autopilot.current())).tasks[0].active).toBe(false);

    await sendAgentPrompt(parent, 'apptool:' + AUTOPILOT.OP.ATTACH + ':' + JSON.stringify({
      taskId: tasks[0].id, projectId, agentViewId,
    }));
    const recovery = parent.locator('.agent-msg-reply:visible')
      .filter({ hasText: delegationId }).filter({ hasText: '"recovered":true' });
    await expect(recovery).toContainText('"available":true');
    await expect(recovery).toContainText('"needsDispatch":false');
    await expect(panel().locator('.autopilot-worker')).toHaveCount(2);
    await expect(savedRow.locator('.autopilot-worker-status')).toHaveText(/^● Idle$/);
    await expect(savedRow.getByRole('button', { name: /Stop delegation for/ })).toBeEnabled();
    expect(await page.evaluate(() => window.shelfApi.delegation.current())).toMatchObject([{ id: delegationId, delivery: null }]);
    expect((await page.evaluate(() => window.shelfApi.autopilot.current())).tasks[0].active).toBe(true);
    expect(await page.getByRole('dialog', { name: 'Select delegated Agent' }).isVisible()).toBe(false);
    await expect(panel().getByRole('button', { name: /Resume coordination/ })).toHaveCount(0);
    await expect(panel().getByText('Task actions', { exact: true })).toHaveCount(0);
    await expect(offlineRow.locator('.autopilot-worker-status')).toHaveText('Unknown');
    await expect(sidebar().getByRole('alert')).toHaveCount(0);
    await sidebar().screenshot({ path: info.outputPath('saved-worker-recovered-active.png') });
    const probe = await app.evaluateHandle(({ ipcMain }, channel) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
      const original = handlers.get(channel)!;
      const state = { failure: '' };
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, payload) => state.failure
        ? { ok: false, error: state.failure }
        : original(event, payload));
      return state;
    }, DELEGATION.IPC.ACTION);
    const rejectAction = (failure: string) => probe.evaluate((state, reason) => { state.failure = reason; }, failure);
    await rejectAction('Intervention rejected by fixture');
    await savedRow.getByRole('button', { name: 'Intervene', exact: true }).click();
    await expect(savedRow.getByRole('alert')).toHaveText('Error: Intervention rejected by fixture');
    await expect(offlineRow.getByRole('alert')).toHaveCount(0);
    await expect(panel().getByRole('alert')).toHaveCount(1);
    await rejectAction('');
    await savedRow.getByRole('button', { name: 'Intervene', exact: true }).click();
    await expect(savedRow.locator('.autopilot-worker-status')).toHaveText('User intervention');
    await expect(savedRow.getByRole('alert').filter({ hasText: 'Intervention rejected by fixture' })).toHaveCount(0);
    await rejectAction('End intervention rejected by fixture');
    await savedRow.getByRole('button', { name: 'End intervention' }).click();
    await expect(savedRow.getByRole('alert')).toHaveText('Error: End intervention rejected by fixture');
    await expect(offlineRow.getByRole('alert')).toHaveCount(0);
    await rejectAction('');
    await savedRow.getByRole('button', { name: 'End intervention' }).click();
    await expect(savedRow.locator('.autopilot-worker-status')).toHaveText(/^● Idle$/);
    await expect(savedRow.getByRole('alert')).toHaveCount(0);
    await main();
    // Keep the scenario separators in the worker's prompt, outside the parent's fake script parser.
    const assignment = JSON.stringify({
      delegationId, content: 'Measure worker status|delay:15000|text:Worker finished',
    }).replaceAll('|', '\\u007c');
    await sendAgentPrompt(parent, 'apptool:' + DELEGATION.OP.SEND + ':' + assignment);
    await expect(offlineRow.locator('.autopilot-worker-agent, .autopilot-intervention')).toHaveCount(0);
    const unknown = offlineRow.locator('.autopilot-worker-status');
    const running = savedRow.locator('.autopilot-worker-status');
    await expect(unknown).toHaveText('Unknown');
    await expect(running).toHaveText(/^● Running$/);
    const checkStatusEdges = async () => {
      for (const row of [offlineRow, savedRow]) {
        const status = (await row.locator('.autopilot-worker-status').boundingBox())!;
        const meta = (await row.locator('.autopilot-worker-meta').boundingBox())!;
        const stop = (await row.getByRole('button', { name: /Stop delegation for/ }).boundingBox())!;
        expect(Math.abs(status.x + status.width - meta.x - meta.width)).toBeLessThan(1);
        expect(status.x + status.width).toBeLessThan(stop.x);
      }
      const a = (await unknown.boundingBox())!;
      const b = (await running.boundingBox())!;
      expect(Math.abs(a.x + a.width - b.x - b.width)).toBeLessThan(1);
    };
    await checkStatusEdges();
    const handle = (await sidebar().locator('.right-panel-resize-handle').boundingBox())!;
    const width = (await sidebar().boundingBox())!.width;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 25);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + width - 280, handle.y + 25);
    await page.mouse.up();
    await expect.poll(async () => (await sidebar().boundingBox())?.width).toBe(280);
    await expect(running).toHaveText(/^● Running$/);
    await checkStatusEdges();
  });
  for (const close of ['peer View', 'Finish']) {
    test(`${close} releases the worker and preserves pending reports`, async () => {
      await selectAndStart();
      await expect(panel().locator('.autopilot-report-count')).toHaveText('1 report');
      await spike();
      await app.evaluate(({ dialog }) => { (dialog as any).showMessageBox = async () => ({ response: 0 }); });
      if (close === 'peer View') await (await activeProject()).locator('.tab-bar .tab').last().locator('.tab-close').click();
      else {
        await page.locator('.sidebar-item.worktree-child').click({ button: 'right' });
        await page.locator('.context-menu-item', { hasText: 'Finish' }).click();
        await (await worktreePanel(page)).locator('.conn-btn-next').click();
        await expect(page.locator('.sidebar-item.worktree-child')).toHaveCount(0);
      }
      await main();
      await expect(sidebar().locator('.autopilot-worker-total')).toHaveText('0 workers');
      await expect(panel()).toContainText('Delegation ended');
      const [ended] = await page.evaluate(() => window.shelfApi.delegation.current());
      expect(ended.autopilot?.ended).toBe(true);
      expect(ended.autopilot?.reports).toHaveLength(1);
    });
  }
});
