import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { connectToProject, expect, readActiveTerminalText, shelfModalPage, test } from './helpers';
import { SHELF_MODAL, SHELF_MODAL_PARAM, type ShelfModalKind } from '../src/shared/shelf-modal';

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
      const overlay = urls.findLastIndex(value => value && new URL(value).searchParams.has(modalParam));
      return {
        ownerId: owner.id, visible: children[index].getVisible(), bounds: children[index].getBounds(),
        overlay: overlay < 0 ? null : {
          aboveProject: overlay > index, visible: children[overlay].getVisible(), bounds: children[overlay].getBounds(),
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
    overlay: { aboveProject: true, visible: true, fillsOwner: true },
  });
  const shade = popup.locator('.folder-picker-overlay, .quick-note-overlay');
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
