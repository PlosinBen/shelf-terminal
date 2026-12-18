import { captureRightPanelDetail } from './fixtures/right-panel-detail';
import type { Locator } from '@playwright/test';
import { test, expect, selectTheme } from './helpers';
import { contrastThemes, expectContrast } from './theme-contrast';
import fs from 'fs';
import path from 'path';
import { IPC } from '../src/shared/ipc-channels';
import { asset, license, rawSkillUrl, skillBlob, skillResponses, skillTreeUrl, skillUrl } from './fixtures/github-skill';
import { expectMarkdownTableStyle, expectSafeMarkdown, expectTableScroll, markdownPreview, markdownTable, wideMarkdownTable } from './fixtures/markdown-preview';

// Skills tests own app-scoped data and never select the shared home projects.
test.use({ isolatedLocalHome: true, homeProjectDirectories: false });

async function openFilePicker(panel: Locator) {
  await panel.getByRole('button', { name: 'Select file' }).click();
  const picker = panel.getByRole('dialog', { name: 'Select file' });
  await expect(picker).toBeVisible();
  return picker;
}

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
  await captureRightPanelDetail(panel, 'skills-detail', testInfo);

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
  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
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
  await (await openFilePicker(panel)).getByRole('button', { name: 'LICENSE.txt', exact: true }).click();
  await expect(editor).toHaveValue(license);
  await editor.fill('Locally edited license');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => fs.readFileSync(path.join(source, 'LICENSE.txt'), 'utf8')).toBe('Locally edited license');
  await (await openFilePicker(panel)).getByRole('button', { name: 'SKILL.md', exact: true }).click();
  const appId = fs.readFileSync(path.join(userDataDir, 'app-instance-id'), 'utf8').trim();
  const projected = path.join(userDataDir, 'home', '.shelf', 'apps', appId, 'skills', 'skills', 'frontend-design');
  await panel.getByRole('button', { name: 'Disable skill' }).click();
  await expect(panel.getByRole('button', { name: 'Enable skill' })).toBeVisible();
  await expect.poll(() => fs.existsSync(projected)).toBe(false);
  await panel.getByRole('button', { name: 'Enable skill' }).click();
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
  await expect(panel.getByRole('heading', { name: 'my-skill' })).toBeVisible();
  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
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
  const toolbar = panel.locator('.right-detail-actions');
  const fits = () => toolbar.evaluate(row => row.scrollWidth <= row.clientWidth);
  await expect.poll(fits).toBe(true);
  await toolbar.getByRole('button', { name: 'Preview' }).click();
  await expect(panel.locator('.notes-preview')).toBeVisible();
  await toolbar.getByRole('button', { name: 'Disable skill' }).click();
  await expect(toolbar.getByRole('button', { name: 'Enable skill' })).toBeVisible();
  await toolbar.getByRole('button', { name: 'Lock against agent edits' }).click();
  await expect(toolbar.getByRole('button', { name: 'Unlock agent edits' })).toBeVisible();
  await expect.poll(fits).toBe(true);
  await toolbar.getByRole('button', { name: 'Unlock agent edits' }).click();
  await toolbar.getByRole('button', { name: 'Enable skill' }).click();
  await toolbar.getByRole('button', { name: 'Edit', exact: true }).click();

  // Edit the frontmatter name + description, then Save (folder renames).
  await ta.fill('---\nname: kibana-connect\ndescription: reach kibana\n---\n\nssh to bastion');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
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
  await page.getByRole('button', { name: 'Save', exact: true }).click();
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

test('skills: add, edit, switch and delete an aux file', async ({ shelfApp: { page, app } }) => {
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Skills' });
  await panel.getByRole('button', { name: 'New skill', exact: true }).click();
  const editor = panel.getByRole('textbox', { name: 'File contents' });
  await expect(editor).toHaveValue(/name: my-skill/);

  await (await openFilePicker(panel)).getByRole('button', { name: '+ File' }).click();
  const input = panel.getByRole('textbox', { name: 'New file path' });
  await expect(input).toBeFocused();
  await expect(panel.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await input.fill('discard.md');
  await input.press('Escape');
  await expect(input).toHaveCount(0);

  await (await openFilePicker(panel)).getByRole('button', { name: '+ File' }).click();
  await expect(input).toHaveValue('');
  await input.fill('scripts/build.sh');
  await input.press('Enter');
  await expect(panel.getByRole('button', { name: 'Select file' })).toContainText('scripts/build.sh');
  await expect(editor).toHaveValue('');
  await editor.fill('#!/bin/sh\necho building');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();

  const main = (await openFilePicker(panel)).getByRole('button', { name: 'SKILL.md', exact: true });
  await main.press('Space');
  await expect(panel.locator('.notes-preview')).toBeVisible();
  await (await openFilePicker(panel)).getByRole('button', { name: 'scripts/build.sh', exact: true }).click();
  await expect(editor).toHaveValue('#!/bin/sh\necho building');

  await app.evaluate(({ dialog }) => {
    (dialog as any).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  });
  await (await openFilePicker(panel)).getByRole('button', { name: 'Delete scripts/build.sh' }).click();
  await expect(panel.locator('.notes-preview')).toBeVisible();
  const picker = await openFilePicker(panel);
  await expect(picker.getByRole('button', { name: 'scripts/build.sh', exact: true })).toHaveCount(0);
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

  await selectTheme(page, 'tokyo-night');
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

  const body = panel.locator('.right-detail-scroll');
  const list = await openFilePicker(panel);
  const editor = panel.getByRole('textbox', { name: 'File contents' });
  await expect(list.locator('.skills-file-option')).toHaveCount(41);
  await page.screenshot({ path: testInfo.outputPath('skills-file-picker-280.png') });

  const lastPath = files[files.length - 1];
  const lastFile = list.getByRole('button', { name: lastPath, exact: true });
  await list.hover();
  await page.mouse.wheel(0, 5000);
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await lastFile.click();
  await expect(body.getByRole('heading', { name: 'Final reference' })).toBeVisible();
  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(editor).toHaveValue(guide);
  await expect(editor).toBeInViewport();
  const editedGuide = guide + '\nEdited from the Skills panel.\n';
  await editor.fill(editedGuide);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => fs.readFileSync(path.join(skillDir, lastPath), 'utf8')).toBe(editedGuide);
  await panel.screenshot({ path: testInfo.outputPath('skills-editor-280.png') });

  await panel.getByRole('button', { name: 'Preview', exact: true }).click();
  await body.getByText('Edited from the Skills panel.', { exact: true }).scrollIntoViewIfNeeded();
  const compact = panel.getByRole('button', { name: 'Back to top: guide.md' });
  await expect(compact).toBeVisible();
  await compact.click();
  await expect(body.getByRole('heading', { name: 'Final reference' })).toBeInViewport();

  const picker = await openFilePicker(panel);
  const mainFile = picker.getByRole('button', { name: 'SKILL.md' });
  await lastFile.press('Home');
  await expect(mainFile).toBeFocused();
  await mainFile.press('End');
  await expect(picker.getByRole('button', { name: '+ File' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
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
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Skills' });
  await panel.getByRole('button', { name: 'New skill', exact: true }).click();
  await panel.getByRole('button', { name: 'Preview', exact: true }).click();
  await panel.getByRole('button', { name: 'Disable skill' }).click();
  const disabled = panel.getByRole('button', { name: 'Enable skill' });
  const more = panel.getByRole('button', { name: 'More actions' });
  for (const theme of contrastThemes) {
    await selectTheme(page, theme);
    await expectContrast(disabled, theme);
    await more.click();
    const remove = panel.getByRole('button', { name: 'Delete skill' });
    await remove.hover();
    await expectContrast(remove, theme);
    await page.keyboard.press('Escape');
  }

  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = panel.getByRole('textbox', { name: 'File contents' });
  const save = panel.getByRole('button', { name: 'Save', exact: true });
  await editor.fill('Draft without a name');
  await save.click();
  const error = panel.getByRole('alert');
  await expect(error).toContainText(/name|frontmatter/i);
  for (const theme of contrastThemes) {
    await selectTheme(page, theme);
    await expectContrast(error, theme);
    await save.hover();
    await expectContrast(save, theme);
  }
  await editor.fill('---\nname: my-skill\ndescription: Example\n---\n');
  await panel.getByRole('button', { name: 'Back to Skills' }).click();
  const rowToggle = panel.locator('.skills-enable-toggle.disabled');
  for (const theme of contrastThemes) {
    await selectTheme(page, theme);
    await expectContrast(rowToggle, theme);
  }
});
