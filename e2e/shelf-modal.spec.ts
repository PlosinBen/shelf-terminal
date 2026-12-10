import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { connectToProject, expect, modalDismissed, openAgentTab, readActiveTerminalText, sendAgentPrompt, shelfModalPage, worktreePanel, globalRequestPanel, stubLocalFonts, test } from './helpers';
import { SHELF_MODAL, SHELF_MODAL_PARAM } from '../src/shared/shelf-modal';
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

async function assertNativeRemoveLayer(app: ElectronApplication, shell: Page, popup: Page) {
  await expect.poll(() => app.evaluate(({ BrowserWindow, WebContentsView }, { url, modalParam, kind }) => {
    const owner = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url);
    const modal = owner?.contentView.children.find(view => view instanceof WebContentsView
      && new URL(view.webContents.getURL() || 'about:blank').searchParams.get(modalParam) === kind);
    if (!(modal instanceof WebContentsView) || !owner) return null;
    const [width, height] = owner.getContentSize();
    const bounds = modal.getBounds();
    return {
      visible: modal.getVisible(),
      fillsOwner: bounds.x === 0 && bounds.y === 0 && bounds.width === width && bounds.height === height,
      backgroundThrottling: modal.webContents.getBackgroundThrottling(),
    };
  }, { url: shell.url(), modalParam: SHELF_MODAL_PARAM, kind: SHELF_MODAL.removeProject })).toEqual({
    visible: true, fillsOwner: true, backgroundThrottling: true,
  });
  await expect(shell.locator('.terminal-container:visible')).toBeVisible();
  const shade = popup.locator('.settings-overlay');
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

test('Shell dialogs preserve the Terminal pane and draft input', async ({ shelfApp: { page, userDataDir } }) => {
  const { project } = await openProject(page, userDataDir);
  const input = project.locator('.xterm-helper-textarea');
  await expect(input).toBeFocused();
  await expect.poll(() => readActiveTerminalText(project)).toMatch(/[%$#>]\s*$/);
  await project.keyboard.type('draft');
  await project.keyboard.press('ControlOrMeta+o');
  const picker = page.getByRole('dialog', { name: 'New Project' });
  const filter = picker.getByRole('textbox', { name: 'Search folders or enter a path' });
  await expect(filter).toBeFocused();
  await filter.fill('keep picker open');
  await project.keyboard.press('Escape');
  await expect(filter).toHaveValue('');
  await project.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(input).toBeFocused();

  await project.keyboard.press('ControlOrMeta+n');
  const note = page.getByRole('dialog', { name: 'Quick Note' });
  const draft = note.getByRole('textbox');
  await expect(draft).toBeFocused();
  await draft.fill('note draft');
  await project.keyboard.press('Shift+Enter');
  await project.keyboard.type('next line');
  await expect(draft).toHaveValue('note draft\nnext line');
  await draft.press('Enter');
  await expect(note).toBeHidden();
  const projectId = (await page.locator('.terminal-section').getAttribute('data-active-project-id'))!;
  await expect.poll(() => page.evaluate(id => window.shelfApi.notes.list(id), projectId))
    .toEqual([expect.objectContaining({ title: 'note draft' })]);
  await expect(input).toBeFocused();
  await expect.poll(() => readActiveTerminalText(project)).toContain('draft');
  await project.keyboard.press('Control+u');
  await project.keyboard.type("printf 'modal-focus-restored\\n'");
  await project.keyboard.press('Enter');
  await expect.poll(() => readActiveTerminalText(project)).toMatch(/\nmodal-focus-restored\n/);
});

test('Shell preview opens the source document and project dialogs preserve the pane', async ({ shelfApp: { page, userDataDir } }) => {
  await stubLocalFonts(page);
  const { project } = await openProject(page, userDataDir);
  const terminal = project.locator('.xterm-helper-textarea');
  await expect(terminal).toBeFocused();
  await project.keyboard.press('ControlOrMeta+p');
  const commands = project.getByRole('dialog', { name: 'Quick Commands' });
  await expect(commands.getByRole('textbox')).toBeFocused();
  await project.keyboard.press('Escape');
  await expect(commands).toBeHidden();
  await expect(terminal).toBeFocused();

  writeFileSync(path.join(userDataDir, 'preview.md'), '# Modal document');
  const projectId = (await page.locator('.terminal-section').getAttribute('data-active-project-id'))!;
  await page.evaluate(async ({ projectId, projectAttr, noteAttr }) => {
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
  await page.getByRole('link', { name: 'Shelf note preview fixture' }).click();
  const preview = page.getByRole('dialog', { name: 'Link preview' });
  await expect(preview).toContainText('# Modal document');
  await preview.getByRole('button', { name: 'Open in Web tab' }).click();
  await expect(preview).toBeHidden();
  await expect(project.locator('.web-tab:visible')).toBeVisible();

  const address = project.locator('.web-tab-address');
  await address.focus();
  await project.keyboard.press('ControlOrMeta+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('combobox', { name: 'Theme' }).selectOption('nord');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settings).toBeHidden();
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(46, 52, 64)');
  await expect(address).toBeFocused();

  await project.keyboard.press('ControlOrMeta+p');
  await project.getByRole('button', { name: 'Edit Project' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit Project' });
  const name = editor.getByRole('textbox', { name: 'Name', exact: true });
  await expect(name).toBeFocused();
  await name.fill('Edited in the Shell');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(page.getByRole('group', { name: 'Edited in the Shell', exact: true })).toBeVisible();

  await openAgentTab(project);
  await sendAgentPrompt(project, 'text:[unsupported](mailto:agent@example.invalid)');
  const source = project.getByRole('link', { name: 'unsupported' });
  await source.click();
  await expect(preview.getByRole('button', { name: 'Close' })).toBeFocused();
  await project.keyboard.press('Escape');
  await expect(preview).toBeHidden();
});

test('Remove Project keeps the Shell Terminal visible and rejects a changed removal group', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  const { row, project } = await openProject(shell, userDataDir);
  const rootId = await shell.evaluate(async () => (await window.shelfApi.project.getAll()).find(project => project.name === 'Modal Project')!.id);
  const openRemove = async () => {
    await row.click({ button: 'right' });
    await shell.getByRole('button', { name: 'Remove', exact: true }).click();
    return shelfModalPage(shell, SHELF_MODAL.removeProject);
  };
  await project.keyboard.press('ControlOrMeta+w');
  const cancelled = await shelfModalPage(shell, SHELF_MODAL.removeProject);
  await expect(cancelled.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await assertNativeRemoveLayer(app, shell, cancelled);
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

test('Worktree Create restores focus to its Agent composer', async ({ shelfApp: { page, userDataDir } }) => {
  const cwd = path.join(userDataDir, 'modal-repository');
  mkdirSync(cwd);
  execFileSync('git', ['init', '-b', 'main', cwd]);
  execFileSync('git', ['-C', cwd, '-c', 'user.name=E2E', '-c', 'user.email=e2e@example.test', 'commit', '--allow-empty', '-m', 'initial']);
  const { project } = await openProject(page, cwd);
  await openAgentTab(project);
  await sendAgentPrompt(project, 'worktree_create:feature/modal-review');
  const dialog = page.getByRole('dialog', { name: 'New Worktree' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(project.locator('.agent-textarea:visible')).toBeFocused();
});

test('Finish and Abandon preserve the live Worktree in the Shell', async ({ shelfApp: { page: shell, userDataDir } }) => {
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
  const openFromShell = async (verb: 'Finish' | 'Abandon') => {
    await row.click({ button: 'right' });
    await shell.getByRole('button', { name: verb, exact: true }).click();
  };
  for (const verb of ['Finish', 'Abandon'] as const) {
    await openFromShell(verb);
    const panel = await worktreePanel(shell);
    await expect(panel.page().getByRole('dialog', { name: `${verb} Worktree` })).toBeVisible();
    await panel.getByRole('button', { name: 'Cancel' }).click();
    await modalDismissed(panel);
  }

  await sendAgentPrompt(project, 'worktree_finish');
  const finish = await worktreePanel(shell);
  await expect(finish.page().getByRole('dialog', { name: 'Finish Worktree' })).toBeVisible();
  await finish.getByRole('button', { name: 'Cancel' }).click();
  await modalDismissed(finish);
  await expect(project.locator('.agent-textarea:visible')).toBeFocused();

  await openFromShell('Abandon');
  const abandon = shell.getByRole('dialog', { name: 'Abandon Worktree' });
  await expect(abandon).toBeVisible();
  await abandon.getByRole('button', { name: 'Cancel' }).click();
  await expect(abandon).toBeHidden();
  expect(git('worktree', 'list', '--porcelain').toString()).toContain(childCwd);
});

test('global requests preserve the Shell composer and restore input', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  const { project } = await openProject(shell, userDataDir);
  await openAgentTab(project);
  const composer = project.locator('.agent-textarea:visible');
  await composer.fill('draft remains here');
  const projectId = (await shell.locator('.terminal-section').getAttribute('data-active-project-id'))!;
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
    expect(panel.page()).toBe(shell);
    await panel.page().keyboard.press('Escape').catch(error => { if (!panel.page().isClosed()) throw error; });
    await modalDismissed(panel);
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
  expect(protective.page()).toBe(shell);
  await protective.getByRole('button', { name: 'Cancel' }).click();
  await modalDismissed(protective);

});
