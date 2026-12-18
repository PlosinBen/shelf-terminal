import fs from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import type { Terminal } from '@xterm/xterm';
import { connectToProject, expect, test } from './helpers';

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });
test.skip(process.platform === 'win32' || !fs.existsSync('/bin/zsh'), 'Requires a real zsh PTY');

const headerPrefix = 'Every 5.0s: ls -l';
const timestamp = 'Fri Dec 18 23:45:12 2026';

async function printAtRightEdge(page: Page, pane: Locator) {
  const input = pane.locator('.xterm-helper-textarea');
  await input.focus();
  // Leave scrollback for the thumb, then print a watch-style header at the PTY width.
  await page.keyboard.insertText(
    `set -- $(stty size); seq 100; printf '\\033[H\\033[J'; printf '${headerPrefix}%*s\\r\\nPTY %s %s\\r\\n' "$(($2 - ${headerPrefix.length}))" '${timestamp}' "$1" "$2"; printf 'total 8\\n-rw-r--r--  1 shelf  staff  284 Dec 18 15:17 AGENTS.md\\n'`,
  );
  await input.press('Enter');
  // Finish a separate command below the header so its real marker is visible.
  await expect.poll(async () => (await measure(pane)).headerAtLastColumn).toBe(true);
  await page.keyboard.insertText('false');
  await input.press('Enter');
  await expect(pane.locator('.terminal-command-decoration[data-exit-code="1"]:visible').last()).toBeVisible();
}

async function measure(pane: Locator) {
  return pane.evaluate((element: HTMLElement, timestamp) => {
    const cache = (window as unknown as {
      __shelfTerminalCache__: Map<string, { term: Terminal }>;
    }).__shelfTerminalCache__;
    const { term } = [...cache.values()].find(({ term }) => term.element && element.contains(term.element))!;
    const buffer = term.buffer.active;
    const header = buffer.getLine(buffer.viewportY)?.translateToString(true) ?? '';
    const ptySize = buffer.getLine(buffer.viewportY + 1)?.translateToString(true) ?? '';
    const clip = element.closest<HTMLElement>('.split-pane, .terminal-fill')!;
    const view = clip.getBoundingClientRect();
    const left = view.left + clip.clientLeft;
    const host = element.getBoundingClientRect();
    const screen = element.querySelector('.xterm-screen')!.getBoundingClientRect();
    const ruler = element.querySelector('.xterm-decoration-overview-ruler')!.getBoundingClientRect();
    const thumb = element.querySelector('.scrollbar.vertical .slider')?.getBoundingClientRect();
    const marker = element.querySelector('.terminal-command-decoration[data-exit-code="1"]')?.getBoundingClientRect();
    return {
      cols: term.cols,
      rows: term.rows,
      ptySize,
      headerAtLastColumn: header.length === term.cols && header.endsWith(timestamp),
      paneWidth: view.right - left,
      hostWidth: host.width,
      cellWidth: screen.width / term.cols,
      screenLeft: screen.left - left,
      screenRight: screen.right - left,
      rulerLeft: ruler.left - left,
      rulerRight: ruler.right - left,
      rulerWidth: ruler.width,
      thumbLeft: thumb ? thumb.left - left : null,
      thumbRight: thumb ? thumb.right - left : null,
      thumbHeight: thumb?.height,
      markerLeft: marker ? marker.left - left : null,
      markerRight: marker ? marker.right - left : null,
      topInset: screen.top - view.top,
      bottomInset: view.bottom - host.bottom,
    };
  }, timestamp);
}

test('keeps the PTY last column, command gutter and scrollbar inside each terminal pane', async ({
  shelfApp: { app, page, userDataDir },
}, testInfo) => {
  await page.evaluate(async cwd => {
    await window.shelfApi.project.add({
      name: 'Terminal Right Edge', cwd, maxTabs: 4, connection: { type: 'local' }, terminalShell: '/bin/zsh',
    });
  }, fs.realpathSync(userDataDir));
  await page.reload();
  const window = await app.browserWindow(page);
  await window.evaluate(win => win.setContentSize(1720, 620));
  const runtime = await connectToProject(page);
  const panes = runtime.locator('.terminal-container:visible');

  async function verify(index: number, state: string) {
    const pane = panes.nth(index);
    await printAtRightEdge(runtime, pane);
    await expect.poll(async () => {
      const { rows, cols, ptySize, headerAtLastColumn } = await measure(pane);
      return { ptySize: ptySize === `PTY ${rows} ${cols}` ? 'matched' : ptySize, headerAtLastColumn };
    }).toEqual({ ptySize: 'matched', headerAtLastColumn: true });
    const metrics = await measure(pane);
    fs.writeFileSync(testInfo.outputPath(`${state}.json`), JSON.stringify(metrics, null, 2) + '\n');
    const availableRight = metrics.paneWidth - 4 - metrics.rulerWidth;
    expect.soft(metrics.screenRight, state).toBeLessThanOrEqual(availableRight + 0.5);
    expect.soft(metrics.screenRight, state).toBeGreaterThan(availableRight - metrics.cellWidth - 1);
    expect.soft(metrics.screenLeft, state).toBe(16);
    expect.soft(metrics.topInset, state).toBe(4);
    expect.soft(metrics.bottomInset, state).toBe(4);
    expect.soft(metrics.rulerLeft, state).toBeGreaterThanOrEqual(metrics.screenRight - 0.5);
    expect.soft(metrics.rulerRight, state).toBeCloseTo(metrics.paneWidth - 4, 0);
    expect.soft(metrics.thumbHeight, state).toBeGreaterThan(0);
    expect.soft(metrics.thumbLeft, state).toBeGreaterThanOrEqual(metrics.screenRight - 0.5);
    expect.soft(metrics.thumbRight, state).toBeLessThanOrEqual(metrics.paneWidth - 4 + 0.5);
    expect.soft(metrics.markerLeft, state).toBe(4);
    expect.soft(metrics.markerRight, state).toBe(metrics.screenLeft);
    return metrics.cols;
  }

  await expect(runtime.locator('.terminal-loading')).toHaveCount(0);
  const input = panes.first().locator('.xterm-helper-textarea');
  const wideCols = await verify(0, 'wide');
  await runtime.screenshot({ path: testInfo.outputPath('terminal-right-edge-wide.png') });

  await window.evaluate(win => win.setContentSize(1050, 570));
  await expect.poll(async () => (await measure(panes.first())).cols).toBeLessThan(wideCols);
  await verify(0, 'resized');
  await runtime.screenshot({ path: testInfo.outputPath('terminal-right-edge-resized.png') });

  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await input.focus();
  await runtime.keyboard.press(`${mod}+Shift+\\`);
  await runtime.locator('.tab-bar .tab').first().click();
  await expect(panes).toHaveCount(2);
  await expect(runtime.locator('.terminal-loading')).toHaveCount(0);
  await verify(0, 'split-left');
  await verify(1, 'split-right');
  await runtime.screenshot({ path: testInfo.outputPath('terminal-right-edge-split.png') });
});
