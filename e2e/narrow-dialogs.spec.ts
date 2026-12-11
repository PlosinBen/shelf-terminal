import type { Locator } from '@playwright/test';
import { connectToProject, modalDismissed, pressModalDismiss, shelfModalPanel, test, expect, stubLocalFonts } from './helpers';

test.use({ homeProjectDirectories: false });

async function expectNoHorizontalOverflow(body: Locator, panel: Locator, description: string) {
  await expect(body).toBeVisible();
  const panelBounds = (await panel.boundingBox())!;
  const bodyBounds = (await body.boundingBox())!;
  expect.soft(bodyBounds.x + bodyBounds.width, description).toBeLessThanOrEqual(panelBounds.x + panelBounds.width);
  expect.soft(await body.evaluate(el => el.scrollWidth - el.clientWidth), description).toBeLessThanOrEqual(1);
}

for (const requestedWidth of [1000, 600, 400, 320]) {
  test(`dialogs fit when the native window requests ${requestedWidth}px`, async ({ shelfApp: { app, page, userDataDir } }, testInfo) => {
    await page.evaluate(cwd => window.shelfApi.project.add({
      name: 'Dialog Layout', cwd, connection: { type: 'local' }, maxTabs: 5,
      envPlain: { LAYOUT_FIXTURE: 'example' },
      quickCommands: Array.from({ length: 25 }, (_, index) => ({
        label: 'Inspect deployment configuration and local diagnostics ' + index,
        command: 'printf "dialog fixture"',
        target: 'current',
      })),
    }), userDataDir);
    await page.reload();
    await stubLocalFonts(page);
    const project = page.locator('.sidebar-item', { hasText: 'Dialog Layout' });
    await project.click();
    const runtime = await connectToProject(page);
    await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1);

    const windowHandle = await app.browserWindow(page);
    const width = await windowHandle.evaluate((win, requested) => {
      win.setContentSize(requested, 700);
      return win.getContentSize()[0];
    }, requestedWidth);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);

    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = await shelfModalPanel(page, '.settings-panel');
    const settingsBody = settings.locator('.settings-body');
    await expect(settings.getByLabel('Default Local Path')).toBeVisible();
    await expectNoHorizontalOverflow(settingsBody, settings, 'General settings');
    const settingsTabs = settings.getByRole('tablist', { name: 'Settings sections' });
    await expectNoHorizontalOverflow(settingsTabs, settings, 'Settings sections');
    const tabs = await settingsTabs.getByRole('tab').all();
    for (const tab of tabs) {
      const label = await tab.innerText();
      const textFits = await tab.evaluate(button => {
        const range = document.createRange();
        range.selectNodeContents(button);
        const rects = range.getClientRects();
        const bounds = button.getBoundingClientRect();
        return {
          lines: rects.length,
          fits: Array.from(rects).every(rect => rect.left >= bounds.left && rect.right <= bounds.right),
        };
      });
      expect.soft(textFits, `${label} label at ${width}px`).toEqual({ lines: 1, fits: true });
    }
    await settings.page().screenshot({ path: testInfo.outputPath('settings.png') });
    for (const tab of ['Appearance', 'Agent', 'Worktree', 'Model Catalog', 'Web', 'Shortcuts']) {
      const tabButton = settings.getByRole('tab', { name: tab, exact: true });
      await tabButton.press('Enter');
      await expect(tabButton).toHaveClass(/\bactive\b/);
      await expectNoHorizontalOverflow(settingsBody, settings, tab);
    }
    await settingsTabs.getByRole('tab', { name: 'Appearance', exact: true }).click();
    const fileDiff = settings.getByLabel('File Diff', { exact: true });
    await fileDiff.scrollIntoViewIfNeeded();
    await expect(fileDiff).toBeInViewport({ ratio: 1 });
    expect(await settingsBody.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await settingsTabs.getByRole('tab', { name: 'Shortcuts', exact: true }).press('Home');
    const generalTab = settingsTabs.getByRole('tab', { name: 'General', exact: true });
    await expect(generalTab).toBeFocused();
    await expect(generalTab).toHaveAttribute('aria-selected', 'true');
    await expect(generalTab).toHaveClass(/\bactive\b/);
    const clearLogs = settings.getByRole('button', { name: 'Clear Logs' });
    await clearLogs.scrollIntoViewIfNeeded();
    await expect(clearLogs).toBeInViewport({ ratio: 1 });

    const closeEditor = async (panel: Locator, normalWidth: number) => {
      await expect(panel).toBeInViewport({ ratio: 1 });
      if (width === 1000) await expect(panel).toHaveCSS('width', `${normalWidth}px`);
      await expect(panel.getByRole('button', { name: 'Save', exact: true })).toBeInViewport({ ratio: 1 });
      await pressModalDismiss(panel.getByRole('button', { name: 'Cancel', exact: true }));
      await modalDismissed(panel);
    };
    await closeEditor(settings, 720);

    await project.click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Edit' }).click();
    const editor = await shelfModalPanel(page, '.project-edit-panel');
    const editorBody = editor.locator('.project-edit-body');
    await expectNoHorizontalOverflow(editorBody, editor, 'Project Edit');
    const save = editor.getByRole('button', { name: 'Save', exact: true });
    await save.focus();
    await editor.page().keyboard.press('Tab');
    await expect(save).toBeFocused();
    const removeCommand = editor.locator('.quick-command-row button').last();
    const commandInput = editor.locator('.quick-command-cmd').last();
    await removeCommand.scrollIntoViewIfNeeded();
    await expect(removeCommand).toBeInViewport({ ratio: 1 });
    expect((await commandInput.boundingBox())!.width).toBeGreaterThanOrEqual(80);
    expect(await editorBody.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await editor.page().screenshot({ path: testInfo.outputPath('project-edit.png') });
    await closeEditor(editor, 560);

    await expect(runtime.locator('.xterm-helper-textarea')).toBeFocused();
    await runtime.keyboard.press(process.platform === 'darwin' ? 'Meta+p' : 'Control+p');
    const picker = runtime.locator('.command-picker');
    const list = picker.locator('.command-picker-list');
    const filter = picker.getByRole('textbox');
    await expect(filter).toBeFocused();
    await expect(picker).toBeInViewport({ ratio: 1 });
    const workspaceWidth = await runtime.evaluate(() => innerWidth);
    if (workspaceWidth >= 500) await expect(picker).toHaveCSS('width', '480px');
    await expectNoHorizontalOverflow(list, picker, 'Command Picker');
    if (workspaceWidth <= 380) {
      const command = (await list.locator('.command-picker-cmd').first().boundingBox())!;
      const availableWidth = await list.evaluate(element => element.clientWidth);
      expect(command.width).toBeGreaterThanOrEqual(Math.min(120, availableWidth * 0.75));
      if (workspaceWidth <= 200) {
        expect(await list.locator('.command-picker-cmd').first().evaluate(element =>
          element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      }
    }
    await runtime.screenshot({ path: testInfo.outputPath('command-picker.png') });
    // Keep the pointer over the list while keyboard navigation scrolls rows beneath it.
    const items = list.locator('.command-picker-item');
    await items.nth(1).hover();
    await expect(items.nth(1)).toHaveAttribute('aria-current', 'true');
    await items.first().hover();
    await filter.press('Tab');
    await expect(list.locator('.selected')).toContainText('diagnostics 0');
    await filter.press('ArrowDown');
    await expect(list.locator('.selected')).toContainText('diagnostics 1');
    for (let index = 0; index < 23; index++) await filter.press('ArrowDown');
    const selected = list.locator('.selected');
    await expect(selected).toContainText('diagnostics 24');
    await expect(selected.locator('.command-picker-target')).toBeInViewport({ ratio: 1 });
    expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await filter.press('Escape');
    await expect(picker).toBeHidden();
  });
}
