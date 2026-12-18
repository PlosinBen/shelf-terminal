import { test, expect, selectTheme } from './helpers';
import { contrastThemes, expectContrast } from './theme-contrast';
import fs from 'fs';
import path from 'path';
import { IPC } from '../src/shared/ipc-channels';
import { asset, license, rawSkillUrl, skillBlob, skillResponses, skillTreeUrl, skillUrl } from './fixtures/github-skill';
import { expectMarkdownTableStyle, expectSafeMarkdown, expectTableScroll, markdownPreview, markdownTable, wideMarkdownTable } from './fixtures/markdown-preview';

// Skills tests own app-scoped data and never select the shared home projects.
test.use({ isolatedLocalHome: true, homeProjectDirectories: false });

test('Skills Preview styles Markdown tables and contains wide tables', async ({ shelfApp: { page } }, testInfo) => {
  await selectTheme(page, 'tokyo-night');
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Skills' });
  await panel.getByRole('button', { name: 'New skill', exact: true }).click();
  const editor = panel.locator('.notes-textarea');
  await expect(editor).toHaveValue(/name: my-skill/);
  const body = `${await editor.inputValue()}\n\n${markdownTable}\n\n${wideMarkdownTable}`;
  await editor.fill(body);
  await panel.getByRole('button', { name: 'Preview', exact: true }).click();
  const tables = panel.locator('.notes-preview table');
  await expectMarkdownTableStyle(tables.first());
  await panel.screenshot({ path: testInfo.outputPath('skills-table.png') });

  await panel.getByRole('separator', { name: 'Resize Skills' }).press('Home');
  await expect(panel).toHaveCSS('width', '280px');
  await expectTableScroll(tables.nth(1), panel);
  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(editor).toHaveValue(body);
});

for (const theme of ['catppuccin-mocha', 'catppuccin-latte']) {
  test(`Skills import keeps long previews readable at minimum width in ${theme}`, async ({ shelfApp: { app, page } }, testInfo) => {
    const description = 'Build polished, accessible interfaces for dashboards, landing pages, and mobile apps. '
      + 'Use design guidance for typography, color palettes, layout, navigation, interaction, and responsive behavior. '
      + 'Review existing screens and choose patterns appropriate to the project and its users.';
    const instructions = `---\nname: ui-ux-pro-max\ndescription: ${description}\n---\n`;
    const longPath = `reference/${'responsive-dashboard-design-guidance-'.repeat(3)}checklist.md`;
    const files = ['SKILL.md', ...Array.from({ length: 40 }, (_, index) =>
      `reference/component-${String(index + 1).padStart(2, '0')}.md`), longPath];
    await app.evaluate((_electron, responses) => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (input, init) => {
        if (typeof input === 'string' && Object.hasOwn(responses, input)) {
          return Promise.resolve(new Response(responses[input]));
        }
        return originalFetch(input, init);
      };
    }, {
      ...skillResponses,
      [skillTreeUrl]: JSON.stringify({ tree: files.map(file => skillBlob(file, file === 'SKILL.md' ? instructions : '')), truncated: false }),
      [`${rawSkillUrl}/SKILL.md`]: instructions,
    });

    await selectTheme(page, theme);
    await page.getByRole('button', { name: 'Skills', exact: true }).click();
    const panel = page.getByRole('complementary', { name: 'Skills' });
    const handle = await panel.locator('.right-panel-resize-handle').boundingBox();
    if (!handle) throw new Error('Skills resize handle is missing');
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 40);
    await page.mouse.down();
    await page.mouse.move(handle.x + 145, handle.y + 40);
    await page.mouse.up();
    await expect(panel).toHaveCSS('width', '280px');

    const openImport = panel.getByRole('button', { name: 'Import from GitHub' });
    const url = panel.getByRole('textbox', { name: 'Public GitHub directory URL' });
    const confirm = panel.getByRole('button', { name: 'Import skill' });
    const cancel = panel.getByRole('button', { name: 'Cancel', exact: true });
    await openImport.click();
    await expect(url).toBeFocused();
    await url.fill(skillUrl);
    await url.press('Enter');
    await expect(confirm).toBeFocused();
    const name = panel.getByText('ui-ux-pro-max', { exact: true });
    const summary = panel.getByText(description, { exact: true });
    const paths = panel.getByRole('list', { name: 'Files to import' });
    await expect(paths.getByRole('listitem')).toHaveText(files);

    await url.scrollIntoViewIfNeeded();
    await panel.screenshot({ path: testInfo.outputPath(`skills-import-${theme}-top.png`) });
    await paths.getByText(longPath, { exact: true }).scrollIntoViewIfNeeded();
    await panel.screenshot({ path: testInfo.outputPath(`skills-import-${theme}-end.png`) });

    await expect(name).toHaveCSS('font-size', '14px');
    await expect(summary).toHaveCSS('font-size', '12px');
    await expect(summary).toHaveCSS('white-space', 'normal');
    const lastPath = paths.getByText(longPath, { exact: true });
    await expect(lastPath).toHaveCSS('font-size', '12px');
    await expect(lastPath).toHaveCSS('overflow-wrap', 'anywhere');
    await expect(lastPath).toBeInViewport({ ratio: 1 });
    expect(await lastPath.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(await lastPath.evaluate(el => el.clientWidth));
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await url.scrollIntoViewIfNeeded();
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await expectContrast(summary, theme);
    await expectContrast(lastPath, theme);

    await page.keyboard.press('Shift+Tab');
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(openImport).toBeFocused();
  });
}

test('New Project keeps keyboard focus when a Skills import preview completes', async ({ shelfApp: { app, page } }) => {
  const previewGate = await app.evaluateHandle((_electron, responses) => {
    const originalFetch = globalThis.fetch;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    globalThis.fetch = async (input, init) => {
      if (typeof input === 'string' && Object.hasOwn(responses, input)) {
        await gate;
        return new Response(responses[input]);
      }
      return originalFetch(input, init);
    };
    return release;
  }, skillResponses);

  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  const skills = page.getByRole('complementary', { name: 'Skills' });
  const openImport = skills.getByRole('button', { name: 'Import from GitHub' });
  await openImport.click();
  await skills.getByRole('textbox', { name: 'Public GitHub directory URL' }).fill(skillUrl);
  await page.keyboard.press('Enter');
  await expect(skills.getByRole('status')).toHaveText('Loading preview…');

  await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+o`);
  const dialog = page.getByRole('dialog', { name: 'New Project' });
  const search = dialog.getByRole('textbox', { name: 'Search folders or enter a path' });
  await expect(search).toBeFocused();
  await previewGate.evaluate(release => release());
  await expect(skills.getByRole('button', { name: 'Import skill' })).toBeEnabled();
  await expect(search).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await skills.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(openImport).toBeFocused();
});

test('skills: previews and imports a GitHub directory into the editable local store', async ({ shelfApp }) => {
  const { app, page, userDataDir } = shelfApp;
  await app.evaluate((_electron, responses) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      if (typeof input === 'string' && Object.hasOwn(responses, input)) {
        return Promise.resolve(new Response(responses[input]));
      }
      return originalFetch(input, init);
    };
  }, skillResponses);

  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Skills' });
  const openImport = panel.getByRole('button', { name: 'Import from GitHub' });
  const url = panel.getByRole('textbox', { name: 'Public GitHub directory URL' });
  const preview = panel.getByRole('button', { name: 'Preview', exact: true });
  const confirm = panel.getByRole('button', { name: 'Import skill' });
  const source = path.join(userDataDir, 'skills', 'skills', 'frontend-design');

  await openImport.click();
  await expect(url).toBeFocused();
  await url.fill('https://example.com/skills');
  await preview.click();
  await expect(panel.getByRole('alert')).toContainText('public GitHub directory URL');
  await url.fill(skillUrl);
  await url.press('Enter');
  await expect(panel.getByText('frontend-design', { exact: true })).toBeVisible();
  await expect(panel.getByText('Interface design guidance')).toBeVisible();
  await expect(panel.getByRole('list', { name: 'Files to import' }).getByRole('listitem'))
    .toHaveText(['LICENSE.txt', 'SKILL.md', 'assets/sample.bin']);
  await expect(confirm).toBeFocused();
  expect(fs.existsSync(source)).toBe(false);
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(openImport).toBeFocused();
  expect(fs.existsSync(source)).toBe(false);

  await openImport.click();
  await url.fill(skillUrl);
  await preview.click();
  await confirm.click();
  const editor = panel.locator('.notes-textarea');
  await expect(editor).toHaveValue(/name: frontend-design/);
  const original = await editor.inputValue();
  await editor.fill(`${original}\n\n${markdownPreview}`);
  await preview.click();
  const markdown = panel.locator('.notes-preview');
  await expectSafeMarkdown(markdown);
  await expect(markdown.locator('p').filter({ hasText: 'Technical example' }).locator('br')).toHaveCount(1);
  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
  await editor.fill(original);
  expect(fs.readFileSync(path.join(source, 'assets', 'sample.bin'))).toEqual(Buffer.from(asset));
  await panel.getByRole('button', { name: 'LICENSE.txt', exact: true }).click();
  await expect(editor).toHaveValue(license);
  await editor.fill('Locally edited license');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => fs.readFileSync(path.join(source, 'LICENSE.txt'), 'utf8')).toBe('Locally edited license');
  const mount = panel.locator('.skills-enable-btn');
  const appId = fs.readFileSync(path.join(userDataDir, 'app-instance-id'), 'utf8').trim();
  const projected = path.join(userDataDir, 'home', '.shelf', 'apps', appId, 'skills', 'skills', 'frontend-design');
  await mount.click();
  await expect(mount).toHaveText('Disabled');
  await expect.poll(() => fs.existsSync(projected)).toBe(false);
  await mount.click();
  await expect(mount).toHaveText('Enabled');
  await expect.poll(() => fs.existsSync(projected)).toBe(true);

  await panel.getByRole('button', { name: 'Back to Skills' }).click();
  await openImport.click();
  await url.fill(skillUrl);
  await preview.click();
  await confirm.click();
  await expect(panel.getByRole('alert')).toContainText('already exists');
  expect(fs.readFileSync(path.join(source, 'LICENSE.txt'), 'utf8')).toBe('Locally edited license');
});

test('skills: opens a skill from the list by keyboard', async ({ shelfApp: { page } }) => {
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Skills' });
  const newSkill = panel.getByRole('button', { name: 'New skill', exact: true });
  await newSkill.click();
  const editor = panel.locator('.notes-textarea');
  await expect(editor).toHaveValue(/name: my-skill/);
  await panel.locator('.notes-back').click();

  await panel.getByRole('button', { name: 'Close Skills' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(panel.getByRole('button', { name: /^my-skill/ })).toBeFocused();
  await page.keyboard.press('Space');
  await expect(editor).toHaveValue(/name: my-skill/);
});

// App-level Skills panel (no project needed). Covers the L1 UI wire:
// open → New (template) → edit frontmatter name → Save (renames the folder) →
// Back → the list reflects the new name + description. Collision / validation
// logic is covered by src/main/skills-store.test.ts.

test('skills: create, rename via save, list reflects the new name', async ({ shelfApp }) => {
  const { page } = shelfApp;

  // Open the Skills panel from the BottomBar.
  await page.locator('.right-tab-btn', { hasText: 'Skills' }).click();
  await expect(page.locator('.skills-view')).toBeVisible();
  await expect(page.locator('.skills-view .notes-empty')).toContainText('No skills yet');

  // New → editor opens seeded with the template.
  await page.locator('.skills-view .notes-new-btn').click();
  const ta = page.locator('.skills-view .notes-textarea');
  await expect(ta).toBeVisible();
  await expect(ta).toHaveValue(/name: my-skill/);

  const panel = page.getByRole('complementary', { name: 'Skills' });
  await expect(panel).toHaveCSS('width', '400px');
  const toolbar = panel.locator('.notes-mode-row');
  const fits = () => toolbar.evaluate(row => row.scrollWidth <= row.clientWidth);
  await expect.poll(fits).toBe(true);
  await toolbar.locator('.skills-enable-btn').click();
  await expect(toolbar.locator('.skills-enable-btn')).toHaveText('Disabled');
  await toolbar.locator('.skills-lock-btn').click();
  await expect(toolbar.locator('.skills-lock-btn')).toHaveText('Locked');
  await expect.poll(fits).toBe(true);
  await toolbar.getByRole('button', { name: 'Preview' }).click();
  await expect(panel.locator('.notes-preview')).toBeVisible();
  await toolbar.getByRole('button', { name: 'Edit', exact: true }).click();
  await toolbar.locator('.skills-lock-btn').click();
  await expect(toolbar.locator('.skills-lock-btn')).toHaveText('Lock');
  await toolbar.locator('.skills-enable-btn').click();
  await expect(toolbar.locator('.skills-enable-btn')).toHaveText('Enabled');

  // Edit the frontmatter name + description, then Save (folder renames).
  await ta.fill('---\nname: kibana-connect\ndescription: reach kibana\n---\n\nssh to bastion');
  await page.locator('.skills-view .notes-send-btn').click();
  await expect(page.locator('.skills-view .skills-error')).toHaveCount(0);

  // Back to the list — it shows the renamed skill + description.
  await page.locator('.skills-view .notes-back').click();
  await expect(page.locator('.skills-list-name')).toHaveText('kibana-connect');
  await expect(page.locator('.skills-list-desc')).toContainText('reach kibana');
});

// Optional (disable-able) skills: the enable/disable toggle is a MOUNT decision,
// so it must be asserted against the PROJECTED TREE, not the panel list — a
// disabled skill STILL shows in the panel (you need it visible to re-enable),
// but its folder is dropped from ~/.shelf/apps/<appId>/skills/skills/<name>.
// Store/projection/hash logic is unit-covered; this proves the UI→pipeline wire.
test('skills: disable removes the skill from the projected tree; enable restores it', async ({ shelfApp }) => {
  const { page, userDataDir } = shelfApp;

  // Create a skill named `kibana-connect` (see the create/rename test above).
  await page.locator('.right-tab-btn', { hasText: 'Skills' }).click();
  await page.locator('.skills-view .notes-new-btn').click();
  await page.locator('.skills-view .notes-textarea')
    .fill('---\nname: kibana-connect\ndescription: reach kibana\n---\n\nssh to bastion');
  await page.locator('.skills-view .notes-send-btn').click();
  await expect(page.locator('.skills-view .skills-error')).toHaveCount(0);
  await page.locator('.skills-view .notes-back').click();
  await expect(page.locator('.skills-list-name')).toHaveText('kibana-connect');

  // The projected consumption path for THIS app instance (creating the skill ran
  // the pipeline, which stamps app-instance-id + projects locally).
  const appId = fs.readFileSync(path.join(userDataDir, 'app-instance-id'), 'utf-8').trim();
  const projected = path.join(userDataDir, 'home', '.shelf', 'apps', appId, 'skills', 'skills', 'kibana-connect');
  // The `.disabled` marker in the SOURCE tree is what survives an app restart
  // (ensureScaffold never re-seeds skill folders) — assert it as the persistence substrate.
  const sourceMarker = path.join(userDataDir, 'skills', 'skills', 'kibana-connect', '.disabled');

  // Enabled by default → readable, read-only projection in the fixture HOME.
  const projectedFile = path.join(projected, 'SKILL.md');
  await expect.poll(() => fs.existsSync(projectedFile)).toBe(true);
  expect(fs.readFileSync(projectedFile, 'utf8')).toContain('ssh to bastion');
  expect(fs.statSync(projectedFile).mode & 0o222).toBe(0);
  expect(fs.existsSync(sourceMarker)).toBe(false);

  // Disable via the list-row power toggle → folder drops from the projected tree,
  // marker persists in source, and the row/toggle reflect the disabled state.
  await page.locator('.skills-enable-toggle').click();
  await expect(page.locator('.skills-list-item.disabled')).toBeVisible();
  await expect(page.locator('.skills-enable-toggle.disabled')).toBeVisible();
  await expect.poll(() => fs.existsSync(projected)).toBe(false);
  expect(fs.existsSync(sourceMarker)).toBe(true);

  // Re-enable → folder returns to the projected tree, marker cleared.
  await page.locator('.skills-enable-toggle').click();
  await expect(page.locator('.skills-list-item.disabled')).toHaveCount(0);
  await expect.poll(() => fs.existsSync(projected)).toBe(true);
  expect(fs.existsSync(sourceMarker)).toBe(false);
});

// Multi-file: a skill folder can bundle aux files (scripts/reference). The Files
// list is hidden until one exists; + File adds one, it becomes editable, the
// editor switches files, and × deletes it. See skills#8 + the manager-UI feature.
test('skills: add, edit, switch and delete an aux file', async ({ shelfApp }) => {
  const { page, app } = shelfApp;

  await page.locator('.right-tab-btn', { hasText: 'Skills' }).click();
  await page.locator('.skills-view .notes-new-btn').click();
  const ta = page.locator('.skills-view .notes-textarea');
  await expect(ta).toHaveValue(/name: my-skill/);

  // No aux files yet → the Files list is hidden.
  await expect(page.locator('.skills-files')).toHaveCount(0);

  const addFile = page.getByRole('button', { name: '+ File', exact: true });
  const fileForm = page.locator('.skills-file-add');
  const input = fileForm.getByPlaceholder('scripts/build.sh');
  const cancel = fileForm.getByRole('button', { name: 'Cancel' });
  const add = fileForm.getByRole('button', { name: 'Add' });
  await addFile.click();
  await expect(input).toBeFocused();
  await expect(add).toBeDisabled();
  await input.fill('discard.md');
  await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
  await expect.poll(async () => (await cancel.boundingBox())!.x < (await add.boundingBox())!.x).toBe(true);
  await page.keyboard.press('Shift+Tab');
  await expect(input).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(fileForm).toHaveCount(0);
  await expect(page.locator('.skills-files')).toHaveCount(0);

  await addFile.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('');
  await input.fill('scripts/build.sh');
  await page.keyboard.press('Enter');
  await expect(page.locator('.skills-files')).toBeVisible();
  await expect(page.locator('.skills-file-name')).toHaveText(['SKILL.md', 'scripts/build.sh']);
  const shortList = page.locator('.skills-files');
  expect(await shortList.evaluate(element => element.scrollHeight)).toBe(await shortList.evaluate(element => element.clientHeight));
  expect((await shortList.boundingBox())!.height).toBeLessThan(100);

  // The new file is selected + empty → write content, Save.
  await expect(page.locator('.skills-file-item.active .skills-file-name')).toHaveText('scripts/build.sh');
  await ta.fill('#!/bin/sh\necho building');
  await page.locator('.skills-view .notes-send-btn').click();
  await expect(page.locator('.skills-view .skills-error')).toHaveCount(0);

  // Switch back to SKILL.md → its content shows; switch to the script → persisted.
  await page.getByRole('button', { name: 'SKILL.md', exact: true }).focus();
  await expect(page.getByRole('button', { name: 'SKILL.md', exact: true })).toBeFocused();
  await page.keyboard.press('Space');
  await expect(ta).toHaveValue(/name: my-skill/);
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('button', { name: 'scripts/build.sh', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(ta).toHaveValue('#!/bin/sh\necho building');

  // Delete the aux file → it leaves the list and the editor falls back to
  // SKILL.md. Electron's native confirm can't be driven through the page, so
  // patch dialog.showMessageBox in main to auto-return "OK" (response: 0).
  await app.evaluate(({ dialog }) => {
    (dialog as any).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  });
  await page.keyboard.press('ArrowDown');
  const deleteFile = page.getByRole('button', { name: 'Delete scripts/build.sh' });
  await expect(deleteFile).toBeFocused();
  await expect(deleteFile).toHaveCSS('opacity', '1');
  await page.keyboard.press('Enter');
  // It was the only aux file → the Files list auto-hides, editor falls back to SKILL.md.
  await expect(page.locator('.skills-files')).toHaveCount(0);
  await expect(ta).toHaveValue(/name: my-skill/);
});

test('Skills editor keeps the content usable with a long file list', async ({ shelfApp: { app, page, userDataDir } }, testInfo) => {
  const skillDir = path.join(userDataDir, 'skills', 'skills', 'multi-file-skill');
  const guide = '# Final reference\n\n' + 'Reference paragraph.\n\n'.repeat(40) + 'End of reference.\n';
  const files = Array.from({ length: 40 }, (_, index) =>
    `reference/components/component-${String(index + 1).padStart(2, '0')}/guide.md`);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: multi-file-skill\ndescription: Editor layout fixture\n---\n');
  for (const file of files) {
    const filename = path.join(skillDir, file);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, file === files.at(-1) ? guide : '# Component reference\n');
  }

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 400));
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Skills' });
  const handle = await panel.locator('.right-panel-resize-handle').boundingBox();
  if (!handle) throw new Error('Skills resize handle is missing');
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 40);
  await page.mouse.down();
  await page.mouse.move(handle.x + 145, handle.y + 40);
  await page.mouse.up();
  await expect(panel).toHaveCSS('width', '280px');
  await panel.getByRole('button', { name: /^multi-file-skill/ }).click();

  const list = panel.locator('.skills-files');
  const body = panel.locator('.notes-body');
  const editor = panel.locator('.notes-textarea');
  await expect(editor).toHaveValue(/name: multi-file-skill/);
  await expect(list.locator('.skills-file-name')).toHaveCount(41);
  await panel.screenshot({ path: testInfo.outputPath('skills-editor-long-list.png') });
  await expect.poll(() => body.evaluate(element => element.clientHeight)).toBeGreaterThanOrEqual(160);
  await expect(body).toBeInViewport({ ratio: 1 });

  const lastPath = files[files.length - 1];
  const lastFile = list.getByRole('button', { name: lastPath, exact: true });
  await list.hover();
  await page.mouse.wheel(0, 2000);
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(lastFile).toBeInViewport({ ratio: 1 });
  await lastFile.click();
  await expect(lastFile.locator('..')).toHaveClass(/active/);
  await expect(editor).toHaveValue(guide);
  await expect(editor).toBeInViewport();
  await editor.hover();
  await page.mouse.wheel(0, 2000);
  await expect.poll(() => editor.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  const editedGuide = guide + '\nEdited from the Skills panel.\n';
  await editor.fill(editedGuide);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => fs.readFileSync(path.join(skillDir, lastPath), 'utf8')).toBe(editedGuide);
  await panel.screenshot({ path: testInfo.outputPath('skills-editor-last-file-edit.png') });

  await panel.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(body.getByRole('heading', { name: 'Final reference' })).toBeInViewport();
  await body.hover();
  await page.mouse.wheel(0, 4000);
  await expect(body.getByText('Edited from the Skills panel.', { exact: true })).toBeInViewport();
  await panel.screenshot({ path: testInfo.outputPath('skills-editor-last-file-preview.png') });

  await lastFile.press('Home');
  const mainFile = list.getByRole('button', { name: 'SKILL.md', exact: true });
  await expect(mainFile).toBeFocused();
  await expect(mainFile).toBeInViewport({ ratio: 1 });
  await mainFile.press('End');
  const deleteLastFile = list.getByRole('button', { name: `Delete ${lastPath}`, exact: true });
  await expect(deleteLastFile).toBeFocused();
  await expect(deleteLastFile).toBeInViewport({ ratio: 1 });
  await panel.getByRole('button', { name: '+ File', exact: true }).click();
  const addInput = list.getByPlaceholder('scripts/build.sh');
  await expect(addInput).toBeFocused();
  await expect(addInput).toBeInViewport({ ratio: 1 });
  await expect(body).toBeInViewport({ ratio: 1 });
  await addInput.press('Escape');
  await expect(addInput).toHaveCount(0);
});

test('editing a skill preserves its legacy slash alias and hides command settings', async ({ shelfApp: { page, userDataDir } }) => {
  await page.locator('.right-tab-btn', { hasText: 'Skills' }).click();
  await page.locator('.skills-view .notes-new-btn').click();
  const editor = page.locator('.skills-view .notes-textarea');
  await expect(editor).toHaveValue(/name: my-skill/);
  await expect(page.getByLabel('Add to slash command menu')).toHaveCount(0);
  const collection = path.join(userDataDir, 'skills', 'skills');
  const metadata = JSON.stringify({ version: 1, registrationId: 'ad1b0c23-6789-4123-8123-123456789abc',
    alias: 'dev-flow', description: 'Run workflow' });
  fs.writeFileSync(path.join(collection, 'my-skill', '.shelf-command.json'), metadata);
  await editor.fill('---\nname: renamed-skill\ndescription: Updated workflow\n---\nUpdated instructions');
  await page.locator('.skills-view .notes-back').click();
  await expect(page.locator('.skills-list-name')).toHaveText('renamed-skill');
  expect(fs.readFileSync(path.join(collection, 'renamed-skill', '.shelf-command.json'), 'utf8')).toBe(metadata);
});

test('skills: opening MCP preserves the draft until Skills closes', async ({ shelfApp: { page, userDataDir } }) => {
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  await page.getByRole('button', { name: 'New skill', exact: true }).click();
  const editor = page.locator('.skills-view .notes-textarea');
  const draft = '---\nname: my-skill\ndescription: exit test\n---\n\nlast character';
  await editor.fill(draft);
  await editor.press('End');
  await editor.press('!');
  await page.getByRole('button', { name: 'MCP', exact: true }).click();
  await expect(editor).toHaveValue(draft + '!');
  await expect(page.locator('.mcp-view')).toBeVisible();
  await page.getByRole('button', { name: 'Close Skills' }).click();
  await expect(page.locator('.skills-view')).toHaveCount(0);
  await expect(page.locator('.mcp-view')).toBeVisible();
  expect(fs.readFileSync(path.join(userDataDir, 'skills', 'skills', 'my-skill', 'SKILL.md'), 'utf8')).toBe(draft + '!');
});


test('skills: validation failure keeps the draft and retry joins an in-flight rename', async ({ shelfApp: { app, page, userDataDir } }) => {
  type SaveProbe = { contents: string[]; release?: () => void };
  type ProbeGlobal = typeof globalThis & { skillExitProbe: SaveProbe };
  await app.evaluate(({ ipcMain }, channel) => {
    const original = (ipcMain as any)._invokeHandlers.get(channel);
    const probe: SaveProbe = { contents: [] };
    (globalThis as ProbeGlobal).skillExitProbe = probe;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, payload) => {
      probe.contents.push(payload.content);
      if (probe.contents.length === 2) {
        await new Promise<void>(resolve => { probe.release = resolve; });
      }
      return original(event, payload);
    });
  }, IPC.SKILLS_EDITOR_SAVE);
  const writes = () => app.evaluate(() => (globalThis as ProbeGlobal).skillExitProbe.contents);
  const footer = page.getByRole('button', { name: 'Skills', exact: true });
  await footer.click();
  await page.getByRole('button', { name: 'New skill', exact: true }).click();
  const editor = page.locator('.skills-view .notes-textarea');
  const invalid = 'Draft without a name';
  await editor.fill(invalid);
  await footer.click();
  await expect(page.getByRole('alert')).toContainText(/name|frontmatter/i);
  await expect(editor).toHaveValue(invalid);

  const draft = '---\nname: renamed-skill\ndescription: exit retry\n---\n\n' + invalid;
  await editor.fill(draft);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(writes).toEqual([invalid, draft]);
  const close = page.getByRole('button', { name: 'Close Skills' });
  await close.click();
  await footer.click();
  await expect(page.locator('.skills-view')).toBeVisible();
  expect(await writes()).toEqual([invalid, draft]);

  await app.evaluate(() => (globalThis as ProbeGlobal).skillExitProbe.release?.());
  await expect(page.locator('.skills-view')).toHaveCount(0);
  expect(fs.readFileSync(path.join(userDataDir, 'skills', 'skills', 'renamed-skill', 'SKILL.md'), 'utf8')).toBe(draft);
  expect(await writes()).toEqual([invalid, draft]);
});

test('skills: retry reads back a committed save after a lost acknowledgement', async ({ shelfApp: { app, page } }) => {
  type ProbeGlobal = typeof globalThis & { skillSaveCount: number };
  await app.evaluate(({ ipcMain }, channel) => {
    const original = (ipcMain as any)._invokeHandlers.get(channel);
    const probe = globalThis as ProbeGlobal;
    probe.skillSaveCount = 0;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, payload) => {
      probe.skillSaveCount++;
      const result = await original(event, payload);
      if (probe.skillSaveCount === 1 && result.ok) throw new Error('Injected lost acknowledgement');
      return result;
    });
  }, IPC.SKILLS_EDITOR_SAVE);

  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  await page.getByRole('button', { name: 'New skill', exact: true }).click();
  const editor = page.locator('.skills-view .notes-textarea');
  const draft = '---\nname: my-skill\ndescription: readback test\n---\n\nsaved content';
  await editor.fill(draft);
  const close = page.getByRole('button', { name: 'Close Skills' });
  await close.click();
  await expect(page.getByRole('alert')).toContainText('Injected lost acknowledgement');
  await expect(editor).toHaveValue(draft);
  await close.click();
  await expect(page.locator('.skills-view')).toHaveCount(0);
  expect(await app.evaluate(() => (globalThis as ProbeGlobal).skillSaveCount)).toBe(1);
});

test('Skills error and disabled controls meet theme contrast thresholds', async ({ shelfApp: { page } }) => {
  const footer = page.getByRole('button', { name: 'Skills', exact: true });
  await footer.click();
  await page.getByRole('button', { name: 'New skill', exact: true }).click();
  const editor = page.locator('.skills-view .notes-textarea');
  const disabled = page.locator('.skills-enable-btn');
  await disabled.click();
  await expect(disabled).toHaveText('Disabled');
  const file = page.getByRole('button', { name: '+ File', exact: true });
  await file.click();
  await page.getByPlaceholder('scripts/build.sh').fill('example.md');
  await page.getByPlaceholder('scripts/build.sh').press('Enter');
  const remove = page.getByRole('button', { name: 'Delete example.md' });
  await page.getByRole('button', { name: 'SKILL.md', exact: true }).click();
  await expect(editor).toHaveValue(/name: my-skill/);
  await editor.fill('Draft without a name');
  const save = page.locator('.skills-view .notes-send-btn');
  await save.click();
  const error = page.getByRole('alert');
  await expect(error).toContainText(/name|frontmatter/i);
  for (const theme of contrastThemes) {
    await selectTheme(page, theme);
    await expectContrast(disabled, theme);
    await expectContrast(error, theme);
    const deleteSkill = page.getByRole('button', { name: 'Delete', exact: true });
    await deleteSkill.hover();
    await expectContrast(deleteSkill, theme);
    await expectContrast(save, theme);
    await save.hover();
    await expectContrast(save, theme);
    await expectContrast(page.locator('.skills-file-item.active .skills-file-name'), theme);
    await remove.hover();
    await expectContrast(remove, theme);
  }

  await editor.fill('---\nname: my-skill\ndescription: Example\n---\n');
  await page.getByRole('button', { name: 'example.md', exact: true }).click();
  await expect(page.locator('.skills-file-item.active .skills-file-name')).toHaveText('example.md');
  for (const theme of contrastThemes) {
    await selectTheme(page, theme);
    await remove.hover();
    await expectContrast(remove, theme);
  }

  await page.locator('.skills-view .notes-back').click();
  const rowToggle = page.locator('.skills-enable-toggle.disabled');
  for (const theme of contrastThemes) {
    await selectTheme(page, theme);
    await expectContrast(rowToggle, theme);
  }
});
