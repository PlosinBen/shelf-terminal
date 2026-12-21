import { writeFile } from 'node:fs/promises';
import type { Page, TestInfo } from '@playwright/test';
import { connectToProject, expect, openAgentTab, selectTheme, sendAgentPrompt, test } from './helpers';
import { expectPanelContrast, withPanelThemes } from './fixtures/panel-contrast';

test.use({ homeProjectDirectories: false, nativePermissions: true });

test('Agent permission risks, tool titles and Markdown links stay readable', async ({ shelfApp: { app, page, userDataDir } }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await selectTheme(page, 'catppuccin-latte');
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Theme review', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await page.locator('.sidebar-item', { hasText: 'Theme review' }).click();
  const project = await connectToProject(page);
  await openAgentTab(project);
  const pane = project.locator('.agent-view:visible');
  const bar = pane.locator('.agent-status-bar');
  const model = bar.getByRole('button', { name: 'fake-model' });
  const mode = bar.locator('[data-config-key="nativeMode"]');
  const permission = bar.locator('[data-config-key="nativePermission"]');
  const effort = bar.getByRole('button', { name: /effort:/ });
  await expect(mode).toHaveAttribute('data-permission-risk', 'normal');
  await expect(bar.locator('.agent-status-dot')).toHaveCount(1);
  await capture(project, info, 'agent-latte-normal', ['.agent-status-bar']);
  for (const [control, name] of [[mode, 'Autopilot'], [permission, 'On'], [effort, 'max'], [effort, 'xhigh']] as const) {
    await control.click();
    await pane.getByRole('button', { name, exact: true }).click();
    await expect(control).toContainText(name);
    await expect(pane.locator('.agent-textarea')).toBeFocused();
    if (control === effort) await expect(effort).not.toHaveAttribute('data-severity');
  }
  await expect(mode).toHaveAttribute('data-permission-risk', 'warning');
  await expect(permission).toHaveAttribute('data-permission-risk', 'critical');

  await sendAgentPrompt(project, 'delay:2000|tool:Read|text:[Guide](./guide.md) and [`guide.md`](./guide.md)');
  await expect(bar.locator('.agent-status-dot')).toHaveClass(/running/);
  await capture(project, info, 'agent-latte-running', ['.agent-status-bar']);
  await expect(bar.locator('.agent-status-dot')).toHaveClass(/idle/);
  const tool = pane.locator('.fold-label', { hasText: 'Read' }).last();
  const plain = pane.getByRole('link', { name: 'Guide', exact: true });
  const code = pane.getByRole('link', { name: 'guide.md', exact: true });
  await expect(plain).toBeVisible();
  await withPanelThemes(project, async label => {
    await project.mouse.move(0, 0);
    await expectPanelContrast(bar.locator('.agent-status-dot'), label, 'glyph');
    await expectPanelContrast(tool, `${label}: tool title`);
    for (const [target, text] of [[model, model], [mode, mode], [permission, permission], [effort, effort], [plain, plain], [code, code.locator('code')]]) {
      const name = await text.innerText();
      await expectPanelContrast(text, `${label}: ${name}`);
      await target.hover();
      await expectPanelContrast(text, `${label} hover: ${name}`);
      await project.mouse.move(0, 0);
    }
  });
  await project.mouse.move(0, 0);
  await capture(project, info, 'agent-latte-idle-links', ['.agent-status-bar', '.agent-markdown', '.fold-label']);
  await code.hover();
  await capture(project, info, 'agent-latte-code-link-hover', ['.agent-markdown a', '.agent-markdown code']);

  const win = await app.browserWindow(project);
  await win.evaluate(window => window.setContentSize(620, 720));
  await expect.poll(async () => (await bar.boundingBox())!.width).toBeLessThan(450);
  await expect.poll(() => bar.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(bar.locator('[data-status-separator]').first()).toBeVisible();
  await permission.hover();
  await capture(project, info, 'agent-latte-narrow-risk-hover', ['.agent-status-bar', '.agent-status-fields']);
});

async function capture(page: Page, info: TestInfo, scene: string, selectors: string[]) {
  const styles = await page.evaluate(selectors => {
    const properties = [
      'background-color', 'border-color', 'border-radius', 'box-shadow', 'color', 'display',
      'flex-wrap', 'font-family', 'font-size', 'gap', 'line-height', 'outline-color',
      'overflow', 'padding', 'position', 'text-overflow', 'z-index',
    ];
    return Object.fromEntries(selectors.map(selector => [
      selector,
      Array.from(document.querySelectorAll(selector), element => {
        const style = getComputedStyle(element);
        return Object.fromEntries(properties.map(property => [property, style.getPropertyValue(property)]));
      }),
    ]));
  }, selectors);
  const image = info.outputPath(`${scene}.png`);
  await page.screenshot({ path: image, animations: 'disabled' });
  await writeFile(info.outputPath(`${scene}.json`), JSON.stringify(styles, null, 2));
  await info.attach(scene, { path: image, contentType: 'image/png' });
}

for (const theme of ['catppuccin-mocha', 'catppuccin-latte']) {
  test(`visual polish: ${theme} overlays and narrow panels`, async ({ shelfApp: { app, page } }, info) => {
    await selectTheme(page, theme);
    const win = await app.browserWindow(page);
    await win.evaluate(window => window.setContentSize(1000, 720));
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1000);

    await page.locator('.right-tab-btn', { hasText: 'MCP' }).click();
    await page.getByRole('button', { name: 'Add server' }).click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('review-server');
    await page.locator('.mcp-form-save').click();
    await expect(page.getByRole('textbox', { name: 'Command' })).toHaveAccessibleDescription(/Command is required/);
    await capture(page, info, 'mcp-error', ['.right-panel', '.mcp-form', '.mcp-form-error', '.bottom-bar']);

    const addProject = page.getByRole('button', { name: 'New project', exact: true });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(page.locator('.mcp-form-save')).toHaveCSS('transition-duration', '0s');
    await addProject.click();
    const overlay = page.locator('.folder-picker-overlay');
    await expect(overlay).toHaveCSS('animation-name', 'overlay-enter');
    await expect(overlay).toHaveCSS('animation-duration', '0.16s');
    await expect.poll(() => overlay.evaluate(element =>
      element.contains(document.elementFromPoint(innerWidth - 16, innerHeight - 54)),
    )).toBe(true);
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await addProject.click();
    await expect(overlay).toHaveCSS('animation-name', 'none');
    await capture(page, info, 'folder-picker', ['.folder-picker-overlay', '.folder-picker', '.fp-browser-footer', '.mcp-form']);
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);

    await page.evaluate(async cwd => {
      await window.shelfApi.project.add({
        name: 'Visual review', cwd, connection: { type: 'local' }, maxTabs: 5,
      });
    }, process.cwd());
    await page.reload();
    await page.locator('.sidebar-item', { hasText: 'Visual review' }).click();
    const project = await connectToProject(page);
    await openAgentTab(project);
    const bar = project.locator('.agent-status-bar:visible');
    await expect(bar.getByRole('button', { name: 'fake-model' })).toBeEnabled();
    await win.evaluate(window => window.setContentSize(620, 720));
    await expect.poll(async () => (await bar.boundingBox())!.width).toBeLessThan(450);
    const pane = project.locator('.agent-view:visible');
    const composer = pane.locator('.agent-textarea');
    await composer.fill('Review workspace changes');
    await bar.getByRole('button', { name: 'fake-model' }).click();
    await expect(composer).toBeFocused();
    await expect(pane.locator('.agent-permission-header')).toHaveText('Select model');
    await capture(project, info, 'agent-model-picker', ['.tab-bar', '.agent-view', '.agent-status-bar', '.agent-status-seg', '.agent-perm-option']);
    await project.keyboard.press('Escape');
    await expect(pane.locator('.agent-permission-header')).toHaveCount(0);
    await expect(composer).toBeFocused();
  });
}
