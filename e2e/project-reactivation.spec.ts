import { IPC } from '../src/shared/ipc-channels';
import { SHELF_MODAL } from '../src/shared/shelf-modal';
import { connectToProject, expect, openAgentTab, projectContents, shelfModalPage, test } from './helpers';

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });
test.skip(process.platform !== 'darwin', 'Replays the macOS Electron focus event order');

test('reactivation returns input to the original Project pane and composer caret', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
  await shell.evaluate(async cwd => {
    await window.shelfApi.project.add({ name: 'Reactivation', cwd, connection: { type: 'local' }, maxTabs: 5 });
  }, userDataDir);
  await shell.reload();
  await shell.locator('.sidebar-item').click();
  const project = await connectToProject(shell);
  const projectId = await (await projectContents(app, project)).evaluate(contents => contents.id);
  const simulateActivation = () => app.evaluate(({ BrowserWindow, webContents }, id) => {
    const shellWindow = BrowserWindow.getAllWindows()[0];
    const projectContents = webContents.fromId(id)!;
    const shellContents = shellWindow.webContents;
    let owner: Electron.WebContents | undefined = projectContents;
    const getFocused = webContents.getFocusedWebContents;
    const focusProject = projectContents.focus;
    webContents.getFocusedWebContents = () => owner ?? null;
    projectContents.focus = () => {
      owner = projectContents;
      projectContents.emit('focus');
    };
    try {
      projectContents.emit('focus');
      owner = undefined;
      shellContents.emit('blur');
      projectContents.emit('blur');
      shellWindow.emit('blur');
      owner = shellContents;
      shellContents.emit('focus');
      shellWindow.emit('focus');
      return { owner: owner.id, visible: shellWindow.isVisible() };
    } finally {
      webContents.getFocusedWebContents = getFocused;
      projectContents.focus = focusProject;
    }
  }, projectId);

  const inputs = await app.evaluateHandle(({ ipcMain }, channel) => {
    const received: { tabId: string; data: string }[] = [];
    ipcMain.on(channel, (_event, input: { tabId: string; data: string }) => received.push(input));
    return received;
  }, IPC.PTY_INPUT);
  const recipients = (key: string) => inputs.evaluate((received, data) => received.filter(input => input.data === data).map(input => input.tabId), key);

  await project.keyboard.press('Meta+Shift+\\');
  await project.locator('.tab-bar .tab').first().click();
  const terminals = project.locator('.split-pane .xterm-helper-textarea');
  await expect(terminals).toHaveCount(2);
  for (const [index, before, after] of [[0, 'a', 'x'], [1, 'b', 'y']] as const) {
    const terminal = terminals.nth(index);
    await terminal.focus();
    await project.keyboard.type(before);
    await expect.poll(() => recipients(before)).toHaveLength(1);
    expect(await simulateActivation()).toEqual({ owner: projectId, visible: false });
    await expect(terminal).toBeFocused();
    await project.keyboard.type(after);
    await expect.poll(() => recipients(after)).toEqual(await recipients(before));
  }
  expect(await recipients('a')).not.toEqual(await recipients('b'));

  await openAgentTab(project);
  const composer = project.locator('.agent-textarea:visible');
  await composer.fill('stay here');
  await composer.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(8, 8));
  expect(await simulateActivation()).toEqual({ owner: projectId, visible: false });
  await expect(composer).toBeFocused();
  await project.keyboard.type('!');
  await expect(composer).toHaveValue('stay her!e');
  expect(await composer.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(9);

  await project.keyboard.press('Meta+n');
  const modal = await shelfModalPage(project, SHELF_MODAL.quickNote);
  const note = modal.getByRole('textbox');
  await expect(note).toBeFocused();
  const shellId = await (await app.browserWindow(shell)).evaluate(window => window.webContents.id);
  expect(await simulateActivation()).toEqual({ owner: shellId, visible: false });
  await note.press('x');
  await expect(note).toHaveValue('x');
  await modal.keyboard.down('Escape').catch(error => { if (!modal.isClosed()) throw error; });
  await expect.poll(() => modal.isClosed()).toBe(true);
  expect(await simulateActivation()).toEqual({ owner: projectId, visible: false });
  await expect(composer).toBeFocused();
  expect(await composer.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(9);
});
