import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  connectToProject, expect, modalDismissed, readActiveTerminalText, shelfModalPanel,
  stubLocalFonts, test, worktreePanel,
} from './helpers';

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const shellMarker = '__PROJECT_SHELL_STARTED__';

async function editProject(page: Page, name: string) {
  await page.locator('.sidebar-item').filter({ hasText: name }).first().click({ button: 'right' });
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  return shelfModalPanel(page, '.project-edit-panel');
}

async function saveShell(page: Page, name: string, value: string) {
  const panel = await editProject(page, name);
  await panel.getByRole('textbox', { name: 'Terminal Shell', exact: true }).fill(value);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(panel);
}

function customShell(dir: string) {
  const executable = path.join(dir, 'custom shell');
  fs.writeFileSync(executable, `#!/bin/sh\nprintf '${shellMarker}\\n'\nexec /bin/sh "$@"\n`, { mode: 0o755 });
  return executable;
}

test('Settings General saves the Local Windows shell preference', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  await stubLocalFonts(page);
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = await shelfModalPanel(page, '.settings-panel');
  const shell = settings.getByRole('combobox', { name: 'Local Windows Default Terminal' });
  await expect(shell).toHaveValue('auto');
  await expect(shell.locator('option')).toHaveText([
    'Auto', 'PowerShell 7 (pwsh)', 'Windows PowerShell (powershell.exe)', 'Command Prompt (cmd.exe)',
  ]);
  await expect(shell).toHaveAccessibleDescription(/only to new Local Windows Terminal tabs.*pwsh\.exe, powershell\.exe, then cmd\.exe/);
  await settings.getByRole('spinbutton', { name: 'Max Project Windows' }).press('Tab');
  await expect(shell).toBeFocused();
  await shell.selectOption('cmd');
  await expect(shell).toHaveValue('cmd');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(settings);
  const saved = JSON.parse(fs.readFileSync(path.join(userDataDir, 'settings.json'), 'utf8'));
  expect(saved.settings.localWindowsTerminalShell).toBe('cmd');

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const reopened = await shelfModalPanel(page, '.settings-panel');
  await expect(reopened.getByRole('combobox', { name: 'Local Windows Default Terminal' })).toHaveValue('cmd');
  await reopened.getByRole('tabpanel', { name: 'General' }).evaluate(element => { element.scrollTop = 0; });
  await reopened.screenshot({ path: testInfo.outputPath('settings-general-terminal-shell.png') });
  await reopened.getByRole('button', { name: 'Close settings', exact: true }).click();
});

test.describe('Project Terminal Shell', () => {
  test.skip(process.platform === 'win32', 'Fixture executable and commands require a Unix host');

  test('edits and clears the override for new tabs while existing shells retain their state', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
    const name = 'Terminal Shell Project';
    const executable = customShell(userDataDir);
    const project = await page.evaluate(({ name, cwd }) => window.shelfApi.project.add({
      name, cwd, connection: { type: 'local' }, maxTabs: 5,
    }), { name, cwd: userDataDir });
    await page.reload();
    await page.setViewportSize({ width: 1000, height: 1000 });
    const runtime = await connectToProject(page);
    const tabs = runtime.locator('.tab-bar .tab');
    const terminalText = () => readActiveTerminalText(runtime);
    const send = async (command: string) => {
      await runtime.locator('.xterm-helper-textarea:visible').focus();
      await runtime.keyboard.type(command);
      await runtime.keyboard.press('Enter');
    };
    const newTerminal = async (count: number) => {
      await runtime.keyboard.press(`${modifier}+t`);
      await expect(tabs).toHaveCount(count);
      await expect(runtime.locator('.terminal-loading')).toBeHidden();
    };
    await expect(runtime.locator('.terminal-loading')).toBeHidden();
    await send('export SHELF_EXISTING_TAB=before-edit');
    await send('printf "__STATE_%s__\\n" "$SHELF_EXISTING_TAB"');
    await expect.poll(terminalText).toContain('__STATE_before-edit__');

    const panel = await editProject(page, name);
    const field = panel.getByRole('textbox', { name: 'Terminal Shell', exact: true });
    await expect(field).toBeEmpty();
    await field.fill('C:\\Program Files\\Git\\bin\\bash.exe');
    await field.blur();
    await panel.screenshot({ path: testInfo.outputPath('project-edit-terminal-shell.png') });
    await field.fill(executable);
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await modalDismissed(panel);

    await send('printf "__RETAINED_%s__\\n" "$SHELF_EXISTING_TAB"');
    await expect.poll(terminalText).toContain('__RETAINED_before-edit__');
    expect(await terminalText()).not.toContain(shellMarker);
    await newTerminal(2);
    await expect.poll(terminalText).toContain(shellMarker);

    await saveShell(page, name, path.join(userDataDir, 'missing shell'));
    await newTerminal(3);
    await expect.poll(terminalText).toContain('target executable is missing');
    await expect.poll(terminalText).toContain('Project Edit');
    await saveShell(page, name, '');
    const reopened = await editProject(page, name);
    await expect(reopened.getByRole('textbox', { name: 'Terminal Shell', exact: true })).toBeEmpty();
    await reopened.getByRole('button', { name: 'Cancel', exact: true }).click();
    await modalDismissed(reopened);
    const saved = JSON.parse(fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf8'));
    expect(saved.projects.find((entry: { id: string }) => entry.id === project.id)).not.toHaveProperty('terminalShell');

    await newTerminal(4);
    await send('printf "__DEFAULT_%s__\\n" OK');
    await expect.poll(terminalText).toContain('__DEFAULT_OK__');
    expect(await terminalText()).not.toContain(shellMarker);
    await tabs.nth(1).click();
    await expect.poll(terminalText).toContain(shellMarker);
  });

  test('New Worktree copies the parent shell and subsequent edits remain independent', async ({ shelfApp: { page, userDataDir } }) => {
    const cwd = path.join(userDataDir, 'shell-repo');
    fs.mkdirSync(cwd);
    execFileSync('git', ['init', '-b', 'main'], { cwd });
    execFileSync('git', ['-c', 'user.name=Shelf E2E', '-c', 'user.email=shelf@example.test', 'commit', '--allow-empty', '-m', 'Initial'], { cwd });
    const executable = customShell(userDataDir);
    const name = 'Shell Worktree Parent';
    const parent = await page.evaluate(input => window.shelfApi.project.add(input), {
      cwd, name, terminalShell: executable, connection: { type: 'local' }, maxTabs: 5,
    });
    await page.reload();
    await page.locator('.sidebar-item').filter({ hasText: name }).click({ button: 'right' });
    await page.getByRole('button', { name: 'New Worktree', exact: true }).click();
    const dialog = await worktreePanel(page);
    await dialog.locator('.worktree-input').fill('shell-child');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await modalDismissed(dialog, 30_000);
    const child = await page.evaluate(parentId => window.shelfApi.project.getAll()
      .then(projects => projects.find(project => project.parentProjectId === parentId)), parent.id);
    expect(child?.terminalShell).toBe(executable);
    await expect.poll(() => readActiveTerminalText(page)).toContain(shellMarker);
    await saveShell(page, name, '/bin/sh');
    const projects = await page.evaluate(() => window.shelfApi.project.getAll());
    expect(projects.find(project => project.id === parent.id)?.terminalShell).toBe('/bin/sh');
    expect(projects.find(project => project.id === child?.id)?.terminalShell).toBe(executable);
  });
});
