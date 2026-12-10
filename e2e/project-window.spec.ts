import { createServer } from 'node:http';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IPC } from '../src/shared/ipc-channels';
import { E2E_PROJECT_STARTUP_TIMEOUT_VAR } from '../src/shared/project-windows';
import { getTheme } from '../src/renderer/themes';
import { connectToProject, expect, modalDismissed, openAgentFromProject, openAgentTab, readActiveTerminalText, sendAgentPrompt, shelfModalPanel, stubLocalFonts, test } from './helpers';

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });

for (const { trigger, theme, fail } of [
  { trigger: 'click', theme: 'catppuccin-mocha', fail: false },
  { trigger: 'Enter', theme: 'catppuccin-latte', fail: true },
] as const) {
  test(`shows Connecting immediately on ${trigger} and clears it after ${fail ? 'failure' : 'success'}`, async ({ shelfApp: { app, page, userDataDir } }, testInfo) => {
    const name = 'Local Workspace';
    await page.evaluate(async ({ cwd, name, theme }) => {
      const settings = await window.shelfApi.settings.load();
      await window.shelfApi.settings.save({ ...settings, themeName: theme });
      await window.shelfApi.project.add({ name, cwd, connection: { type: 'local' }, maxTabs: 5 });
    }, { cwd: userDataDir, name, theme });
    await page.reload();
    await expect(page.locator('html')).toHaveCSS('--bg', getTheme(theme).ui.bg);

    const fixture = await app.evaluateHandle(({ ipcMain }, { connect, warn, fail }) => {
      const original = (ipcMain as any)._invokeHandlers.get(connect);
      let calls = 0;
      let warning = '';
      let release = () => {};
      const waiting = new Promise<void>(resolve => { release = resolve; });
      ipcMain.removeHandler(connect);
      ipcMain.handle(connect, async (event, ...args) => {
        calls++;
        await waiting;
        if (fail && calls === 1) throw new Error('Connection fixture rejected');
        return original(event, ...args);
      });
      ipcMain.removeHandler(warn);
      ipcMain.handle(warn, (_event, payload: { title: string }) => { warning = payload.title; });
      return { release, observed: () => ({ calls, warning }) };
    }, { connect: IPC.PROJECT_WINDOW_CONNECT, warn: IPC.DIALOG_WARN, fail });

    const row = page.getByRole('group', { name, exact: true });
    await row.click();
    const prompt = page.getByText(`Click or press Enter to connect to ${name}`);
    if (trigger === 'click') await prompt.click();
    else await prompt.press('Enter');

    const status = page.getByRole('status').filter({ hasText: `Connecting to ${name}...` });
    await expect(status).toBeVisible({ timeout: 1_000 });
    await expect(status).toHaveAttribute('aria-live', 'polite');
    await expect(prompt).toBeHidden();
    await status.click();
    await page.keyboard.press('Enter');
    await page.screenshot({ path: testInfo.outputPath(`connecting-${theme}.png`) });
    await row.click({ button: 'right' });
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    expect(await fixture.evaluate(state => state.observed())).toEqual({ calls: 1, warning: '' });

    await fixture.evaluate(state => state.release());
    await expect(status).toBeHidden();
    if (fail) {
      await expect.poll(() => fixture.evaluate(state => state.observed())).toEqual({
        calls: 1, warning: 'Could not connect project',
      });
      await prompt.press('Enter');
    }
    await expect.poll(() => page.evaluate(() => window.shelfApi.projectWindow.list()).then(states =>
      states.some(state => !!state.runtime?.tabs.length),
    )).toBe(true);
    await expect(status).toBeHidden();
    await expect(prompt).toBeHidden();
    expect((await fixture.evaluate(state => state.observed())).calls).toBe(fail ? 2 : 1);
  });
}

test('Project root styles use saved settings on startup and update after detaching', async ({ shelfApp: { page, userDataDir } }) => {
  const initialTheme = 'catppuccin-latte';
  const changedTheme = 'nord';
  const saveAppearance = (themeName: string, interfaceFontFamily: string) =>
    page.evaluate(async ({ themeName, interfaceFontFamily }) => {
      const settings = await window.shelfApi.settings.load();
      await window.shelfApi.settings.save({ ...settings, themeName, interfaceFontFamily });
    }, { themeName, interfaceFontFamily });
  await saveAppearance(initialTheme, 'Georgia, serif');
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Styled Project', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await expect(page.locator('html')).toHaveCSS('--bg', getTheme(initialTheme).ui.bg);
  await expect(page.locator('body')).toHaveCSS('font-family', 'Georgia, serif');
  const row = page.getByRole('group', { name: 'Styled Project', exact: true });
  await row.click();
  const project = await connectToProject(page);
  await expect(project.locator('html')).toHaveCSS('--bg', getTheme(initialTheme).ui.bg);
  await expect(project.locator('body')).toHaveCSS('font-family', 'Georgia, serif');

  await row.click({ button: 'right' });
  await page.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
  await expect(page.getByRole('button', { name: 'Go to Project Window' })).toBeVisible();
  await saveAppearance(changedTheme, 'Courier, monospace');
  await expect(project.locator('html')).toHaveCSS('--bg', getTheme(changedTheme).ui.bg);
  await expect(project.locator('body')).toHaveCSS('font-family', 'Courier, monospace');
});

for (const fault of ['navigation held', 'READY held'] as const) {
  test(`reports one startup failure when ${fault} and stays quiet on retry`, async ({ shelfApp: { app, page, userDataDir } }, testInfo) => {
    const { id } = await page.evaluate(cwd => window.shelfApi.project.add({
      name: 'Startup diagnostics', cwd, connection: { type: 'local' }, maxTabs: 5,
    }), userDataDir);
    const fixture = await app.evaluateHandle(({ app, ipcMain }, { id, fault, readyChannel, timeoutVar }) => {
      process.env[timeoutVar] = '2500';
      let targetId: number | undefined;
      let hold = true;
      let heldReady = false;
      app.on('web-contents-created', (_event, contents) => {
        const loadURL = contents.loadURL.bind(contents);
        contents.loadURL = (url, options) => {
          if (!hold || new URL(url).searchParams.get('projectWindow') !== id) return loadURL(url, options);
          targetId = contents.id;
          if (fault === 'navigation held') {
            return new Promise<void>((_, reject) => {
              contents.once('destroyed', () => reject(new Error('Held navigation disposed')));
            });
          }
          return loadURL(url, options);
        };
      });
      const [handleReady] = ipcMain.listeners(readyChannel);
      const onReady: typeof handleReady = (event, ...args) => {
        if (event.sender.id === targetId && event.senderFrame === event.sender.mainFrame) {
          heldReady = true;
          void event.sender.executeJavaScript('console.warn("Startup diagnostics fixture")');
          return;
        }
        handleReady(event, ...args);
      };
      if (fault === 'READY held') {
        ipcMain.removeListener(readyChannel, handleReady);
        ipcMain.on(readyChannel, onReady);
      }
      return {
        observed: () => ({ targetId, heldReady }),
        release: () => {
          delete process.env[timeoutVar];
          hold = false;
          if (fault === 'READY held') {
            ipcMain.removeListener(readyChannel, onReady);
            ipcMain.on(readyChannel, handleReady);
          }
        },
      };
    }, { id, fault, readyChannel: IPC.PROJECT_WINDOW_READY, timeoutVar: E2E_PROJECT_STARTUP_TIMEOUT_VAR });

    const connect = () => page.evaluate(projectId => window.shelfApi.projectWindow.connect(projectId, true), id);
    await Promise.all([
      expect(connect()).rejects.toThrow('Project renderer did not become ready'),
      expect(connect()).rejects.toThrow('Project renderer did not become ready'),
    ]);
    const { targetId: webContentsId, heldReady } = await fixture.evaluate(state => state.observed());
    expect(webContentsId).toBeDefined();
    expect(heldReady).toBe(fault === 'READY held');
    expect(await app.evaluate(({ webContents }, id) => webContents.fromId(id!), webContentsId)).toBeUndefined();

    const summaries = () => {
      const logs = path.join(userDataDir, 'logs');
      return readdirSync(logs, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.log'))
        .flatMap(file => readFileSync(path.join(logs, file), 'utf8').split('\n'))
        .filter(line => line.includes('[project-window] Project renderer startup failed'));
    };
    const lines = summaries();
    const logFile = testInfo.outputPath('startup-failure.log');
    mkdirSync(path.dirname(logFile), { recursive: true });
    writeFileSync(logFile, lines.join('\n') + '\n');
    await testInfo.attach('startup failure log', { path: logFile, contentType: 'text/plain' });
    expect(lines).toHaveLength(1);
    const [summary] = JSON.parse(lines[0].slice(lines[0].indexOf(' [{') + 1));
    expect(summary).toMatchObject({
      projectId: id,
      webContentsId,
      elapsedMs: expect.any(Number),
      failure: 'timeout',
      mainFrameLoad: fault === 'navigation held' ? 'pending' : 'finished',
      ready: 'missing',
      visible: expect.any(Boolean),
      liveRuntimes: 1,
      loadAvg1m: expect.any(Number),
    });
    expect(summary).not.toHaveProperty('readyMs');
    if (fault === 'READY held') {
      expect(summary.consoleSignals).toContainEqual({
        level: 'warning', line: expect.any(Number), message: 'Startup diagnostics fixture',
      });
    } else {
      expect(summary).not.toHaveProperty('consoleSignals');
    }
    for (const milestone of ['didStartLoadingMs', 'domReadyMs', 'didFinishLoadMs', 'settingsLoadedMs']) {
      if (fault === 'navigation held') {
        expect(summary).not.toHaveProperty(milestone);
      } else {
        expect(Number.isInteger(summary[milestone])).toBe(true);
        expect(summary[milestone]).toBeGreaterThanOrEqual(0);
        expect(summary[milestone]).toBeLessThanOrEqual(summary.elapsedMs);
      }
    }
    expect(summary.elapsedMs).toBeGreaterThanOrEqual(2_450);
    expect(summary.elapsedMs).toBeLessThan(8_000);

    await fixture.evaluate(state => state.release());
    await connect();
    expect(summaries()).toEqual(lines);
  });
}

for (const overlay of ['command picker', 'Project actions'] as const) {
  test(`embedded workspace remains in place behind the ${overlay}`, async ({ shelfApp: { app, page, userDataDir } }, testInfo) => {
    await page.evaluate(cwd => window.shelfApi.project.add({
      name: 'Overlay Project', cwd, connection: { type: 'local' }, maxTabs: 5,
    }), userDataDir);
    await page.reload();
    const row = page.getByRole('group', { name: 'Overlay Project', exact: true });
    await row.click();
    const project = await connectToProject(page);
    await project.keyboard.press('ControlOrMeta+t');
    await expect(project.locator('.tab-bar .tab')).toHaveCount(2);
    const tab = project.locator('.tab-bar .tab.active');
    const activeTab = await tab.textContent();
    await expect(project.locator('.terminal-loading:visible')).toHaveCount(0);
    await project.locator('.xterm:visible').click();
    await project.keyboard.type("printf 'overlay-session\\n'");
    await project.keyboard.press('Enter');
    await expect.poll(async () => (await readActiveTerminalText(project)).split('\n')).toContain('overlay-session');

    const shellComposition = () => app.evaluate(({ BrowserWindow, WebContentsView }, url) => {
      const shell = BrowserWindow.getAllWindows()[0];
      const view = shell.contentView.children.find(child =>
        child instanceof WebContentsView && child.webContents.getURL() === url);
      return view && { bounds: view.getBounds(), visible: view.getVisible() };
    }, project.url());
    await expect.poll(async () => (await shellComposition())?.visible).toBe(true);
    const before = await shellComposition();
    expect(before!.bounds.x).toBeGreaterThan(0);

    const owner = overlay === 'command picker' ? project : page;
    const panel = overlay === 'command picker'
      ? project.locator('.command-picker')
      : page.getByRole('group', { name: 'Project actions' });
    const openProjectMenu = async () => {
      const bounds = (await row.boundingBox())!;
      await row.click({ button: 'right', position: { x: bounds.width - 12, y: bounds.height / 2 } });
      await expect(panel).toBeVisible();
      const menu = (await panel.boundingBox())!;
      expect(menu.x + menu.width).toBeLessThanOrEqual(before!.bounds.x);
    };
    if (overlay === 'command picker') await project.keyboard.press('ControlOrMeta+p');
    else await openProjectMenu();
    await expect(panel).toBeVisible();
    await expect.poll(shellComposition).toEqual(before);
    const shell = await app.browserWindow(page);
    const image = await shell.evaluate(async win => (await win.capturePage()).toPNG().toString('base64'));
    writeFileSync(testInfo.outputPath('shell-overlay.png'), Buffer.from(image, 'base64'));
    await project.screenshot({ path: testInfo.outputPath('workspace-overlay.png') });
    await owner.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(tab).toHaveText(activeTab!);
    await expect.poll(shellComposition).toEqual(before);
    expect((await readActiveTerminalText(project)).split('\n')).toContain('overlay-session');

    if (overlay === 'Project actions') {
      await openProjectMenu();
      await panel.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
      await expect(page.getByRole('button', { name: 'Go to Project Window' })).toBeVisible();
      await expect.poll(shellComposition).toBeUndefined();
      const detached = await app.evaluateHandle(({ BaseWindow }) =>
        BaseWindow.getAllWindows().find(window => window.getTitle() === 'Overlay Project'));
      const detachedComposition = () => detached.evaluate(window => window!.contentView.children[0].getBounds());
      const detachedBounds = await detachedComposition();
      expect(detachedBounds.x).toBe(0);
      await project.keyboard.press('ControlOrMeta+p');
      await expect(project.locator('.command-picker')).toBeVisible();
      expect(await detachedComposition()).toEqual(detachedBounds);
      await project.keyboard.press('Escape');
      await detached.evaluate(window => window!.close());
      await expect.poll(shellComposition).toEqual(before);
      expect((await readActiveTerminalText(project)).split('\n')).toContain('overlay-session');
    }
  });
}

test('switching to a disconnected project fills the shell and hides the previous native view', async ({ shelfApp: { app, page, userDataDir } }) => {
  const names = ['Connected Project', 'Disconnected Project'];
  const projects = names.map(name => ({ name, cwd: path.join(userDataDir, name) }));
  for (const project of projects) mkdirSync(project.cwd);
  await page.evaluate(async projects => {
    for (const project of projects) {
      await window.shelfApi.project.add({ ...project, connection: { type: 'local' }, maxTabs: 5 });
    }
  }, projects);
  await page.reload();
  const connected = page.getByRole('group', { name: names[0], exact: true });
  await connected.click();
  const project = await connectToProject(page);
  const nativeView = await app.evaluateHandle(({ BrowserWindow, WebContentsView }, url) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.find(child =>
      child instanceof WebContentsView && child.webContents.getURL() === url);
    if (!view) throw new Error('Expected the connected project view in the shell');
    return view;
  }, project.url());
  const isNativeViewVisible = () => nativeView.evaluate(view => view.getVisible());
  await expect.poll(isNativeViewVisible).toBe(true);

  await page.getByRole('group', { name: names[1], exact: true }).click();
  await expect.poll(isNativeViewVisible).toBe(false);
  await expect(page.locator('.tab-add')).toBeVisible();
  await expect(page.locator('.connect-prompt strong')).toHaveText(names[1]);
  const geometry = await page.locator('.terminal-section').evaluate(section => {
    const bounds = section.getBoundingClientRect();
    const tabs = section.querySelector('.tab-bar')!.getBoundingClientRect();
    const prompt = section.querySelector('.connect-prompt')!.getBoundingClientRect();
    const promptText = section.querySelector('.connect-prompt strong')!.getBoundingClientRect();
    return {
      tabTopGap: Math.round(tabs.top - bounds.top),
      promptTopGap: Math.round(prompt.top - tabs.bottom),
      promptBottomGap: Math.round(bounds.bottom - prompt.bottom),
      promptTextCenterOffset: Math.round((promptText.top + promptText.bottom - tabs.bottom - bounds.bottom) / 2),
    };
  });
  expect(geometry).toEqual({ tabTopGap: 0, promptTopGap: 0, promptBottomGap: 0, promptTextCenterOffset: 0 });

  await connected.click();
  await expect.poll(isNativeViewVisible).toBe(true);
  await expect(project.locator('.tab-bar .tab.active')).toBeVisible();
});

test('default macOS E2E detaches, opens, and returns Project Tabs without activating a native window', async ({ shelfApp: { app, page, userDataDir } }) => {
  test.skip(process.platform !== 'darwin', 'Checks the macOS background launcher');
  // Record activation attempts at the Electron API boundary without forwarding
  // them to the desktop, including when the regression is present.
  const attempts = await app.evaluateHandle(({ app, BaseWindow, BrowserWindow, webContents }) => {
    const calls: string[] = [];
    for (const [name, prototype] of [['BaseWindow', BaseWindow.prototype], ['BrowserWindow', BrowserWindow.prototype]] as const) {
      for (const method of ['show', 'showInactive', 'focus'] as const) {
        prototype[method] = () => { calls.push(`${name}.${method}`); };
      }
    }
    app.focus = () => { calls.push('app.focus'); };
    app.on('web-contents-created', (_event, contents) => {
      contents.focus = () => { calls.push('WebContents.focus'); };
    });
    for (const contents of webContents.getAllWebContents()) {
      contents.focus = () => { calls.push('WebContents.focus'); };
    }
    return calls;
  });
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Background Project', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  const row = page.getByRole('group', { name: 'Background Project', exact: true });
  await row.click();
  const project = await connectToProject(page);
  await row.click({ button: 'right' });
  await page.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
  const prompt = page.getByText('Background Project is open in a separate window', { exact: true });
  await expect(prompt).toBeVisible();
  await expect.soft(prompt).toHaveCSS('font-size', '14px');
  await expect.soft(prompt).toHaveCSS('color', 'rgb(166, 173, 200)');
  const go = page.getByRole('button', { name: 'Go to Project Window' });
  await go.click();
  const windows = await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().map(window => ({
    visible: window.isVisible(), focused: window.isFocused(),
  })));
  expect(windows).toHaveLength(2);
  expect(windows.every(window => !window.visible && !window.focused)).toBe(true);
  await app.evaluate(({ BaseWindow }) => {
    const detached = BaseWindow.getAllWindows().find(window => window.getTitle() === 'Background Project');
    if (!detached) throw new Error('Expected the detached project window');
    detached.close();
  });
  await expect(go).toHaveCount(0);
  await expect(project.locator('.tab-bar .tab.active')).toBeVisible();
  expect(await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().map(window => ({
    visible: window.isVisible(), focused: window.isFocused(),
  })))).toEqual([{ visible: false, focused: false }]);
  expect(await attempts.jsonValue()).toEqual([]);
});

test('opening an Agent from a disconnected project gives the first tab a movable owner', async ({ shelfApp: { page, userDataDir } }) => {
  const { id } = await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Start with Agent', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  const row = page.getByRole('group', { name: 'Start with Agent', exact: true });
  await row.click();
  const project = await openAgentFromProject(page);
  await expect(project.locator('.tab-bar .tab')).toHaveCount(1);
  await expect(project.locator('.terminal-container')).toHaveCount(0);
  await expect(page.locator('.tab-bar .tab')).toHaveCount(0);
  await expect(project.evaluate(projectId => window.shelfApi.projectWindow.openTab(projectId, { kind: 'terminal' }), id))
    .rejects.toThrow('Project window command requires the Shelf window');

  const composer = project.locator('.agent-textarea');
  const replies = project.locator('.agent-msg-reply');
  async function sendAfterTabs(message: string) {
    await composer.fill(`text:${message}`);
    for (const key of ['Shift+Tab', 'Shift+Tab', 'Tab', 'Tab']) {
      await project.keyboard.press(key);
      await expect(composer).toBeFocused();
    }
    await project.keyboard.press('Enter');
    await expect(replies.last()).toHaveText(message);
    await expect(project.locator('.tab-bar .tab')).toHaveCount(1);
  }
  await sendAfterTabs('started in an embedded project');

  await row.click({ button: 'right' });
  await page.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
  await expect(page.getByRole('button', { name: 'Go to Project Window' })).toBeVisible();
  await sendAfterTabs('continued in a detached project');
});

test('a connected project moves its live Web tab out and back', async ({ shelfApp: { app, page, userDataDir } }) => {
  let requests = 0;
  const server = createServer((request, response) => {
    if (request.url !== '/form') { response.writeHead(404).end(); return; }
    requests++;
    response.writeHead(200, { 'Content-Type': 'text/html' }).end('<form><input id="draft"></form>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a loopback listener');
    await page.evaluate(async cwd => {
      await window.shelfApi.project.add({ name: 'Window Project', cwd, connection: { type: 'local' }, maxTabs: 5 });
    }, userDataDir);
    await page.reload();
    const row = page.locator('.sidebar-item').filter({ hasText: 'Window Project' });
    await row.click();
    const project = await connectToProject(page);
    await expect(project.locator('.tab-bar .tab')).toHaveCount(1);
    await project.locator('.tab-add').click();
    await project.locator('.context-menu-item', { hasText: 'Web' }).click();
    await expect(project.getByRole('button', { name: 'Reload', exact: true })).toBeEnabled();
    const addressBar = project.locator('.web-tab-address');
    await addressBar.fill(`http://127.0.0.1:${address.port}/form`);
    await addressBar.press('Enter');
    const webview = project.locator('webview');
    const guestId = await webview.evaluate(el => (el as unknown as Electron.WebviewTag).getWebContentsId());
    const guest = await app.evaluateHandle(({ webContents }, id) => webContents.fromId(id)!, guestId);
    await expect.poll(() => guest.evaluate(contents => contents.executeJavaScript('!!document.querySelector("#draft")'))).toBe(true);
    await guest.evaluate(contents => contents.executeJavaScript('document.querySelector("#draft").value = "unsent"'));
    await row.click({ button: 'right' });
    await page.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
    await expect(page.getByRole('button', { name: 'Go to Project Window' })).toBeVisible();
    await page.getByRole('button', { name: 'Go to Project Window' }).click();
    if (process.platform === 'darwin') {
      const hasShownWindow = await app.evaluate(({ BaseWindow }) =>
        BaseWindow.getAllWindows().some(window => window.isVisible() || window.isFocused()));
      expect(hasShownWindow).toBe(false);
    }
    await expect(project.locator('.tab-bar .tab.active')).toHaveCount(1);
    expect(await webview.evaluate(el => (el as unknown as Electron.WebviewTag).getWebContentsId())).toBe(guestId);
    await app.evaluate(({ BaseWindow, BrowserWindow }) => {
      const shell = BrowserWindow.getAllWindows()[0];
      const detached = BaseWindow.getAllWindows().find(window => window.id !== shell.id);
      if (!detached) throw new Error('Expected the detached project window');
      detached.close();
    });
    await expect(page.getByRole('button', { name: 'Go to Project Window' })).toHaveCount(0);
    expect(await webview.evaluate(el => (el as unknown as Electron.WebviewTag).getWebContentsId())).toBe(guestId);
    expect(await guest.evaluate(contents => contents.executeJavaScript('document.querySelector("#draft").value'))).toBe('unsent');
    expect(requests).toBe(1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('independent windows retain their own runtime and apply the saved window limit', async ({ shelfApp: { app, page, userDataDir } }) => {
  const names = ['Project A', 'Project B', 'Project C', 'Project D'];
  const projects = names.map(name => ({ name, cwd: path.join(userDataDir, name) }));
  for (const project of projects) mkdirSync(project.cwd);
  await page.evaluate(async projects => {
    for (const project of projects) {
      await window.shelfApi.project.add({ ...project, connection: { type: 'local' }, maxTabs: 5 });
    }
  }, projects);
  await page.reload();
  const row = (name: string) => page.locator('.sidebar-item').filter({ hasText: name });
  const runtimes = new Map<string, Awaited<ReturnType<typeof app.firstWindow>>>();
  for (const name of names) {
    await row(name).click();
    const runtime = await connectToProject(page);
    await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1);
    runtimes.set(name, runtime);
  }
  const a = runtimes.get('Project A')!;
  const b = runtimes.get('Project B')!;
  const [bProject] = await b.evaluate(() => window.shelfApi.project.getAll());
  await expect(a.evaluate(id => window.shelfApi.project.update(id, { kind: 'edit', edits: [] }), bProject.id))
    .rejects.toThrow('Cannot change another Project');
  expect(await a.evaluate(async () => (await window.shelfApi.project.getAll()).map(project => project.name)))
    .toEqual(['Project A']);
  const move = async (name: string) => {
    await row(name).click({ button: 'right' });
    await page.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
    await expect(page.getByRole('button', { name: 'Go to Project Window' })).toBeVisible();
  };
  const detachedTitles = () => app.evaluate(({ BaseWindow, BrowserWindow }) => {
    const shell = BrowserWindow.getAllWindows()[0];
    return BaseWindow.getAllWindows().filter(window => window.id !== shell.id).map(window => window.getTitle()).sort();
  });
  const close = (title: string) => app.evaluate(({ BaseWindow }, title) => {
    BaseWindow.getAllWindows().find(window => window.getTitle() === title)?.close();
  }, title);
  await move('Project A');
  await move('Project B');
  await move('Project C');
  await expect.poll(detachedTitles).toEqual(['Project A', 'Project B', 'Project C']);
  await row('Project D').click({ button: 'right' });
  await expect(page.getByRole('button', { name: 'Move Tabs to Project Window (3 of 3)' })).toBeDisabled();
  await page.keyboard.press('Escape');

  await stubLocalFonts(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = await shelfModalPanel(page, 'settings', '.settings-panel');
  const limit = settings.getByLabel('Max Project Windows');
  await limit.fill('2');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(settings);
  await expect.poll(detachedTitles).toEqual(['Project A', 'Project B', 'Project C']);
  await close('Project C');
  await row('Project D').click({ button: 'right' });
  await expect(page.getByRole('button', { name: 'Move Tabs to Project Window (2 of 2)' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await close('Project B');
  await move('Project D');
  await expect.poll(detachedTitles).toEqual(['Project A', 'Project D']);
  await row('Project D').click({ button: 'right' });
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(page.locator('.connect-prompt')).toContainText('Project D');
  await expect.poll(detachedTitles).toEqual(['Project A']);
});

test('terminal split, Agent stream, draft, and approval survive the native move', async ({ shelfApp: { app, page, userDataDir } }) => {
  await page.evaluate(async cwd => {
    await window.shelfApi.project.add({ name: 'Ongoing work', cwd, connection: { type: 'local' }, maxTabs: 5 });
  }, userDataDir);
  await page.reload();
  const row = page.locator('.sidebar-item').filter({ hasText: 'Ongoing work' });
  await row.click();
  const project = await connectToProject(page);
  const tabs = project.locator('.tab-bar .tab');
  await expect(tabs).toHaveCount(1);
  await expect(project.locator('.terminal-loading:visible')).toHaveCount(0);
  const command = "printf 'before-window-move\\n'; sleep 4; printf 'after-window-move\\n'";
  await project.locator('.xterm:visible').click();
  await project.keyboard.type(command);
  await project.keyboard.press('Enter');
  await expect.poll(async () => (await readActiveTerminalText(project)).split('\n')).toContain('before-window-move');
  await project.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+Shift+\\`);
  await expect(tabs).toHaveCount(2);
  await openAgentTab(project);
  await sendAgentPrompt(project, 'text:started|delay:1800|text:after detach|permission:Write|text:after approval');
  const messages = project.locator('.agent-messages:visible');
  await expect(messages).toContainText('started');
  const draft = project.locator('.agent-textarea:visible');
  await draft.fill('carry this draft');
  await row.click({ button: 'right' });
  await page.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
  await expect(page.getByRole('button', { name: 'Go to Project Window' })).toBeVisible();
  await expect(messages).toContainText('after detach');
  await expect(draft).toHaveValue('carry this draft');
  const approval = project.locator('.agent-permission:visible');
  await expect(approval).toContainText('Write');
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().find(window => window.getTitle() === 'Ongoing work')?.close());
  await expect(page.getByRole('button', { name: 'Go to Project Window' })).toHaveCount(0);
  await expect(approval).toContainText('Write');
  await approval.getByText('Allow once', { exact: true }).click();
  await expect(messages).toContainText('after approval');
  await expect(draft).toHaveValue('carry this draft');
  await tabs.first().click();
  await expect(project.locator('.split-pane .xterm')).toHaveCount(2);
  await expect.poll(async () => (await readActiveTerminalText(project)).split('\n')).toContain('after-window-move');
  expect((await readActiveTerminalText(project)).split('\n')).toContain('before-window-move');
});

test.describe('native Project Window focus', () => {
  test.use({ electronActivation: 'native' });
  test.skip(process.platform === 'darwin' && process.env.SHELF_E2E_NATIVE_FOCUS !== '1',
    'Opt in to foreground window activation on macOS');

  test('selecting a detached project keeps focus in the main window until Go to Project Window', async ({ shelfApp: { app, page, userDataDir } }) => {
    const directory = path.join(userDataDir, 'second');
    mkdirSync(directory);
    await page.evaluate(async ({ cwd, second }) => {
      await window.shelfApi.project.add({ name: 'Foreground A', cwd, connection: { type: 'local' }, maxTabs: 5 });
      await window.shelfApi.project.add({ name: 'Foreground B', cwd: second, connection: { type: 'local' }, maxTabs: 5 });
    }, { cwd: userDataDir, second: directory });
    await page.reload();
    const activateShell = () => app.evaluate(({ app, BrowserWindow }) => {
      const shell = BrowserWindow.getAllWindows()[0];
      shell.show();
      shell.focus();
      if (process.platform === 'darwin') app.focus({ steal: true });
      return shell.id;
    });
    const shellId = await activateShell();
    const focused = () => app.evaluate(({ BaseWindow }) => BaseWindow.getFocusedWindow()?.id);
    await expect.poll(focused).toBe(shellId);
    const first = page.locator('.sidebar-item').filter({ hasText: 'Foreground A' });
    const second = page.locator('.sidebar-item').filter({ hasText: 'Foreground B' });
    await first.click();
    const project = await connectToProject(page);
    await first.click({ button: 'right' });
    await page.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
    const windowId = await app.evaluate(({ BaseWindow }) =>
      BaseWindow.getAllWindows().find(window => window.getTitle() === 'Foreground A')?.id);
    expect(windowId).toBeDefined();
    await activateShell();
    await second.click();
    await expect(page.locator('.connect-prompt')).toContainText('Foreground B');
    await first.press('Enter');
    const go = page.getByRole('button', { name: 'Go to Project Window' });
    await expect(go).toBeVisible();
    await expect.poll(focused).toBe(shellId);
    await go.click();
    await expect.poll(focused).toBe(windowId);
    await expect(project.locator('.tab-bar .tab.active')).toHaveCount(1);
  });
});
