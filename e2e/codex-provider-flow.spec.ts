import { shelfModalPanel, modalDismissed, connectToProject, test, expect, projectContents, stubLocalFonts, sendAgentPrompt, globalRequestPanel } from './helpers';
import { CODEX_PROVIDER } from '../src/shared/agent-providers';
import { AGENT_INPUT_SOURCE, createAgentInputMessage } from '../src/shared/agent-input';
import { LINK_OPEN } from '../src/shared/link-open-intent';
import { IPC } from '../src/shared/ipc-channels';
import { AGENT_STOP_RECOVERY_PHASE } from '../src/shared/types';
import { FAKE_FILE_CHANGES, FAKE_STOP } from '../agent-server/providers/fake/test-env';
import type { Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';

/**
 * Renderer/provider-keyed coverage for the temporary official Codex SDK provider.
 *
 * In SHELF_TEST_MODE, every provider is backed by the fake backend. These tests
 * therefore prove the renderer/main routing, registry selectors, project config
 * persistence, auth UI, stop, reload notification, and old/new provider key
 * isolation. The real SDK transport/auth/MCP/runtime behavior is covered by the
 * Codex provider unit/live seam suites.
 */

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const OFFICIAL_LABEL = 'Codex';
const OFFICIAL_MENU_LABEL = `Agent (${OFFICIAL_LABEL})`;

async function setupProject(page: Page) {
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  await expect(page.locator('.folder-picker-overlay')).toBeVisible({ timeout: 5_000 });
  await expect(page.locator('.fp-browser-path')).toContainText('/', { timeout: 5_000 });
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.locator('.folder-picker-overlay')).not.toBeVisible({ timeout: 3_000 });

  const prompt = page.locator('.connect-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });
  return connectToProject(page);
}

async function openAgentTab(page: Page, menuLabel: string) {
  await page.locator('.tab-add').click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: menuLabel }).click();
  await expect(page.locator('.agent-view:visible')).toBeVisible({ timeout: 5_000 });
  await expect(page.locator('.agent-textarea:visible')).toBeEnabled({ timeout: 5_000 });
}

async function openProjectEdit(page: Page) {
  await page.locator('.sidebar-item').first().click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Edit' }).click();
  const panel = await shelfModalPanel(page, 'editProject', '.project-edit-panel');
  await expect(panel).toBeVisible({ timeout: 3_000 });
  return panel;
}

async function readProjects(userDataDir: string): Promise<any[]> {
  const document = JSON.parse(
    await fs.promises.readFile(path.join(userDataDir, 'projects.json'), 'utf-8'),
  );
  return document.projects;
}

async function setCodexDefault(shell: Page, userDataDir: string) {
  const panel = await openProjectEdit(shell);
  await panel.locator('.default-tab-add', { hasText: 'Add Agent' }).click();
  const agentRow = panel.locator('.default-tab-row', { has: panel.page().locator('.default-tab-kind-agent') });
  const providerSelect = agentRow.locator('.default-tab-provider');
  await expect(providerSelect.locator('option', { hasText: OFFICIAL_LABEL })).toHaveCount(1);
  await providerSelect.selectOption(CODEX_PROVIDER);
  await agentRow.locator('.default-tab-name').fill(OFFICIAL_LABEL);
  await panel.locator('.project-edit-footer .conn-btn-next').click();
  await modalDismissed(panel);
  await expect.poll(async () => (await readProjects(userDataDir))[0]?.defaultTabs
    ?.find((tab: any) => tab.kind === 'agent')?.provider).toBe(CODEX_PROVIDER);
}

async function expectAgentInputReady(page: Page) {
  await expect(page.locator('.agent-textarea:visible')).toBeEnabled({ timeout: 5_000 });
}

async function disconnectAndReconnect(page: Page) {
  await page.locator('.sidebar-item').first().click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
  await expect(page.locator('.connect-prompt')).toBeVisible({ timeout: 5_000 });
  const project = await connectToProject(page);
  await project.locator('.tab-bar .tab', { hasText: 'Codex' }).click();
  await expect(project.locator('.agent-view:visible')).toBeVisible({ timeout: 5_000 });
  await expectAgentInputReady(project);
  return project;
}

test.describe('Codex idle recovery', () => {
  test.use({ nativePermissions: true });
  test('config wakes an idle View and a failed later wake restores the submitted draft', async ({ shelfApp: { page: shell, userDataDir } }) => {
    const page = await setupProject(shell);
    await shell.evaluate(async () => {
      const settings = await window.shelfApi.settings.load();
      await window.shelfApi.settings.save({ ...settings, logLevel: 'info', agentIdleTeardownMinutes: 0.015 });
    });
    await openAgentTab(page, OFFICIAL_MENU_LABEL);
    const pane = page.locator('.agent-view:visible');
    const input = pane.locator('.agent-textarea');
    const messages = pane.locator('.agent-messages');
    const logDir = path.join(userDataDir, 'logs');
    const hibernations = () => fs.readdirSync(logDir, { recursive: true, encoding: 'utf-8' })
      .filter(file => file.endsWith('.log'))
      .flatMap(file => fs.readFileSync(path.join(logDir, file), 'utf-8').match(/idle-teardown → dispose exec\+CLI/g) ?? []).length;

    await sendAgentPrompt(page, 'text:original conversation');
    await expect(messages.locator('.agent-msg-reply')).toHaveText('original conversation');
    await expect.poll(hibernations).toBeGreaterThan(0);
    await pane.getByRole('button', { name: 'fake-model', exact: true }).click();
    await pane.getByRole('button', { name: 'fake-model-pro', exact: true }).click();
    await expect(pane.getByRole('button', { name: 'fake-model-pro', exact: true })).toBeVisible();
    await expect(messages.locator('.agent-msg-reply')).toHaveText('original conversation');

    const before = hibernations();
    await sendAgentPrompt(page, 'missing-conversation-on-wake|text:last successful reply');
    await expect(messages.locator('.agent-msg-reply').last()).toHaveText('last successful reply');
    await expect.poll(hibernations).toBeGreaterThan(before);
    await sendAgentPrompt(page, 'text:keep this draft');
    await expect(pane.getByText('Fake original conversation is unavailable', { exact: true })).toBeVisible();
    await expect(input).toHaveValue('text:keep this draft');
    await expect(messages.locator('.agent-msg-reply')).toHaveText(['original conversation', 'last successful reply']);
  });
});

test.describe('Canonical Codex provider renderer flow', () => {
  test('Send and Enter recheck recovery before the composer rerenders', async ({ shelfApp: { app, page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page, OFFICIAL_MENU_LABEL);
    const pane = page.locator('.agent-view:visible');
    const input = pane.locator('.agent-textarea');
    const send = pane.getByRole('button', { name: 'Send', exact: true });
    const feedback = pane.getByText('Preparing connection. Message not sent.', { exact: true });
    const tabId = await pane.getAttribute(LINK_OPEN.viewAttribute);
    if (!tabId) throw new Error('Missing Codex View');
    const contents = await projectContents(app, page);
    const sendCalls = await app.evaluateHandle(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      const calls = { count: 0 };
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, payload) => {
        calls.count += 1;
        return original(event, payload);
      });
      return calls;
    }, IPC.AGENT_SEND);

    for (const entry of ['mouse', 'keyboard'] as const) {
      const draft = `text:${entry} draft`;
      await input.fill(draft);
      await expect(send).toBeEnabled();
      await expect(feedback).toHaveCount(0);
      await pane.evaluate((element, { entry, tabId, phase }) => {
        const off = window.shelfApi.agent.onInitStatus((id, status) => {
          if (id !== tabId || status.state !== 'starting' || status.phase !== phase) return;
          off();
          // The app's earlier listener has updated the store. Dispatch in the
          // same IPC callback turn, before React can commit another render.
          if (entry === 'mouse') {
            element.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click();
          } else {
            element.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', {
              key: 'Enter', bubbles: true, cancelable: true,
            }));
          }
        });
      }, { entry, tabId, phase: AGENT_STOP_RECOVERY_PHASE });
      await contents.evaluate((wc, { channel, tabId, phase }) => {
        wc.send(channel, tabId, { state: 'starting', phase });
      }, { channel: IPC.AGENT_INIT_STATUS, tabId, phase: AGENT_STOP_RECOVERY_PHASE });

      await expect(feedback).toBeVisible();
      await expect(input).toHaveValue(draft);
      expect(await sendCalls.evaluate(calls => calls.count)).toBe(0);
      await contents.evaluate((wc, { channel, tabId }) => {
        wc.send(channel, tabId, { state: 'ready' });
      }, { channel: IPC.AGENT_INIT_STATUS, tabId });
      await expect(feedback).toHaveCount(0);
    }

    await input.press('Enter');
    await expect(pane.locator('.agent-msg-reply')).toHaveText('keyboard draft');
    expect(await sendCalls.evaluate(calls => calls.count)).toBe(1);
  });

  test('double Escape recovers the same Codex View, and a failed recovery can be retried', async ({ shelfApp: { page: shell, userDataDir } }) => {
    await setupProject(shell);
    await setCodexDefault(shell, userDataDir);
    const page = await disconnectAndReconnect(shell);
    const pane = page.locator('.agent-view:visible');
    const input = pane.locator('.agent-textarea');
    const status = pane.locator('.agent-status-label');
    const messages = pane.locator('.agent-messages');
    const reconnect = pane.getByRole('button', { name: 'Reconnect', exact: true });
    const tabId = await pane.getAttribute(LINK_OPEN.viewAttribute);
    if (!tabId) throw new Error('Missing Codex View');
    const recoveryPhase = 'data-test-stop-recovery';
    await pane.evaluate((element, { tabId, recoveryPhase }) => {
      window.shelfApi.agent.onInitStatus((id, init) => {
        if (id === tabId) element.setAttribute(recoveryPhase, init.state);
      });
    }, { tabId, recoveryPhase });

    await sendAgentPrompt(page, `${FAKE_STOP.RECOVER}|text:conversation before stop`);
    await expect(messages.locator('.agent-msg-reply')).toHaveText('conversation before stop');

    async function stopWithDraft(draft: string, gesture: 'idle-escape' | 'escape' | 'button', entry: 'mouse' | 'keyboard', confirmation?: string, previousStops = 0) {
      await input.fill(draft);
      if (gesture === 'button') {
        await pane.getByRole('button', { name: 'Stop', exact: true }).click();
      } else {
        await input.press('Escape');
        await expect(pane.locator('.agent-esc-hint')).toHaveCount(gesture === 'escape' ? 1 : 0);
        await input.press('Escape');
      }
      if (confirmation) {
        await expect.poll(() => fs.existsSync(confirmation + FAKE_STOP.WAITING_SUFFIX)).toBe(true);
        await expect(stopped).toHaveCount(previousStops);
        await expect(messages.getByText('Stopping…', { exact: true })).toHaveCount(0);
        await expect(status).toHaveText('running');
        await fs.promises.writeFile(confirmation, '');
      }
      await expect(pane).toHaveAttribute(recoveryPhase, 'starting');
      await expect(pane.locator('.agent-msg-queued')).toHaveCount(0);
      await expect(status).toHaveText('idle');
      await expect(pane.locator('.agent-loading, .agent-connection-banner')).toHaveCount(0);
      await expect(reconnect).toHaveCount(0);
      const feedback = pane.locator('.agent-input-area').getByText('Preparing connection. Message not sent.');
      await expect(feedback).toHaveCount(0);
      if (entry === 'mouse') await pane.getByRole('button', { name: 'Send', exact: true }).click();
      else await input.press('Enter');
      await expect(feedback).toBeVisible();
      await expect(input).toHaveValue(draft);
      await expect(pane.locator('.agent-msg-queued')).toHaveCount(0);
    }

    async function startBusyTurn(started: string, gate: string, confirmation: string, failOnce = false) {
      const scenario = failOnce ? FAKE_STOP.RECOVER_FAIL_ONCE : FAKE_STOP.RECOVER;
      await sendAgentPrompt(page, [
        scenario, FAKE_STOP.RECOVERY_GATE_PREFIX + gate, FAKE_STOP.CONFIRM_GATE_PREFIX + confirmation,
        `text:${started}`, 'delay:15000', 'text:interrupted reply',
      ].join('|'));
      await expect(messages.locator('.agent-msg-reply').last()).toHaveText(started);
      await expect(status).toHaveText('running');
      await sendAgentPrompt(page, 'text:queued before stop');
      await expect(pane.locator('.agent-msg-queued')).toContainText('queued before stop');
    }

    const stopped = messages.getByText('Stopped by user', { exact: true });
    await expect(status).toHaveText('idle');
    await stopWithDraft('text:idle draft', 'idle-escape', 'mouse');
    await expect(pane).toHaveAttribute(recoveryPhase, 'ready');
    await expect(stopped).toHaveCount(0);
    await input.press('Enter');
    await expect(messages.locator('.agent-msg-reply').last()).toHaveText('idle draft');

    const successGate = path.join(userDataDir, 'stop-recovery-success');
    const escapeConfirmation = path.join(userDataDir, 'escape-stop-confirmation');
    await startBusyTurn('first operation started', successGate, escapeConfirmation);
    await stopWithDraft('text:directly after stop', 'escape', 'keyboard', escapeConfirmation);
    await expect.poll(() => fs.existsSync(successGate + FAKE_STOP.WAITING_SUFFIX)).toBe(true);
    await expect(stopped).toHaveCount(1);
    await expect(pane).toHaveAttribute(recoveryPhase, 'starting');
    const duringRecovery = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: 'text:submitted during recovery' });
    if (!duringRecovery.ok) throw new Error(duringRecovery.error);
    await page.evaluate(({ tabId, inputMessage }) => {
      const { agent } = window.shelfApi;
      Reflect.set(window, 'testStopRecoveryControls', Promise.all([
        agent.configure(tabId, { requestId: 'during-stop-recovery', key: 'model', value: 'fake-model-pro' }),
        agent.send(tabId, { inputMessage }),
        agent.stop(tabId, true),
      ]));
    }, { tabId, inputMessage: duringRecovery.message });
    await fs.promises.writeFile(successGate, '');
    const [config, submission, joinedStop] = await page.evaluate(() => Reflect.get(window, 'testStopRecoveryControls'));
    expect(config.state).toBe('confirmed');
    expect(submission).toEqual({ ok: true });
    expect(joinedStop).toBe(true);
    await expect(messages.locator('.agent-msg-reply', { hasText: 'submitted during recovery' })).toHaveCount(1);
    await expect(status).toHaveText('idle');
    await expect(pane.getByText('Preparing connection. Message not sent.')).toHaveCount(0);
    await expect(stopped).toHaveCount(1);
    await input.press('Enter');
    await expect(messages.locator('.agent-msg-reply').last()).toHaveText('directly after stop');
    await expect(status).toHaveText('idle');

    const failureGate = path.join(userDataDir, 'stop-recovery-failure');
    const buttonConfirmation = path.join(userDataDir, 'button-stop-confirmation');
    await startBusyTurn('second operation started', failureGate, buttonConfirmation, true);
    await stopWithDraft('text:after changing model', 'button', 'mouse', buttonConfirmation, 1);
    await expect.poll(() => fs.existsSync(failureGate + FAKE_STOP.WAITING_SUFFIX)).toBe(true);
    await expect(stopped).toHaveCount(2);
    await expect(pane).toHaveAttribute(recoveryPhase, 'starting');
    const failedInput = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content: 'text:must not run' });
    if (!failedInput.ok) throw new Error(failedInput.error);
    await page.evaluate(({ tabId, inputMessage }) => {
      Reflect.set(window, 'testStopRecoverySend', window.shelfApi.agent.send(tabId, { inputMessage }));
    },
    { tabId, inputMessage: failedInput.message });
    await fs.promises.writeFile(failureGate, '');
    const rejected = await page.evaluate(() => Reflect.get(window, 'testStopRecoverySend'));
    expect(rejected).toMatchObject({ ok: false, error: { message: 'Fake Codex thread recovery failed' } });
    const recoveryFailed = pane.getByRole('alert').filter({ hasText: 'Could not restore agent connection' });
    const recoveryReason = recoveryFailed.getByText('Fake Codex thread recovery failed');
    await expect(recoveryReason).toBeVisible();
    await expect.soft(recoveryReason).toHaveCSS('font-size', '12px');
    await expect(recoveryReason).toHaveCSS('color', 'rgb(229, 192, 123)');
    await expect(status).toHaveText('unavailable');
    await reconnect.click();
    await expect(pane.getByRole('status').getByText('Reconnecting…')).toBeVisible();
    await expect(status).toHaveText('idle');
    await expect(stopped).toHaveCount(2);
    await expect(input).toHaveValue('text:after changing model');
    const model = pane.locator('.agent-status-seg.agent-status-interactive', { hasText: 'fake-model-pro' });
    await model.click();
    await pane.getByRole('button', { name: 'fake-model', exact: true }).click();
    await expect(pane.locator('.agent-status-seg.agent-status-interactive', { hasText: 'fake-model' })).toHaveText('fake-model');
    await input.press('Enter');
    await expect(messages.locator('.agent-msg-reply')).toHaveText([
      'conversation before stop', 'idle draft', 'first operation started', 'submitted during recovery', 'directly after stop',
      'second operation started', 'after changing model',
    ]);
    await expect(page.locator('.tab-bar .tab', { hasText: OFFICIAL_LABEL })).toHaveCount(1);
    const reopened = await disconnectAndReconnect(shell);
    const reopenedPane = reopened.locator('.agent-view:visible');
    await expect(reopenedPane.locator('.agent-messages').getByText('Stopped by user', { exact: true })).toHaveCount(2);
  });

  test('project startup list opens a Codex official tab and runs normal agent controls', async ({ shelfApp: { page: shell, userDataDir } }) => {
    await setupProject(shell);
    await setCodexDefault(shell, userDataDir);
    let page = await disconnectAndReconnect(shell);
    await expect(page.locator('.tab-bar .tab', { hasText: 'Codex' })).toHaveCount(1);
    await expect(page.locator('.agent-status-bar:visible')).toContainText('Codex');

    await sendAgentPrompt(page, 'text:official-default');
    await expect(page.locator('.agent-messages:visible')).toContainText('official-default', { timeout: 8_000 });
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });

    await sendAgentPrompt(page, 'auth_required');
    const pane = page.locator('.agent-auth-pane:visible');
    await expect(pane).toBeVisible({ timeout: 5_000 });
    await pane.locator('.agent-reset-btn', { hasText: 'Log in' }).click();
    await expect(pane.locator('.agent-auth-code')).toHaveText('FAKE-CODE', { timeout: 5_000 });
    const urlPopup = await globalRequestPanel(shell, '.external-url-intent-overlay');
    await expect(urlPopup).toBeVisible({ timeout: 5_000 });
    await urlPopup.locator('.agent-perm-option', { hasText: 'Cancel' }).click();
    await modalDismissed(urlPopup);
    await pane.locator('.agent-reset-btn', { hasText: 'Cancel' }).click();
    await expect(pane.locator('.agent-reset-btn', { hasText: 'Log in' })).toBeVisible({ timeout: 5_000 });

    // Cancel leaves the auth pane open by design. Reconnect through the persisted
    // project default to continue exercising the same temporary provider id.
    page = await disconnectAndReconnect(shell);

    await sendAgentPrompt(page, 'delay:5000|text:should-stop');
    await expect(page.locator('.agent-loading')).toBeVisible({ timeout: 5_000 });
    await page.locator('.agent-textarea:visible').focus();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });

    await sendAgentPrompt(page, 'text:before-reload');
    await expect(page.locator('.agent-messages:visible')).toContainText('before-reload', { timeout: 8_000 });
    await shell.locator('.right-tab-btn', { hasText: 'Skills' }).click();
    await shell.locator('.skills-view .notes-new-btn').click();
    await expect(page.locator('.agent-msg-system', { hasText: 'Skills reloaded' }))
      .toBeVisible({ timeout: 8_000 });
  });

  test('canonical Codex persists only the canonical session key', async ({ shelfApp: { page: shell, userDataDir } }) => {
    const page = await setupProject(shell);

    await openAgentTab(page, OFFICIAL_MENU_LABEL);

    await sendAgentPrompt(page, 'text:official-isolated');
    await expect(page.locator('.agent-messages:visible')).toContainText('official-isolated', { timeout: 8_000 });

    await expect.poll(async () => {
      const projects = await readProjects(userDataDir);
      return Object.values(projects[0]?.agentViews ?? {}).map((view: any) => view.provider).sort();
    }).toEqual([CODEX_PROVIDER]);

    const projects = await readProjects(userDataDir);
    expect(Object.keys(projects[0].agentViews)).toHaveLength(1);
  });

  test('Codex web searches render as bodyless fold cards', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page, OFFICIAL_MENU_LABEL);

    await sendAgentPrompt(page, 'websearch:Codex app server protocol');

    const card = page.locator('.agent-msg-fold:has(.fold-label:has-text("Web search")):visible').last();
    await expect(card).toBeVisible({ timeout: 5_000 });
    await expect(card.locator('.fold-subtitle')).toHaveText('Codex app server protocol');
    await expect(card.locator('.fold-body')).toHaveCount(0);
  });
});

async function setDiffDisplay(page: Page, mode: 'collapsed' | 'expanded') {
  await stubLocalFonts(page);
  await page.keyboard.press(`${modifier}+,`);
  const settings = await shelfModalPanel(page, 'settings', '.settings-panel');
  await expect(settings).toBeVisible();
  await settings.getByRole('tab', { name: 'Agent', exact: true }).click();
  await settings.locator('.settings-group').filter({ has: settings.page().locator('.settings-label', { hasText: /^Markdown$/ }) }).locator('select').selectOption('expanded');
  await settings.locator('.settings-group').filter({ has: settings.page().locator('.settings-label', { hasText: /^File Diff$/ }) }).locator('select').selectOption(mode);
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(settings);
}

function fileCard(page: Page, file: string) {
  return page.locator('.agent-msg-fold:visible').filter({ has: page.locator('.fold-subtitle, .fold-command-text').filter({ hasText: new RegExp(`^${file.replaceAll('.', '\\.')}$`) }) }).last();
}

test.describe('Codex file changes use File Diff display settings', () => {
  test('Copilot command descriptions stay in headers while full details survive copy and history', async ({ shelfApp: { app, page: shell } }) => {
    let page = await setupProject(shell);
    const panel = await openProjectEdit(shell);
    await panel.locator('.default-tab-add', { hasText: 'Add Agent' }).click();
    const agentRow = panel.locator('.default-tab-row', { has: panel.page().locator('.default-tab-kind-agent') });
    await agentRow.locator('.default-tab-provider').selectOption(CODEX_PROVIDER);
    await agentRow.locator('.default-tab-name').fill(OFFICIAL_LABEL);
    await panel.locator('.project-edit-footer .conn-btn-next').click();
    await modalDismissed(panel);
    page = await disconnectAndReconnect(shell);
    await sendAgentPrompt(page, FAKE_FILE_CHANGES.COPILOT_COMMAND);
    const card = (description: string) => page.locator('.agent-msg-fold:visible')
      .filter({ has: page.locator('.fold-subtitle', { hasText: description }) });
    const empty = () => card('建立目錄');
    const tool = () => card('查詢現有待辦');
    await tool().locator('.fold-header').click();
    await expect(tool().locator('.fold-header')).toContainText('查詢現有待辦');
    await expect(tool().locator('.fold-command-text')).toHaveCount(0);
    await expect(tool().locator('.fold-body-code')).toHaveText('4 row(s) returned');
    await expect(tool().getByRole('button', { name: 'Copy details', exact: true })).toHaveCount(0);
    await tool().getByRole('button', { name: 'Copy output', exact: true }).click();
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('4 row(s) returned');
    await expect(empty().locator('.fold-label')).toHaveText('Command');
    await empty().locator('.fold-header').click();
    await expect(empty().locator('.fold-header')).toContainText('建立目錄');
    await expect(empty().locator('.fold-command-text')).toHaveText('mkdir "a b"');
    await expect(empty().locator('.fold-body-code')).toHaveCount(0);
    await empty().getByRole('button', { name: 'Copy details', exact: true }).click();
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('mkdir "a b"');
    const output = card('讀取位置');
    await output.locator('.fold-header').click();
    await expect(output.locator('.fold-command-text')).toHaveText('pwd');
    await expect(output.locator('.fold-body-code')).toHaveText('/fixture/project');
    const fallback = card('沒有命令資料');
    await fallback.locator('.fold-header').click();
    await expect(fallback.locator('.fold-command-text')).toHaveCount(0);
    await expect(fallback.locator('.fold-body-code')).toHaveText('raw output');
    const failed = () => card('失敗命令');
    await expect(failed().locator('.fold-error-banner')).toBeVisible();
    await expect(failed().locator('.fold-command-text')).toHaveText('false');
    await failed().locator('.fold-header').click();
    await expect(failed().locator('.fold-error-banner')).toBeVisible();
    page = await disconnectAndReconnect(shell);
    await tool().locator('.fold-header').click();
    await expect(tool().locator('.fold-header')).toContainText('查詢現有待辦');
    await expect(tool().locator('.fold-command-text')).toHaveCount(0);
    await expect(tool().locator('.fold-body-code')).toHaveText('4 row(s) returned');
    await empty().locator('.fold-header').click();
    await expect(empty().locator('.fold-command-text')).toHaveText('mkdir "a b"');
    await expect(empty().locator('.fold-body-code')).toHaveCount(0);
    await expect(empty().locator('.fold-header')).toContainText('建立目錄');
  });
  test('Copilot structured file cards keep relative paths and content through history', async ({ shelfApp: { page: shell } }) => {
    let page = await setupProject(shell);
    const panel = await openProjectEdit(shell);
    await panel.locator('.default-tab-add', { hasText: 'Add Agent' }).click();
    const agentRow = panel.locator('.default-tab-row', { has: panel.page().locator('.default-tab-kind-agent') });
    await agentRow.locator('.default-tab-provider').selectOption(CODEX_PROVIDER);
    await agentRow.locator('.default-tab-name').fill(OFFICIAL_LABEL);
    await panel.locator('.project-edit-footer .conn-btn-next').click();
    await modalDismissed(panel);
    page = await disconnectAndReconnect(shell);
    await setDiffDisplay(shell, 'collapsed');
    // Fake transport exercises real ACP metadata carry + translator.
    await sendAgentPrompt(page, FAKE_FILE_CHANGES.COPILOT);
    const read = () => fileCard(page, 'read.txt');
    const edit = () => fileCard(page, 'edit.txt');
    await expect(read().locator('.fold-label')).toHaveText('Read file');
    await expect(edit().locator('.fold-label')).toHaveText('Edit file');
    await read().locator('.fold-header').click();
    await expect(read().locator('.fold-body-code')).toHaveText('/fixture/project/read.txt content');
    await edit().locator('.fold-header').click();
    await expect(edit()).toContainText('after');
    page = await disconnectAndReconnect(shell);
    await expect(read().locator('.fold-label')).toHaveText('Read file');
    await expect(edit().locator('.fold-label')).toHaveText('Edit file');
    await read().locator('.fold-header').click();
    await expect(read().locator('.fold-body-code')).toHaveText('/fixture/project/read.txt content');
  });
  test('Claude structured file results update cards and persist actual content', async ({ shelfApp: { page: shell } }) => {
    let page = await setupProject(shell);
    const panel = await openProjectEdit(shell);
    await panel.locator('.default-tab-add', { hasText: 'Add Agent' }).click();
    const agentRow = panel.locator('.default-tab-row', { has: panel.page().locator('.default-tab-kind-agent') });
    await agentRow.locator('.default-tab-provider').selectOption(CODEX_PROVIDER);
    await agentRow.locator('.default-tab-name').fill(OFFICIAL_LABEL);
    await panel.locator('.project-edit-footer .conn-btn-next').click();
    await modalDismissed(panel);
    page = await disconnectAndReconnect(shell);
    await setDiffDisplay(shell, 'collapsed');
    // Fake transport calls the real Claude translator; provider-key routing is unrelated.
    await sendAgentPrompt(page, FAKE_FILE_CHANGES.CLAUDE);
    const created = () => fileCard(page, 'created.txt');
    const updated = () => fileCard(page, 'updated.txt');
    const failed = () => fileCard(page, 'failed.txt');
    await expect(created().locator('.fold-label')).toHaveText('Create file');
    await expect(updated().locator('.fold-label')).toHaveText('Edit file');
    await expect(failed().locator('.fold-label')).toHaveText('Write');
    await expect(failed()).toContainText('permission denied');
    await expect(created().locator('pre')).toHaveCount(0);
    await created().locator('.fold-header').click();
    await expect(created().locator('.fold-body-code')).toHaveText('actual content');
    await updated().locator('.fold-header').click();
    await expect(updated()).toContainText('actual content');
    await expect(updated()).not.toContainText('proposed content');
    page = await disconnectAndReconnect(shell);
    await expect(created().locator('.fold-label')).toHaveText('Create file');
    await created().locator('.fold-header').click();
    await expect(created().locator('.fold-body-code')).toHaveText('actual content');
    await expect(failed()).toContainText('permission denied');
  });
  // A multi-file edit must remain collapsible by file even when a file has
  // several hunks; check the real wire projection and persisted body too.
  test('collapses each file, keeps hunk boundaries and restores all hunks from history', async ({ shelfApp: { page: shell } }) => {
    let page = await setupProject(shell);
    // Reconnect restores configured startup Views, not manually added tabs.
    const panel = await openProjectEdit(shell);
    await panel.locator('.default-tab-add', { hasText: 'Add Agent' }).click();
    const agentRow = panel.locator('.default-tab-row', { has: panel.page().locator('.default-tab-kind-agent') });
    await agentRow.locator('.default-tab-provider').selectOption(CODEX_PROVIDER);
    await agentRow.locator('.default-tab-name').fill(OFFICIAL_LABEL);
    await panel.locator('.project-edit-footer .conn-btn-next').click();
    await modalDismissed(panel);
    page = await disconnectAndReconnect(shell);
    await setDiffDisplay(shell, 'collapsed');
    await sendAgentPrompt(page, FAKE_FILE_CHANGES.SUCCESS);
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
    const cards = () => page.locator('.agent-msg-fold:visible').filter({ has: page.locator('.fold-label', { hasText: /^Edit file$/ }) });
    await expect(cards()).toHaveCount(2);
    await expect(cards().locator('.fold-body')).toHaveCount(0);
    await expect(page.locator('.fold-body-markdown:visible')).toHaveText('Ordinary Markdown stays expanded');

    const a = () => fileCard(page, 'a.ts');
    const b = () => fileCard(page, 'b.ts');
    await a().locator('.fold-header').click();
    await expect(a().locator('.agent-diff-hunk')).toHaveCount(2);
    await expect(a().locator('.agent-diff-hunk-range')).toHaveText(['@@ -2,3 +2,3 @@', '@@ -16,2 +16,3 @@']);
    await expect(a().locator('.agent-diff-hunk').nth(1).locator('.agent-diff-sbs-panel-left .agent-diff-sbs-ln')).toHaveText(['16', '', '17']);
    await expect(a().locator('.agent-diff-hunk').nth(1).locator('.agent-diff-sbs-panel-right .agent-diff-sbs-ln')).toHaveText(['16', '17', '18']);
    await expect(a()).toContainText('inserted');
    await expect(b().locator('.fold-body')).toHaveCount(0);
    await a().locator('.fold-header').click();
    await expect(a().locator('.agent-diff-hunk')).toHaveCount(0);

    await sendAgentPrompt(page, FAKE_FILE_CHANGES.LEGACY);
    await expect(fileCard(page, 'legacy.ts')).toBeVisible();
    page = await disconnectAndReconnect(shell);
    await expect(cards()).toHaveCount(2);
    await expect(cards().locator('.fold-body')).toHaveCount(0);
    await setDiffDisplay(shell, 'expanded');
    await expect(a().locator('.agent-diff-hunk')).toHaveCount(2);
    await expect(b().locator('.agent-diff-hunk')).toHaveCount(1);
    await expect(a()).toContainText('inserted');
    await expect(a().locator('.agent-diff-hunk-range')).toHaveText(['@@ -2,3 +2,3 @@', '@@ -16,2 +16,3 @@']);
    await expect(fileCard(page, 'legacy.ts')).toContainText('legacy after');
    await expect(fileCard(page, 'legacy.ts').locator('.agent-diff-hunk')).toHaveCount(0);
  });

  test('shows operation labels, relative paths, raw content and settled summaries through history', async ({ shelfApp: { page: shell } }) => {
    let page = await setupProject(shell);
    const panel = await openProjectEdit(shell);
    await panel.locator('.default-tab-add', { hasText: 'Add Agent' }).click();
    const agentRow = panel.locator('.default-tab-row', { has: panel.page().locator('.default-tab-kind-agent') });
    await agentRow.locator('.default-tab-provider').selectOption(CODEX_PROVIDER);
    await agentRow.locator('.default-tab-name').fill(OFFICIAL_LABEL);
    await panel.locator('.project-edit-footer .conn-btn-next').click();
    await modalDismissed(panel);
    page = await disconnectAndReconnect(shell);
    await setDiffDisplay(shell, 'collapsed');
    await sendAgentPrompt(page, FAKE_FILE_CHANGES.MIXED);
    const cards = () => page.locator('.agent-msg-fold:visible').filter({ has: page.locator('.fold-label', { hasText: /^(Create|Edit|Delete|Move) file$/ }) });
    await expect(cards()).toHaveCount(7);
    await expect(fileCard(page, 'a.ts').locator('.fold-body')).toHaveCount(0);
    await expect(fileCard(page, 'added.md').locator('.fold-label')).toHaveText('Create file');
    await expect(fileCard(page, 'added.md').locator('pre')).toHaveCount(0);
    await fileCard(page, 'added.md').locator('.fold-header').click();
    await expect(fileCard(page, 'added.md').locator('.fold-body-code')).toHaveText('```\noriginal added content\n```\n');
    await expect(fileCard(page, 'deleted.ts').locator('.fold-label')).toHaveText('Delete file');
    await fileCard(page, 'deleted.ts').locator('.fold-header').click();
    await expect(fileCard(page, 'deleted.ts')).toContainText('deleted content');
    for (const file of ['moved.ts → destination.ts', 'empty.ts']) {
      await expect(fileCard(page, file).locator('.agent-chevron')).toHaveCount(0);
      const summaryHeader = fileCard(page, file).locator('.fold-header');
      await expect(summaryHeader).not.toHaveAttribute('role', 'button');
      const reference = await fileCard(page, 'a.ts').locator('.fold-label').boundingBox();
      const summaryLabel = await fileCard(page, file).locator('.fold-label').boundingBox();
      expect(summaryLabel).not.toBeNull();
      expect(reference).not.toBeNull();
      expect(Math.abs(summaryLabel!.x - reference!.x)).toBeLessThan(1);
      const referenceHeader = await fileCard(page, 'a.ts').locator('.fold-header').boundingBox();
      const summaryBox = await summaryHeader.boundingBox();
      expect(Math.abs(summaryBox!.height - referenceHeader!.height)).toBeLessThan(1);
      await fileCard(page, file).locator('.fold-header').click();
      await expect(fileCard(page, file).locator('.fold-body')).toHaveCount(0);
    }
    await expect(fileCard(page, 'invalid.ts')).toContainText('malformed');
    await expect(fileCard(page, 'invalid.ts')).toContainText('preserved');
    page = await disconnectAndReconnect(shell);
    await expect(cards()).toHaveCount(7);
    for (const file of ['moved.ts → destination.ts', 'empty.ts']) {
      await expect(fileCard(page, file).locator('.agent-chevron')).toHaveCount(0);
      await expect(fileCard(page, file).locator('.fold-error-banner')).toHaveCount(0);
    }
    for (const [scenario, status] of [[FAKE_FILE_CHANGES.FAILED, 'failed'], [FAKE_FILE_CHANGES.DECLINED, 'declined']]) {
      await sendAgentPrompt(page, scenario);
      await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
      for (const path of ['a.ts', 'b.ts']) {
        const card = fileCard(page, path);
        const header = card.locator('.fold-header');
        const diff = card.locator('.fold-body-diff');
        await expect(header).toHaveAttribute('aria-expanded', 'true');
        await expect(diff).toBeVisible();
        await header.press('Enter');
        await expect(diff).toHaveCount(0);
        await expect(card.locator('.fold-error-banner')).toHaveText(`File change ${status}`);
      }
    }
    await expect(cards()).toHaveCount(11);
  });
});
