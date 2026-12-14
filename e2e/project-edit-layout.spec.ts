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
    await expect(label).toHaveCSS('color', await panel.evaluate(el => getComputedStyle(el).color));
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

test('project edit uses shared section and control styles', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Layout Project', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await page.setViewportSize({ width: 1000, height: 1250 });
  await page.locator('.sidebar-item').last().click({ button: 'right' });
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const panel = page.locator('.project-edit-panel');
  const body = panel.locator('.project-edit-body');
  await panel.getByRole('checkbox', { name: 'Allow Autopilot to create worktrees' }).check();

  const theme = await panel.evaluate(el => {
    const probe = document.createElement('span');
    probe.style.cssText = 'color: var(--text); background-color: var(--border); border-color: var(--accent); font-size: var(--text-base)';
    el.append(probe);
    const style = getComputedStyle(probe);
    const values = { text: style.color, border: style.backgroundColor, accent: style.borderTopColor, base: style.fontSize };
    probe.remove();
    return values;
  });
  await expect(panel.locator('.settings-section-title')).toHaveText([
    'Terminal Shell', 'Init Script', 'Allowed Agent Providers', 'Feature Note Directory', 'Environment Variables',
    'Tabs on Connect', 'Quick Commands', 'Uploaded Files',
  ]);
  for (const title of await panel.locator('.settings-section-title').all()) {
    await expect(title).toHaveCSS('color', theme.text);
    await expect(title).toHaveCSS('font-size', theme.base);
    await expect(title).toHaveCSS('font-weight', '600');
  }
  await expect(panel.locator('label[for="project-edit-name"]')).toHaveCSS('width', '140px');
  const featureTitle = panel.getByText('Feature Note Directory', { exact: true });
  const featureTitleLayout = await featureTitle.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return { width: el.clientWidth, lines: range.getClientRects().length };
  });
  expect(featureTitleLayout.width).toBeGreaterThan(140);
  expect(featureTitleLayout.lines).toBe(1);
  const dividers = panel.locator('.settings-divider');
  const initScript = panel.getByRole('textbox', { name: 'Init Script', exact: true });
  const initField = initScript.locator('..');
  const initHint = initField.locator('.settings-hint');
  const autopilot = panel.getByRole('checkbox', { name: 'Allow Autopilot to create worktrees' });
  await expect(initField).toHaveCSS('row-gap', '12px');
  await expect(initHint).toHaveCSS('margin-top', '-8px');
  await expect(autopilot.locator('..').locator('+ .settings-hint')).toHaveCSS('margin-top', '-8px');
  const initSpacing = await initHint.evaluate(hint => {
    const bounds = hint.getBoundingClientRect();
    return {
      afterTitle: bounds.top - hint.previousElementSibling!.getBoundingClientRect().bottom,
      beforeInput: hint.nextElementSibling!.getBoundingClientRect().top - bounds.bottom,
    };
  });
  expect(initSpacing).toEqual({ afterTitle: 4, beforeInput: 12 });
  await expect(dividers).toHaveCount(9);
  const shellInput = panel.getByRole('textbox', { name: 'Terminal Shell' });
  await expect(shellInput.locator('..')).toHaveCSS('row-gap', '12px');
  await expect(shellInput).toHaveAccessibleDescription(/Leave blank to use the default/);
  await expect(dividers.first()).toHaveCSS('background-color', theme.border);
  await expect(dividers.first()).toHaveCSS('height', '1px');
  const providerGroup = panel.getByRole('group', { name: 'Allowed Agent Providers', exact: true });
  await expect(providerGroup.locator('label')).toHaveText(['Claude', 'Copilot', 'Codex', 'Antigravity']);
  const providerList = providerGroup.locator('.project-edit-provider-list');
  await expect(providerList).toHaveCSS('gap', '8px 16px');
  await expect(providerList.locator('label').first()).toHaveCSS('color', theme.text);
  await expect(providerGroup.locator('+ .settings-divider + .project-edit-field').getByRole('checkbox')).toBeVisible();
  const measureProviderRows = () => providerList.evaluate(list => {
    const bounds = list.getBoundingClientRect();
    const labels = Array.from(list.children, label => label.getBoundingClientRect());
    return {
      rows: new Set(labels.map(label => label.top)).size,
      fits: labels.every(label => label.left >= bounds.left && label.right <= bounds.right),
    };
  });
  expect(await measureProviderRows()).toEqual({ rows: 1, fits: true });
  await expect(panel.getByText('Runs on every tab (environment setup)')).toHaveCSS('opacity', '1');
  const clear = panel.getByRole('button', { name: 'Clear uploaded files' });
  await expect(clear).toHaveCSS('border-top-width', '1px');
  await expect(clear).toHaveCSS('border-top-color', theme.border);
  await expect(panel.getByRole('button', { name: 'Cancel', exact: true })).toHaveCSS('border-top-width', '0px');
  await body.evaluate(el => { el.scrollTop = 0; });
  await expect(panel.getByRole('textbox', { name: 'Feature Note Directory' })).toBeInViewport({ ratio: 1 });
  await panel.screenshot({ path: testInfo.outputPath('project-edit-top.png') });

  await page.setViewportSize({ width: 260, height: 1250 });
  const narrowProviders = await measureProviderRows();
  expect(narrowProviders.rows).toBeGreaterThan(1);
  expect(narrowProviders.rows).toBeLessThan(4);
  expect(narrowProviders.fits).toBe(true);
  await body.evaluate(el => { el.scrollTop = 0; });
  await expect(autopilot).toBeInViewport({ ratio: 1 });
  await panel.screenshot({ path: testInfo.outputPath('project-edit-260px.png') });
  await page.setViewportSize({ width: 1000, height: 1250 });

  await panel.getByRole('button', { name: '+ Add Variable', exact: true }).click();
  await panel.getByRole('button', { name: '+ Add Command', exact: true }).click();
  await panel.locator('.env-var-key').fill('PROJECT_MODE');
  await panel.locator('.env-var-value').fill('development');
  await panel.locator('.quick-command-label').fill('Check status');
  await panel.locator('.quick-command-cmd').fill('git status');
  for (const selector of ['.env-var-key', '.env-var-value', '.quick-command-label', '.quick-command-cmd', '.quick-command-target']) {
    const field = panel.locator(selector);
    await field.focus();
    await expect(field).toHaveCSS('border-top-color', theme.accent);
    await expect(field).toHaveCSS('font-size', theme.base);
  }
  await panel.locator('.quick-command-target').blur();
  await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(panel.getByText('Environment Variables', { exact: true })).toBeInViewport();
  await expect(clear).toBeInViewport();
  await panel.screenshot({ path: testInfo.outputPath('project-edit-bottom.png') });
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('shared settings retains form columns and checkbox interaction', async ({ shelfApp: { page } }) => {
  // Font enumeration is outside this layout test and can hold macOS shutdown open.
  await page.evaluate(() => Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true }));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const panel = page.locator('.settings-panel');
  await panel.getByRole('tab', { name: 'Appearance', exact: true }).click();
  const theme = panel.locator('label', { hasText: 'Theme' });
  await expect(theme).toHaveCSS('width', '140px');
  await panel.getByRole('tab', { name: 'General', exact: true }).click();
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
