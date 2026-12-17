import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PROJECT_EDIT_FIELD, PROJECT_MUTATION } from '../src/shared/project-mutations';
import { IPC } from '../src/shared/ipc-channels';
import type { Page } from '@playwright/test';
import { connectToProject, expect, openAgentTab, readActiveTerminalText, sendAgentPrompt, selectFolderFromPicker, selectTheme, test } from './helpers';

async function sendToTerminal(page: Page, command: string, size?: { cols: number; rows: number }) {
  await expect(page.locator('.terminal-loading')).toHaveCount(0);
  await page.evaluate(({ command, size }) => {
    const cache = (window as unknown as { __shelfTerminalCache__: Map<string, { term: { element: HTMLElement } }> }).__shelfTerminalCache__;
    const visible = document.querySelector('.terminal-container:not([style*="display: none"])');
    const tabId = [...cache].find(([, value]) => visible?.contains(value.term.element))?.[0];
    if (!tabId) throw new Error('No visible terminal');
    if (size) window.shelfApi.pty.resize(tabId, size.cols, size.rows);
    window.shelfApi.pty.input(tabId, command + '\r');
  }, { command, size });
}

test('detached Quick Note uses its own Project and rejects Notes requests for another root', async ({ shelfApp: { app, page, userDataDir } }) => {
  await selectFolderFromPicker(page);
  await connectToProject(page);
  const projectId = await page.locator('.sidebar-item.active').getAttribute('data-project-id');
  expect(projectId).toBeTruthy();
  const otherCwd = join(userDataDir, 'other-root');
  await mkdir(otherCwd);
  const other = await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Other Notes root', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), otherCwd);
  const opening = app.waitForEvent('window');
  await page.locator('.sidebar-item.active').click({ button: 'right' });
  await page.getByRole('button', { name: 'Open in Project Window' }).click();
  const detached = await opening;
  await expect(detached).toHaveURL(new RegExp(`detachedProject=${projectId}`));
  await expect(page.getByText('This project is open in a separate window.')).toBeVisible();
  await expect(detached.locator('.terminal-container')).toBeVisible();
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await detached.keyboard.press(`${modifier}+n`);
  const draft = detached.locator('.quick-note-textarea');
  await expect(draft).toBeFocused();
  await draft.fill('Captured in the detached Project');
  await draft.press('Enter');
  await expect(draft).toHaveCount(0);
  const notes = await detached.evaluate(id => window.shelfApi.notes.listRoot(id), projectId!);
  expect(notes).toMatchObject([{ title: 'Captured in the detached Project' }]);

  await expect(detached.evaluate(id => window.shelfApi.notes.quickCreate(id, 'Rejected'), other.id))
    .rejects.toThrow('Notes Project owner frame');
  await expect(detached.evaluate(id => window.shelfApi.agentBoard.list(id, 'app'), other.id))
    .rejects.toThrow('Notes Project owner frame');
  await expect(detached.evaluate(id => window.shelfApi.notesImport.start(id, 'local'), other.id))
    .rejects.toThrow('owning Shelf project window');
  await expect(page.evaluate(id => window.shelfApi.notesImport.start(id, 'local'), projectId!))
    .rejects.toThrow('owning Shelf project window');

  const file = join(userDataDir, 'Detached import.md');
  await writeFile(file, 'Imported in the detached Project.\n');
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, file);
  await detached.getByRole('button', { name: 'Notes', exact: true }).click();
  await detached.getByRole('button', { name: 'New note' }).click();
  await detached.getByRole('button', { name: 'Import local files' }).click();
  const importDialog = detached.getByRole('dialog', { name: 'Import local files' });
  await importDialog.getByRole('button', { name: 'Import selected' }).click();
  await expect(importDialog.getByRole('status')).toContainText('Imported 1 file.');
  await importDialog.getByRole('button', { name: 'Done' }).click();
  await expect(detached.locator('.notes-list-title').getByText('Detached import.md')).toBeVisible();
  expect(await page.evaluate(id => window.shelfApi.notes.listRoot(id), other.id)).toEqual([]);
});

for (const theme of ['catppuccin-mocha', 'catppuccin-latte']) {
  test(`project window replays terminal output and shares ${theme} appearance`, async ({ shelfApp: { app, page } }, testInfo) => {
    await selectTheme(page, theme);
    await selectFolderFromPicker(page);
    await connectToProject(page);
    const colors = await page.locator('html').evaluate(element => ({
      font: getComputedStyle(element).getPropertyValue('--font-interface'),
      background: getComputedStyle(element).backgroundColor,
    }));
    await sendToTerminal(page, "printf 'shelf-before-%s\\n' detach");
    await expect.poll(() => readActiveTerminalText(page)).toContain('shelf-before-detach');
    const projectId = await page.locator('.sidebar-item.active').getAttribute('data-project-id');
    const opening = app.waitForEvent('window');
    await page.locator('.sidebar-item.active').click({ button: 'right' });
    await page.getByRole('button', { name: 'Open in Project Window' }).click();
    const detached = await opening;
    await expect(detached).toHaveURL(new RegExp(`detachedProject=${projectId}`));
    await expect(page.getByText('This project is open in a separate window.')).toBeVisible();
    await expect.poll(() => readActiveTerminalText(detached)).toContain('shelf-before-detach');
    expect(await detached.locator('html').evaluate(element => ({
      font: getComputedStyle(element).getPropertyValue('--font-interface'),
      background: getComputedStyle(element).backgroundColor,
    }))).toEqual(colors);
    expect(await detached.evaluate(() => window.shelfApi.project.getAll())).toHaveLength(1);
    await expect(detached.evaluate(() => window.shelfApi.project.update('other-project', {} as never)))
      .rejects.toThrow('Project belongs to another renderer');

    await detached.screenshot({ path: testInfo.outputPath(`${theme}-detached.png`) });
    await page.screenshot({ path: testInfo.outputPath(`${theme}-main-notice.png`) });
    await page.evaluate(async () => {
      const settings = await window.shelfApi.settings.load();
      await window.shelfApi.settings.save({ ...settings, interfaceFontFamily: 'serif' }, settings);
    });
    await expect(detached.locator('html')).toHaveCSS('--font-interface', 'serif');


    await sendToTerminal(detached, "stty size; printf 'shelf-after-%s\\n' detach", { cols: 91, rows: 31 });
    await expect.poll(() => readActiveTerminalText(detached)).toContain('31 91');
    await expect.poll(() => readActiveTerminalText(detached)).toContain('shelf-after-detach');
    await page.getByRole('button', { name: 'Return to Main Window' }).click();
    await expect.poll(() => readActiveTerminalText(page)).toContain('shelf-after-detach');
    await expect.poll(() => detached.isClosed()).toBe(true);
    await sendToTerminal(page, "stty size; printf 'shelf-after-%s\\n' return", { cols: 103, rows: 39 });
    await expect.poll(() => readActiveTerminalText(page)).toContain('39 103');
    await expect.poll(() => readActiveTerminalText(page)).toContain('shelf-after-return');
  });
}

test('retains Agent streaming and drafts and transfers a pending permission on close', async ({ shelfApp: { app, page } }) => {
  await selectFolderFromPicker(page);
  await connectToProject(page);
  await openAgentTab(page);
  const messages = page.locator('.agent-messages:visible');
  const pending = page.getByRole('group', { name: /Allow Write/ });
  const openMenu = async () => {
    await page.locator('.sidebar-item.active').click({ button: 'right' });
    await page.getByRole('button', { name: 'Open in Project Window' }).click();
  };
  await sendAgentPrompt(page, 'permission:restricted');
  await expect(pending).toBeVisible();
  await openMenu();
  const error = page.getByRole('dialog', { name: 'Project Window', exact: true });
  await expect(error).toContainText('Resolve the pending Agent permission request');
  await error.getByRole('button', { name: 'OK' }).click();
  await pending.getByRole('button', { name: 'Deny', exact: true }).click();
  await expect(messages).toContainText('permission denied: Write');

  await sendAgentPrompt(page, 'text:handoff-start|delay:1800|text:handoff-end|permission:restricted');
  await expect(messages.getByText('handoff-start', { exact: true })).toBeVisible();
  await page.locator('.agent-textarea:visible').fill('Draft stays with this Agent');
  const opening = app.waitForEvent('window');
  await openMenu();
  const detached = await opening;
  const detachedInput = detached.locator('.agent-textarea:visible');
  await expect(detachedInput).toHaveValue('Draft stays with this Agent');
  await expect(detached.locator('.agent-messages:visible').getByText('handoff-end', { exact: true })).toBeVisible();
  await expect(detached.getByRole('group', { name: /Allow Write/ })).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find(window => new URL(window.webContents.getURL()).searchParams.has('detachedProject'))?.close();
  });
  await expect(pending).toBeVisible();
  await expect(page.locator('.agent-textarea:visible')).toHaveValue('Draft stays with this Agent');
  await pending.getByRole('button', { name: 'Deny', exact: true }).click();
  await expect(messages.getByText('permission denied: Write (Denied by user)', { exact: true })).toHaveCount(2);
  await expect(pending).toHaveCount(0);
});

test('applies a reduced window limit immediately while retaining existing windows', async ({ shelfApp: { app, page } }) => {
  await page.evaluate(async () => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, maxProjectWindows: 2 }, settings);
  });
  for (const name of ['shelf-test-a', 'shelf-test-b', 'shelf-test-c']) {
    await selectFolderFromPicker(page, name);
    await connectToProject(page);
  }
  async function open(name: string) {
    const opening = app.waitForEvent('window');
    await page.locator('.sidebar-item', { hasText: name }).click({ button: 'right' });
    await page.getByRole('button', { name: 'Open in Project Window' }).click();
    const detached = await opening;
    await expect(detached.locator('.terminal-container:visible')).toBeVisible();
    return detached;
  }
  const first = await open('shelf-test-a');
  const second = await open('shelf-test-b');
  await page.evaluate(async () => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, maxProjectWindows: 1 }, settings);
  });
  await expect(first.locator('.terminal-container:visible')).toBeVisible();
  await expect(second.locator('.terminal-container:visible')).toBeVisible();
  const third = page.locator('.sidebar-item', { hasText: 'shelf-test-c' });
  await third.click({ button: 'right' });
  const openItem = page.getByRole('button', { name: 'Open in Project Window' });
  await expect(openItem).toBeDisabled();
  await page.keyboard.press('Escape');
  await first.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect.poll(() => first.isClosed()).toBe(true);
  await third.click({ button: 'right' });
  await expect(openItem).toBeDisabled();
  await page.keyboard.press('Escape');
  await second.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect.poll(() => second.isClosed()).toBe(true);
  await open('shelf-test-c');
});

test('keeps PTY exit and a new permission queued while the detached renderer has not attached', async ({ shelfApp: { app, page } }) => {
  await selectFolderFromPicker(page);
  await connectToProject(page);
  await openAgentTab(page);
  await sendAgentPrompt(page, 'text:before-gap|delay:2500|permission:restricted');
  await expect(page.locator('.agent-messages:visible').getByText('before-gap', { exact: true })).toBeVisible();
  await page.locator('.tab-bar .tab').first().click();
  await sendToTerminal(page, "sleep 1; printf 'final-%s\\n' output; exit 7");

  await app.evaluate(({ app }, restoreChannel) => {
    app.once('browser-window-created', (_event, window) => {
      const renderer = window.webContents;
      const send = renderer.send.bind(renderer);
      renderer.send = (channel, ...args: unknown[]) => {
        if (channel !== restoreChannel) {
          send(channel, ...args);
          return;
        }
        setTimeout(() => { if (!renderer.isDestroyed()) send(channel, ...args); }, 3_000);
      };
    });
  }, IPC.PROJECT_WINDOW_RESTORE);

  const opening = app.waitForEvent('window');
  await page.locator('.sidebar-item.active').click({ button: 'right' });
  await page.getByRole('button', { name: 'Open in Project Window' }).click();
  const detached = await opening;
  await expect(page.getByText('This project is open in a separate window.')).toBeVisible();
  await expect(detached.locator('.terminal-container:visible')).toHaveCount(0);
  await expect.poll(() => readActiveTerminalText(detached), { timeout: 7_000 }).toContain('Process exited with code 7');
  await expect.poll(() => readActiveTerminalText(detached)).toContain('final-output');
  await detached.locator('.tab-bar .tab').last().click();
  const pending = detached.getByRole('group', { name: /Allow Write/ });
  await expect(pending).toHaveCount(1);
  await pending.getByRole('button', { name: 'Deny', exact: true }).click();
  await expect(detached.locator('.agent-messages:visible').getByText('permission denied: Write (Denied by user)', { exact: true })).toHaveCount(1);
  await expect(pending).toHaveCount(0);
});

test('warns in a same-document dialog before reopening a Web Tab', async ({ shelfApp: { app, page } }) => {
  await selectFolderFromPicker(page);
  await connectToProject(page);
  await page.locator('.tab-add').click();
  await page.getByRole('button', { name: 'Web', exact: true }).click();
  await expect(page.locator('webview')).toHaveCount(1);
  await page.locator('.sidebar-item.active').click({ button: 'right' });
  await page.getByRole('button', { name: 'Open in Project Window' }).click();
  const confirm = page.getByRole('dialog', { name: 'Open in Project Window' });
  await expect(confirm).toContainText('Web Tabs will reload');
  await expect(await confirm.evaluate(element => element instanceof HTMLDialogElement && element.open)).toBe(true);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  const opening = app.waitForEvent('window');
  await confirm.getByRole('button', { name: 'Open in Project Window' }).click();
  const detached = await opening;
  await expect(detached).toHaveURL(/detachedProject=/);
  await expect(detached.locator('webview')).toHaveCount(1);
  await expect(page.locator('webview')).toHaveCount(0);
});

test.describe('native focus', () => {
  test.use({ electronActivation: 'native' });
  test.skip(process.env.SHELF_E2E_NATIVE_FOCUS !== '1', 'Native focus requires an explicitly enabled desktop run');

  test('selecting the detached project leaves focus in Main until Go to Window', async ({ shelfApp: { app, page } }) => {
    await selectFolderFromPicker(page);
    await connectToProject(page);
    const main = await app.browserWindow(page);
    await main.evaluate(window => { window.show(); window.focus(); });
    if (process.platform === 'darwin') await app.evaluate(({ app }) => app.focus({ steal: true }));

    const opening = app.waitForEvent('window');
    const project = page.locator('.sidebar-item.active');
    await project.click({ button: 'right' });
    await page.getByRole('button', { name: 'Open in Project Window' }).click();
    const detached = await opening;
    await expect(detached.locator('.terminal-container:visible')).toBeVisible();
    await project.click();
    await expect.poll(() => main.evaluate(window => window.isFocused())).toBe(true);
    await page.getByRole('button', { name: 'Go to Window' }).click();
    const detachedWindow = await app.browserWindow(detached);
    await expect.poll(() => detachedWindow.evaluate(window => window.isFocused())).toBe(true);
  });
});

test('keeps split panes, tab order, and selected tab across both moves', async ({ shelfApp: { app, page } }) => {
  await selectFolderFromPicker(page);
  await connectToProject(page);
  await openAgentTab(page);
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(`${modifier}+Shift+\\`);
  await page.locator('.tab-bar .tab-agent').click();
  await expect(page.locator('.split-view .split-pane:visible')).toHaveCount(2);
  const readTabs = (window: Page) => window.locator('.tab-bar .tab').evaluateAll(tabs =>
    tabs.map(tab => ({ active: tab.classList.contains('active'), text: tab.textContent })));
  const tabs = await readTabs(page);
  const opening = app.waitForEvent('window');
  await page.locator('.sidebar-item.active').click({ button: 'right' });
  await page.getByRole('button', { name: 'Open in Project Window' }).click();
  const detached = await opening;
  await expect(detached.locator('.split-view .split-pane:visible')).toHaveCount(2);
  expect(await readTabs(detached)).toEqual(tabs);
  await page.getByRole('button', { name: 'Return to Main Window' }).click();
  await expect(page.locator('.split-view .split-pane:visible')).toHaveCount(2);
  expect(await readTabs(page)).toEqual(tabs);
});

test('keeps the original presentation when the project window fails to load', async ({ shelfApp: { app, page } }) => {
  await selectFolderFromPicker(page);
  await connectToProject(page);
  await sendToTerminal(page, "printf 'before-load-%s\\n' failure");
  await expect.poll(() => readActiveTerminalText(page)).toContain('before-load-failure');
  await app.evaluate(({ app }) => {
    app.once('browser-window-created', (_event, window) => {
      window.loadFile = async () => { throw new Error('Test project window load failure'); };
    });
  });
  await page.locator('.sidebar-item.active').click({ button: 'right' });
  await page.getByRole('button', { name: 'Open in Project Window' }).click();
  const error = page.getByRole('dialog', { name: 'Project Window', exact: true });
  await expect(error).toContainText('Test project window load failure');
  await error.getByRole('button', { name: 'OK' }).click();
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  await sendToTerminal(page, "printf 'after-load-%s\\n' failure");
  await expect.poll(() => readActiveTerminalText(page)).toContain('after-load-failure');
  expect(await readActiveTerminalText(page)).toContain('before-load-failure');
});

test('detached worktree tabs follow the current parent provider ceiling', async ({ shelfApp: { app, page, userDataDir } }) => {
  const cwd = join(userDataDir, 'child-checkout');
  await mkdir(cwd);
  const { parent, child } = await page.evaluate(async ({ parentCwd, childCwd }) => {
    const parent = await window.shelfApi.project.add({
      name: 'Provider ceiling', cwd: parentCwd, connection: { type: 'local' }, maxTabs: 5,
    });
    const child = await window.shelfApi.project.add({
      name: parent.name, cwd: childCwd, connection: parent.connection, maxTabs: 5,
      parentProjectId: parent.id, worktreeBranch: 'provider-ceiling', baseBranch: 'main',
    });
    return { parent, child };
  }, { parentCwd: userDataDir, childCwd: cwd });
  const restrict = (before: typeof parent.allowedAgentProviders, value: typeof parent.allowedAgentProviders) =>
    page.evaluate(({ id, kind, field, before, value }) => window.shelfApi.project.update(id, {
      kind, edits: [{ field, before, value }],
    }), { id: parent.id, kind: PROJECT_MUTATION.EDIT, field: PROJECT_EDIT_FIELD.ALLOWED_AGENT_PROVIDERS, before, value });
  expect(await restrict(undefined, ['claude', 'codex'])).toMatchObject({ ok: true });
  await page.reload();
  const row = page.locator(`[data-project-id="${child.id}"]`);
  await row.click();
  await connectToProject(page);
  const opening = app.waitForEvent('window');
  await row.click({ button: 'right' });
  await page.getByRole('button', { name: 'Open in Project Window' }).click();
  const detached = await opening;
  await expect(detached).toHaveURL(new RegExp(`detachedProject=${child.id}`));
  expect(await detached.evaluate(async () => (await window.shelfApi.project.getAll())[0].inheritedAgentProviders))
    .toEqual(['claude', 'codex']);
  const menuButtons = detached.getByRole('group', { name: 'New tab types' }).getByRole('button');
  await detached.locator('.tab-add').click({ button: 'right' });
  await expect(menuButtons).toHaveText(['Terminal', 'Claude', 'Codex', 'Web']);
  expect(await restrict(['claude', 'codex'], ['codex'])).toMatchObject({ ok: true });
  await expect(menuButtons).toHaveText(['Terminal', 'Codex', 'Web']);
});
