import { expect, test } from './helpers';

test.use({ homeProjectDirectories: false });

async function renderedWidth(locator: import('@playwright/test').Locator): Promise<number> {
  return locator.evaluate((element) => element.getBoundingClientRect().width);
}

async function dispatchDrag(
  page: import('@playwright/test').Page,
  handle: import('@playwright/test').Locator,
  startX: number,
  endX: number,
): Promise<void> {
  await handle.dispatchEvent('mousedown', { button: 0, clientX: startX });
  await page.evaluate((clientX) => {
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX }));
  }, endX);
}

test('all right panels open at 400px and reset to 400px after resizing', async ({ shelfApp: { page } }) => {
  for (const name of ['Notes', 'Skills', 'MCP', 'Backup', 'Dev Tools', 'Autopilot']) {
    const toggle = page.getByRole('button', { name, exact: true });
    const panel = page.getByRole('complementary', { name, exact: true });
    await test.step(name, async () => {
      await toggle.click();
      await expect.poll(() => renderedWidth(panel)).toBe(400);
      const handle = panel.locator('.right-panel-resize-handle');
      const box = (await handle.boundingBox())!;
      const startX = box.x + box.width / 2;
      await page.mouse.move(startX, box.y + 25);
      await page.mouse.down();
      await page.mouse.move(startX - 60, box.y + 25, { steps: 3 });
      await page.mouse.up();
      await expect.poll(() => renderedWidth(panel)).toBe(460);
      const close = panel.getByRole('button', { name: `Close ${name}`, exact: true });
      await close.hover();
      await expect(panel.getByRole('tooltip')).toHaveText(`Close ${name}`);
      await close.click();
      await expect(panel).toHaveCount(0);
      await toggle.click();
      await expect.poll(() => renderedWidth(panel)).toBe(400);
      await close.press('Enter');
      await expect(panel).toHaveCount(0);
    });
  }
});

test('opening Notes, Skills and MCP preserves each panel width', async ({ shelfApp: { page } }) => {
  const open = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const panel = (name: string) => page.getByRole('complementary', { name, exact: true });

  await page.setViewportSize({ width: 1700, height: 900 });
  await open('Notes');
  await dispatchDrag(page, panel('Notes').locator('.right-panel-resize-handle'), 400, 340);
  await expect.poll(() => renderedWidth(panel('Notes'))).toBe(460);

  await open('Skills');
  await expect.poll(() => renderedWidth(panel('Notes'))).toBe(460);
  await expect.poll(() => renderedWidth(panel('Skills'))).toBe(400);

  await open('MCP');
  await expect.poll(() => renderedWidth(panel('Skills'))).toBe(400);
  await expect.poll(() => renderedWidth(panel('MCP'))).toBe(400);
});

test('Backup panel resizes, clamps, cleans up drag state, and resets on reopen', async ({ shelfApp: { page } }) => {
  await page.locator('.right-tab-btn[title="Backup"]').click();

  const panel = page.locator('.backup-view');
  const handle = panel.locator(':scope > .right-panel-resize-handle');
  await expect(panel).toBeVisible();
  await expect.poll(() => renderedWidth(panel)).toBe(400);

  await dispatchDrag(page, handle, 400, 300);
  await expect.poll(() => renderedWidth(panel)).toBe(500);
  await expect.poll(() => page.evaluate(() => ({
    cursor: document.body.style.cursor,
    userSelect: document.body.style.userSelect,
  }))).toEqual({ cursor: '', userSelect: '' });

  await dispatchDrag(page, handle, 400, -1000);
  await expect.poll(() => renderedWidth(panel)).toBe(700);

  await dispatchDrag(page, handle, 400, 1400);
  await expect.poll(() => renderedWidth(panel)).toBe(280);

  await handle.dispatchEvent('mousedown', { button: 0, clientX: 400 });
  await expect.poll(() => page.evaluate(() => ({
    cursor: document.body.style.cursor,
    userSelect: document.body.style.userSelect,
  }))).toEqual({ cursor: 'col-resize', userSelect: 'none' });

  await page.evaluate(() => {
    (document.querySelector('.backup-view .notes-close') as HTMLButtonElement).click();
  });
  await expect(panel).not.toBeVisible();
  await expect.poll(() => page.evaluate(() => ({
    cursor: document.body.style.cursor,
    userSelect: document.body.style.userSelect,
  }))).toEqual({ cursor: '', userSelect: '' });

  await page.locator('.right-tab-btn[title="Backup"]').click();
  await expect(panel).toBeVisible();
  await expect.poll(() => renderedWidth(panel)).toBe(400);
});

test('adjacent panels resize from the dragged panel width', async ({ shelfApp: { page } }) => {
  await page.locator('.right-tab-btn[title="Backup"]').click();
  await page.locator('.right-tab-btn', { hasText: 'Notes' }).click();

  const notes = page.locator('.notes-view');
  const backup = page.locator('.backup-view');
  const handle = notes.locator(':scope > .right-panel-resize-handle');
  await expect(notes).toBeVisible();
  await expect(backup).toBeVisible();
  await expect.poll(() => renderedWidth(notes)).toBe(400);

  const notesBox = await notes.boundingBox();
  const backupBox = await backup.boundingBox();
  const handleBox = await handle.boundingBox();
  expect(notesBox).not.toBeNull();
  expect(backupBox).not.toBeNull();
  expect(handleBox).not.toBeNull();
  expect(notesBox!.x + notesBox!.width).toBeLessThanOrEqual(backupBox!.x + 1);

  const startX = handleBox!.x + handleBox!.width / 2;
  await dispatchDrag(page, handle, startX, startX - 50);
  await expect.poll(() => renderedWidth(notes)).toBe(450);

  await backup.getByRole('button', { name: 'Close Backup' }).click();
  await expect(backup).toHaveCount(0);
  await expect(notes).toBeVisible();
});

for (const scenario of ['open', 'drag', 'shrink'] as const) {
  test(`right panels fit the available space on narrow window ${scenario}`, async ({ shelfApp: { app, page } }) => {
    const browserWindow = await app.browserWindow(page);
    const resize = async (width: number) => {
      await browserWindow.evaluate((win, width) => win.setContentSize(width, 700), width);
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
    };
    const open = (name: string) => page.getByRole('button', { name, exact: true }).click();
    const panel = page.getByRole('complementary', { name: 'Backup', exact: true });
    const handle = panel.locator('.right-panel-resize-handle');
    const expectDockToFit = async () => {
      await expect.poll(() => page.locator('.main-area').evaluate((main) => {
        const panels = [...main.querySelectorAll('.right-panel')];
        const terminal = main.querySelector('.terminal-section')!;
        const lastPanel = panels.at(-1)!;
        return terminal.getBoundingClientRect().width >= 120 &&
          lastPanel.getBoundingClientRect().right <= main.getBoundingClientRect().right;
      })).toBe(true);
      await expect(panel.getByRole('button', { name: 'Close Backup' })).toBeInViewport({ ratio: 1 });
    };

    if (scenario === 'open') await resize(600);
    if (scenario === 'drag') await resize(760);
    await open('Backup');

    if (scenario === 'drag') {
      await expect.poll(() => renderedWidth(panel)).toBe(400);
      const box = (await handle.boundingBox())!;
      const startX = box.x + box.width / 2;
      await page.mouse.move(startX, box.y + 25);
      await page.mouse.down();
      await page.mouse.move(startX - 300, box.y + 25, { steps: 3 });
      await page.mouse.up();
    }
    if (scenario === 'shrink') {
      await dispatchDrag(page, handle, 400, 350);
      await expect.poll(() => renderedWidth(panel)).toBe(450);
      await open('Notes');
      await resize(760);
    }

    await expectDockToFit();

    if (scenario === 'open') {
      const cappedWidth = await renderedWidth(panel);
      expect(cappedWidth).toBeLessThan(280);
      await dispatchDrag(page, handle, 400, 300);
      await expect.poll(() => renderedWidth(panel)).toBe(cappedWidth);
    }

    await resize(1200);
    await expect.poll(() => renderedWidth(panel)).toBe(scenario === 'open' ? 400 : scenario === 'drag' ? 700 : 450);
  });
}
