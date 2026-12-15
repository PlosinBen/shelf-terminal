import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import type { Terminal } from '@xterm/xterm';
import { TERMINAL_JUMP_ACTION } from '../src/shared/terminal-shell-integration';
import { getTheme } from '../src/renderer/themes';
import { connectToProject, expect, modalDismissed, selectTheme, shelfModalPanel, test } from './helpers';

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });
test.skip(process.platform === 'win32' || !fs.existsSync('/bin/zsh'), 'Requires a real zsh PTY');
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const dot = '.terminal-command-decoration:visible';

type TerminalWindow = Window & { __shelfTerminalCache__: Map<string, { term: Terminal; webgl?: unknown }> };

async function connect(page: Page, cwd: string, dom = false) {
  await page.evaluate(async ({ cwd, jump }) => {
    const baseline = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({
      ...baseline,
      keybindings: {
        ...baseline.keybindings, [jump.previous]: 'mod+alt+ArrowUp', [jump.next]: 'mod+alt+ArrowDown', [jump.failure]: 'mod+alt+ArrowLeft',
      },
    }, baseline);
    await window.shelfApi.project.add({
      name: 'Command Navigation', cwd, maxTabs: 5, connection: { type: 'local' },
      terminalShell: '/bin/zsh',
    });
  }, { cwd, jump: TERMINAL_JUMP_ACTION });
  await page.reload();
  if (dom) await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value(this: HTMLCanvasElement, kind: string, options?: unknown) {
        return kind.startsWith('webgl') ? null : Reflect.apply(original, this, [kind, options]);
      },
    });
  });
  await page.setViewportSize({ width: 1120, height: 760 });
  return connectToProject(page);
}

async function command(page: Page, text: string, index = 0) {
  const terminal = page.locator('.xterm-helper-textarea:visible').nth(index);
  await terminal.focus();
  await page.keyboard.insertText(text);
  await terminal.press('Enter');
}

async function cell(page: Page, line: string, column = 0) {
  return page.evaluate(({ line, column }) => {
    const { term } = [...(window as unknown as TerminalWindow).__shelfTerminalCache__.values()][0];
    const buffer = term.buffer.active;
    const rect = term.element!.querySelector('.xterm-screen')!.getBoundingClientRect();
    for (let row = buffer.viewportY; row < buffer.viewportY + term.rows; row++) {
      if (buffer.getLine(row)?.translateToString(true) === line) {
        return {
          x: rect.x + (column + 0.5) * rect.width / term.cols,
          y: rect.y + (row - buffer.viewportY + 0.5) * rect.height / term.rows,
        };
      }
    }
    return null;
  }, { line, column });
}

test('keeps the overview ruler border transparent before and after a theme switch', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  const runtime = await connect(page, fs.realpathSync(userDataDir));
  const ruler = runtime.locator('canvas.xterm-decoration-overview-ruler:visible');
  const paintedBorderPixels = () => ruler.evaluate(async (canvas: HTMLCanvasElement) => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, 1, canvas.height);
    return data.filter((value, index) => index % 4 === 3 && value > 0).length;
  });
  await expect(runtime.locator('.terminal-loading')).toHaveCount(0);
  await expect.poll(paintedBorderPixels).toBe(0);
  await runtime.screenshot({ path: testInfo.outputPath('fresh-terminal-clean-right-edge.png') });

  await command(runtime, "printf 'FIRST_LINE\\nSECOND_LINE\\nTHIRD_LINE\\n'");
  await expect.poll(() => cell(runtime, 'THIRD_LINE')).not.toBeNull();
  await expect(runtime.locator(dot)).toHaveCount(1);
  await expect.poll(paintedBorderPixels).toBe(0);

  await selectTheme(runtime, 'catppuccin-latte');
  await expect.poll(() => runtime.evaluate(() =>
    [...(window as unknown as TerminalWindow).__shelfTerminalCache__.values()][0].term.options.theme?.background
  )).toBe(getTheme('catppuccin-latte').terminal.background);
  await expect.poll(paintedBorderPixels).toBe(0);
});

for (const renderer of ['WebGL', 'DOM']) {
  test(`${renderer} shows command markers and the failure ruler`, async ({ shelfApp: { page, userDataDir } }, testInfo) => {
    const cwd = fs.realpathSync(userDataDir);
    const child = path.join(cwd, 'commands');
    fs.mkdirSync(child);
    const runtime = await connect(page, cwd, renderer === 'DOM');
    await expect.poll(() => runtime.evaluate(() =>
      Boolean([...(window as unknown as TerminalWindow).__shelfTerminalCache__.values()][0]?.webgl))).toBe(renderer === 'WebGL');
    await command(runtime, `cd "${child}"; seq 60`);
    await expect.poll(() => cell(runtime, '60')).not.toBeNull();
    await expect(runtime.locator('.bottom-bar-path')).toHaveText(child);
    await command(runtime, "printf 'SUCCESS_BODY\\n'");
    await expect(runtime.locator(dot)).toHaveCount(1);
    await command(runtime, "printf 'FAILED_BODY\\n'; false");
    await expect(runtime.locator(`${dot}[data-exit-code="1"]`)).toHaveCount(1);
    await command(runtime, "printf 'LATEST_BODY\\n'");
    await expect(runtime.locator(dot)).toHaveCount(3);
    await expect.poll(() => runtime.locator(`${dot}[data-exit-code="1"]`).evaluate(element => {
      const style = getComputedStyle(element, '::before');
      return [style.width, style.height];
    })).toEqual(['6px', '6px']);
    await expect(runtime.locator('.bottom-bar-path')).toHaveText(child);
    const ruler = runtime.locator('canvas.xterm-decoration-overview-ruler:visible');
    await expect.poll(() => ruler.evaluate((el: HTMLCanvasElement) => {
      const pixels = el.getContext('2d')?.getImageData(0, 0, el.width, el.height).data ?? [];
      return Array.from({ length: pixels.length / 4 }, (_, i) => i * 4)
        .some(i => pixels[i + 3] > 0 && pixels[i] > pixels[i + 1] + 35 && pixels[i] > pixels[i + 2] + 10);
    })).toBe(true);
    if (renderer === 'DOM') {
      await runtime.screenshot({ path: testInfo.outputPath('terminal-command-markers.png') });
    }
    await runtime.locator(`${dot}[data-exit-code="1"]`).hover();
    const tooltip = runtime.getByRole('tooltip');
    await expect(tooltip).toContainText(/Exit 1 · \d+\.\d+ s/);
    await expect(tooltip).toContainText('/commands');
    if (renderer === 'DOM') await runtime.screenshot({ path: testInfo.outputPath('terminal-command-hover.png') });

    if (renderer === 'WebGL') {
      await runtime.locator('.xterm-helper-textarea:visible').focus();
      await runtime.keyboard.press(`${mod}+Alt+ArrowUp`);
      await expect(runtime.locator('.terminal-command-current')).toHaveAttribute('data-exit-code', '0');
      await runtime.keyboard.press(`${mod}+Alt+ArrowLeft`);
      await expect(runtime.locator('.terminal-command-current')).toHaveAttribute('data-exit-code', '1');
      await runtime.keyboard.press(`${mod}+Alt+ArrowDown`);
      await expect(runtime.locator('.terminal-command-current')).toHaveAttribute('data-exit-code', '0');

      await expect.poll(() => cell(runtime, 'LATEST_BODY')).not.toBeNull();
      const position = (await cell(runtime, 'LATEST_BODY'))!;
      await runtime.keyboard.down(mod);
      await runtime.mouse.click(position.x, position.y, { clickCount: 3 });
      await runtime.keyboard.up(mod);
      const selection = await runtime.evaluate(() =>
        [...(window as unknown as TerminalWindow).__shelfTerminalCache__.values()][0].term.getSelection());
      expect(selection.trimEnd()).toBe('LATEST_BODY');
    }
    const marks = await runtime.locator(dot).count();
    await command(runtime, 'printf \'\\033[?1049h\\033]133;D;9;aid=%s\\007\\033]133;A;aid=%s\\007ALT-ONLY\\033]133;B;aid=%s\\007\\033[?1049l\' "$__shelf_terminal_id" "$__shelf_terminal_id" "$__shelf_terminal_id"');
    await expect(runtime.locator(dot)).toHaveCount(marks + 1);
    const alt = await cell(runtime, 'ALT-ONLY');
    expect(alt).toBeNull();
  });
}

async function openRelativePreview(page: Page, line: string, column: number, expected: string) {
  await expect.poll(() => cell(page, line, column)).not.toBeNull();
  const position = (await cell(page, line, column))!;
  await page.mouse.move(position.x, position.y);
  await page.keyboard.down(mod);
  await page.mouse.click(position.x, position.y);
  await page.keyboard.up(mod);
  const preview = await shelfModalPanel(page, '.link-preview-panel');
  await expect(preview.locator('.link-preview-content')).toContainText(expected);
  await page.keyboard.press('Escape');
  await modalDismissed(preview);
}

async function focusSplitPane(page: Page, index: number) {
  const panes = page.locator('.xterm-helper-textarea:visible');
  await expect(panes).toHaveCount(2);
  await expect(page.locator('.terminal-loading')).toHaveCount(0);
  // Wait for TerminalView's layout refit and initial focus before switching panes.
  await page.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  await panes.nth(index).focus();
  await expect(panes.nth(index)).toBeFocused();
}

test('uses historical cwd for relative previews in main and detached windows and follows split focus', async ({ shelfApp: { app, page, userDataDir } }) => {
  const cwd = fs.realpathSync(userDataDir);
  const child = path.join(cwd, 'subdir');
  fs.mkdirSync(child);
  fs.writeFileSync(path.join(cwd, 'same.txt'), 'Content from project root');
  fs.writeFileSync(path.join(child, 'same.txt'), 'Content from subdirectory');
  const runtime = await connect(page, cwd);
  await command(runtime, "printf 'first same.txt\\n'");
  await expect(runtime.locator(dot)).toHaveCount(1);
  await command(runtime, `cd "${child}"; true`);
  await expect(runtime.locator('.bottom-bar-path')).toHaveText(child);
  await command(runtime, "printf 'second same.txt\\n'");
  await expect(runtime.locator(dot)).toHaveCount(3);
  await openRelativePreview(runtime, 'first same.txt', 7, 'Content from project root');
  await openRelativePreview(runtime, 'second same.txt', 8, 'Content from subdirectory');
  await runtime.locator('.xterm-helper-textarea:visible').focus();
  await runtime.keyboard.press(`${mod}+Shift+\\`);
  await runtime.locator('.tab-bar .tab').first().click();
  await focusSplitPane(runtime, 1);
  await expect(runtime.locator('.bottom-bar-path')).toHaveText(cwd);
  await focusSplitPane(runtime, 0);
  await expect(runtime.locator('.bottom-bar-path')).toHaveText(child);

  const opening = app.waitForEvent('window');
  await runtime.locator('.sidebar-item.active').click({ button: 'right' });
  await runtime.getByRole('button', { name: 'Open in Project Window' }).click();
  const detached = await opening;
  await focusSplitPane(detached, 0);
  await expect(detached.locator('.bottom-bar-path')).toHaveText(child);
  await openRelativePreview(detached, 'first same.txt', 7, 'Content from project root');
  await openRelativePreview(detached, 'second same.txt', 8, 'Content from subdirectory');
});
