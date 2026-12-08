import { connectToProject, expect, readActiveTerminalText, test, globalRequestPanel, modalDismissed } from './helpers';
import type { ElectronApplication } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { LINK_OPEN } from '../src/shared/link-open-intent';
import { IPC } from '../src/shared/ipc-channels';

test.use({ homeProjectDirectories: false });

type IntentInput = {
  url: string;
  reason: string;
  source: { kind: 'app-window' };
};

type ResolveProbe = {
  submissions: { requestId: string; decision: string }[];
  release?: () => void;
};

type ResolveProbeGlobal = typeof globalThis & { externalUrlResolveProbe: ResolveProbe };

async function requestIntent(app: ElectronApplication, input: IntentInput) {
  await app.evaluate((_electron: unknown, value: IntentInput) => {
    const testGlobal = globalThis as typeof globalThis & {
      __shelfTestRequestExternalUrlIntent?: (request: IntentInput) => Promise<string>;
      __shelfTestExternalUrlResults?: string[];
    };
    if (!testGlobal.__shelfTestRequestExternalUrlIntent) throw new Error('External URL test hook unavailable');
    testGlobal.__shelfTestExternalUrlResults ??= [];
    void testGlobal.__shelfTestRequestExternalUrlIntent(value).then((decision) => {
      testGlobal.__shelfTestExternalUrlResults!.push(decision);
    });
  }, input);
}

for (const firstDecision of ['open', 'copy', 'cancel'] as const) {
  test(`held keys cannot confirm the next external URL after ${firstDecision}`, async ({ shelfApp: { app, page } }) => {
    await app.evaluate(({ ipcMain, shell }, channel) => {
      shell.openExternal = async () => {};
      const handlers = (ipcMain as any)._invokeHandlers;
      const original = handlers.get(channel);
      const probe: ResolveProbe = { submissions: [] };
      (globalThis as ResolveProbeGlobal).externalUrlResolveProbe = probe;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, payload) => {
        probe.submissions.push(payload);
        if (probe.submissions.length === 1) {
          await new Promise<void>(resolve => { probe.release = resolve; });
        }
        return original(event, payload);
      });
    }, IPC.EXTERNAL_URL_INTENT_RESOLVE);
    const submissions = () => app.evaluate(() =>
      (globalThis as ResolveProbeGlobal).externalUrlResolveProbe.submissions);
    const firstUrl = 'https://first.example.invalid/';
    const nextUrl = 'https://next.example.invalid/';
    await requestIntent(app, { url: firstUrl, reason: 'First in queue', source: { kind: 'app-window' } });
    await requestIntent(app, { url: nextUrl, reason: 'Next in queue', source: { kind: 'app-window' } });

    const popup = await globalRequestPanel(page, '.external-url-intent-overlay');
    const url = popup.locator('.external-url-intent-url');
    const copy = popup.locator('.agent-perm-option', { hasText: 'Copy URL' });
    await expect(url).toHaveText(firstUrl);
    const dialog = popup.getByRole('dialog', { name: 'External link requested' });
    await expect(dialog).toBeFocused();
    const clickPoint = (await copy.boundingBox())!;
    if (firstDecision === 'open') await popup.page().keyboard.press('ArrowDown');
    if (firstDecision === 'cancel') {
      await popup.locator('.agent-perm-option', { hasText: 'Cancel' }).click();
    }

    await popup.page().keyboard.down('Enter');
    await popup.page().keyboard.down('Space');
    try {
      await expect(popup).toHaveClass(/is-resolving/);
      await expect.poll(async () => (await submissions()).map(entry => entry.decision)).toEqual([firstDecision]);
      await popup.page().keyboard.down('Enter');
      await popup.page().keyboard.down('Space');
      await popup.page().mouse.click(clickPoint.x + clickPoint.width / 2, clickPoint.y + clickPoint.height / 2);
      await expect(url).toHaveText(firstUrl);
      expect(await submissions()).toHaveLength(1);
      await app.evaluate(() => (globalThis as ResolveProbeGlobal).externalUrlResolveProbe.release!());
      await expect(url).toHaveText(nextUrl);
      await expect(copy).toHaveClass(/selected/);
      await expect(dialog).toBeFocused();
      await popup.page().keyboard.down('Space');
      await popup.page().keyboard.down('Enter');
    } finally {
      await popup.page().keyboard.up('Space');
      await popup.page().keyboard.up('Enter');
    }
    await expect(url).toHaveText(nextUrl);
    expect(await submissions()).toHaveLength(1);
    await popup.page().keyboard.press('Enter');
    await modalDismissed(popup);
    const resolutions = await submissions();
    expect(resolutions.map(entry => entry.decision)).toEqual([firstDecision, 'copy']);
    expect(resolutions[0].requestId).not.toBe(resolutions[1].requestId);
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(nextUrl);
  });
}

test('a fresh confirmation retries an external URL after an open error', async ({ shelfApp: { app, page } }) => {
  await app.evaluate(({ shell }) => {
    let attempts = 0;
    shell.openExternal = async () => {
      if (++attempts === 1) throw new Error('Test default app unavailable');
    };
  });
  const firstUrl = 'https://retry.example.invalid/';
  const queuedUrl = 'https://queued.example.invalid/';
  await requestIntent(app, { url: firstUrl, reason: 'Retry this request', source: { kind: 'app-window' } });
  await requestIntent(app, { url: queuedUrl, reason: 'Wait for the retry', source: { kind: 'app-window' } });
  const popup = await globalRequestPanel(page, '.external-url-intent-overlay');
  const url = popup.locator('.external-url-intent-url');
  await expect(url).toHaveText(firstUrl);
  await popup.page().keyboard.press('ArrowDown');
  await popup.page().keyboard.down('Enter');
  try {
    await expect(popup.locator('.external-url-intent-error')).toContainText('Test default app unavailable');
    await expect(popup).not.toHaveClass(/is-resolving/);
    await expect(popup.locator('.agent-perm-option.selected')).toContainText('Open with default app');
    await popup.page().keyboard.down('Enter');
  } finally {
    await popup.page().keyboard.up('Enter');
  }
  await expect(url).toHaveText(firstUrl);
  await popup.page().keyboard.press('Enter');
  await expect(url).toHaveText(queuedUrl);
  await popup.page().keyboard.press('Escape');
  await modalDismissed(popup);
});

test('external URL popup defaults to copy and supports cancel/open decisions', async ({ shelfApp: { app, page, userDataDir } }) => {
  await app.evaluate(({ shell, clipboard }) => {
    const testGlobal = globalThis as typeof globalThis & { __shelfTestOpenedUrls?: string[] };
    testGlobal.__shelfTestOpenedUrls = [];
    clipboard.clear();
    shell.openExternal = async (url: string) => {
      testGlobal.__shelfTestOpenedUrls!.push(url);
    };
  });

  const copyUrl = 'https://login.example.com/oauth/authorize?state=exact-private-state';
  await requestIntent(app, { url: copyUrl, reason: 'Sign in to Example', source: { kind: 'app-window' } });

  let popup = await globalRequestPanel(page, '.external-url-intent-overlay');
  await expect(popup).toBeVisible();
  await expect(popup.locator('.external-url-intent-source')).toHaveText('Requested by: Shelf app window');
  await expect(popup.locator('.external-url-intent-destination')).toHaveText('https://login.example.com');
  await expect(popup.locator('.external-url-intent-url')).toHaveText(copyUrl);
  await expect(popup.locator('.agent-perm-option')).toHaveCount(3);
  await expect(popup.locator('.agent-perm-option').nth(0)).toHaveClass(/selected/);
  await expect(popup.locator('.agent-perm-option').nth(0)).toContainText('Copy URL');
  await expect(popup.locator('.agent-perm-option').nth(1)).toContainText('Open with default app');
  await expect(popup.locator('.agent-perm-option').nth(2)).toContainText('Cancel');

  await page.keyboard.press('Enter');
  await modalDismissed(popup);
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(copyUrl);

  await requestIntent(app, {
    url: 'mailto:support@example.com?subject=Private',
    reason: 'Contact support',
    source: { kind: 'app-window' },
  });
  popup = await globalRequestPanel(page, '.external-url-intent-overlay');
  await expect(popup.locator('.external-url-intent-destination')).toHaveText('support@example.com');
  await page.keyboard.press('Escape');
  await modalDismissed(popup);

  const openUrl = 'https://docs.example.com/start?token=exact-private-token';
  await requestIntent(app, { url: openUrl, reason: 'Open documentation', source: { kind: 'app-window' } });
  popup = await globalRequestPanel(page, '.external-url-intent-overlay');
  await expect(popup).toBeVisible();
  await popup.locator('.agent-perm-option', { hasText: 'Open with default app' }).click();
  await modalDismissed(popup);

  await expect.poll(() => app.evaluate(() => (
    (globalThis as typeof globalThis & { __shelfTestExternalUrlResults?: string[] })
      .__shelfTestExternalUrlResults
  ))).toEqual(['copy', 'cancel', 'open']);
  expect(await app.evaluate(() => (
    (globalThis as typeof globalThis & { __shelfTestOpenedUrls?: string[] }).__shelfTestOpenedUrls
  ))).toEqual([openUrl]);

  const cwd = path.join(userDataDir, 'terminal-project');
  fs.mkdirSync(cwd);
  await page.evaluate(cwd => window.shelfApi.project.add({ name: 'URL Terminal', cwd, connection: { type: 'local' }, maxTabs: 5 }), cwd);
  await page.reload();
  await page.locator('.sidebar-item', { hasText: 'URL Terminal' }).click();
  const project = await connectToProject(page);
  await expect(project.locator('.tab-bar .tab')).toHaveCount(1);
  await expect(project.locator('.terminal-loading')).toBeHidden({ timeout: 5_000 });

  const rendererLink = 'https://renderer.example.com/path?state=exact-renderer-state';
  await page.evaluate(({ url, attr }) => {
    const anchor = document.createElement('a');
    anchor.id = 'external-url-e2e-link';
    anchor.href = url;
    anchor.target = '_blank';
    anchor.setAttribute(attr, 'external');
    anchor.textContent = 'External URL E2E link';
    document.body.appendChild(anchor);
  }, { url: rendererLink, attr: LINK_OPEN.destinationAttribute });
  await page.locator('#external-url-e2e-link').click();
  popup = await globalRequestPanel(page, '.external-url-intent-overlay');

  await expect(popup).toBeVisible();
  await expect(popup.locator('.external-url-intent-source')).toContainText('Requested by: Shelf app window');
  await expect(popup.locator('.external-url-intent-url')).toHaveText(rendererLink);
  await popup.locator('.agent-perm-option', { hasText: 'Cancel' }).click();
  await modalDismissed(popup);

  const terminalUrl = 'https://terminal.example.com/oauth?state=exact-terminal-state';
  await project.locator('.terminal-container:visible .xterm-screen').click({ force: true });
  await project.keyboard.type(`"$BROWSER" '${terminalUrl}'\n`);

  popup = await globalRequestPanel(page, '.external-url-intent-overlay');
  await expect(popup.locator('.external-url-intent-source')).toContainText('Requested by: URL Terminal /');
  await expect(popup.locator('.external-url-intent-url')).toHaveText(terminalUrl);
  await popup.page().keyboard.press('Enter').catch(error => { if (!popup.page().isClosed()) throw error; });
  await modalDismissed(popup);
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(terminalUrl);
  await expect.poll(async () => readActiveTerminalText(project)).not.toContain('6973;external-url;1;');
});
