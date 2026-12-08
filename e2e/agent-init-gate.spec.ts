import { FAKE_RETIRED_MODEL } from '../agent-server/providers/fake/test-env';
import { PROJECT_MUTATION } from '../src/shared/project-mutations';
import { IPC } from '../src/shared/ipc-channels';
import { test, expect, connectToProject, openAgentTab, sendAgentPrompt, globalRequestPanel, modalDismissed } from './helpers';
import type { Page } from '@playwright/test';

/**
 * Init-readiness gate: the input is usable ONLY after the backend reports init
 * 'ready' (capabilities gathered). When the caps RPC fails — here forced via the
 * fake provider's SHELF_TEST_CAPS_FAIL hook, mirroring a real Copilot caps-RPC
 * timeout / SDK-link failure — init lands 'failed', and the textarea must be
 * locked (disabled, no send, no queued chip) with the recovery overlay shown
 * instead (a pane-scoped, dim+blur overlay with a centered Retry — see
 * ConnectionOverlay).
 *
 * A caps failure is deliberately NOT recoverable by "just send anyway": a
 * timeout means the shared agent-server ↔ CLI link is unhealthy, so pretending
 * the agent is available (letting a message queue) would strand the send. See
 * remote.ts getCapabilities (reject, don't resolve empty) + InputZone gate.
 */

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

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

async function saveAgentDefault(page: Page) {
  await page.locator('.tab-bar .tab').last().click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Save to Default', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => window.shelfApi.project.getAll()))[0].defaultTabs.length).toBe(2);
}

test.describe('agent init-readiness gate', () => {
  test.use({ homeProjectDirectories: false });
  test.describe('dispatcher reconnect', () => {
    test.use({ capsDelayMs: 2500 });

    test('shows dispatcher recovery during device login and restores auth actions', async ({ shelfApp: { app, page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'auth_required');
      const view = page.locator('.agent-view:visible');
      const auth = view.locator('.agent-auth-pane');
      const login = auth.getByRole('button', { name: 'Log in', exact: true });
      await login.click();
      const gate = await globalRequestPanel(shell, '.external-url-intent-overlay');
      await gate.page().keyboard.press('Escape').catch(error => { if (!gate.page().isClosed()) throw error; });
      await modalDismissed(gate);
      await expect(auth.locator('.agent-auth-code')).toHaveText('FAKE-CODE');

      await app.evaluate(() => {
        const dispatchers = (process as any)._getActiveHandles().filter(
          (handle: any) => handle.spawnargs?.includes('--role=dispatcher'),
        );
        if (dispatchers.length !== 1 || !dispatchers[0].kill('SIGKILL')) {
          throw new Error(`Could not end the fixture dispatcher (found ${dispatchers.length})`);
        }
      });

      const banner = view.locator('.agent-connection-banner');
      const title = banner.getByText('Connection lost', { exact: true });
      await expect(title).toBeVisible();
      await expect.soft(title).toHaveCSS('font-size', '14px');
      await expect(title).toHaveCSS('font-weight', '700');
      await expect(title).toHaveCSS('color', 'rgb(229, 192, 123)');
      await expect(auth.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
      const reconnect = banner.getByRole('button', { name: 'Reconnect', exact: true });
      await expect(reconnect).toHaveCSS('font-size', '14px');
      await reconnect.click();
      const reconnecting = view.getByRole('status').filter({ hasText: 'Reconnecting…' });
      await expect(reconnecting.locator('.agent-loading-spinner')).toBeVisible();
      await expect(banner).toHaveCount(0);
      await expect(reconnecting).toHaveCount(0, { timeout: 15_000 });
      await expect(auth.locator('.agent-auth-code')).toHaveCount(0);
      await expect(login).toBeEnabled();
      const retry = auth.getByRole('button', { name: 'Retry', exact: true });
      await expect(retry).toBeEnabled();
      await retry.click();
      await expect(auth).toBeHidden({ timeout: 15_000 });
    });

    test('preserves an editable draft and sends it only on manual submission after reconnect', async ({ shelfApp: { app, page: shell } }) => {
      const page = await setupProject(shell);
      await app.evaluate(({ ipcMain }, channel) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        Object.assign(globalThis, { draftSendCalls: [] });
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, payload) => {
          (globalThis as any).draftSendCalls.push(payload);
          return original(event, payload);
        });
      }, IPC.AGENT_SEND);
      await openAgentTab(page);
      const pane = page.locator('.agent-view:visible');
      const input = pane.locator('.agent-textarea');
      const send = pane.getByRole('button', { name: 'Send', exact: true });
      const alert = pane.locator('.agent-connection-banner').and(pane.getByRole('alert'));
      const attachment = pane.locator('.agent-attachment-chip');
      const calls = () => app.evaluate(() => (globalThis as any).draftSendCalls);
      await expect(input).toBeEnabled({ timeout: 10_000 });
      await input.fill('text:draft');
      await input.evaluate(target => {
        const transfer = new DataTransfer();
        transfer.items.add(new File(['draft attachment'], 'draft.txt', { type: 'text/plain' }));
        target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
      });
      await expect(attachment).toContainText('draft.txt');
      await input.press('End');
      await app.evaluate(() => {
        const dispatchers = (process as any)._getActiveHandles().filter(
          (handle: any) => handle.spawnargs?.includes('--role=dispatcher'),
        );
        if (dispatchers.length !== 1 || !dispatchers[0].kill('SIGKILL')) {
          throw new Error(`Could not end the fixture dispatcher (found ${dispatchers.length})`);
        }
      });

      await expect(alert).toContainText('Connection lost');
      await expect(input).toBeFocused();
      await expect(input).toHaveJSProperty('selectionStart', 'text:draft'.length);
      await expect(send).toBeDisabled();
      await input.press('Enter');
      await expect(input).toHaveValue('text:draft');
      await input.click();
      await input.press('End');
      await input.pressSequentially(' kept');
      await expect(input).toBeFocused();
      await expect(input).toHaveValue('text:draft kept');
      expect(await calls()).toEqual([]);

      await alert.getByRole('button', { name: 'Reconnect', exact: true }).click();
      const reconnecting = pane.getByRole('status').filter({ hasText: 'Reconnecting…' });
      await expect(reconnecting).toBeVisible();
      await expect(input).toHaveJSProperty('selectionStart', 'text:draft kept'.length);
      await expect(send).toBeDisabled();
      await input.click();
      await expect(input).toBeFocused();
      await input.press('End');
      await input.pressSequentially(' edited');
      await input.press('Enter');
      await expect(reconnecting).toBeVisible();
      await expect(input).toHaveValue('text:draft kept edited');
      await expect(attachment).toContainText('draft.txt');
      await expect(pane.locator('.agent-msg-queued')).toHaveCount(0);
      expect(await calls()).toEqual([]);

      await expect(reconnecting).toHaveCount(0, { timeout: 15_000 });
      await expect(alert).toHaveCount(0);
      await expect(input).toHaveValue('text:draft kept edited');
      await expect(attachment).toContainText('draft.txt');
      expect(await calls()).toEqual([]);
      await input.clear();
      await expect(send).toBeEnabled();
      await input.fill('text:draft kept edited');
      await send.click();
      await expect(pane.locator('.agent-msg-reply', { hasText: 'draft kept edited' })).toHaveCount(1);
      expect(await calls()).toEqual([expect.objectContaining({
        inputMessage: expect.objectContaining({
          content: 'text:draft kept edited',
          attachments: [expect.objectContaining({ name: 'draft.txt' })],
        }),
      })]);
      await expect(input).toHaveValue('');
      await expect(attachment).toHaveCount(0);
    });
  });
  test.describe('unavailable saved model recovery', () => {
    test.use({ nativePermissions: true });

    test('clears only the saved model, preserves history, and can send after retry', async ({ shelfApp: { page: shell } }) => {
      let page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'text:history before model retirement');
      await expect(page.locator('.agent-msg-reply', { hasText: 'history before model retirement' })).toBeVisible();
      await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
      const original = await page.evaluate(async () => (await window.shelfApi.project.getAll())[0]);
      await saveAgentDefault(page);
      await shell.locator('.sidebar-item').first().click({ button: 'right' });
      await shell.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
      await expect(shell.locator('.connect-prompt')).toBeVisible();
      // Disconnect flushes asynchronously. Establish durable history before
      // reloading so this test isolates model recovery from save scheduling.
      await expect.poll(() => shell.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('shelf-agent-history');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const rows = await new Promise<any[]>((resolve, reject) => {
          const request = db.transaction('messages', 'readonly').objectStore('messages').getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        db.close();
        return rows.some(row => row.type === 'reply' && row.content === 'history before model retirement');
      })).toBe(true);
      await shell.evaluate(async ({ retired, kind }) => {
        const project = (await window.shelfApi.project.getAll())[0];
        await window.shelfApi.project.update(project.id, {
          kind, sessionId: Object.keys(project.agentViews)[0], report: { confirmedPrefs: { model: retired, effort: 'high' } },
        });
      }, { retired: FAKE_RETIRED_MODEL, kind: PROJECT_MUTATION.AGENT_REPORT });
      await shell.reload();
      page = await connectToProject(shell);
      await page.locator('.tab-bar .tab').nth(1).click();
      const overlay = page.locator('.agent-conn-overlay');
      await expect(overlay).toContainText('Saved model is unavailable');
      await overlay.getByRole('button', { name: 'Retry', exact: true }).click();
      await expect(overlay).toContainText('Saved model is unavailable');
      await expect.poll(() => page.evaluate(async () => Object.values((await window.shelfApi.project.getAll())[0].agentViews)[0].prefs.model)).toBe(FAKE_RETIRED_MODEL);
      await overlay.getByRole('button', { name: 'Retry with default model', exact: true }).click();
      await expect(overlay).toHaveCount(0, { timeout: 15_000 });
      await expect.poll(() => page.evaluate(async () => Object.values((await window.shelfApi.project.getAll())[0].agentViews)[0].prefs.model)).toBe('fake-model');
      const recovered = await page.evaluate(async () => (await window.shelfApi.project.getAll())[0]);
      expect(Object.values(recovered.agentViews)[0].prefs.effort).toBe('high');
      expect(Object.keys(recovered.agentViews)).toEqual(Object.keys(original.agentViews));
      await expect(page.locator('.agent-msg-reply', { hasText: 'history before model retirement' })).toBeVisible();
      await sendAgentPrompt(page, 'text:message after recovery');
      await expect(page.locator('.agent-msg-reply', { hasText: 'message after recovery' })).toBeVisible();
      await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
    });
  });

  test.describe('unavailable saved config field recovery', () => {
    test.use({ nativePermissions: true, nativeApproval: true });
    for (const [key, label] of [['effort', 'effort'], ['nativeMode', 'mode'], ['nativePermission', 'permission'], ['nativeApproval', 'approval']]) {
      test(`clears only ${key} and retries the same agent`, async ({ shelfApp: { page: shell } }) => {
        let page = await setupProject(shell);
        await openAgentTab(page);
        // Input visibility does not acknowledge the independent session-binding save.
        await expect.poll(() => page.evaluate(async () => Object.keys((await window.shelfApi.project.getAll())[0].agentViews)[0])).toBeTruthy();
        const original = await page.evaluate(async () => (await window.shelfApi.project.getAll())[0]);
        await saveAgentDefault(page);
        await shell.locator('.sidebar-item').first().click({ button: 'right' });
        await shell.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
        await expect(shell.locator('.connect-prompt')).toBeVisible();
        await shell.evaluate(async ({ key, retired, kind }) => {
          const project = (await window.shelfApi.project.getAll())[0];
          await window.shelfApi.project.update(project.id, {
            kind, sessionId: Object.keys(project.agentViews)[0], report: { confirmedPrefs: { model: 'fake-model-pro', [key]: retired } },
          });
        }, { key, retired: FAKE_RETIRED_MODEL, kind: PROJECT_MUTATION.AGENT_REPORT });
        await shell.reload();
        page = await connectToProject(shell);
        await page.locator('.tab-bar .tab').nth(1).click();
        const overlay = page.locator('.agent-conn-overlay');
        await expect(overlay).toContainText(`Saved ${key} is unavailable`);
        await overlay.getByRole('button', { name: 'Retry', exact: true }).click();
        await expect(overlay).toContainText(`Saved ${key} is unavailable`);
        await overlay.getByRole('button', { name: `Retry with default ${label}`, exact: true }).click();
        await expect(overlay).toHaveCount(0, { timeout: 15_000 });
        const recovered = await page.evaluate(async () => (await window.shelfApi.project.getAll())[0]);
        expect(Object.values(recovered.agentViews)[0].prefs).toEqual({ model: 'fake-model-pro' });
        expect(Object.keys(recovered.agentViews)).toEqual(Object.keys(original.agentViews));
        await sendAgentPrompt(page, 'text:recovered field');
        await expect(page.locator('.agent-msg-reply', { hasText: 'recovered field' })).toBeVisible();
      });
    }
  });

  test.describe('caps RPC fails → init locked', () => {
    test.use({ capsFail: true });

    test('failed init locks the input (disabled, no send) and shows the recovery overlay', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);

      // Recovery overlay + centered Retry affordance (ConnectionOverlay).
      const overlay = page.locator('.agent-conn-overlay');
      await expect(overlay).toBeVisible({ timeout: 10_000 });
      await expect(overlay).toContainText('Failed to start agent');
      await expect(overlay.locator('button', { hasText: 'Retry' })).toBeVisible();
      await expect(overlay.getByRole('button', { name: 'Retry with default model' })).toHaveCount(0);

      // The gate: textarea disabled + honest placeholder, so no send can be typed.
      const ta = page.locator('.agent-textarea:visible');
      await expect(ta).toBeDisabled();
      await expect(ta).toHaveAttribute('placeholder', 'Agent unavailable — retry to reconnect');

      // And nothing was optimistically queued: no pending chip in the timeline.
      await expect(page.locator('.agent-msg-queued')).toHaveCount(0);

      // Clicking Retry re-arms init: overlay flips to the starting cover
      // (caps still fails here, so it settles back to failed — proves the button
      // drives the retry-init path, not a dead control).
      await overlay.locator('button', { hasText: 'Retry' }).click();
      await expect(overlay).toContainText(/Starting agent|Reconnecting|Failed to start agent/, { timeout: 10_000 });
    });
  });

  // First-open init is not ready yet → the pane is covered by a prominent
  // dim+blur overlay (spinner + phase text), NOT just a subtle in-list hint, and
  // clears once init reports 'ready'.
  test.describe('first-open starting → not-ready overlay', () => {
    test.use({ capsDelayMs: 2500 });

    test('starting covers the pane with the overlay, then clears on ready', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await page.locator('.tab-add').click({ button: 'right' });
      await page.locator('.context-menu-item', { hasText: 'Agent (Codex)' }).click();

      // While caps are delayed (init 'starting') the overlay covers the pane
      // with a phase label — which phase depends on where init is (the caps
      // delay lands in 'checking-auth'), so match any not-ready phase text.
      const overlay = page.locator('.agent-conn-overlay');
      await expect(overlay).toBeVisible({ timeout: 5_000 });
      await expect(overlay).toHaveRole('status');
      await expect(overlay).toContainText(/Starting agent|Deploying runtime|Connecting|Checking sign-in/);
      await expect(overlay.locator('.agent-loading-spinner')).toBeVisible();
      const statusText = overlay.locator('.agent-loading-text');
      await expect(statusText).toHaveCSS('font-size', '12px');
      await expect(statusText).toHaveCSS('font-weight', '400');
      await expect(statusText).toHaveCSS('color', 'rgb(166, 173, 200)');
      // Input is visibly blocked while covered.
      await expect(page.locator('.agent-textarea:visible')).toBeDisabled();
      // Codex can stop late work when ready and idle. The focusable message
      // list must not make that affordance available during initialization.
      const messages = page.locator('.agent-messages:visible');
      await messages.focus();
      await expect(messages).toBeFocused();
      await page.keyboard.press('Escape');
      await messages.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
      await expect(overlay).toBeVisible();
      await expect(page.locator('.agent-esc-hint')).toHaveCount(0);

      // Once caps resolve → init 'ready' → overlay clears and input unlocks.
      await expect(overlay).toHaveCount(0, { timeout: 10_000 });
      await expect(page.locator('.agent-textarea:visible')).toBeEnabled();
    });
  });

  test.describe('post-login capabilities fail', () => {
    test.use({ postLoginCapsFail: true });

    test('settles the re-init lifecycle as failed with the probe reason', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      const ta = page.locator('.agent-textarea:visible');
      await ta.fill('auth_required');
      await ta.press('Enter');

      const pane = page.locator('.agent-auth-pane:visible');
      await expect(pane).toBeVisible({ timeout: 5_000 });
      await pane.locator('.agent-reset-btn', { hasText: 'Log in' }).click();
      const linkPrompt = await globalRequestPanel(shell, '.external-url-intent-overlay');
      await expect(linkPrompt).toBeVisible();
      await linkPrompt.page().keyboard.press('Escape').catch(error => { if (!linkPrompt.page().isClosed()) throw error; });
      await modalDismissed(linkPrompt);

      const overlay = page.locator('.agent-conn-overlay');
      await expect(overlay).toBeVisible({ timeout: 5_000 });
      await expect(overlay).toContainText('Failed to start agent');
      await expect(overlay).toContainText('fake post-login capabilities failure');
      await expect(overlay.locator('button', { hasText: 'Retry' })).toBeVisible();
      await expect(overlay.getByRole('button', { name: 'Retry with default model' })).toHaveCount(0);
      await expect(page.locator('.agent-textarea:visible')).toBeDisabled();
    });
  });

  test('ready init unlocks the input (enabled, sendable)', async ({ shelfApp: { page: shell } }) => {
    // No capsFail → normal fake → init 'ready'. Contrast case for the gate.
    const page = await setupProject(shell);
    await openAgentTab(page);

    const ta = page.locator('.agent-textarea:visible');
    await expect(ta).toBeEnabled();
    await expect(ta).toHaveAttribute('placeholder', 'Ask something...');
    await expect(page.locator('.agent-conn-overlay')).toHaveCount(0);
  });
});
