import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { connectToProject } from './helpers';
import { launchElectron } from './launch-electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import { PTY_INIT_PRESENTATION_PHASE } from '../src/shared/types';

/**
 * Draggable, persisted sidebar width.
 *
 * Drag the right-edge handle → the sidebar resizes live and the width is written
 * to settings.json on release; relaunching the app restores it. A seeded project
 * just gives the list something to render — the resize is independent of it.
 */

function seedProject(userDataDir: string) {
  const project = {
    id: 'sb-1', name: 'Sidebar Proj', cwd: userDataDir, connection: { type: 'local' }, maxTabs: 5,
    defaultTabs: [{ name: 'First shell' }, { name: 'Second shell' }],
  };
  fs.writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify([project]), 'utf-8');
}

function readSidebarWidth(userDataDir: string): number | undefined {
  const p = path.join(userDataDir, 'settings.json');
  if (!fs.existsSync(p)) return undefined;
  return JSON.parse(fs.readFileSync(p, 'utf-8')).settings.sidebarWidth;
}

async function launch(userDataDir: string) {
  const app = await launchElectron({
    args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
    env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } as Record<string, string>,
  });
  const page = await app.firstWindow();
  await page.waitForSelector('.app', { timeout: 10_000 });
  return { app, page };
}

async function sidebarWidth(page: Page): Promise<number> {
  const box = await page.locator('.sidebar').boundingBox();
  if (!box) throw new Error('sidebar has no bounding box');
  return box.width;
}

async function terminalDimensions(page: Page) {
  return page.evaluate(() => {
    const { __shelfTerminalCache__: cache } = window as Window & {
      __shelfTerminalCache__?: Map<string, { term: Terminal }>;
    };
    return Array.from(cache ?? [], ([id, { term }]) => ({
      id, cols: term.cols, rows: term.rows, visible: !!term.element?.getClientRects().length,
    }));
  });
}

async function proposedTerminalDimensions(page: Page, id: string) {
  return page.evaluate(tabId => {
    const { __shelfTerminalCache__: cache } = window as Window & {
      __shelfTerminalCache__?: Map<string, { fitAddon: FitAddon }>;
    };
    const dimensions = cache?.get(tabId)?.fitAddon.proposeDimensions();
    if (!dimensions) throw new Error('Terminal fit dimensions are unavailable');
    return dimensions;
  }, id);
}

async function expectPtySize(page: Page, cwd: string, terminal: { id: string; cols: number; rows: number }, file: string) {
  if (process.platform === 'win32') return; // stty is available on POSIX shells.
  await page.evaluate(({ id, file }) => window.shelfApi.pty.input(id, `stty size > ${file}\r`), { id: terminal.id, file });
  const output = path.join(cwd, file);
  await expect.poll(() => fs.existsSync(output) ? fs.readFileSync(output, 'utf8').trim() : '').toBe(`${terminal.rows} ${terminal.cols}`);
}

test.describe('sidebar resize', () => {
  let userDataDir: string;
  let app: ElectronApplication;
  let page: Page;

  test.beforeEach(async () => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-sbresize-'));
    seedProject(userDataDir);
    ({ app, page } = await launch(userDataDir));
  });

  test.afterEach(async () => {
    await app.close().catch(() => {});
    fs.rmSync(userDataDir, { recursive: true, force: true });
  });

  test('dragging the handle resizes the sidebar and persists the width', async () => {
    expect(await sidebarWidth(page)).toBeCloseTo(220, 0);

    const handle = page.locator('.sidebar-resize-handle');
    const box = await handle.boundingBox();
    if (!box) throw new Error('resize handle has no bounding box');

    // Drag the handle from ~220 out to ~320.
    await page.mouse.move(box.x + box.width / 2, box.y + 120);
    await page.mouse.down();
    await page.mouse.move(320, box.y + 120, { steps: 12 });
    await page.mouse.up();

    // Live width followed the drag.
    await expect.poll(() => sidebarWidth(page)).toBeGreaterThan(300);
    // And the new width was persisted on release.
    await expect.poll(() => readSidebarWidth(userDataDir)).toBeGreaterThan(300);
  });

  test('persisted width is restored on relaunch', async () => {
    const handle = page.locator('.sidebar-resize-handle');
    const box = await handle.boundingBox();
    if (!box) throw new Error('resize handle has no bounding box');
    await page.mouse.move(box.x + box.width / 2, box.y + 120);
    await page.mouse.down();
    await page.mouse.move(300, box.y + 120, { steps: 12 });
    await page.mouse.up();
    await expect.poll(() => readSidebarWidth(userDataDir)).toBeGreaterThan(280);

    await app.close();
    ({ app, page } = await launch(userDataDir));

    // The sidebar comes back at the persisted width, not the 220 default.
    await expect.poll(() => sidebarWidth(page)).toBeGreaterThan(280);
  });

  for (const interruption of ['window blur', 'unmount'] as const) {
    test(`sidebar resize cleans up after ${interruption}`, async () => {
      const runtime = await connectToProject(page);
      await expect(runtime.locator('.terminal-loading')).toBeHidden();
      const [initialTerminal, hiddenTerminal] = await terminalDimensions(runtime);
      const initialWidth = await sidebarWidth(page);
      const savedWidth = readSidebarWidth(userDataDir);
      const handle = page.locator('.sidebar-resize-handle');
      const projects = page.getByRole('button', { name: 'Projects', exact: true });
      const body = page.locator('body');
      await body.evaluate(element => {
        element.style.cursor = 'crosshair';
        element.style.userSelect = 'text';
      });
      const styles = () => body.evaluate(element => [element.style.cursor, element.style.userSelect]);
      const move = (clientX: number) => page.dispatchEvent('body', 'mousemove', { clientX });
      const release = (clientX: number) => page.dispatchEvent('body', 'mouseup', { clientX });

      await handle.dispatchEvent('mousedown', { button: 0, clientX: initialWidth });
      await move(340);
      await expect.poll(() => sidebarWidth(page)).toBe(340);
      await expect.poll(async () => (await terminalDimensions(runtime))[0].cols).toBeLessThan(initialTerminal.cols);
      expect.soft(await styles()).toEqual(['col-resize', 'none']);
      expect(readSidebarWidth(userDataDir)).toBe(savedWidth);

      if (interruption === 'window blur') {
        await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      } else {
        await projects.dispatchEvent('click');
        await expect(handle).toHaveCount(0);
      }
      await expect.poll(styles).toEqual(['crosshair', 'text']);
      await move(410);
      await release(410);
      if (interruption === 'unmount') await projects.click();
      await expect.poll(() => sidebarWidth(page)).toBe(initialWidth);
      expect(readSidebarWidth(userDataDir)).toBe(savedWidth);
      await expect.poll(() => terminalDimensions(runtime)).toEqual([initialTerminal, hiddenTerminal]);
      await expectPtySize(runtime, userDataDir, initialTerminal, 'cancelled.size');

      await handle.dispatchEvent('mousedown', { button: 0, clientX: initialWidth });
      await move(300);
      await expect.poll(() => sidebarWidth(page)).toBe(300);
      await release(300);
      await expect.poll(styles).toEqual(['crosshair', 'text']);
      await expect.poll(() => readSidebarWidth(userDataDir)).toBe(300);
      const resized = { ...initialTerminal, ...await proposedTerminalDimensions(runtime, initialTerminal.id) };
      expect(resized.cols).toBeLessThan(initialTerminal.cols);
      await expect.poll(() => terminalDimensions(runtime)).toEqual([resized, hiddenTerminal]);
      await expectPtySize(runtime, userDataDir, resized, 'resized.size');
    });
  }

  test('width is clamped to a usable maximum', async () => {
    const handle = page.locator('.sidebar-resize-handle');
    const box = await handle.boundingBox();
    if (!box) throw new Error('resize handle has no bounding box');
    // Drag far past the max (480).
    await page.mouse.move(box.x + box.width / 2, box.y + 120);
    await page.mouse.down();
    await page.mouse.move(900, box.y + 120, { steps: 12 });
    await page.mouse.up();

    await expect.poll(() => readSidebarWidth(userDataDir)).toBe(480);
    expect(await sidebarWidth(page)).toBeCloseTo(480, 0);
  });

  test('first local terminal input sees the fitted PTY size', async () => {
    test.skip(process.platform === 'win32', 'Reads POSIX PTY size with stty');
    await page.context().addInitScript(ready => {
      if (!new URL(location.href).searchParams.has('projectWindow')) return;
      window.addEventListener('DOMContentLoaded', () => {
      document.body.dataset.firstTerminalSize = '';
      // The loading cover also disappears during init scripts. Wait for the
      // main-owned input gate to open and send one command before any resize.
      const unsubscribe = window.shelfApi.pty.onInitPhase((id, phase) => {
        const cache = (window as Window & {
          __shelfTerminalCache__?: Map<string, { term: Terminal; fitAddon: FitAddon }>;
        }).__shelfTerminalCache__;
        const terminal = cache?.get(id);
        if (phase !== ready || !terminal?.term.element?.getClientRects().length) return;
        unsubscribe();
        const { cols, rows } = terminal.term;
        const fit = terminal.fitAddon.proposeDimensions();
        document.body.dataset.firstTerminalSize = JSON.stringify({ cols, rows, fit });
        window.shelfApi.pty.input(id, 'stty size > first-input.size\r');
      });
      }, { once: true });
    }, PTY_INIT_PRESENTATION_PHASE.ready);
    const runtime = await connectToProject(page);

    await expect(runtime.locator('body')).toHaveAttribute('data-first-terminal-size', /\S/);
    const { cols, rows, fit } = JSON.parse((await runtime.locator('body').getAttribute('data-first-terminal-size'))!);
    expect({ cols, rows }).toEqual(fit);
    expect({ cols, rows }).not.toEqual({ cols: 80, rows: 24 });
    const output = path.join(userDataDir, 'first-input.size');
    await expect.poll(() => fs.existsSync(output) ? fs.readFileSync(output, 'utf8').trim() : '').toBe(`${rows} ${cols}`);
  });

  test('sidebar drag fits the active terminal even when it mounted in the background', async () => {
    const runtime = await connectToProject(page);
    await expect.poll(async () => (await terminalDimensions(runtime)).map(term => term.visible)).toEqual([true, false]);
    await expect(runtime.locator('.terminal-loading')).toBeHidden();
    const [first, secondHidden] = await terminalDimensions(runtime);

    const handle = page.locator('.sidebar-resize-handle');
    const initialWidth = await sidebarWidth(page);
    const dragSidebar = async (width: number) => {
      const box = await handle.boundingBox();
      if (!box) throw new Error('resize handle has no bounding box');
      await page.mouse.move(box.x + box.width / 2, box.y + 120);
      await page.mouse.down();
      await page.mouse.move(width, box.y + 120, { steps: 12 });
      await page.mouse.up();
      await expect.poll(() => sidebarWidth(page)).toBe(width);
    };

    await dragSidebar(initialWidth + 100);
    // The sidebar can reach its final width before xterm fits the new layout.
    const firstNarrow = { ...first, ...await proposedTerminalDimensions(runtime, first.id) };
    await expect.poll(() => terminalDimensions(runtime)).toEqual([firstNarrow, secondHidden]);
    expect(firstNarrow.cols).toBeLessThan(first.cols);
    expect(firstNarrow.rows).toBe(first.rows);
    await expectPtySize(runtime, userDataDir, firstNarrow, 'first-after.size');

    await runtime.locator('.tab-bar .tab').filter({ hasText: 'Second shell' }).click();
    await expect(runtime.locator('.terminal-loading')).toBeHidden();
    const secondNarrow = { ...secondHidden, cols: firstNarrow.cols, rows: firstNarrow.rows, visible: true };
    await expect.poll(async () => (await terminalDimensions(runtime))[1]).toEqual(secondNarrow);
    await expectPtySize(runtime, userDataDir, secondNarrow, 'second-before.size');

    await dragSidebar(initialWidth);
    const secondWide = { ...secondNarrow, cols: first.cols, rows: first.rows };
    await expect.poll(() => terminalDimensions(runtime)).toEqual([{ ...firstNarrow, visible: false }, secondWide]);
    await expectPtySize(runtime, userDataDir, secondWide, 'second-after.size');
  });

  test('terminal fills the space above the footer and fits the PTY after a window resize', async () => {
    const runtime = await connectToProject(page);
    const terminal = runtime.locator('.terminal-container:visible');
    await expect(terminal.locator('.xterm')).toBeVisible();
    await expect(runtime.locator('.terminal-loading')).toBeHidden();
    const footer = page.locator('.bottom-bar');
    const win = await app.browserWindow(page);
    let previousRows = 0;
    for (const [width, height] of [[400, 500], [1000, 700]]) {
      const actualHeight = await win.evaluate((window, size) => {
        window.setContentSize(size.width, size.height);
        return window.getContentSize()[1];
      }, { width, height });
      await expect.poll(() => page.evaluate(() => innerHeight)).toBe(actualHeight);
      const bounds = (await terminal.boundingBox())!;
      const footerTop = (await footer.boundingBox())!.y;
      const slotTop = (await page.locator('.project-window-slot').boundingBox())!.y;
      expect.soft(footerTop - (slotTop + bounds.y + bounds.height)).toBeCloseTo(4, 0);
      const [active] = await terminalDimensions(runtime);
      const fit = await proposedTerminalDimensions(runtime, active.id);
      await expect.poll(async () => (await terminalDimensions(runtime))[0]).toMatchObject(fit);
      await expect.poll(async () => {
        const screen = (await terminal.locator('.xterm-screen').boundingBox())!;
        return slotTop + screen.y + screen.height;
      }).toBeLessThanOrEqual(footerTop);
      expect(fit.rows).toBeGreaterThan(previousRows);
      previousRows = fit.rows;
      await expectPtySize(runtime, userDataDir, { id: active.id, ...fit }, `window-${height}.size`);
    }
  });
});
