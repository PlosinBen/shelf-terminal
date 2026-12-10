import { modalDismissed, test, expect } from './helpers';

test.use({ homeProjectDirectories: false });

for (const child of [false, true]) {
  test(`project edit ${child ? 'long-term' : 'Autopilot'} checkbox uses available width and wraps when narrow`, async ({ shelfApp: { page, userDataDir } }, testInfo) => {
    await page.evaluate(async ({ cwd, child }) => {
      const parent = await window.shelfApi.project.add({ name: 'Layout Parent', cwd, connection: { type: 'local' }, maxTabs: 5 });
      if (child) await window.shelfApi.project.add({ name: 'Layout Child', cwd: `${cwd}/child`, connection: { type: 'local' }, maxTabs: 5, parentProjectId: parent.id, worktreeBranch: 'layout-child', baseBranch: 'main' });
    }, { cwd: userDataDir, child });
    await page.reload();
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.locator('.sidebar-item').last().click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Edit' }).click();
    const panel = page.locator('.project-edit-panel');
    const checkbox = panel.getByRole('checkbox', { name: child ? 'Long-term worktree' : 'Allow Autopilot to create worktrees' });
    const label = checkbox.locator('..');
    await expect(checkbox).toBeVisible();
    const measure = () => label.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const field = el.parentElement!;
      const fieldBounds = field.getBoundingClientRect();
      const input = el.querySelector('input')!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el.lastChild!);
      const lines = Array.from(range.getClientRects()).filter(rect => rect.width > 0);
      return {
        width: bounds.width, available: fieldBounds.width, lines: lines.length,
        contained: lines.every(rect => rect.left >= input.right && rect.right <= fieldBounds.right + 1)
          && input.left >= fieldBounds.left && input.right <= fieldBounds.right,
        hintFits: field.lastElementChild!.scrollWidth <= field.lastElementChild!.clientWidth,
      };
    });
    const wide = await measure();
    expect(wide.width).toBeCloseTo(wide.available, 0);
    expect(wide.lines).toBe(1);
    expect(wide.contained && wide.hintFits).toBe(true);
    await panel.screenshot({ path: testInfo.outputPath('normal.png') });
    await page.setViewportSize({ width: 260, height: 900 });
    const narrow = await measure();
    expect(narrow.width).toBeCloseTo(narrow.available, 0);
    expect(narrow.contained && narrow.hintFits).toBe(true);
    if (!child) expect(narrow.lines).toBeGreaterThan(1);
    await checkbox.check();
    await expect(checkbox).toBeChecked();
    await panel.screenshot({ path: testInfo.outputPath('narrow.png') });
    await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
  });
}

test('shared settings retains form columns and checkbox interaction', async ({ shelfApp: { page } }) => {
  // Font enumeration is outside this layout test and can hold macOS shutdown open.
  await page.evaluate(() => Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true }));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const panel = page.locator('.settings-panel');
  const theme = panel.locator('label', { hasText: 'Theme' });
  await expect(theme).toHaveCSS('width', '140px');
  const checkbox = panel.getByRole('checkbox', { name: 'Show memory usage' });
  await checkbox.check();
  await expect(checkbox).toBeChecked();
  await page.mouse.click(2, 2);
  await expect(checkbox).toBeChecked();
  await checkbox.uncheck();
  await expect(checkbox).not.toBeChecked();
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('project editor retains the draft when a drag ends on its backdrop', async ({ shelfApp: { page, userDataDir } }) => {
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Original Project', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await page.locator('.sidebar-item').last().click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Edit' }).click();
  const panel = page.locator('.project-edit-panel');
  const name = panel.locator('input').first();
  await name.fill('Unsaved Project');
  const bounds = (await name.boundingBox())!;
  await page.mouse.move(bounds.x + 20, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(2, 2, { steps: 5 });
  await page.mouse.up();
  await expect(name).toHaveValue('Unsaved Project');

  await panel.getByTitle('Tab color').first().click();
  const colors = panel.locator('.default-tab-color-dropdown');
  await expect(colors).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(colors).toBeHidden();
  await expect(name).toHaveValue('Unsaved Project');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(page.locator('.sidebar-item').last()).toContainText('Original Project');
});

test('clicking the Project Edit backdrop keeps the editor and its draft open', async ({ shelfApp: { page, userDataDir } }) => {
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Backdrop Project', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await page.getByRole('group', { name: 'Backdrop Project', exact: true }).click({ button: 'right' });
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit Project', exact: true });
  const name = editor.getByRole('textbox', { name: 'Name', exact: true });
  await name.fill('Unsaved draft');
  await page.mouse.click(2, 2);
  await expect(editor).toBeVisible();
  await expect(name).toHaveValue('Unsaved draft');
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
  await modalDismissed(editor);
});

test('Edit Worktree shows a locked branch name and saves other fields without renaming', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  const id = await page.evaluate(async cwd => {
    const parent = await window.shelfApi.project.add({ name: 'Parent', cwd, connection: { type: 'local' }, maxTabs: 5 });
    const child = await window.shelfApi.project.add({
      name: 'Stored Child Name', cwd: `${cwd}/child`, connection: { type: 'local' }, maxTabs: 5,
      parentProjectId: parent.id, worktreeBranch: 'feature/locked-name', baseBranch: 'main',
    });
    return child.id;
  }, userDataDir);
  await page.reload();
  await page.locator('.sidebar-item.worktree-child').click({ button: 'right' });
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit Worktree', exact: true });
  const initScript = editor.getByRole('textbox', { name: 'Init Script', exact: true });
  const name = editor.getByRole('textbox', { name: 'Name', exact: true });
  await expect(editor.getByText('Edit Worktree', { exact: true })).toBeVisible();
  await expect(initScript).toBeFocused();
  await expect(name).toHaveValue('feature/locked-name');
  await expect(name).toBeDisabled();
  await editor.locator('.project-edit-panel').screenshot({ path: testInfo.outputPath('edit-worktree.png') });
  await initScript.fill('echo ready');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(editor);
  const saved = await page.evaluate(async id => (await window.shelfApi.project.getAll()).find(project => project.id === id), id);
  expect(saved).toMatchObject({ name: 'Stored Child Name', worktreeBranch: 'feature/locked-name', initScript: 'echo ready' });
});
