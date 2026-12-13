import { AUTHORIZATION_IPC, type AuthorizationRequest } from '../src/shared/authorization';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { connectToProject, expect, modalDismissed, openAgentTab, readActiveTerminalText, selectTheme, sendAgentPrompt, worktreePanel, globalRequestPanel, stubLocalFonts, test } from './helpers';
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

async function escapeDialog(dialog: Locator) {
  await dialog.page().keyboard.press('Escape');
  await expect(dialog).toBeHidden();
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
  await settings.getByRole('tab', { name: 'Appearance', exact: true }).click();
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
  const window = await app.browserWindow(shell);
  const layerCount = await window.evaluate(win => win.contentView.children.length);
  const rootId = await shell.evaluate(async () => (await window.shelfApi.project.getAll()).find(project => project.name === 'Modal Project')!.id);
  const openRemove = async () => {
    await row.click({ button: 'right' });
    await shell.getByRole('button', { name: 'Remove', exact: true }).click();
    return shell.getByRole('dialog', { name: 'Remove Project' });
  };
  await project.keyboard.press('ControlOrMeta+w');
  const cancelled = shell.getByRole('dialog', { name: 'Remove Project' });
  await expect(cancelled.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(cancelled).toHaveJSProperty('open', true);
  await expect(shell.locator('.terminal-container:visible')).toBeVisible();
  expect(await window.evaluate(win => win.contentView.children.length)).toBe(layerCount);
  await escapeDialog(cancelled);
  await expect(row).toBeVisible();

  const stale = await openRemove();
  await expect(stale).toBeVisible();
  const childCwd = path.join(userDataDir, 'late-child');
  mkdirSync(childCwd);
  await shell.evaluate(({ parentProjectId, cwd }) => window.shelfApi.project.add({
    name: 'Late Child', cwd, parentProjectId, connection: { type: 'local' }, maxTabs: 5,
  }), { parentProjectId: rootId, cwd: childCwd });
  await stale.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(stale.getByRole('alert')).toContainText('Project changed');
  expect(await shell.evaluate(async id => (await window.shelfApi.project.getAll()).some(project => project.id === id), rootId)).toBe(true);
  await escapeDialog(stale);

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
  await stubLocalFonts(shell);
  const { project } = await openProject(shell, userDataDir);
  await openAgentTab(project);
  const composer = project.locator('.agent-textarea:visible');
  await composer.fill('draft remains here');
  const projectId = (await shell.locator('.terminal-section').getAttribute('data-active-project-id'))!;
  await app.evaluate(({ ipcMain, BrowserWindow }, { channels, auth }) => {
    const fixture = { resolutions: [] as string[], pending: [] as AuthorizationRequest[] };
    ipcMain.removeHandler(auth.current);
    ipcMain.handle(auth.current, () => fixture.pending);
    Object.assign(globalThis, { globalModalFixture: fixture });
    for (const channel of channels) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_event, payload: { decision: string }) => {
        fixture.resolutions.push(payload.decision);
        fixture.pending = [];
        BrowserWindow.getAllWindows()[0].webContents.send(auth.changed);
      });
    }
  }, { channels: [IPC.WEB_PERMISSION_RESOLVE, IPC.WEB_BROWSER_OPEN_RESOLVE], auth: AUTHORIZATION_IPC });

  for (const channel of ['web-fetch', 'browser-open', IPC.EXTERNAL_URL_INTENT_REQUEST]) {
    await composer.focus();
    await composer.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(5, 5));
    const settings = shell.getByRole('dialog', { name: 'Settings', exact: true });
    if (channel === 'web-fetch') {
      await shell.getByRole('button', { name: 'Settings', exact: true }).click();
      await expect(settings.getByLabel('Default Local Path')).toBeVisible();
    }
    await app.evaluate(({ BrowserWindow }, { shellUrl, projectId, channel, external, auth }) => {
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
        const fixture = (globalThis as typeof globalThis & {
          globalModalFixture: { pending: AuthorizationRequest[] };
        }).globalModalFixture;
        const kind = channel === 'web-fetch' ? 'web-fetch' : 'browser-open';
        fixture.pending = [{ projectId, requestId: channel, kind, expiresAt: Date.now() + 300_000,
          meta: { projectId, url, origin: new URL(url).origin, method: 'GET', registrableDomain: null },
        } as AuthorizationRequest];
        shell.send(auth.changed);
      }
    }, { shellUrl: shell.url(), projectId, channel, external: IPC.EXTERNAL_URL_INTENT_REQUEST, auth: AUTHORIZATION_IPC });
    if (channel === 'web-fetch') {
      await expect(shell.locator('dialog:modal')).toHaveCount(1);
      await escapeDialog(settings);
    }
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

test('Settings first frame under Terminal and Agent load, with both themes', async ({ shelfApp: { page, userDataDir } }, info) => {
  await selectTheme(page, 'catppuccin-mocha');
  for (const name of ['Background Load', 'Foreground Input']) mkdirSync(path.join(userDataDir, name));
  await page.evaluate(async cwd => {
    for (const name of ['Background Load', 'Foreground Input']) {
      await window.shelfApi.project.add({ name, cwd: cwd + '/' + name, connection: { type: 'local' }, maxTabs: 5 });
    }
  }, userDataDir);
  await page.reload();
  const backgroundRow = page.getByRole('group', { name: 'Background Load', exact: true });
  const row = page.getByRole('group', { name: 'Foreground Input', exact: true });
  await backgroundRow.click();
  const background = await connectToProject(page);
  await background.locator('.xterm-helper-textarea:visible').pressSequentially('while true; do printf "benchmark output\\n"; sleep 0.01; done');
  await background.keyboard.press('Enter');
  await expect.poll(() => readActiveTerminalText(background)).toMatch(/^benchmark output$/m);
  await openAgentTab(background);
  await expect(background.locator('.agent-textarea:visible')).toBeEditable();
  await row.click();
  const foreground = await connectToProject(page);
  await openAgentTab(foreground);
  await expect(foreground.locator('.agent-textarea:visible')).toBeEditable();
  await backgroundRow.click();
  await sendAgentPrompt(background, Array.from({ length: 160 }, (_, i) => 'text:benchmark-stream-' + i + '|delay:25').join('|'));
  await expect(background.locator('.agent-messages:visible')).toContainText('benchmark-stream-0');
  await row.click();
  const settingsButton = page.getByRole('button', { name: 'Settings', exact: true });
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const samples: { mountedMs: number; frameMs: number; nextFrameMs: number }[] = [];
  for (let i = 0; i < 7; i++) {
    await settingsButton.evaluate(button => {
      button.addEventListener('click', () => {
        const start = performance.now();
        let mountedMs: number | undefined;
        const frame = () => {
          const overlay = document.querySelector('dialog:modal[aria-label="Settings"] .settings-overlay');
          if (overlay) mountedMs ??= performance.now() - start;
          if (!overlay || Number(getComputedStyle(overlay).opacity) === 0) {
            requestAnimationFrame(frame);
            return;
          }
          const frameMs = performance.now() - start;
          requestAnimationFrame(() => button.setAttribute('data-settings-frame-sample',
            JSON.stringify({ mountedMs, frameMs, nextFrameMs: performance.now() - start })));
        };
        requestAnimationFrame(frame);
      }, { capture: true, once: true });
      button.removeAttribute('data-settings-frame-sample');
    });
    await settingsButton.click();
    await expect(settingsButton).toHaveAttribute('data-settings-frame-sample', /\d/);
    samples.push(JSON.parse((await settingsButton.getAttribute('data-settings-frame-sample'))!));
    await expect(settings.getByLabel('Default Local Path')).toBeVisible();
    await escapeDialog(settings);
  }
  console.log('Settings click to dialog frame (ms):', JSON.stringify(samples));
  await expect(page.locator('.agent-msg-reply', { hasText: 'benchmark-stream-0' })).toHaveCount(1);
  await expect(page.locator('.agent-msg-reply', { hasText: 'benchmark-stream-159' })).toHaveCount(0);
  await settingsButton.click();
  await settings.getByRole('tab', { name: 'Appearance', exact: true }).click();
  await expect(settings.getByRole('combobox', { name: 'Theme' })).toHaveValue('catppuccin-mocha');
  await settings.screenshot({ path: info.outputPath('mocha-settings.png'), animations: 'disabled', scale: 'css' });
  await escapeDialog(settings);

  const captureRemove = async (theme: string) => {
    await row.click({ button: 'right' });
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    const removal = page.getByRole('dialog', { name: 'Remove Project', exact: true });
    await expect(removal).toBeVisible();
    await removal.screenshot({ path: info.outputPath(`${theme}-remove-project.png`), animations: 'disabled', scale: 'css' });
    await escapeDialog(removal);
  };
  await captureRemove('mocha');
  await selectTheme(page, 'catppuccin-latte');
  await settingsButton.click();
  await settings.getByRole('tab', { name: 'Appearance', exact: true }).click();
  await expect(settings.getByRole('combobox', { name: 'Theme' })).toHaveValue('catppuccin-latte');
  await settings.screenshot({ path: info.outputPath('latte-settings.png'), animations: 'disabled', scale: 'css' });
  await escapeDialog(settings);
  await captureRemove('latte');
});
