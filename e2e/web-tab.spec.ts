import { openAttentionAuthorization, stubFocusedShelfWindow } from './helpers';
import { shelfModalPanel, test, expect, connectToProject, selectTheme, stubLocalFonts, openAgentTab, sendAgentPrompt, stubNativeConfirmation, selectFolderFromPicker, globalRequestPanel, modalDismissed } from './helpers';
import type { ElectronApplication, Page } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { WEB_SESSION_PARTITION } from '../src/shared/web-session';
import { DOCUMENT_SOURCE, LINK_OPEN } from '../src/shared/link-open-intent';

function guestUrl(app: ElectronApplication) {
  return app.evaluate(({ webContents }) => {
    const guest = webContents.getAllWebContents().find(contents => contents.getType() === 'webview');
    return guest && !guest.isLoading() ? guest.getURL() : undefined;
  });
}

async function enterUrl(page: Page, url: string) {
  const address = page.locator('.web-tab-address:visible');
  await address.fill(url);
  await address.press('Enter');
}

test.describe('local Web navigation feedback', () => {
  test.use({ homeProjectDirectories: false });
  let baseUrl: string;
  let firstHits = 0;
  let slowRequests = 0;
  let slowCloses = 0;
  const reloadHits = new Map<string, number>();
  const server = createServer((request, response) => {
    if (request.url === '/slow') {
      slowRequests++;
      response.once('close', () => { slowCloses++; });
      return;
    }
    if (request.url?.startsWith('/fail/')) {
      request.socket.destroy();
      return;
    }
    if (request.url === '/first') firstHits++;
    if (request.url?.startsWith('/shortcut/')) {
      reloadHits.set(request.url, (reloadHits.get(request.url) ?? 0) + 1);
    }
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    if (request.url === '/dashboard') {
      response.end('<title>ArgoCD Dashboard</title><a href="#section">Details</a>');
      return;
    }
    response.end(request.url === '/tab-focus'
      ? '<main><input id="first" aria-label="First field"><input id="second" aria-label="Second field"></main>'
      : '<main id="section"><a href="#section">Local Web test</a></main>');
  });

  test('uses HTML titles until a Web tab is manually renamed', async ({ shelfApp: { app, page: shell } }) => {
    const page = pages.get(shell)!;
    const tab = page.locator('.tab-bar .tab.active');
    const label = tab.locator('.tab-label');
    const url = baseUrl + '/dashboard';
    await enterUrl(page, url);
    await expect(label).toHaveText('ArgoCD Dashboard');

    const runInGuest = (script: string) => app.evaluate(({ webContents }, script) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getType() === 'webview');
      if (!guest) throw new Error('Expected Web tab guest');
      return guest.executeJavaScript(script);
    }, script);

    await runInGuest("location.hash = 'section'");
    await expect(page.locator('.web-tab-address:visible')).toHaveValue(url + '#section');
    await expect(label).toHaveText('ArgoCD Dashboard');
    await runInGuest("document.title = 'ArgoCD Applications'");
    await expect(label).toHaveText('ArgoCD Applications');

    await label.dblclick();
    const name = tab.getByRole('textbox', { name: 'Tab name' });
    await name.fill('Deployment console');
    await name.press('Enter');
    const webview = page.locator('webview:visible');
    await webview.evaluate(element => {
      element.addEventListener('page-title-updated', event => {
        element.setAttribute('data-observed-title', (event as Event & { title: string }).title);
      }, { once: true });
    });
    await runInGuest("document.title = 'ArgoCD Settings'");
    await expect(webview).toHaveAttribute('data-observed-title', 'ArgoCD Settings');
    await expect(label).toHaveText('Deployment console');
  });

  test.beforeAll(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test.afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const pages = new WeakMap<Page, Page>();
  test.beforeEach(async ({ shelfApp: { app, page, userDataDir } }) => {
    await page.evaluate(cwd => window.shelfApi.project.add({
      name: 'Local Web test', cwd, connection: { type: 'local' }, maxTabs: 5,
    }), userDataDir);
    await page.reload();
    await page.locator('.sidebar-item', { hasText: 'Local Web test' }).click();
    const project = await connectToProject(page);
    pages.set(page, project);
    await openWebTab(project);
    await expect.poll(() => guestUrl(app)).toBe('about:blank');
  });

  for (const input of ['relative path', 'file URL'] as const) {
    test(`opens Markdown from a ${input} and replaces the blank Web tab`, async ({ shelfApp: { app, page: shell, userDataDir } }) => {
      const page = pages.get(shell)!;
      const filename = input === 'relative path' ? 'README.md' : 'outside 100%.md';
      const outside = input === 'file URL' ? fs.mkdtempSync(path.join(path.dirname(userDataDir), 'shelf-doc-')) : undefined;
      const file = path.join(outside ?? userDataDir, filename);
      fs.writeFileSync(file, '# Address bar Markdown');
      try {
        const tabs = page.locator('.tab-bar .tab');
        const count = await tabs.count();
        await enterUrl(page, input === 'relative path' ? `${filename}:1` : pathToFileURL(file).href);
        await expect(page.locator('webview:visible')).toHaveAttribute('partition', /^shelf-document-/);
        await expect(tabs).toHaveCount(count);
        await expect(tabs.filter({ hasText: filename })).toHaveClass(/\bactive\b/);
        await expect.poll(() => app.evaluate(async ({ webContents }) => {
          const guest = webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().startsWith('shelf-document:'));
          return guest?.executeJavaScript("document.querySelector('h1')?.textContent");
        })).toBe('Address bar Markdown');
      } finally {
        if (outside) fs.rmSync(outside, { recursive: true });
      }
    });
  }

  test('reports missing and unsupported files in the Web tab', async ({ shelfApp: { app, page: shell } }) => {
    const page = pages.get(shell)!;
    const alert = page.locator('.web-tab-error-message:visible');
    await enterUrl(page, './missing.md');
    await expect(alert).toContainText('missing.md');
    await expect.poll(() => guestUrl(app)).toBe('about:blank');
    await enterUrl(page, './image.png');
    await expect(alert).toHaveText('Only HTML and Markdown can open in a document Web tab');
    await expect.poll(() => guestUrl(app)).toBe('about:blank');
  });

  test('opens a document beside a loaded Web tab', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
    const page = pages.get(shell)!;
    fs.writeFileSync(path.join(userDataDir, 'draft%20.html'), '<title>Internal Draft Title</title><h1>Draft</h1>');
    const url = baseUrl + '/first';
    await enterUrl(page, url);
    await expect.poll(() => guestUrl(app)).toBe(url);
    const tabs = page.locator('.tab-bar .tab');
    const count = await tabs.count();
    await openWebTab(page);
    await tabs.nth(count - 1).locator('.tab-activate').click();
    await enterUrl(page, 'draft%20.html');
    const document = tabs.nth(count);
    await expect(document).toContainText('draft%20.html');
    await expect(page.locator('webview:visible')).toHaveAttribute('partition', /^shelf-document-/);
    await expect(tabs).toHaveCount(count + 2);
    await expect.poll(() => app.evaluate(({ webContents }) =>
      webContents.getAllWebContents().find(item => item.getURL().startsWith('shelf-document:'))?.getTitle(),
    )).toBe('Internal Draft Title');
    await expect(document.locator('.tab-label')).toHaveText('draft%20.html');
    await document.locator('.tab-close').click();
    await expect(page.locator('.web-tab-address:visible')).toHaveValue(url);
  });

  test('reflects history availability for documents and fragments', async ({ shelfApp: { app, page: shell } }) => {
    const page = pages.get(shell)!;
    const toolbar = page.locator('.web-tab-toolbar');
    const back = toolbar.getByTitle('Back', { exact: true });
    const forward = toolbar.getByTitle('Forward', { exact: true });
    const address = toolbar.getByRole('textbox');
    await expect.soft(back).toBeDisabled({ timeout: 1000 });
    await expect.soft(forward).toBeDisabled({ timeout: 1000 });

    const first = `${baseUrl}/first`;
    const second = `${baseUrl}/second`;
    await enterUrl(page, first);
    await expect.poll(() => guestUrl(app)).toBe(first);
    await enterUrl(page, second);
    await expect.poll(() => guestUrl(app)).toBe(second);
    await expect(back).toBeEnabled();
    await expect.soft(forward).toBeDisabled({ timeout: 1000 });
    await back.click();
    await expect(address).toHaveValue(first);
    await expect(forward).toBeEnabled();
    await forward.click();
    await expect(address).toHaveValue(second);

    const readingHandles = await app.evaluate(async ({ webContents }) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getType() === 'webview');
      if (!guest) throw new Error('Expected Web tab guest');
      const handles = await guest.executeJavaScript("document.querySelectorAll('.reading-width-handle').length");
      guest.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x: 20, y: 15 });
      guest.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: 20, y: 15 });
      return handles;
    });
    expect(readingHandles).toBe(0);
    await expect(address).toHaveValue(`${second}#section`);
    await expect.soft(forward).toBeDisabled({ timeout: 1000 });
    await back.click();
    await expect(address).toHaveValue(second);
    await forward.click();
    await expect(address).toHaveValue(`${second}#section`);
  });

  test('Settings blocks guest input and restores its draft and caret', async ({ shelfApp: { app, page: shell } }) => {
    const page = pages.get(shell)!;
    const url = baseUrl + '/tab-focus';
    await enterUrl(page, url);
    await expect.poll(() => guestUrl(app)).toBe(url);
    const guest = await app.evaluateHandle(({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find(wc => wc.getType() === 'webview' && wc.getURL() === url);
      if (!contents) throw new Error('Expected Web tab guest');
      return contents;
    }, url);
    const webview = (await page.locator('webview:visible').boundingBox())!;
    const field = await guest.evaluate(contents => contents.executeJavaScript(`(() => {
      const field = document.querySelector('#first');
      field.value = 'guest draft';
      const { x, y, width, height } = field.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    })()`));
    const x = webview.x + field.x;
    const y = webview.y + field.y;
    await page.mouse.click(x, y);
    await expect.poll(() => guest.evaluate(contents => contents.executeJavaScript('document.hasFocus() && document.activeElement.id'))).toBe('first');
    await guest.evaluate(contents => contents.executeJavaScript(`(() => {
      document.querySelector('#first').setSelectionRange(3, 3);
      window.backgroundInput = [];
      for (const type of ['keydown', 'keyup', 'beforeinput', 'input', 'mousemove', 'mousedown', 'mouseup', 'click']) {
        document.addEventListener(type, event => {
          if (event.isTrusted) window.backgroundInput.push(type);
        }, true);
      }
    })()`));

    await shell.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = shell.getByRole('dialog', { name: 'Settings' });
    await expect(settings.getByLabel('Default Local Path')).toBeVisible();
    await shell.keyboard.press('X');
    await page.mouse.click(x, y);
    await shell.keyboard.press('X');
    await expect(settings).toBeVisible();
    expect(await guest.evaluate(contents => contents.executeJavaScript('window.backgroundInput'))).toEqual([]);

    await shell.keyboard.press('Escape');
    await expect(settings).toBeHidden();
    await expect.poll(() => guest.evaluate(contents => contents.executeJavaScript(`(() => {
      const field = document.querySelector('#first');
      return { focused: document.hasFocus() && document.activeElement === field, value: field.value,
        start: field.selectionStart, end: field.selectionEnd };
    })()`))).toEqual({ focused: true, value: 'guest draft', start: 3, end: 3 });
    // Playwright's Page keyboard targets the host renderer. Send the positive
    // control to the guest that just regained DOM focus.
    await guest.evaluate(contents => {
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'X' });
      contents.sendInputEvent({ type: 'char', keyCode: 'x' });
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'X' });
    });
    await expect.poll(() => guest.evaluate(contents => contents.executeJavaScript("document.querySelector('#first').value"))).toBe('guexst draft');
    await guest.dispose();
  });

  test('Tab traverses fields inside the Web guest and stays in the Shelf address field', async ({ shelfApp: { app, page: shell } }) => {
    const page = pages.get(shell)!;
    const url = `${baseUrl}/tab-focus`;
    await enterUrl(page, url);
    await expect.poll(() => guestUrl(app)).toBe(url);
    const address = page.locator('.web-tab-address:visible');
    await address.focus();
    for (const key of ['Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      await expect(address).toBeFocused();
    }

    await page.locator('webview:visible').click();
    const guest = await app.evaluateHandle(({ webContents }, url) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getType() === 'webview' && contents.getURL() === url);
      if (!guest) throw new Error('Expected Web tab guest');
      guest.focus();
      return guest;
    }, url);
    await guest.evaluate(contents => contents.executeJavaScript('document.getElementById("first").focus()'));
    for (const { modifiers, field } of [
      { modifiers: [], field: 'second' },
      { modifiers: ['shift'] as const, field: 'first' },
    ]) {
      await guest.evaluate((contents, modifiers) => {
        contents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: [...modifiers] });
        contents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers: [...modifiers] });
      }, modifiers);
      await expect.poll(() => guest.evaluate(contents => contents.executeJavaScript('document.activeElement.id'))).toBe(field);
    }
    await guest.dispose();
  });

  test('routes ordinary reload by focus across Web tabs and Shelf', async ({ shelfApp: { app, page: shell } }) => {
    const page = pages.get(shell)!;
    const firstPath = '/shortcut/first';
    const secondPath = '/shortcut/second';
    reloadHits.clear();
    const confirmations = await app.evaluateHandle(({ dialog }) => {
      const titles: (string | undefined)[] = [];
      const showMessageBox = dialog.showMessageBox;
      dialog.showMessageBox = async (windowOrOptions, options?: Electron.MessageBoxOptions) => {
        if (options?.title === 'Reload Shelf?') {
          titles.push(options.title);
          return { response: 0, checkboxChecked: false };
        }
        return options
          ? showMessageBox(windowOrOptions as Electron.BrowserWindow, options)
          : showMessageBox(windowOrOptions as Electron.MessageBoxOptions);
      };
      return titles;
    });
    const address = page.locator('.web-tab-address:visible');
    const sendHostKey = (keyCode: string, modifiers: Electron.KeyboardInputEvent['modifiers'] = []) =>
      app.evaluate(({ webContents }, { url, input }) => {
        const contents = webContents.getAllWebContents().find(contents => contents.getURL() === url);
        if (!contents) throw new Error('Shelf main renderer missing');
        contents.sendInputEvent({ ...input, type: 'keyDown' });
        contents.sendInputEvent({ ...input, type: 'keyUp' });
      }, { url: page.url(), input: { keyCode, modifiers } });
    const primary = process.platform === 'darwin' ? 'meta' : 'control';
    const hits = () => [reloadHits.get(firstPath), reloadHits.get(secondPath)];

    await enterUrl(page, baseUrl + firstPath);
    await expect.poll(() => guestUrl(app)).toBe(baseUrl + firstPath);
    await openWebTab(page);
    await enterUrl(page, baseUrl + secondPath);
    await expect.poll(hits).toEqual([1, 1]);
    await expect(page.getByTitle('Reload', { exact: true }).filter({ visible: true })).toBeEnabled();

    await page.locator('webview:visible').click();
    await app.evaluate(({ webContents }, url) => {
      const guest = webContents.getAllWebContents().find(wc => wc.getType() === 'webview' && wc.getURL() === url);
      if (!guest) throw new Error('Expected the selected Web tab guest');
      guest.focus();
      const modifiers: Electron.KeyboardInputEvent['modifiers'] = [process.platform === 'darwin' ? 'meta' : 'control'];
      guest.sendInputEvent({ type: 'keyDown', keyCode: 'R', modifiers });
      guest.sendInputEvent({ type: 'keyUp', keyCode: 'R', modifiers });
    }, baseUrl + secondPath);
    await expect.poll(hits).toEqual([1, 2]);

    // The two Web tab labels both show the loopback host.
    await page.locator('.tab-bar .tab').nth(1).click();
    await expect(address).toHaveValue(baseUrl + firstPath);
    await address.focus();
    await expect(address).toBeFocused();
    await address.fill(baseUrl + '/shortcut/unsubmitted');
    await sendHostKey('R', [primary]);
    await expect.poll(hits).toEqual([2, 2]);
    await expect(address).toHaveValue(baseUrl + firstPath);
    expect(reloadHits.has('/shortcut/unsubmitted')).toBe(false);
    expect(await confirmations.jsonValue()).toEqual([]);

    await sendHostKey('R', [primary, 'shift']);
    await expect.poll(() => confirmations.jsonValue()).toEqual(['Reload Shelf?']);
    await sendHostKey('F5');
    await expect.poll(() => confirmations.jsonValue()).toEqual(Array(2).fill('Reload Shelf?'));
    await page.locator('.tab-bar .tab').first().click();
    await expect(page.locator('.xterm:visible .xterm-helper-textarea')).toBeFocused();
    await sendHostKey('R', [primary]);
    await expect.poll(() => confirmations.jsonValue()).toEqual(Array(3).fill('Reload Shelf?'));

    await openAgentTab(page);
    const composer = page.locator('.agent-textarea:visible');
    await expect(composer).toBeEnabled();
    await composer.focus();
    await expect(composer).toBeFocused();
    await sendHostKey('R', [primary]);
    await expect.poll(() => confirmations.jsonValue()).toEqual(Array(4).fill('Reload Shelf?'));
    expect(hits()).toEqual([2, 2]);
    await confirmations.dispose();
  });

  test('stops an active load and restores Reload without showing an abort error', async ({ shelfApp: { app, page: shell } }) => {
    const page = pages.get(shell)!;
    firstHits = 0;
    slowRequests = 0;
    slowCloses = 0;
    const toolbar = page.locator('.web-tab-toolbar');
    const reload = toolbar.getByTitle('Reload', { exact: true });
    const stop = toolbar.getByRole('button', { name: 'Stop loading', exact: true });
    const first = `${baseUrl}/first`;
    await enterUrl(page, first);
    await expect.poll(() => guestUrl(app)).toBe(first);
    await expect(reload).toBeEnabled();
    await enterUrl(page, `${baseUrl}/slow`);
    await expect.poll(() => slowRequests).toBe(1);
    await expect(stop).toBeEnabled();
    await stop.click();
    await expect.poll(() => slowCloses).toBe(1);
    await expect(reload).toBeEnabled();
    await expect(page.locator('.web-tab-error')).toHaveCount(0);
    await reload.click();
    await expect.poll(() => firstHits).toBe(2);
    await expect(toolbar.getByRole('textbox')).toHaveValue(first);
  });

  test('wraps and dismisses the full failure at narrow width and recovers', async ({ shelfApp: { app, page: shell } }) => {
    const page = pages.get(shell)!;
    const url = `${baseUrl}/fail/${'longpath'.repeat(40)}`;
    const banner = page.locator('.web-tab-error');
    const message = banner.getByRole('alert');
    await enterUrl(page, url);
    await expect(message).toHaveText(`ERR_EMPTY_RESPONSE — ${url}`);

    const win = await app.browserWindow(shell);
    const width = await win.evaluate(window => {
      window.setContentSize(320, 700);
      return window.getContentSize()[0];
    });
    await expect.poll(() => shell.evaluate(() => innerWidth)).toBe(width);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(width);
    await expect(banner).toBeInViewport({ ratio: 1 });
    await expect.poll(() => message.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const dismiss = banner.getByRole('button', { name: 'Dismiss error' });
    await expect(dismiss).toBeInViewport({ ratio: 1 });
    await dismiss.press('Enter');
    await expect(banner).toHaveCount(0);
    await expect(page.locator('.web-tab-address')).toBeFocused();

    await enterUrl(page, url);
    await expect(banner).toBeVisible();
    const recovery = `${baseUrl}/recovery`;
    await enterUrl(page, recovery);
    await expect.poll(() => guestUrl(app)).toBe(recovery);
    await expect(banner).toHaveCount(0);
  });
});

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

// Mirrors agent-picker.spec.ts setupProject.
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

async function setupNamedProject(page: Page, name: string) {
  await selectFolderFromPicker(page, name);

  const prompt = page.locator('.connect-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });
  return connectToProject(page);
}

async function openWebTab(page: Page) {
  // Left-click the + button opens the kind menu (Terminal / Agent / Web).
  await page.locator('.tab-add').click();
  await page.locator('.context-menu-item', { hasText: 'Web' }).click();
}

test('switches document sources in a remote project Web tab', async ({ shelfApp: { app, page: shell, userDataDir } }, testInfo) => {
  const file = path.join(userDataDir, 'local 100%.md');
  fs.writeFileSync(file, '# Host Markdown');
  await shell.evaluate(() => window.shelfApi.project.add({
    name: 'Remote Web source', cwd: '/worker/project', maxTabs: 5,
    connection: { type: 'docker', container: 'web-source-fixture' },
    defaultTabs: [{ kind: 'web', name: 'Web' }],
  }));
  await shell.reload();
  await shell.getByRole('group', { name: 'Remote Web source' }).click();
  const page = await connectToProject(shell);
  const web = page.locator('.web-tab:visible');
  const address = web.locator('.web-tab-address');
  const badge = web.locator('.web-tab-identity');
  const toggle = web.getByRole('button', { name: /Document source:/ });
  const expectWebBadge = async () => {
    await expect(badge).toHaveText('Local');
    await expect(badge).toHaveAttribute('title', 'This page uses your local network and browser sign-in');
    await expect(toggle).toHaveCount(0);
  };

  await expect(address).toHaveValue('');
  await expectWebBadge();
  await address.fill('https://example.invalid/');
  await expectWebBadge();
  await address.fill('./README.md');
  await expect(toggle).toHaveText('Docker');
  await toggle.click();
  await expect(toggle).toHaveText('Local');
  await web.screenshot({ path: testInfo.outputPath('local-document-target.png') });
  await expect(address).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(web.getByRole('alert')).toHaveText('Local previews in remote projects require an absolute path, ~/, or file:// URL');

  await enterUrl(page, file);
  await expect(web.locator('webview')).toHaveAttribute('partition', /^shelf-document-/);
  await expect(badge).toHaveText('Local');
  await expect(badge).toHaveAttribute('title', 'This document is stored on your machine');
  await expect(toggle).toHaveCount(0);
  await expect.poll(() => app.evaluate(async ({ webContents }) => {
    const guest = webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().startsWith('shelf-document:'));
    return guest?.executeJavaScript("document.querySelector('h1')?.textContent");
  })).toBe('Host Markdown');

  // Fixture the remote response for the renderer. The connector suite reads
  // real worker files and checks the same badge with the actual response.
  await app.evaluate(({ ipcMain }, { channel, file, sources }) => {
    const original = (ipcMain as any)._invokeHandlers.get(channel);
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, input) => {
      if (input.documentSource !== sources.remote || input.url !== './worker.md') {
        throw new Error('Expected the Web address bar to submit a remote document');
      }
      const result = await original(event, { ...input, url: file, documentSource: sources.local });
      if (result.kind !== 'document') return result;
      return { ...result, tab: { ...result.tab, documentSource: sources.remote } };
    });
  }, { channel: LINK_OPEN.openDocument, file, sources: DOCUMENT_SOURCE });
  await openWebTab(page);
  await enterUrl(page, './worker.md');
  await expect(badge).toHaveText('Docker');
  await expect(badge).toHaveAttribute('title', 'This document is stored on the remote project');
  await expect(toggle).toHaveCount(0);
  await web.screenshot({ path: testInfo.outputPath('remote-document-preview.png') });
});

test.describe('web tab', () => {
  test('opens Search Everywhere with the standard shortcut from the focused Web guest', async ({ shelfApp: { app, page } }) => {
    await setupProject(page);
    await openWebTab(page);
    await page.locator('webview').click();
    await app.evaluate(({ webContents }) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getType() === 'webview');
      if (!guest) throw new Error('Expected Web tab guest');
      guest.focus();
      for (let tap = 0; tap < 2; tap++) {
        guest.sendInputEvent({ type: 'keyDown', keyCode: 'Shift' });
        guest.sendInputEvent({ type: 'keyUp', keyCode: 'Shift' });
      }
    });
    const search = page.getByRole('dialog', { name: 'Search Everywhere' });
    await expect(search).toBeHidden();
    await app.evaluate(({ webContents }) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getType() === 'webview');
      if (!guest) throw new Error('Expected Web tab guest');
      const modifiers: Electron.KeyboardInputEvent['modifiers'] = [process.platform === 'darwin' ? 'meta' : 'control', 'shift'];
      guest.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers });
      guest.sendInputEvent({ type: 'keyUp', keyCode: 'F', modifiers });
    });
    await expect(search.getByRole('combobox')).toBeFocused();
    await search.getByRole('combobox').press('Escape');
    await expect(search).toBeHidden();
  });

  test('switches Shelf tabs by number with focus inside the web page', async ({ shelfApp: { app, page: shell } }) => {
    const page = await setupProject(shell);
    await openWebTab(page);
    await page.locator('webview').click();
    await app.evaluate(({ webContents }) => {
      const guest = webContents.getAllWebContents().find(wc => wc.getType() === 'webview');
      if (!guest) throw new Error('Expected Web tab guest');
      guest.focus();
      const modifiers: Electron.KeyboardInputEvent['modifiers'] = [process.platform === 'darwin' ? 'meta' : 'control'];
      guest.sendInputEvent({ type: 'keyDown', keyCode: '1', modifiers });
      guest.sendInputEvent({ type: 'keyUp', keyCode: '1', modifiers });
    });
    await expect(page.locator('.tab-bar .tab').first()).toHaveClass(/active/);
  });

  test('web.fetch stays queued until the user opens its background request', async ({ shelfApp: { page } }) => {
    await setupNamedProject(page, 'shelf-test-a');
    const project = await setupNamedProject(page, 'shelf-test-b');
    const projects = page.locator('.sidebar-item');
    await expect(projects).toHaveCount(2);

    await openAgentTab(project);
    await sendAgentPrompt(project, 'delay:800|webfetch:https://kibana.corp.com/api/status');
    await projects.nth(0).click();
    await expect(projects.nth(0)).toHaveClass(/active/);

    await openAttentionAuthorization(page);
    const popup = await globalRequestPanel(page);
    await expect(popup).toBeVisible({ timeout: 5_000 });
    await expect(projects.nth(1)).toHaveClass(/active/);
    await expect(popup.locator('.project-requester')).toHaveText('Requested by: shelf-test-b');

    await popup.locator('.agent-perm-option', { hasText: 'Deny' }).click();
    await expect(projects.nth(1)).toHaveClass(/active/);
  });

  test('the + button opens the kind menu instead of adding a terminal directly', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await expect(page.locator('.tab-bar .tab')).toHaveCount(1);

    await page.locator('.tab-add').click();
    // The menu appears with every tab kind; no tab was created by the click.
    await expect(page.locator('.context-menu-item', { hasText: 'Terminal' })).toBeVisible({ timeout: 5_000 });
    await expect(page.locator('.context-menu-item', { hasText: 'Web' })).toBeVisible();
    await expect(page.locator('.tab-bar .tab')).toHaveCount(1);

    // Picking Terminal from the menu is what actually adds the tab.
    await page.locator('.context-menu-item', { hasText: 'Terminal' }).click();
    await expect(page.locator('.tab-bar .tab')).toHaveCount(2, { timeout: 5_000 });
  });

  test('opens a local Web tab with a scoped webview and a read-only Local badge', async ({ shelfApp: { page: shell } }, testInfo) => {
    const page = await setupProject(shell);
    await openWebTab(page);

    await expect(page.locator('.web-tab-toolbar:visible')).toBeVisible({ timeout: 5_000 });
    const toolbar = page.locator('.web-tab-toolbar:visible');
    const address = toolbar.locator('.web-tab-address');
    const badge = toolbar.locator('span.web-tab-identity');
    const webTooltip = 'This page uses your local network and browser sign-in';
    await expect(address).toBeVisible();
    await expect(address).toHaveValue('');
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText('Local');
    await expect(badge).toHaveAttribute('title', webTooltip);
    await expect(toolbar.locator('.web-tab-source-toggle')).toHaveCount(0);
    await toolbar.screenshot({ path: testInfo.outputPath('local-web-tab-blank.png') });

    await address.fill('https://example.invalid/');
    await expect(badge).toHaveText('Local');
    await expect(badge).toHaveAttribute('title', webTooltip);
    await expect(toolbar.locator('.web-tab-source-toggle')).toHaveCount(0);

    await address.fill('./README.md');
    await expect(badge).toHaveText('Local');
    await expect(badge).toHaveAttribute('title', 'This document will open from your machine');
    await expect(toolbar.locator('.web-tab-source-toggle')).toHaveCount(0);

    // The webview must use the shared persist:web partition (same store the
    // agent's web.fetch rides). 'persist:web' is the canonical partition name.
    await expect(page.locator('webview[partition="persist:web"]')).toHaveCount(1);

    // A second tab was added alongside the initial terminal.
    await expect(page.locator('.tab-bar .tab')).toHaveCount(2);

    // Regression: the <webview> must fill the tab body, not collapse to its
    // content height. `.web-tab` relied on height:100% against an unsized
    // wrapper and collapsed to ~content; it now fills via position:absolute.
    const container = await page.locator('.web-tab:visible').boundingBox();
    const toolbarBounds = await toolbar.boundingBox();
    const webview = await page.locator('webview[partition="persist:web"]').boundingBox();
    expect(container).not.toBeNull();
    expect(webview).not.toBeNull();
    // The webview takes essentially all height below the toolbar (allow a few px).
    const expectedHeight = container!.height - toolbarBounds!.height;
    expect(Math.abs(webview!.height - expectedHeight)).toBeLessThan(4);
    // And the body is tall — guards against the collapsed ~content-height bug.
    expect(webview!.height).toBeGreaterThan(400);
  });

  test('address bar accepts input', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openWebTab(page);

    const address = page.locator('.web-tab-address:visible');
    await address.fill('kibana.corp.com');
    await expect(address).toHaveValue('kibana.corp.com');
  });

  test('a fresh web tab auto-focuses the address bar', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openWebTab(page);

    const address = page.locator('.web-tab-address:visible');
    await expect(address).toBeFocused({ timeout: 5_000 });
    // The bar stays empty — the about:blank starter page must not leak into it.
    await expect(address).toHaveValue('');
  });

  test('Enter blurs the address bar (browser-like)', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openWebTab(page);

    const address = page.locator('.web-tab-address:visible');
    await address.click();
    await expect(address).toBeFocused();
    await address.fill('example.com');
    await address.press('Enter');
    await expect(address).not.toBeFocused({ timeout: 5_000 });
  });

  test('a failed navigation surfaces an error banner', async ({ shelfApp: { page: shell } }) => {
    await selectTheme(shell, 'saffron');
    const page = await setupProject(shell);
    await openWebTab(page);

    const address = page.locator('.web-tab-address:visible');
    await address.click();
    // The reserved .invalid TLD never resolves → deterministic did-fail-load,
    // independent of network availability.
    await address.fill('does-not-exist.invalid');
    await address.press('Enter');
    await expect(page.locator('.web-tab-error:visible')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.web-tab-error:visible')).toHaveCSS('color', 'rgb(129, 41, 28)');
  });

  test('settings → Web tab manages sessions and grants (empty states via IPC)', async ({ shelfApp: { page } }) => {
    await stubLocalFonts(page);
    await page.keyboard.press(`${modifier}+,`);
    await expect(page.locator('.settings-overlay')).toBeVisible({ timeout: 5_000 });
    await page.locator('.settings-tab', { hasText: 'Web' }).click();

    const body = page.locator('.web-settings');
    await expect(body).toBeVisible();
    await expect(body).toContainText('Logged-in sessions');
    await expect(body).toContainText('Agent web access');
    // listSessions / listGrants IPC round-trip resolves to empty on a fresh app.
    await expect(body).toContainText('No logged-in sessions.');
    await expect(body).toContainText('No granted sites yet.');
    await expect(body).toContainText('No grants yet.');
  });

  test('Web changes apply immediately after cookie deletion is confirmed and access is revoked', async ({ shelfApp: { app, page, userDataDir } }) => {
    const domain = 'example.test';
    const origin = 'https://' + domain;
    const grantsDirectory = path.join(userDataDir, 'projects', 'web-test');
    fs.mkdirSync(grantsDirectory, { recursive: true });
    fs.writeFileSync(path.join(grantsDirectory, 'web-grants.json'), JSON.stringify([origin]));
    await app.evaluate(async ({ session }, { partition, origin }) => {
      await session.fromPartition(partition).cookies.set({ url: origin, name: 'login', value: 'fixture' });
    }, { partition: WEB_SESSION_PARTITION, origin });
    await stubLocalFonts(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.locator('.settings-panel');
    await settings.locator('.settings-tab', { hasText: 'Web' }).click();

    const remove = settings.getByRole('button', { name: 'Delete', exact: true });
    const confirmation = await stubNativeConfirmation(app, false);
    await remove.click();
    await expect.poll(confirmation).toMatchObject({ message: expect.stringContaining(domain) });
    await expect(remove).toBeVisible();
    expect(await page.evaluate(() => window.shelfApi.web.listSessions()))
      .toEqual([{ domain, cookieCount: 1 }]);
    await expect(settings.locator('.web-settings')).toContainText('take effect immediately');

    await stubNativeConfirmation(app, true);
    await remove.click();
    await expect(settings.getByText('No logged-in sessions.')).toBeVisible();
    expect(await page.evaluate(() => window.shelfApi.web.listSessions())).toEqual([]);

    const unexpectedConfirmation = await stubNativeConfirmation(app, false);
    await settings.getByRole('button', { name: 'Revoke', exact: true }).click();
    await expect(settings.getByText('No grants yet.')).toBeVisible();
    expect(await unexpectedConfirmation()).toBeNull();
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await page.evaluate(() => window.shelfApi.web.listGrants())).toEqual({});
    expect(await page.evaluate(() => window.shelfApi.web.listSessions())).toEqual([]);
  });

  test('web.fetch raises the app-global permission popup with the parsed origin; allow once', async ({ shelfApp: { app, page: shell } }) => {
    const page = await setupProject(shell);
    await stubFocusedShelfWindow(app, shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'webfetch:https://kibana.corp.com/api/status');

    // The gate is provider-agnostic (main handleAppTool) and surfaces a
    // dedicated app-global popup, NOT the agent timeline's permission panel.
    const popup = await globalRequestPanel(shell);
    await expect(popup).toBeVisible({ timeout: 5_000 });
    // Anti-spoof: the authoritatively-parsed origin is shown.
    await expect(popup.locator('.web-perm-origin')).toContainText('https://kibana.corp.com');
    await expect(popup.locator('.agent-perm-option', { hasText: 'Always allow this origin' })).toBeVisible();

    // Sample the painted background alpha so the assertion also accepts
    // the CSS color-mix serialization used by themed modal surfaces.
    const panel = popup.getByRole('dialog', { name: /Let the agent use/ });
    await expect(panel).toHaveAttribute('aria-modal', 'true');
    await expect(panel).toBeFocused();
    const backgroundAlpha = await panel.evaluate(el => {
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d')!;
      context.fillStyle = getComputedStyle(el).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[3];
    });
    expect(backgroundAlpha).toBe(255);

    await popup.page().keyboard.press('Enter').catch(error => { if (!popup.page().isClosed()) throw error; });
    await modalDismissed(popup);
  });

  test('allow always persists a per-project grant shown in Settings → Web', async ({ shelfApp: { app, page: shell } }) => {
    const page = await setupProject(shell);
    await stubFocusedShelfWindow(app, shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'webfetch:https://argocd.corp.com/api/v1/applications');

    const popup = await globalRequestPanel(shell);
    await expect(popup).toBeVisible({ timeout: 5_000 });
    await popup.locator('.agent-perm-option', { hasText: 'Always allow this origin' }).click();
    await modalDismissed(popup);

    // Grant persisted (key = origin) and surfaced in the whitelist UI.
    await stubLocalFonts(shell);
    await page.keyboard.press(`${modifier}+,`);
    const settings = await shelfModalPanel(shell, '.settings-panel');
    await settings.locator('.settings-tab', { hasText: 'Web' }).click();
    await expect(settings.locator('.web-settings')).toContainText('https://argocd.corp.com', { timeout: 5_000 });
  });
});
