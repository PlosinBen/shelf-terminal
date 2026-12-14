import fs from 'node:fs';
import path from 'node:path';
import type { Terminal } from '@xterm/xterm';
import type { Page } from '@playwright/test';
import { IPC } from '../src/shared/ipc-channels';
import { connectToProject, expect, modalDismissed, openAgentTab, readActiveTerminalText, shelfModalPanel, stubLocalFonts, test } from './helpers';

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });
test.skip(process.platform === 'win32' || !fs.existsSync('/bin/zsh'), 'Requires a real zsh PTY');

async function setup(page: Page, cwd: string, configure?: () => Promise<void>) {
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Terminal Actions', cwd, connection: { type: 'local' }, maxTabs: 5, terminalShell: '/bin/zsh',
  }), cwd);
  await page.reload();
  // Capture the product at its CSS viewport size without WebGL backbuffer scaling.
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value(this: HTMLCanvasElement, kind: string, options?: unknown) {
        return kind.startsWith('webgl') ? null : Reflect.apply(original, this, [kind, options]);
      },
    });
  });
  await page.setViewportSize({ width: 1120, height: 760 });
  await configure?.();
  return connectToProject(page);
}

async function command(page: Page, text: string) {
  const input = page.locator('.xterm-helper-textarea:visible');
  await expect(page.locator('.terminal-loading')).toHaveCount(0);
  await input.focus();
  await page.keyboard.insertText(text);
  await input.press('Enter');
}

const marks = (page: Page) => page.locator('.terminal-command-decoration:visible');

test('copies the bounded command and output, and restores text without executing it', async ({ shelfApp: { app, page, userDataDir } }, info) => {
  const runtime = await setup(page, fs.realpathSync(userDataDir));
  await openAgentTab(runtime);
  await expect(runtime.locator('.agent-textarea:visible')).toBeEnabled();
  await runtime.locator('.tab-bar .tab').first().click();
  await command(runtime, 'echo SHELF_RESTORE_DEMO');
  await expect(marks(runtime)).toHaveCount(1);
  await marks(runtime).first().click();
  const menu = await shelfModalPanel(runtime, '.terminal-command-menu');
  await expect(menu).toContainText(/Exit 0/);
  await expect(menu.getByRole('button', { name: 'Restore to input' })).toBeEnabled();
  await runtime.screenshot({ path: info.outputPath('terminal-gutter-menu.png') });
  await expect(menu.getByRole('button', { name: 'Copy output' })).toBeFocused();
  await runtime.keyboard.press('Tab');
  await expect(menu.getByRole('button', { name: 'Copy command' })).toBeFocused();
  await runtime.keyboard.press('Home');
  await runtime.keyboard.press('ArrowDown');
  await expect(menu.getByRole('button', { name: 'Copy command' })).toBeFocused();
  await runtime.keyboard.press('Enter');
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('echo SHELF_RESTORE_DEMO');
  await modalDismissed(menu);
  await marks(runtime).first().focus();
  await runtime.keyboard.press('Space');
  await menu.getByRole('button', { name: 'Copy output' }).click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('SHELF_RESTORE_DEMO\n');
  await modalDismissed(menu);

  await marks(runtime).first().click();
  await menu.getByRole('button', { name: 'Restore to input' }).click();
  await modalDismissed(menu);
  await expect.poll(() => readActiveTerminalText(runtime)).toMatch(/echo SHELF_RESTORE_DEMO\s*$/);
  await expect(marks(runtime)).toHaveCount(1);
  await marks(runtime).first().click();
  await expect(menu.getByRole('button', { name: 'Restore to input' })).toBeDisabled();
  await runtime.keyboard.press('Escape');
  await modalDismissed(menu);

  await runtime.locator('.xterm-helper-textarea:visible').press('Enter');
  await expect(marks(runtime)).toHaveCount(2);
});

test('reviews and appends to the chosen mounted Agent draft while retaining attachments', async ({ shelfApp: { app, page, userDataDir } }, info) => {
  const runtime = await setup(page, fs.realpathSync(userDataDir));
  await app.evaluate(({ ipcMain }, channel) => {
    (globalThis as any).terminalDraftSends = 0;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => { (globalThis as any).terminalDraftSends++; });
  }, IPC.AGENT_SEND);
  await openAgentTab(runtime);
  await expect(runtime.locator('.agent-textarea:visible')).toBeEnabled();
  await runtime.locator('.agent-textarea:visible').fill('Leave this first draft alone.');
  await openAgentTab(runtime);
  const composer = runtime.locator('.agent-textarea:visible');
  await expect(composer).toBeEnabled();
  await composer.fill('Keep my existing draft.');
  await composer.evaluate(target => {
    const data = new DataTransfer();
    data.items.add(new File(['attachment fixture'], 'existing-notes.txt', { type: 'text/plain' }));
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(runtime.locator('.agent-view:visible .agent-attachment-chip')).toContainText('existing-notes.txt');
  const agentTab = runtime.locator('.tab-bar .tab').nth(2);
  const label = (await agentTab.getByRole('button').first().getAttribute('aria-label'))!;
  await runtime.locator('.tab-bar .tab').first().click();
  await command(runtime, 'printf "retained context\\nremove-this-line\\n"');
  await expect(marks(runtime)).toHaveCount(1);
  await marks(runtime).first().click();
  const menu = await shelfModalPanel(runtime, '.terminal-command-menu');
  await menu.getByRole('button', { name: 'Add to Agent draft…' }).click();
  const preview = await shelfModalPanel(runtime, '.terminal-draft-dialog');
  const insert = preview.getByRole('button', { name: 'Append to draft' });
  await expect(insert).toBeDisabled();
  const select = preview.getByLabel('Agent tab');
  await expect(select.locator('option')).toHaveCount(3);
  await select.selectOption({ index: 2 });
  await expect(select.locator('option:checked')).toHaveText(label);
  const text = preview.getByLabel('Text to append');
  await expect(text).toHaveValue(/Exit code: 0\nOutput:\nretained context\nremove-this-line/);
  await text.fill((await text.inputValue()).replaceAll('remove-this-line', '[redacted]'));
  await runtime.screenshot({ path: info.outputPath('terminal-agent-preview.png') });
  await insert.click();
  await modalDismissed(preview);
  await expect(composer).toHaveValue(/^Keep my existing draft\.\n\nDirectory: .*\nCommand:/);
  await expect(composer).toHaveValue(/retained context\n\[redacted\]/);
  await expect(composer).toBeFocused();
  await expect(runtime.locator('.agent-view:visible .agent-attachment-chip')).toContainText('existing-notes.txt');
  expect(await app.evaluate(() => (globalThis as any).terminalDraftSends)).toBe(0);
  await composer.evaluate(input => { input.scrollTop = 0; });
  await runtime.screenshot({ path: info.outputPath('terminal-agent-composer.png') });
  await runtime.locator('.tab-bar .tab').nth(1).click();
  await expect(composer).toHaveValue('Leave this first draft alone.');
});

type TerminalWindow = Window & { __shelfTerminalCache__: Map<string, { term: Terminal }> };

async function selectionCells(page: Page, first: string, last: string) {
  return page.evaluate(({ first, last }) => {
    const { term } = [...(window as unknown as TerminalWindow).__shelfTerminalCache__.values()][0];
    const { active } = term.buffer;
    const rect = term.element!.querySelector('.xterm-screen')!.getBoundingClientRect();
    const cell = (line: string, column: number) => {
      for (let row = 0; row < term.rows; row++) {
        if (active.getLine(active.viewportY + row)?.translateToString(true) === line) {
          return {
            x: rect.left + (column + 0.25) * rect.width / term.cols,
            y: rect.top + (row + 0.5) * rect.height / term.rows,
          };
        }
      }
      return null;
    };
    const start = cell(first, 0);
    const end = cell(last, last.length);
    return start && end ? { start, end } : null;
  }, { first, last });
}

test('copies and reviews a mouse selection from a nested shell, then appends it to an existing Agent draft', async ({
  shelfApp: { app, page, userDataDir },
}, info) => {
  const cwd = fs.realpathSync(userDataDir);
  const liveDirectory = path.join(cwd, 'workspace');
  fs.mkdirSync(liveDirectory);
  const shortcut = process.platform === 'darwin' ? 'Meta' : 'Control';
  const runtime = await setup(page, cwd, async () => {
    await stubLocalFonts(page);
    await page.keyboard.press(`${shortcut}+,`);
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('tab', { name: 'Shortcuts' }).click();
    const binding = settings.getByRole('button', { name: 'Add terminal selection to Agent draft' });
    await expect(binding).toHaveText('Unbound');
    await binding.click();
    await page.keyboard.press(`${shortcut}+Shift+F7`);
    await page.keyboard.press(`${shortcut}+Enter`);
    await expect(settings).toBeHidden();
  });
  const terminal = runtime.locator('.xterm-helper-textarea:visible');
  const menu = runtime.getByRole('dialog', { name: 'Terminal selection actions' });
  const preview = runtime.getByRole('dialog', { name: 'Add to Agent draft' });
  await command(runtime, 'cd workspace');
  await expect(runtime.locator('.bottom-bar-path')).toHaveText(liveDirectory);
  await expect(marks(runtime)).toHaveCount(1);
  await command(runtime, "PS1='nested> ' exec /bin/sh -i");
  await expect.poll(() => readActiveTerminalText(runtime)).toMatch(/^nested>\s*$/m);
  const first = 'Build completed successfully';
  const last = 'remove-this-line';
  const selection = `${first}\n${last}`;
  const reviewed = `Directory: ${liveDirectory}\nSelection:\n${first}`;
  const initialPreview = `${reviewed}\n${last}`;
  await command(runtime, `printf '%s\\n' '${first}' '${last}'`);
  await expect.poll(() => selectionCells(runtime, first, last)).not.toBeNull();
  await expect(marks(runtime)).toHaveCount(1);
  const { start, end } = (await selectionCells(runtime, first, last))!;
  // Click the highlighted remainder of the first row so the menu leaves its text visible.
  const rightClick = () => runtime.mouse.click(end.x + 260, start.y, { button: 'right' });
  const select = async () => {
    await runtime.mouse.move(start.x, start.y);
    await runtime.mouse.down();
    await runtime.mouse.move(end.x, end.y, { steps: 8 });
    await runtime.mouse.up();
    await expect.poll(() => runtime.evaluate(() =>
      [...(window as unknown as TerminalWindow).__shelfTerminalCache__.values()][0].term.getSelection())).toBe(selection);
  };

  await rightClick();
  await expect(menu).toHaveCount(0);
  await terminal.focus();
  await runtime.keyboard.press(`${shortcut}+Shift+F7`);
  await expect(preview).toHaveCount(0);
  await select();
  await rightClick();
  await expect(menu.getByRole('button', { name: 'Add selection to Agent draft…' })).toBeDisabled();
  await runtime.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(terminal).toBeFocused();

  await app.evaluate(({ ipcMain }, channel) => {
    (globalThis as any).terminalDraftSends = 0;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => { (globalThis as any).terminalDraftSends++; });
  }, IPC.AGENT_SEND);
  await openAgentTab(runtime);
  const composer = runtime.locator('.agent-textarea:visible');
  await expect(composer).toBeEnabled();
  await composer.fill('Keep my existing draft.');
  await composer.evaluate(target => {
    const data = new DataTransfer();
    data.items.add(new File(['attachment fixture'], 'existing-notes.txt', { type: 'text/plain' }));
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  const attachments = runtime.locator('.agent-view:visible .agent-attachment-chip');
  await expect(attachments).toContainText('existing-notes.txt');
  await runtime.keyboard.press(`${shortcut}+Shift+F7`);
  await expect(preview).toHaveCount(0);
  await runtime.locator('.tab-bar .tab').first().click();
  await select();
  await rightClick();
  const copy = menu.getByRole('button', { name: 'Copy', exact: true });
  const add = menu.getByRole('button', { name: 'Add selection to Agent draft…' });
  await expect(copy).toBeFocused();
  await expect(add).toBeEnabled();
  await runtime.screenshot({ path: info.outputPath('terminal-selection-menu.png') });
  await runtime.keyboard.press('Enter');
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(selection);
  await expect(menu).toHaveCount(0);
  await expect(terminal).toBeFocused();

  await runtime.keyboard.press(`${shortcut}+Shift+F7`);
  await expect(preview.getByLabel('Text to append')).toHaveValue(initialPreview);
  await runtime.keyboard.press(`${shortcut}+Shift+F7`);
  await expect(preview).toHaveCount(1);
  await runtime.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await expect(terminal).toBeFocused();
  await rightClick();
  await runtime.keyboard.press('ArrowDown');
  await expect(add).toBeFocused();
  await runtime.keyboard.press('Enter');
  const text = preview.getByLabel('Text to append');
  await expect(text).toHaveValue(initialPreview);
  await expect(preview.getByText(/bytes \/ 16 KiB/)).toBeVisible();
  await runtime.screenshot({ path: info.outputPath('terminal-selection-preview.png') });
  await text.fill(reviewed);
  await preview.getByRole('button', { name: 'Append to draft' }).click();
  await expect(preview).toHaveCount(0);
  await expect(composer).toHaveValue(`Keep my existing draft.\n\n${reviewed}`);
  await expect(composer).toBeFocused();
  await expect(attachments).toContainText('existing-notes.txt');
  expect(await app.evaluate(() => (globalThis as any).terminalDraftSends)).toBe(0);
});
