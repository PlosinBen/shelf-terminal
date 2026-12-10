import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { connectToProject, expect, modalDismissed, openAgentTab, readActiveTerminalText, sendAgentPrompt, shelfModalPage, worktreePanel, globalRequestPanel, stubLocalFonts, test } from './helpers';
import { SHELF_MODAL, SHELF_MODAL_PARAM, type ShelfModalKind } from '../src/shared/shelf-modal';
import { IPC } from '../src/shared/ipc-channels';
import type { ExternalUrlIntentInput } from '../src/shared/external-url-intent';
import { LINK_OPEN } from '../src/shared/link-open-intent';

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });

async function openProject(shell: Page, cwd: string) {
  await shell.evaluate(cwd => window.shelfApi.project.add({
    name: 'Modal Project', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), cwd);
  await shell.reload();
  const row = shell.getByRole('group', { name: 'Modal Project', exact: true });
  await row.click();
  return { row, project: await connectToProject(shell) };
}

function layers(app: ElectronApplication, project: Page) {
  return app.evaluate(({ BaseWindow }, { url, modalParam }) => {
    for (const owner of BaseWindow.getAllWindows()) {
      const children = owner.contentView.children;
      const urls = children.map(view => (view as Electron.WebContentsView).webContents?.getURL());
      const index = urls.indexOf(url);
      if (index < 0) continue;
      const overlay = urls.findLastIndex(value => value && (new URL(value).searchParams.has(modalParam) || new URLSearchParams(new URL(value).hash.slice(1)).has(modalParam)));
      return {
        ownerId: owner.id, visible: children[index].getVisible(), bounds: children[index].getBounds(),
        overlay: overlay < 0 ? null : {
          aboveProject: overlay > index, visible: children[overlay].getVisible(), bounds: children[overlay].getBounds(),
          backgroundThrottling: (children[overlay] as Electron.WebContentsView).webContents.getBackgroundThrottling(),
          contentSize: owner.getContentSize(),
        },
      };
    }
    throw new Error('Project has no native owner');
  }, { url: project.url(), modalParam: SHELF_MODAL_PARAM });
}

async function assertLayer(app: ElectronApplication, project: Page, before: Awaited<ReturnType<typeof layers>>, popup: Page) {
  await expect.poll(async () => {
    const { overlay, ...background } = await layers(app, project);
    return {
      background, overlay: overlay && {
        ...overlay, fillsOwner: overlay.bounds.x === 0 && overlay.bounds.y === 0
          && overlay.bounds.width === overlay.contentSize[0] && overlay.bounds.height === overlay.contentSize[1],
      },
    };
  }).toMatchObject({
    background: { ownerId: before.ownerId, visible: true, bounds: before.bounds },
    overlay: { aboveProject: true, visible: true, fillsOwner: true, backgroundThrottling: true },
  });
  const shade = popup.locator('.folder-picker-overlay, .quick-note-overlay, .settings-overlay, .web-perm-overlay');
  const alpha = await shade.evaluate(element => {
    const pixel = document.createElement('canvas').getContext('2d')!;
    pixel.fillStyle = getComputedStyle(element).backgroundColor;
    pixel.fillRect(0, 0, 1, 1);
    return pixel.getImageData(0, 0, 1, 1).data[3];
  });
  expect(alpha).toBeGreaterThan(0);
  expect(alpha).toBeLessThan(255);
}

async function escapePopup(popup: Page) {
  await popup.keyboard.down('Escape').catch(error => { if (!popup.isClosed()) throw error; });
  await expect.poll(() => popup.isClosed()).toBe(true);
}

function backgroundBlocks(app: ElectronApplication, target: number | string) {
  return app.evaluate(({ webContents }, target) => {
    const contents = typeof target === 'number' ? webContents.fromId(target)
      : webContents.getAllWebContents().find(contents => contents.getURL() === target);
    if (!contents) throw new Error('Missing background WebContents');
    return [
      ['before-input-event', { type: 'keyDown', key: 'x' }],
      ['before-mouse-event', { type: 'mouseDown', x: 5, y: 5, button: 'left' }],
    ].map(([type, input]) => {
      let prevented = false;
      contents.emit(type as string, { preventDefault: () => { prevented = true; } }, input);
      return prevented;
    });
  }, target);
}

test('Shell modals preserve the embedded Terminal and block background input', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  const { project } = await openProject(shell, userDataDir);
  const input = project.locator('.xterm-helper-textarea');
  await expect(input).toBeFocused();
  await expect.poll(() => readActiveTerminalText(project)).toMatch(/[%$#>]\s*$/);
  await project.keyboard.type('draft');
  await expect.poll(() => readActiveTerminalText(project)).toContain('draft');
  const before = await layers(app, project);
  expect(before.visible).toBe(true);
  await shell.getByRole('button', { name: 'New project', exact: true }).click();
  const picker = await shelfModalPage(shell, SHELF_MODAL.newProject);
  const filter = picker.getByRole('textbox', { name: 'Search folders or enter a path' });
  await expect(filter).toBeFocused();
  await assertLayer(app, project, before, picker);
  expect(await backgroundBlocks(app, shell.url())).toEqual([true, true]);
  expect(await backgroundBlocks(app, project.url())).toEqual([true, true]);
  await filter.fill('keep picker open');
  await picker.keyboard.press('Escape');
  await expect(filter).toHaveValue('');
  await escapePopup(picker);
  await expect(input).toBeFocused();

  await shell.keyboard.press('ControlOrMeta+n');
  const note = await shelfModalPage(shell, SHELF_MODAL.quickNote);
  const draft = note.getByRole('textbox');
  await expect(draft).toBeFocused();
  await assertLayer(app, project, before, note);
  await draft.fill('note draft');
  await note.keyboard.press('Shift+Enter');
  await note.keyboard.type('next line');
  await expect(draft).toHaveValue('note draft\nnext line');
  await note.keyboard.down('Enter').catch(error => { if (!note.isClosed()) throw error; });
  await expect.poll(() => note.isClosed()).toBe(true);
  const projectId = new URL(project.url()).searchParams.get('projectWindow')!;
  await expect.poll(() => shell.evaluate(id => window.shelfApi.notes.list(id), projectId))
    .toEqual([expect.objectContaining({ title: 'note draft' })]);
  await expect(input).toBeFocused();
  await expect.poll(() => readActiveTerminalText(project)).toContain('draft');
  await project.keyboard.press('Control+u');
  await project.keyboard.type("printf 'modal-focus-restored\\n'");
  await project.keyboard.press('Enter');
  await expect.poll(() => readActiveTerminalText(project)).toMatch(/\nmodal-focus-restored\n/);
  await expect.poll(() => layers(app, project)).toEqual(before);
  expect(await backgroundBlocks(app, shell.url())).toEqual([false, false]);
  expect(await backgroundBlocks(app, project.url())).toEqual([false, false]);

  const cwd = path.join(userDataDir, 'added-from-native-picker');
  mkdirSync(cwd);
  await shell.getByRole('button', { name: 'New project', exact: true }).click();
  const add = await shelfModalPage(shell, SHELF_MODAL.newProject);
  const target = add.getByRole('textbox');
  await target.fill(cwd);
  await target.press('Enter');
  await expect(add.getByRole('navigation', { name: 'Folder path' })).toContainText('added-from-native-picker');
  await add.getByRole('button', { name: 'Select', exact: true }).click();
  await expect.poll(() => add.isClosed()).toBe(true);
  await expect(shell.getByRole('group', { name: 'added-from-native-picker', exact: true })).toBeVisible();
});

test('ordinary dialogs retain their Project owner and Shell previews open the source document', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  await stubLocalFonts(shell);
  const { row, project } = await openProject(shell, userDataDir);
  const terminal = project.locator('.xterm-helper-textarea');
  await expect(terminal).toBeFocused();
  const before = await layers(app, project);
  const shellScrim = shell.locator('.shelf-modal-scrim');
  await project.keyboard.press('ControlOrMeta+p');
  const commands = project.getByRole('dialog', { name: 'Quick Commands' });
  await expect(commands.getByRole('textbox')).toBeFocused();
  await expect(shellScrim).toBeVisible();
  expect(await backgroundBlocks(app, shell.url())).toEqual([true, true]);
  expect(await layers(app, project)).toEqual(before);
  await project.keyboard.press('Escape');
  await expect(shellScrim).toBeHidden();
  await expect(terminal).toBeFocused();

  writeFileSync(path.join(userDataDir, 'preview.md'), '# Modal document');
  const projectId = new URL(project.url()).searchParams.get('projectWindow')!;
  await shell.evaluate(async ({ projectId, projectAttr, noteAttr }) => {
    const note = await window.shelfApi.notes.create(projectId);
    const container = document.createElement('div');
    container.setAttribute(projectAttr, projectId);
    container.setAttribute(noteAttr, note.id);
    const link = document.createElement('a');
    link.href = './preview.md';
    link.textContent = 'Shelf note preview fixture';
    container.append(link);
    document.querySelector('.sidebar')!.append(container);
  }, { projectId, projectAttr: LINK_OPEN.projectAttribute, noteAttr: LINK_OPEN.noteAttribute });
  await shell.getByRole('link', { name: 'Shelf note preview fixture' }).click();
  const preview = await shelfModalPage(shell, SHELF_MODAL.linkPreview);
  await expect(preview.getByRole('dialog', { name: 'Link preview' })).toContainText('# Modal document');
  await assertLayer(app, project, before, preview);
  await preview.getByRole('button', { name: 'Open in Web tab' }).click().catch(error => { if (!preview.isClosed()) throw error; });
  await expect.poll(() => preview.isClosed()).toBe(true);
  await expect(project.locator('.web-tab:visible')).toBeVisible();

  await row.click({ button: 'right' });
  await shell.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
  await expect(shell.getByRole('button', { name: 'Go to Project Window' })).toBeVisible();
  const detached = await layers(app, project);
  expect(detached.ownerId).not.toBe(before.ownerId);
  const address = project.locator('.web-tab-address');
  await address.focus();
  await project.keyboard.press('ControlOrMeta+,');
  const settings = await shelfModalPage(project, SHELF_MODAL.settings);
  await assertLayer(app, project, detached, settings);
  await settings.getByRole('combobox', { name: 'Theme' }).selectOption('nord');
  const settingsDialog = settings.getByRole('dialog', { name: 'Settings' });
  await settingsDialog.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(settingsDialog);
  await expect(shell.locator('body')).toHaveCSS('background-color', 'rgb(46, 52, 64)');
  await expect(address).toBeFocused();

  await project.keyboard.press('ControlOrMeta+p');
  await project.getByRole('button', { name: 'Edit Project' }).click();
  const editor = await shelfModalPage(project, SHELF_MODAL.editProject);
  await assertLayer(app, project, detached, editor);
  const name = editor.getByRole('textbox', { name: 'Name', exact: true });
  await expect(name).toBeFocused();
  await name.fill('Edited from detached Project');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => editor.isClosed()).toBe(true);
  await expect(shell.getByRole('group', { name: 'Edited from detached Project', exact: true })).toBeVisible();
  await expect(shellScrim).toBeHidden();

  await openAgentTab(project);
  await sendAgentPrompt(project, 'text:[unsupported](mailto:agent@example.invalid)');
  const source = project.getByRole('link', { name: 'unsupported' });
  await source.click();
  const localPreview = project.getByRole('dialog', { name: 'Link preview' });
  await expect(localPreview.getByRole('button', { name: 'Close' })).toBeFocused();
  await project.keyboard.press('Escape');
  await expect(localPreview).toBeHidden();
  const composer = project.locator('.agent-textarea:visible');
  await composer.fill('draft to preserve');
  await project.getByRole('button', { name: 'Clear History', exact: true }).click();
  const clear = project.getByRole('dialog', { name: 'Clear history?' });
  await expect(clear.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await clear.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue('draft to preserve');
});

test('Project shortcuts keep native modal ownership and restore a Web tab field after detach', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  const server = createServer((_request, response) => response
    .writeHead(200, { 'Content-Type': 'text/html' }).end('<label>Guest draft <input value="visible guest draft"></label>'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing Web fixture address');
    const { row, project } = await openProject(shell, userDataDir);
    await project.locator('.tab-add').click();
    await project.getByText('Web', { exact: true }).click();
    await expect(project.getByRole('button', { name: 'Reload', exact: true })).toBeEnabled();
    const field = project.locator('.web-tab-address');
    await field.fill(`http://127.0.0.1:${address.port}/`);
    await field.press('Enter');
    const guestId = await project.locator('webview').evaluate(element => (element as unknown as Electron.WebviewTag).getWebContentsId());
    const guestText = () => app.evaluate(({ webContents }, id) => webContents.fromId(id)!.executeJavaScript('document.querySelector("input")?.value'), guestId);
    await expect.poll(guestText).toBe('visible guest draft');

    const openAndCancel = async (kind: ShelfModalKind, shortcut: string) => {
      await field.focus();
      await field.evaluate((input: HTMLInputElement) => input.setSelectionRange(4, 4));
      const before = await layers(app, project);
      await project.keyboard.press(shortcut);
      const popup = await shelfModalPage(project, kind);
      await expect(popup.getByRole('textbox')).toBeFocused();
      await assertLayer(app, project, before, popup);
      expect(await backgroundBlocks(app, guestId)).toEqual([true, true]);
      expect(await guestText()).toBe('visible guest draft');
      await escapePopup(popup);
      await expect(field).toBeFocused();
      expect(await field.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(4);
      await expect.poll(() => layers(app, project)).toEqual(before);
      expect(await backgroundBlocks(app, guestId)).toEqual([false, false]);
      return before.ownerId;
    };
    const embedded = await openAndCancel(SHELF_MODAL.newProject, 'ControlOrMeta+o');
    await row.click({ button: 'right' });
    await shell.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
    await expect(shell.getByRole('button', { name: 'Go to Project Window' })).toBeVisible();
    expect(await openAndCancel(SHELF_MODAL.quickNote, 'ControlOrMeta+n')).not.toBe(embedded);
    expect(await guestText()).toBe('visible guest draft');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('Remove Project keeps the embedded Project visible and rejects a changed removal group', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  const { row, project } = await openProject(shell, userDataDir);
  const before = await layers(app, project);
  const rootId = await shell.evaluate(async () => (await window.shelfApi.project.getAll()).find(project => project.name === 'Modal Project')!.id);
  const openRemove = async () => {
    await row.click({ button: 'right' });
    await shell.getByRole('button', { name: 'Remove', exact: true }).click();
    return shelfModalPage(shell, SHELF_MODAL.removeProject);
  };
  await project.keyboard.press('ControlOrMeta+w');
  const cancelled = await shelfModalPage(shell, SHELF_MODAL.removeProject);
  await expect(cancelled.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await assertLayer(app, project, before, cancelled);
  expect(await backgroundBlocks(app, shell.url())).toEqual([true, true]);
  expect(await backgroundBlocks(app, project.url())).toEqual([true, true]);
  await escapePopup(cancelled);
  await expect(row).toBeVisible();
  expect(await backgroundBlocks(app, project.url())).toEqual([false, false]);

  const stale = await openRemove();
  await expect(stale.getByRole('dialog', { name: 'Remove Project' })).toBeVisible();
  const childCwd = path.join(userDataDir, 'late-child');
  mkdirSync(childCwd);
  await shell.evaluate(({ parentProjectId, cwd }) => window.shelfApi.project.add({
    name: 'Late Child', cwd, parentProjectId, connection: { type: 'local' }, maxTabs: 5,
  }), { parentProjectId: rootId, cwd: childCwd });
  await stale.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(stale.getByRole('alert')).toContainText('Project changed');
  expect(await shell.evaluate(async id => (await window.shelfApi.project.getAll()).some(project => project.id === id), rootId)).toBe(true);
  await escapePopup(stale);

  const current = await openRemove();
  await expect(current.getByText('Late Child', { exact: false })).toBeVisible();
  await current.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(row).toHaveCount(0);
});

for (const detached of [false, true]) {
  test(`Worktree Create keeps its ${detached ? 'detached' : 'embedded'} Project visible and blocks background input`, async ({ shelfApp: { app, page: shell, userDataDir } }) => {
    const cwd = path.join(userDataDir, 'modal-repository');
    mkdirSync(cwd);
    execFileSync('git', ['init', '-b', 'main', cwd]);
    execFileSync('git', ['-C', cwd, '-c', 'user.name=E2E', '-c', 'user.email=e2e@example.test', 'commit', '--allow-empty', '-m', 'initial']);
    const { row, project } = await openProject(shell, cwd);
    await openAgentTab(project);
    if (detached) {
      await row.click({ button: 'right' });
      await shell.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
      await expect(shell.getByRole('button', { name: 'Go to Project Window' })).toBeVisible();
    }
    const before = await layers(app, project);
    await sendAgentPrompt(project, 'worktree_create:feature/modal-review');
    let dialog = shell.getByRole('dialog', { name: 'New Worktree' });
    await expect.poll(async () => {
      for (const page of project.context().pages()) {
        const candidate = page.getByRole('dialog', { name: 'New Worktree' });
        if (await candidate.isVisible()) {
          dialog = candidate;
          return true;
        }
      }
      return false;
    }).toBe(true);
    await assertLayer(app, project, before, dialog.page());
    expect(await backgroundBlocks(app, project.url())).toEqual([true, true]);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await modalDismissed(dialog);
    expect(await backgroundBlocks(app, project.url())).toEqual([false, false]);
    await expect(project.locator('.agent-textarea:visible')).toBeFocused();
  });
}

test('Finish and Abandon preserve the live Worktree in their initiating window', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  const cwd = path.join(userDataDir, 'base');
  const childCwd = path.join(userDataDir, 'feature');
  mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync('git', ['-C', cwd, ...args]);
  git('init', '-b', 'main');
  git('-c', 'user.name=E2E', '-c', 'user.email=e2e@example.test', 'commit', '--allow-empty', '-m', 'initial');
  git('worktree', 'add', '-b', 'feature', childCwd);
  await shell.evaluate(async ({ cwd, childCwd }) => {
    const base = await window.shelfApi.project.add({ name: 'Main', cwd, connection: { type: 'local' }, maxTabs: 5 });
    await window.shelfApi.project.add({
      name: 'Feature', cwd: childCwd, connection: { type: 'local' }, maxTabs: 5,
      parentProjectId: base.id, baseBranch: 'main', worktreeBranch: 'feature',
    });
  }, { cwd, childCwd });
  await shell.reload();
  const row = shell.getByRole('group', { name: 'feature', exact: true });
  await row.click();
  const project = await connectToProject(shell);
  await openAgentTab(project);
  const before = await layers(app, project);
  const openFromShell = async (verb: 'Finish' | 'Abandon') => {
    await row.click({ button: 'right' });
    await shell.getByRole('button', { name: verb, exact: true }).click();
  };
  for (const verb of ['Finish', 'Abandon'] as const) {
    await openFromShell(verb);
    const panel = await worktreePanel(shell);
    await expect(panel.page().getByRole('dialog', { name: `${verb} Worktree` })).toBeVisible();
    await assertLayer(app, project, before, panel.page());
    expect(await backgroundBlocks(app, shell.url())).toEqual([true, true]);
    expect(await backgroundBlocks(app, project.url())).toEqual([true, true]);
    await panel.getByRole('button', { name: 'Cancel' }).click();
    await modalDismissed(panel);
    expect(await backgroundBlocks(app, project.url())).toEqual([false, false]);
  }

  await row.click({ button: 'right' });
  await shell.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
  const detached = await layers(app, project);
  expect(detached.ownerId).not.toBe(before.ownerId);
  await sendAgentPrompt(project, 'worktree_finish');
  const finish = await worktreePanel(shell);
  await expect(finish.page().getByRole('dialog', { name: 'Finish Worktree' })).toBeVisible();
  await assertLayer(app, project, detached, finish.page());
  expect(await backgroundBlocks(app, shell.url())).toEqual([false, false]);
  expect(await backgroundBlocks(app, project.url())).toEqual([true, true]);
  await finish.getByRole('button', { name: 'Cancel' }).click();
  await modalDismissed(finish);
  await expect(project.locator('.agent-textarea:visible')).toBeFocused();

  await openFromShell('Abandon');
  const abandon = shell.getByRole('dialog', { name: 'Abandon Worktree' });
  await expect(abandon).toBeVisible();
  expect(await layers(app, project)).toEqual(detached);
  expect(await backgroundBlocks(app, project.url())).toEqual([false, false]);
  await abandon.getByRole('button', { name: 'Cancel' }).click();
  await expect(abandon).toBeHidden();
  expect(git('worktree', 'list', '--porcelain').toString()).toContain(childCwd);
});

for (const detached of [false, true]) {
  test(`global requests preserve their ${detached ? 'detached' : 'embedded'} owner and restore input`, async ({ shelfApp: { app, page: shell, userDataDir } }) => {
    const { row, project } = await openProject(shell, userDataDir);
    await openAgentTab(project);
    const composer = project.locator('.agent-textarea:visible');
    await composer.fill('draft remains here');
    if (detached) {
      await row.click({ button: 'right' });
      await shell.getByRole('button', { name: 'Move Tabs to Project Window' }).click();
      await expect(shell.getByRole('button', { name: 'Go to Project Window' })).toBeVisible();
    }
    const projectId = new URL(project.url()).searchParams.get('projectWindow')!;
    const before = await layers(app, project);
    await app.evaluate(({ ipcMain }, channels) => {
      const fixture = { resolutions: [] as string[] };
      Object.assign(globalThis, { globalModalFixture: fixture });
      for (const channel of channels) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, payload: { decision: string }) => fixture.resolutions.push(payload.decision));
      }
    }, [IPC.WEB_PERMISSION_RESOLVE, IPC.WEB_BROWSER_OPEN_RESOLVE]);

    for (const channel of [IPC.WEB_PERMISSION_REQUEST, IPC.WEB_BROWSER_OPEN_REQUEST, IPC.EXTERNAL_URL_INTENT_REQUEST]) {
      await composer.focus();
      await composer.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(5, 5));
      await app.evaluate(({ BrowserWindow }, { shellUrl, projectId, channel, external }) => {
        const shell = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === shellUrl)!.webContents;
        const url = 'https://permission.example.invalid/login';
        if (channel === external) {
          const hooks = globalThis as typeof globalThis & {
            __shelfTestRequestExternalUrlIntent: (input: ExternalUrlIntentInput) => Promise<string>;
            globalModalFixture: { resolutions: string[] };
          };
          void hooks.__shelfTestRequestExternalUrlIntent({
            url, reason: 'Isolated example', source: { kind: 'project-note', projectId, noteId: 'sample' },
          }).then(decision => hooks.globalModalFixture.resolutions.push(decision));
        } else {
          shell.send(channel, {
            projectId, requestId: channel, url, origin: new URL(url).origin, method: 'GET', registrableDomain: null,
          });
        }
      }, { shellUrl: shell.url(), projectId, channel, external: IPC.EXTERNAL_URL_INTENT_REQUEST });
      const panel = await globalRequestPanel(shell);
      await expect(panel.getByRole('dialog')).toBeFocused();
      await assertLayer(app, project, before, panel.page());
      expect(await backgroundBlocks(app, project.url())).toEqual([true, true]);
      expect(await backgroundBlocks(app, shell.url())).toEqual(detached ? [false, false] : [true, true]);
      await panel.page().keyboard.press('Escape').catch(error => { if (!panel.page().isClosed()) throw error; });
      await modalDismissed(panel);
      expect(await backgroundBlocks(app, project.url())).toEqual([false, false]);
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue('draft remains here');
      expect(await composer.evaluate((input: HTMLTextAreaElement) => input.selectionStart)).toBe(5);
    }
    await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & {
      globalModalFixture: { resolutions: string[] };
    }).globalModalFixture.resolutions)).toEqual(['deny', 'deny', 'cancel']);

    await project.evaluate(() => { window.open('https://protected.example.invalid/'); });
    const protective = await globalRequestPanel(shell, '.external-url-intent-overlay');
    await expect(protective.locator('.external-url-intent-source')).toHaveText('Requested by: Shelf app window');
    await assertLayer(app, project, before, protective.page());
    await protective.getByRole('button', { name: 'Cancel' }).click();
    await modalDismissed(protective);

    if (detached) {
      await shell.evaluate(({ projectId, destination }) => {
        void window.shelfApi.linkOpen({
          url: 'https://note.example.invalid/', reason: 'Link from a Shell note', destination,
          source: { kind: 'project-note', projectId, noteId: 'shell-note' },
        });
      }, { projectId, destination: LINK_OPEN.external });
      const note = await globalRequestPanel(shell, '.external-url-intent-overlay');
      expect(note.page()).toBe(shell);
      await expect(note.locator('.external-url-intent-source')).toContainText('Note shell-note');
      expect(await layers(app, project)).toEqual(before);
      expect(await backgroundBlocks(app, project.url())).toEqual([false, false]);
      await note.getByRole('button', { name: 'Cancel' }).click();
      await modalDismissed(note);
    }
  });
}
