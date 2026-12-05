import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { connectToProject, test, expect } from './helpers';

test.use({ homeProjectDirectories: false });

const pickerShortcut = process.platform === 'darwin' ? 'Meta+p' : 'Control+p';

test('empty Command Picker opens Project Edit for the active project', async ({ shelfApp: { page: shell, userDataDir } }) => {
  await mkdir(path.join(userDataDir, 'other-project'));
  await shell.evaluate(async (cwd) => {
    const defaults = { cwd, connection: { type: 'local' } as const, maxTabs: 5 };
    await window.shelfApi.project.add({ ...defaults, cwd: `${cwd}/other-project`, name: 'Other Project', quickCommands: [
      { label: 'Other Command', command: 'pwd', target: 'current' },
    ] });
    await window.shelfApi.project.add({ ...defaults, name: 'Command Setup' });
  }, userDataDir);
  await shell.reload();
  await shell.locator('.sidebar-item', { hasText: 'Command Setup' }).click();
  const page = await connectToProject(shell);

  const terminal = page.locator('.terminal-container:visible .xterm-helper-textarea');
  const picker = page.locator('.command-picker');
  const filter = picker.getByRole('textbox');
  const edit = picker.getByRole('button', { name: 'Edit Project' });
  const editor = shell.locator('.project-edit-panel');
  const name = editor.getByRole('textbox', { name: 'Name', exact: true });

  const openEditor = async () => {
    await page.keyboard.press(pickerShortcut);
    await expect(filter).toBeFocused();
    await expect(picker).toContainText('No quick commands configured');
    await page.keyboard.press('Enter');
    await expect(filter).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(filter).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(edit).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(filter).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(picker).toBeHidden();
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('Command Setup');
  };

  await expect(terminal).toBeFocused();
  await openEditor();
  await name.fill('Discarded Name');
  await editor.getByRole('button', { name: 'Cancel', exact: true }).press('Enter');
  await expect(editor).toBeHidden();
  await expect(terminal).toBeFocused();

  await openEditor();
  await editor.getByRole('button', { name: '+ Add Command', exact: true }).press('Enter');
  await editor.getByPlaceholder('Label', { exact: true }).fill('Show Location');
  await editor.getByPlaceholder('command', { exact: true }).fill('pwd');
  await editor.getByRole('button', { name: 'Save', exact: true }).press('Enter');
  await expect(editor).toBeHidden();
  await expect(terminal).toBeFocused();

  await page.keyboard.press(pickerShortcut);
  await expect(filter).toBeFocused();
  await expect(picker).toContainText('Show Location');
  await filter.fill('Other Command');
  await expect(picker).toContainText('No matching commands');
  await expect(edit).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(terminal).toBeFocused();

  const projects = await shell.evaluate(() => window.shelfApi.project.getAll());
  expect(projects.find(project => project.name === 'Command Setup')?.quickCommands).toEqual([
    { label: 'Show Location', command: 'pwd', target: 'current' },
  ]);
  expect(projects.find(project => project.name === 'Other Project')?.quickCommands).toEqual([
    { label: 'Other Command', command: 'pwd', target: 'current' },
  ]);
});

test('invalid project folder shows the saved path and disables connection', async ({ shelfApp: { page, userDataDir } }) => {
  const missing = path.join(userDataDir, 'missing-project');
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Missing Folder', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), missing);
  await page.reload();
  const project = page.locator('.sidebar-item', { hasText: 'Missing Folder' });
  await project.click();
  const notice = page.locator('.invalid-folder-overlay');
  await expect(notice).toContainText('Invalid folder');
  await expect(notice).toContainText(missing);
  await expect(page.locator('.connect-prompt')).toBeHidden();
  await project.click({ button: 'right' });
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeDisabled();
});

test('Command Picker does not offer Project Edit for an unavailable worktree', async ({ shelfApp: { page, userDataDir } }) => {
  await page.evaluate(async cwd => {
    const defaults = { connection: { type: 'local' } as const, maxTabs: 5 };
    const parent = await window.shelfApi.project.add({ ...defaults, name: 'Parent', cwd });
    await window.shelfApi.project.add({
      ...defaults,
      name: 'Missing Worktree',
      cwd: `${cwd}/missing-worktree`,
      parentProjectId: parent.id,
      worktreeBranch: 'missing-worktree',
      worktreeState: { availability: 'missing', identity: null },
    });
  }, userDataDir);
  await page.reload();
  await page.locator('.sidebar-item.worktree-missing', { hasText: 'missing-worktree' }).click();
  await expect(page.getByText('Worktree is unavailable')).toBeVisible();
  await page.keyboard.press(pickerShortcut);
  const picker = page.locator('.command-picker');
  await expect(picker.getByRole('status')).toHaveText('No quick commands configured');
  await expect(picker.getByRole('button', { name: 'Edit Project' })).toHaveCount(0);
});
