import { encodeMarkdownNote } from '../src/main/records/markdown-note-codec';
import { NOTE_ASSIGNMENT } from '../src/shared/note-assignment';
import { captureRightPanelDetail } from './fixtures/right-panel-detail';
import { expectPanelContrast, withPanelThemes } from './fixtures/panel-contrast';
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { closeTestApp, connectToProject, selectTheme, test as shelfTest } from './helpers';
import { launchElectron } from './launch-electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { IPC } from '../src/shared/ipc-channels';
import { AUTOPILOT_IPC } from '../src/shared/agent-delegation';
import { stubNativeConfirmation } from './helpers';
import { expectMarkdownTableStyle, expectSafeMarkdown, expectTableScroll, markdownPreview, markdownTable, wideMarkdownTable } from './fixtures/markdown-preview';

// Notes is a per-project panel, so we need a project on disk before launch.
// Each test gets a fresh userData with a single seeded project — this is
// closer to config-bootstrap.spec.ts than the worker-scoped fixture in
// helpers.ts. Persisted Notes are verified through the public IPC reader.

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const PROJECT_ID = 'test-project-notes';

async function launchApp(userDataDir: string): Promise<ElectronApplication> {
  return launchElectron({
    args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
    env: { ...process.env, HOME: userDataDir } as Record<string, string>,
  });
}

function seedProject(userDataDir: string) {
  fs.mkdirSync(path.join(userDataDir, 'project'));
  const project = {
    id: PROJECT_ID,
    name: 'Notes Test',
    cwd: path.join(userDataDir, 'project'),
    connection: { type: 'local' },
    maxTabs: 5,
  };
  fs.writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify([project]), 'utf-8');
}

async function openNotesPanel(page: Page) {
  const panel = page.locator('.notes-view');
  if (await panel.isVisible().catch(() => false)) return;
  const btn = page.locator('.right-tab-btn', { hasText: 'Notes' });
  await expect(btn).toBeVisible({ timeout: 5_000 });
  await btn.click();
  await expect(panel).toBeVisible({ timeout: 3_000 });
}

async function openBlankNote(page: Page) {
  await page.getByRole('complementary', { name: 'Notes' }).getByRole('button', { name: 'New note' }).click();
  await page.getByRole('dialog', { name: 'New note' }).getByRole('button', { name: 'Blank note' }).click();
}

async function persistedNotes(page: Page) {
  return page.evaluate(async projectId => {
    const summaries = await window.shelfApi.notes.listRoot(projectId);
    return Promise.all(summaries.map(note => window.shelfApi.notes.getRoot(projectId, note.id)));
  }, PROJECT_ID);
}

shelfTest.use({ homeProjectDirectories: false });
shelfTest('Notes Preview styles Markdown tables and contains wide tables', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Markdown tables', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await selectTheme(page, 'tokyo-night');
  await page.getByRole('group', { name: 'Markdown tables', exact: true }).click();
  await openNotesPanel(page);
  await openBlankNote(page);
  const panel = page.getByRole('complementary', { name: 'Notes' });
  await panel.getByPlaceholder('Title').fill('星灣博物館展覽');
  const editor = panel.getByRole('textbox', { name: 'Markdown body' });
  const body = `# 星灣博物館展覽\n\n[巡檢說明](./review.md) · [\`review.md\`](./review.md)\n\n${markdownTable}\n\n${wideMarkdownTable}`;
  await editor.fill(body);
  await panel.getByRole('button', { name: 'Preview', exact: true }).click();

  const separator = panel.getByRole('separator', { name: 'Resize Notes' });
  const handle = await separator.boundingBox();
  if (!handle) throw new Error('Notes resize handle is missing');
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 40);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 - 158, handle.y + 40);
  await page.mouse.up();
  await expect(panel).toHaveCSS('width', '558px');
  const tables = panel.locator('.notes-preview table');
  await expectMarkdownTableStyle(tables.first());
  const preview = panel.locator('.notes-preview');
  const links = [
    preview.getByRole('link', { name: '巡檢說明' }),
    preview.getByRole('link', { name: 'review.md' }),
    tables.first().locator('th a'),
  ];
  await withPanelThemes(page, async label => {
    for (const link of links) {
      await page.mouse.move(0, 0);
      const text = link.locator('code');
      const visibleText = await text.count() ? text : link;
      await expectPanelContrast(visibleText, label);
      await link.hover();
      await expectPanelContrast(visibleText, `${label} hover`);
    }
    if (label === 'Catppuccin Latte') {
      await panel.screenshot({ path: testInfo.outputPath('notes-latte-links-hover.png') });
    }
  });
  await panel.screenshot({ path: testInfo.outputPath('notes-table-558px.png') });

  await separator.press('Home');
  await expect(panel).toHaveCSS('width', '280px');
  await panel.screenshot({ path: testInfo.outputPath('notes-table-280px.png') });
  const wideTable = tables.nth(1);
  await wideTable.scrollIntoViewIfNeeded();
  await expectTableScroll(wideTable, panel);
  await panel.screenshot({ path: testInfo.outputPath('notes-table-280px-scrolled.png') });
  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(editor).toHaveValue(body);
});

shelfTest('Notes form cycles title and body without landing on its actions', async ({ shelfApp: { page, userDataDir } }) => {
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Note focus project', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await page.getByRole('group', { name: 'Note focus project', exact: true }).click();
  await openNotesPanel(page);
  const panel = page.getByRole('complementary', { name: 'Notes' });
  await openBlankNote(page);
  const title = panel.getByPlaceholder('Title');
  const editor = panel.locator('.notes-textarea');
  await expect(editor).toBeFocused();
  await title.click();
  await page.keyboard.press('Tab');
  await expect(editor).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(title).toBeFocused();
  await expect(title).toHaveCSS('outline-style', 'none');
  await page.keyboard.press('Shift+Tab');
  await expect(editor).toBeFocused();
});

test.describe('Notes panel', () => {
  let userDataDir: string;
  let app: ElectronApplication;
  let page: Page;

  test.beforeEach(async () => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-notes-e2e-'));
    seedProject(userDataDir);
    app = await launchApp(userDataDir);
    page = await app.firstWindow();
    await page.waitForSelector('.app', { timeout: 10_000 });
    // Make sure the seeded project is the active one.
    await page.locator('.sidebar-item').first().click();
  });

  test.afterEach(async () => {
    await closeTestApp(app);
    for (const entry of fs.readdirSync(userDataDir, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) fs.chmodSync(path.join(entry.parentPath, entry.name), 0o700);
    }
    fs.rmSync(userDataDir, { recursive: true, force: true });
  });

  test('Notes toggle shows in footer', async () => {
    const btn = page.locator('.right-tab-btn', { hasText: 'Notes' });
    await expect(btn).toBeVisible({ timeout: 5_000 });
  });

  test('shows and copies the full Note ID in preview and edit', async ({}, testInfo) => {
    const id = '0000a123';
    const title = '展覽場地｜開幕前確認動線、指標與設備';
    const body = '## 場地確認\n\n檢查入口指標、各區動線和無障礙通道。\n\n## 待辦\n\n核對開幕前的設備清單並確認場地聯絡人。';
    const timestamp = new Date().toISOString();
    const folder = path.join(userDataDir, 'projects', PROJECT_ID, 'notes', `${id}-note`);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'note.md'), encodeMarkdownNote({
      id, title, body, rootProjectId: PROJECT_ID, origin: 'user', source: { projectId: PROJECT_ID },
      category: 'note', isDone: false, revision: 1, images: [], createdAt: timestamp, updatedAt: timestamp,
    }));
    await selectTheme(page, 'dracula');
    await openNotesPanel(page);
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await panel.getByRole('button', { name: title }).click();
    await expect(panel.getByRole('heading', { name: title })).toBeVisible();
    await expect(panel).toHaveCSS('width', '400px');
    const details = panel.getByRole('button', { name: 'Details', exact: true });
    const metadata = panel.getByRole('dialog', { name: 'Details', exact: true });
    const copy = panel.getByRole('button', { name: 'Copy Note ID', exact: true });
    const screenshot = (name: string) => panel.screenshot({ scale: 'css', path: testInfo.outputPath(`notes-copy-id-${name}.png`) });
    await expect(metadata).toBeHidden();
    await details.click();
    await expect(metadata).toContainText(`Note ID ${id}`);
    await page.mouse.move(0, 0);
    await screenshot('details-400');
    await page.keyboard.press('Escape');
    await expect(metadata).toBeHidden();

    const actions = panel.locator('.right-detail-actions').getByRole('button');
    await expect(actions).toHaveCount(4);
    for (const [index, label] of ['Edit', 'Mark done', 'Copy Note ID', 'More actions'].entries()) {
      await expect(actions.nth(index)).toHaveAccessibleName(label);
    }
    await copy.hover();
    await expect(panel.getByRole('tooltip', { name: 'Copy Note ID' })).toBeVisible();
    await screenshot('tooltip-400');

    await app.evaluate(({ clipboard }) => clipboard.writeText('sentinel'));
    const readClipboard = () => app.evaluate(({ clipboard }) => clipboard.readText());
    await page.evaluate(() => {
      const writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = async () => {
        navigator.clipboard.writeText = writeText;
        throw new Error('clipboard denied');
      };
    });
    await copy.click();
    const error = panel.getByRole('alert').filter({ hasText: 'Could not copy Note ID.' });
    await expect(error).toBeVisible();
    expect(await readClipboard()).toBe('sentinel');
    await copy.press('Enter');
    await expect(copy).toHaveAccessibleDescription('Copied');
    await page.mouse.move(0, 0);
    await panel.getByRole('heading', { name: title }).focus();
    await screenshot('success-400');
    await expect.poll(readClipboard).toBe(id);
    await expect(error).toHaveCount(0);
    await expect(panel.getByRole('heading', { name: title })).toBeVisible();

    const more = panel.getByRole('button', { name: 'More actions', exact: true });
    await more.click();
    await expect(panel.getByRole('dialog', { name: 'More actions' }).getByRole('button')).toHaveText(['Move to Trash']);
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = panel.getByRole('textbox', { name: 'Markdown body' });
    await expect(editor).toHaveValue(body);
    await expect(copy).toHaveAccessibleDescription('');
    await screenshot('edit-400');
    await panel.getByRole('separator', { name: 'Resize Notes' }).press('Home');
    await expect(panel).toHaveCSS('width', '280px');
    await editor.focus();
    await details.click();
    await expect(metadata).toContainText(`Note ID ${id}`);
    await expect.poll(() => metadata.evaluate(el => {
      const popup = el.getBoundingClientRect();
      const panel = el.closest('.right-panel')!.getBoundingClientRect();
      return popup.left >= panel.left && popup.right <= panel.right;
    })).toBe(true);
    await expect.poll(() => metadata.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.mouse.move(0, 0);
    await screenshot('edit-details-280');
    await page.keyboard.press('Escape');
    await expect.poll(() => copy.evaluate(el => {
      const button = el.getBoundingClientRect();
      const panel = el.closest('.right-panel')!.getBoundingClientRect();
      return button.left >= panel.left && button.right <= panel.right;
    })).toBe(true);
    await app.evaluate(({ clipboard }) => clipboard.writeText('sentinel'));
    await copy.click();
    await expect.poll(readClipboard).toBe(id);
    await expect(editor).toHaveValue(body);
    expect((await persistedNotes(page))[0]?.revision).toBe(1);
  });

  test('opens a note from the list by keyboard', async () => {
    await openNotesPanel(page);
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await openBlankNote(page);
    const editor = panel.locator('.notes-textarea');
    await editor.fill('Keyboard note');
    await panel.locator('.notes-back').click();

    const row = panel.getByRole('button', { name: 'Keyboard note', exact: true });
    await expect(row).toBeFocused();
    await panel.getByRole('button', { name: 'Filter by source or type' }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(panel.getByRole('button', { name: /^Keyboard note/ })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(panel.locator('.notes-preview')).toContainText('Keyboard note');
  });

  test('Notes detail presents imported Markdown and collapses a scrolling title', async ({}, testInfo) => {
    const title = 'Review terminal layout when opening several panels in a short window';
    const topics = ['Terminal width', 'Split panes', 'Sidebar resize', 'Scrollbar', 'Acceptance'];
    const body = `---\ntitle: ${title}\ntags: [terminal]\n---\n# ${title}\n\n` +
      'The last column is clipped when the project and detail panels are open.\n\n' +
      topics.map(topic => `## ${topic}\n\n- Open a terminal and print a value in the final column.\n- Resize the pane and confirm the value remains visible.\n\n`).join('');
    const malformed = '---\ntitle: [unclosed\n---\n\nOriginal content';
    await openNotesPanel(page);
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await page.evaluate(async ({ projectId, body, malformed }) => {
      for (const [title, text] of [['legacy.md', body], ['malformed.md', malformed], ['linked.md', '# [Guide](https://example.com/guide)\n\nBody']]) {
        const note = await window.shelfApi.notes.create(projectId);
        await window.shelfApi.notes.update(projectId, note.id, { title, body: text, expectedRevision: note.revision });
      }
    }, { projectId: PROJECT_ID, body, malformed });
    await selectTheme(page, 'tokyo-night');
    const row = panel.getByRole('button', { name: 'legacy.md', exact: true });
    await row.click();
    await expect(panel.getByRole('heading', { name: title, exact: true })).toHaveCount(1);
    const scroll = panel.locator('.right-detail-scroll');
    await expect(scroll).not.toContainText('tags:');
    await captureRightPanelDetail(panel, 'notes-detail', testInfo);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 400));
    await scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
    const compact = panel.getByRole('button', { name: `Back to top: ${title}` });
    await expect(compact).toBeVisible();
    await panel.screenshot({ path: testInfo.outputPath('notes-detail-compact-280.png'), scale: 'css' });
    await compact.press('Enter');
    await expect(panel.getByRole('heading', { name: title })).toBeFocused();
    await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBe(0);
    await panel.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(panel.getByRole('textbox', { name: 'Note title' })).toHaveValue('legacy.md');
    await expect(panel.getByRole('textbox', { name: 'Markdown body' })).toHaveValue(body);
    await panel.screenshot({ path: testInfo.outputPath('notes-detail-editor-280.png'), scale: 'css' });
    await panel.getByRole('button', { name: 'Back to Notes' }).click();
    await expect(row).toBeFocused();
    await panel.getByRole('button', { name: 'malformed.md', exact: true }).click();
    await expect(panel.locator('.notes-preview')).toContainText('title: [unclosed');
    await panel.getByRole('button', { name: 'Back to Notes' }).click();
    await panel.getByRole('button', { name: 'linked.md', exact: true }).click();
    await expect(panel.getByRole('heading', { name: 'linked.md', exact: true })).toBeVisible();
    await expect(panel.getByRole('link', { name: 'Guide', exact: true })).toHaveAttribute('href', 'https://example.com/guide');

  });

  test('Notes editor gives the body the available height at standard and short sizes', async ({}, testInfo) => {
    await selectTheme(page, 'tokyo-night');
    await openNotesPanel(page);
    await openBlankNote(page);
    const panel = page.getByRole('complementary', { name: 'Notes' });
    const title = panel.getByRole('textbox', { name: 'Note title' });
    const body = panel.getByRole('textbox', { name: 'Markdown body' });
    await title.fill('Review terminal layout');
    await body.fill('## Reproduce\n\nOpen two panes and verify the right margin.\n\n## Verify\n\nResize the sidebar and compare the final column.');
    for (const short of [false, true]) {
      if (short) {
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 400));
        await panel.getByRole('separator').press('Home');
      }
      const scroll = panel.locator('.right-detail-editor');
      const available = (await scroll.boundingBox())!.height;
      const titleBox = (await title.boundingBox())!;
      const bodyBox = (await body.boundingBox())!;
      expect(titleBox.height).toBeGreaterThanOrEqual(22);
      expect(titleBox.height).toBeLessThanOrEqual(36);
      expect(bodyBox.height).toBeGreaterThan(available - 90);
      expect(bodyBox.y - titleBox.y - titleBox.height).toBeLessThanOrEqual(12);
      expect(bodyBox.x).toBeCloseTo(titleBox.x);
      await testInfo.attach(short ? 'short editor dimensions' : 'standard editor dimensions', {
        body: JSON.stringify({ viewportHeight: available, titleHeight: titleBox.height, bodyHeight: bodyBox.height }),
        contentType: 'application/json',
      });
      expect(await body.evaluate(node => getComputedStyle(node).paddingInlineStart)).toBe('0px');
      await expect(body).toBeInViewport({ ratio: 1 });
      await panel.screenshot({ path: testInfo.outputPath(short ? 'notes-editor-short-280.png' : 'notes-editor-standard-400.png'), scale: 'css' });
    }
  });

  test('root Notes groups compact rows and exposes full metadata at narrow widths', async ({}, testInfo) => {
    const long = 'Review the museum exhibition accessibility and visitor signage before opening';
    const worker = 'museum-exhibition-review-worker-with-a-long-name';
    const samples = [
      { title: long, daysAgo: 0, hour: 14, round: 'running' },
      { title: 'Opening day staffing', daysAgo: 0, hour: 10 },
      { title: 'Gallery audio guide translation', daysAgo: 1, hour: 16, round: 'review', category: 'feedback' },
      { title: 'Check the south entrance display', daysAgo: 1, hour: 11, round: 'unknown' },
      { title: 'Confirm exhibition lighting', daysAgo: 5, hour: 9, done: true },
    ];
    const rows = await page.evaluate(async ({ id, samples }) => Promise.all(samples.map(async sample => {
      const note = await window.shelfApi.notes.create(id);
      await window.shelfApi.notes.update(id, note.id, {
        expectedRevision: note.revision, title: sample.title, body: 'A hidden excerpt for the list.', isDone: !!sample.done,
      });
      const updated = new Date();
      updated.setDate(updated.getDate() - sample.daysAgo);
      updated.setHours(sample.hour, 16, 0, 0);
      return { ...sample, id: note.id, updatedAt: updated.toISOString() };
    })), { id: PROJECT_ID, samples });
    await selectTheme(page, 'tokyo-night');
    await app.evaluate(({ ipcMain }, { list, assignments, rows, worker, project }) => {
      const handlers = Reflect.get(ipcMain, '_invokeHandlers') as Map<string, Parameters<typeof ipcMain.handle>[1]>;
      const original = handlers.get(list)!;
      ipcMain.removeHandler(list);
      ipcMain.handle(list, async (event, id) => {
        const notes = await original(event, id) as { id: string; updatedAt: string }[];
        return notes.map(note => {
          const sample = rows.find(row => row.id === note.id);
          return sample ? { ...note, updatedAt: sample.updatedAt, category: sample.category ?? 'note' } : note;
        }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      });
      ipcMain.removeHandler(assignments);
      ipcMain.handle(assignments, () => rows.filter(row => row.round).map(row => ({
        rootId: project, noteId: row.id, taskId: 'task', assignmentId: row.id, delegationId: row.id,
        parent: { projectId: project, agentViewId: 'parent' },
        worker: { projectId: 'worker', agentViewId: 'worker', label: row.round === 'running' ? worker : 'gallery-worker' },
        workId: row.round === 'unknown' ? undefined : row.id,
        roundActive: row.round === 'running',
      })));
    }, { list: IPC.ROOT_NOTES_LIST, assignments: AUTOPILOT_IPC.NOTE_ASSIGNMENTS, rows, worker, project: PROJECT_ID });
    await openNotesPanel(page);
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await panel.getByRole('button', { name: 'All', exact: true }).click();
    const row = panel.getByRole('button', { name: long, exact: true });
    await expect(panel.locator('.notes-project-row .notes-list-title')).toHaveText(samples.map(sample => sample.title));
    await expect(panel.getByRole('heading', { level: 3 })).toHaveText(['Today', 'Yesterday', /.+/]);
    await expect(panel.locator('.notes-row-mark')).toHaveCount(5);
    for (const mark of ['active', 'running', 'review', 'unknown', 'done']) {
      await expect(panel.locator(`.notes-row-mark[data-status="${mark}"]`)).toHaveCount(1);
    }
    await expect(row).toHaveAccessibleDescription(new RegExp(`in progress, ${worker}, Updated`));
    await expect(row).toHaveAttribute('title', new RegExp(long));
    await expect(panel.getByText('A hidden excerpt for the list.')).toHaveCount(0);
    await expect(panel.getByText('Notes Test', { exact: true })).toHaveCount(0);
    await expect(row).toHaveCSS('height', '44px');
    await expect(row).toHaveCSS('border-bottom-width', '0px');

    const resize = panel.getByRole('separator', { name: 'Resize Notes' });
    const handle = (await resize.boundingBox())!;
    for (const [width, delta] of [[400, 0], [340, 60], [280, 120]]) {
      if (delta === 60) {
        await page.mouse.move(handle.x + handle.width / 2, handle.y + 35);
        await page.mouse.down();
        await page.mouse.move(handle.x + handle.width / 2 + delta, handle.y + 35);
        await page.mouse.up();
      } else if (delta === 120) await resize.press('Home');
      await expect(panel).toHaveCSS('width', `${width}px`);
      await page.mouse.move(1, 1);
      await panel.screenshot({ scale: 'css', path: testInfo.outputPath(`notes-c2-${width}.png`) });
    }
    for (const selector of ['.notes-list-title', '.notes-row-worker']) {
      expect(await row.locator(selector).evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    }
    expect(await panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
    const trigger = panel.getByRole('button', { name: 'Filter by source or type' });
    await panel.getByRole('button', { name: 'All', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');
    const filters = panel.getByRole('dialog', { name: 'Note filters' });
    await expect(filters).toBeVisible();
    const popoverBounds = (await filters.boundingBox())!;
    const panelBounds = (await panel.boundingBox())!;
    expect(popoverBounds.x).toBeGreaterThanOrEqual(panelBounds.x);
    expect(popoverBounds.x + popoverBounds.width).toBeLessThanOrEqual(panelBounds.x + panelBounds.width);
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-c2-280-filters.png') });
    await page.keyboard.press('Tab');
    await expect(filters.getByRole('group', { name: 'Source' }).getByRole('button', { name: 'All' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(filters).toBeHidden();
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(row).toBeFocused();
    await expect(panel.locator('.notes-row-focus-tooltip').first()).toBeVisible();
    await expect(panel.locator('.notes-row-focus-tooltip').first()).toContainText(worker);
    await page.keyboard.press('Enter');
    await expect(panel.getByRole('heading', { name: long, exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Back to Notes' }).click();
    await expect(row).toBeFocused();
    await trigger.click();
    await filters.getByRole('group', { name: 'Type' }).getByRole('button', { name: 'Feedback' }).click();
    const clearType = panel.getByRole('button', { name: 'Clear type filter' });
    await expect(clearType).toHaveText('Feedback');
    await expect(panel.locator('.notes-project-row .notes-list-title')).toHaveText(['Gallery audio guide translation']);
    const selected = panel.getByRole('button', { pressed: true }).and(panel.locator('.notes-filter-tab'));
    await withPanelThemes(page, async label => {
      await selected.hover();
      await expectPanelContrast(selected, label + ' hovered Notes tab');
      await expectPanelContrast(selected, label + ' hovered Notes tab', 'selection');
      await page.mouse.move(1, 1);
      await expectPanelContrast(trigger, label + ' applied filter trigger');
      await expectPanelContrast(clearType, label + ' applied type filter');
      await clearType.hover();
      await expectPanelContrast(clearType, label + ' hovered type filter');
    });
    await page.mouse.move(1, 1);
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-c2-280-filtered.png') });
    await clearType.click();
    await panel.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(panel.locator('.notes-project-row')).toHaveCount(1);
    await panel.getByRole('button', { name: 'Active', exact: true }).click();
    await expect(panel.locator('.notes-project-row')).toHaveCount(4);
    await panel.getByRole('button', { name: 'Check the south entrance display', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Accept & mark done' })).toBeDisabled();
    await expect(panel.getByRole('status')).toContainText(NOTE_ASSIGNMENT.ERROR.ROUND_CHANGED);
    await panel.getByRole('button', { name: 'Details', exact: true }).press('Enter');
    await expect(panel.getByRole('dialog', { name: 'Details' })).toContainText('Status unavailable');

  });

  test('coexisting panels isolate editor closes and preserve failed drafts', async () => {
    type WriteProbe = { bodies: string[]; release?: () => void };
    type ProbeGlobal = typeof globalThis & { noteExitProbe: WriteProbe };
    await app.evaluate(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      const probe: WriteProbe = { bodies: [] };
      (globalThis as ProbeGlobal).noteExitProbe = probe;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, payload) => {
        probe.bodies.push(payload.patch.body);
        if (probe.bodies.length === 1) {
          await new Promise<void>(resolve => { probe.release = resolve; });
        } else if (probe.bodies.length === 2) {
          throw new Error('Injected note write failure');
        }
        return original(event, payload);
      });
    }, IPC.NOTES_UPDATE);
    const writes = () => app.evaluate(() => (globalThis as ProbeGlobal).noteExitProbe.bodies);
    await openNotesPanel(page);
    await openBlankNote(page);
    const draft = page.locator('.notes-view .notes-textarea');
    await draft.fill('first');
    await expect.poll(writes).toEqual(['first']);
    await draft.fill('final edit!');
    await page.setViewportSize({ width: 1950, height: 900 });
    const notesPanel = page.getByRole('complementary', { name: 'Notes' });
    const skillsPanel = page.getByRole('complementary', { name: 'Skills' });
    const autopilotPanel = page.getByRole('complementary', { name: 'Autopilot' });
    const mcpPanel = page.getByRole('complementary', { name: 'MCP' });
    const clickPanel = (name: string) => page.getByRole('button', { name, exact: true }).click();
    await clickPanel('Autopilot');
    await expect(autopilotPanel).toBeVisible();
    await clickPanel('Skills');
    await page.getByRole('button', { name: 'New skill', exact: true }).click();
    const skillDraft = skillsPanel.locator('.notes-textarea');
    await skillDraft.fill('Unsaved skill without frontmatter');
    await clickPanel('MCP');
    await expect(mcpPanel).toBeVisible();
    await expect(draft).toHaveValue('final edit!');
    await expect(skillDraft).toHaveValue('Unsaved skill without frontmatter');
    await expect(skillsPanel.getByRole('alert')).toHaveCount(0);
    expect(await writes()).toEqual(['first']);

    await clickPanel('Notes');
    await notesPanel.getByRole('button', { name: 'Close Notes' }).click();
    await clickPanel('MCP');
    await expect(mcpPanel).toHaveCount(0);
    await clickPanel('MCP');
    await expect(mcpPanel).toBeVisible();
    await skillsPanel.getByRole('button', { name: 'Close Skills' }).click();
    await expect(skillsPanel.getByRole('alert')).toContainText(/name|frontmatter/i);
    await expect(skillDraft).toHaveValue('Unsaved skill without frontmatter');
    expect(await writes()).toEqual(['first']);
    await app.evaluate(() => (globalThis as ProbeGlobal).noteExitProbe.release?.());
    await expect(notesPanel.getByRole('alert')).toContainText('Injected note write failure');
    await expect(draft).toHaveValue('final edit!');
    await expect(autopilotPanel).toBeVisible();
    await expect(mcpPanel).toBeVisible();

    await notesPanel.getByRole('button', { name: 'Close Notes' }).click();
    await expect(notesPanel).toHaveCount(0);
    await expect(skillDraft).toHaveValue('Unsaved skill without frontmatter');
    expect((await persistedNotes(page))[0]?.body).toBe('final edit!');
    expect(await writes()).toEqual(['first', 'final edit!', 'final edit!']);

    const validSkill = '---\nname: close-separately\ndescription: Sidebar test\n---\n\nSkill draft';
    await skillDraft.fill(validSkill);
    await clickPanel('Skills');
    await expect(skillsPanel).toHaveCount(0);
    await expect(autopilotPanel).toBeVisible();
    await expect(mcpPanel).toBeVisible();

    await openNotesPanel(page);
    await openBlankNote(page);
    await draft.fill('Autopilot was open first');
    await expect(autopilotPanel).toBeVisible();
    await autopilotPanel.getByRole('button', { name: 'Close Autopilot' }).click();
    await expect(autopilotPanel).toHaveCount(0);
    await expect(draft).toHaveValue('Autopilot was open first');
  });

  test('footer collapse moves a blank new note to Trash', async () => {
    await openNotesPanel(page);
    await openBlankNote(page);
    await expect(page.locator('.notes-textarea')).toBeVisible();
    await page.getByRole('button', { name: 'Notes', exact: true }).click();
    await expect(page.locator('.notes-view')).toHaveCount(0);
    expect(await persistedNotes(page)).toEqual([]);
    expect(await page.evaluate(id => window.shelfApi.notesTrash.list(id), PROJECT_ID)).toMatchObject([{ title: '', body: '' }]);
  });

  test('clicking Notes opens panel with empty state', async () => {
    await openNotesPanel(page);
    await expect(page.locator('.notes-title')).toContainText('Notes');
    await expect(page.locator('.notes-empty')).toContainText('No notes yet');
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.locator('.notes-empty')).toHaveText('No notes yet');
  });

  test('Cmd+Shift+N keybinding toggles panel', async () => {
    await page.keyboard.press(`${modifier}+Shift+n`);
    await expect(page.locator('.notes-view')).toBeVisible({ timeout: 3_000 });
    await page.keyboard.press(`${modifier}+Shift+n`);
    await expect(page.locator('.notes-view')).not.toBeVisible({ timeout: 3_000 });
  });

  test('+ button creates a new note and opens editor', async () => {
    await openNotesPanel(page);
    await openBlankNote(page);

    // Editor is now visible — meta row + textarea.
    await expect(page.locator('.notes-title-input')).toBeVisible({ timeout: 3_000 });
    await expect(page.locator('.notes-textarea')).toBeVisible();
  });

  test('typing # heading auto-derives title in list', async () => {
    await openNotesPanel(page);
    await openBlankNote(page);
    const ta = page.locator('.notes-textarea');
    await ta.fill('# My First Note\n\nbody');
    // Title input should auto-fill from the heading.
    await expect(page.locator('.notes-title-input')).toHaveValue('My First Note', { timeout: 3_000 });

    // Wait for debounced auto-save (600ms) then go back and check list.
    await page.waitForTimeout(900);
    await page.locator('.notes-back').click();
    await expect(page.locator('.notes-list-title')).toContainText('My First Note');
  });

  test('manual title overrides auto-derived heading', async () => {
    await openNotesPanel(page);
    await openBlankNote(page);

    // Wait for the note to fully load before typing — NotesView's load
    // effect resets `titleOverridden` and `title` from the fetched note,
    // and on a cold app (per-test fixture) that effect can race with our
    // first .fill() and clobber it. The post-load focus() (line 286 of
    // NotesView) is the canonical "ready" signal.
    await expect(page.locator('.notes-textarea')).toBeFocused({ timeout: 5_000 });

    const titleInput = page.locator('.notes-title-input');
    await titleInput.fill('Custom Title');

    // After manual input, heading changes shouldn't fight back.
    await page.locator('.notes-textarea').fill('# Different Heading\n\nbody');
    await expect(titleInput).toHaveValue('Custom Title');
  });

  test('Mark done flips note between Active and Done filter', async () => {
    await openNotesPanel(page);
    await openBlankNote(page);
    await page.locator('.notes-textarea').fill('# Task\n\nthings to do');
    await page.waitForTimeout(900);

    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await page.getByRole('button', { name: 'Mark done', exact: true }).click();

    // Active tab is empty.
    await expect(page.locator('.notes-empty')).toHaveText('No notes match these filters.');

    await expect.poll(() => persistedNotes(page)).toEqual([expect.objectContaining({ isDone: true })]);

    // Done tab has the note.
    await page.locator('.notes-filter-tab', { hasText: 'Done' }).click();
    await expect(page.locator('.notes-list-title')).toContainText('Task');

    await expect(page.getByRole('button', { name: 'Done', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });

  test('an external revision preserves the editor draft and blocks an overwrite', async ({}, testInfo) => {
    const note = await page.evaluate(projectId =>
      window.shelfApi.notes.quickCreate(projectId, 'Original body'), PROJECT_ID);
    await openNotesPanel(page);
    await page.getByRole('button', { name: /^Original body/ }).click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = page.locator('.notes-textarea');
    await expect(editor).toHaveValue('Original body');

    const saved = await page.evaluate(({ projectId, id, revision }) =>
      window.shelfApi.notes.update(projectId, id, { expectedRevision: revision, body: 'External edit' }),
    { projectId: PROJECT_ID, id: note!.id, revision: note!.revision });
    expect(saved).toMatchObject({ ok: true });

    await editor.fill('My unsaved draft');
    await expect(page.getByRole('alert')).toContainText('This note changed elsewhere');
    await expect(editor).toHaveValue('My unsaved draft');
    await page.locator('.notes-back').click();
    await expect(editor).toHaveValue('My unsaved draft');
    expect((await persistedNotes(page))[0]?.body).toBe('External edit');
    await page.locator('.notes-view').screenshot({ path: testInfo.outputPath('notes-revision-conflict.png') });
  });

  test('an externally trashed note leaves a copyable draft and explicit exit', async ({}, testInfo) => {
    const note = await page.evaluate(id => window.shelfApi.notes.quickCreate(id, 'Removable note'), PROJECT_ID);
    await openNotesPanel(page);
    await page.getByRole('button', { name: /^Removable note/ }).click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.evaluate(({ projectId, id, revision }) => window.shelfApi.notes.delete(projectId, id, revision),
      { projectId: PROJECT_ID, id: note!.id, revision: note!.revision });
    await page.getByRole('textbox', { name: 'Markdown body' }).fill('Draft after external move');
    await expect(page.getByRole('alert')).toContainText('The note no longer exists.');
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async (text: string) => {
        document.body.dataset.copiedNote = text;
      } });
    });
    await page.getByRole('button', { name: 'Copy draft' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-note', /Draft after external move/);
    await page.getByRole('separator', { name: 'Resize Notes' }).press('Home');
    await page.locator('.notes-view').screenshot({ scale: 'css', path: testInfo.outputPath('notes-missing-draft-280.png') });
    await stubNativeConfirmation(app, true);
    await page.getByRole('button', { name: 'Discard draft and leave' }).click();
    await expect(page.getByRole('textbox', { name: 'Markdown body' })).toHaveCount(0);
  });

  test('a committed root change silently updates the already-open Notes list', async ({}, testInfo) => {
    await page.evaluate(async () => {
      const settings = await window.shelfApi.settings.load();
      await window.shelfApi.settings.save({ ...settings, themeName: 'tokyo-night' });
    });
    await page.reload();
    await openNotesPanel(page);
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await expect(panel.getByText('No notes yet')).toBeVisible();
    await page.evaluate(id => window.shelfApi.notes.quickCreate(id, 'Published externally'), PROJECT_ID);
    await expect(panel.getByRole('button', { name: /^Published externally/ })).toBeVisible();
    await expect(panel.getByText('New notes are available.')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Dismiss', exact: true })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Active', pressed: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: /^Clear .* filter$/ })).toHaveCount(0);
    await expect(panel).toHaveCSS('width', '400px');
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-silent-refresh-400.png') });

    const all = panel.getByRole('button', { name: 'All', exact: true });
    const trigger = panel.getByRole('button', { name: 'Filter by source or type' });
    const source = panel.getByRole('group', { name: 'Source' }).getByRole('button', { name: 'User note' });
    const type = panel.getByRole('group', { name: 'Type' }).getByRole('button', { name: 'General' });
    await all.click();
    await trigger.click();
    await source.click();
    await trigger.click();
    await type.click();
    await page.evaluate(id => window.shelfApi.notes.quickCreate(id, 'Another external note'), PROJECT_ID);
    await expect(panel.getByRole('button', { name: /^Another external note/ })).toBeVisible();
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    await expect(trigger).toHaveAccessibleDescription('2 applied');
    await expect(panel.getByRole('button', { name: 'Clear source filter' })).toHaveText('User note');
    await panel.getByRole('button', { name: 'Clear type filter' }).click();
    await expect(trigger).toHaveAccessibleDescription('1 applied');
  });

  test('previewing an untitled note does not modify its title or revision', async () => {
    const before = await page.evaluate(async id => {
      const note = await window.shelfApi.notes.create(id);
      await window.shelfApi.notes.update(id, note.id, { expectedRevision: note.revision, body: '# Existing heading' });
      return window.shelfApi.notes.getRoot(id, note.id);
    }, PROJECT_ID);
    await openNotesPanel(page);
    await page.getByRole('button', { name: /^Untitled note/ }).click();
    await expect(page.getByRole('heading', { name: 'Untitled note' })).toBeVisible();
    await expect(page.locator('.notes-preview')).toContainText('Existing heading');
    await page.locator('.notes-back').click();
    expect((await persistedNotes(page))[0]).toEqual(before);
  });

  test('Delete requires confirmation and preserves the whole note in Trash', async () => {
    await openNotesPanel(page);
    await openBlankNote(page);
    await page.locator('.notes-textarea').fill('# To delete\n\nbody');
    await page.waitForTimeout(900);

    await expect.poll(() => persistedNotes(page)).toHaveLength(1);

    const remove = page.getByRole('button', { name: 'Move to Trash', exact: true });
    const confirmation = await stubNativeConfirmation(app, false);
    await page.getByRole('button', { name: 'More actions', exact: true }).click();
    await remove.click();
    await expect.poll(confirmation).toMatchObject({ title: 'Move note to Trash' });
    await expect(page.locator('.notes-textarea')).toHaveValue(/body/);
    await expect.poll(() => persistedNotes(page)).toHaveLength(1);

    await stubNativeConfirmation(app, true);
    await page.getByRole('button', { name: 'More actions', exact: true }).click();
    await remove.click();

    // Back in list, no notes.
    await expect(page.locator('.notes-empty')).toContainText('No notes yet', { timeout: 3_000 });

    await expect.poll(() => persistedNotes(page)).toEqual([]);
    expect(await page.evaluate(id => window.shelfApi.notesTrash.list(id), PROJECT_ID)).toMatchObject([{ body: '# To delete\n\nbody' }]);
  });

  test('a plain body editor uses its caret without a Chromium outline', async () => {
    await page.evaluate(() => {
      const editor = document.createElement('textarea');
      editor.setAttribute('aria-label', 'Plain body editor');
      document.body.prepend(editor);
    });
    const editor = page.getByRole('textbox', { name: 'Plain body editor' });
    await editor.click();
    await expect(editor).toBeFocused();
    await page.keyboard.type('Body text');
    await expect(editor).toHaveValue('Body text');
    expect(await editor.evaluate((target: HTMLTextAreaElement) => target.selectionStart)).toBe(9);
    await expect(editor).toHaveCSS('outline-style', 'none', { timeout: 1000 });
  });

  for (const panelName of ['Notes', 'Skills']) {
    test(`${panelName} body accepts pointer focus and typing without an outline`, async ({}, testInfo) => {
      await page.getByRole('button', { name: panelName, exact: true }).click();
      const panel = page.getByRole('complementary', { name: panelName });
      if (panelName === 'Notes') await openBlankNote(page);
      else await panel.getByRole('button', { name: 'New skill', exact: true }).click();
      const body = panel.locator('.notes-textarea');
      await body.click();
      await expect(body).toBeFocused();
      await page.keyboard.insertText('Body text');
      await expect(body).toHaveValue(/Body text/);
      await panel.screenshot({ path: testInfo.outputPath('editor-focus.png') });
      await expect(body).toHaveCSS('outline-style', 'none', { timeout: 1000 });
    });
  }

  // ── Quick Note overlay ──

  test('Quick Note keeps focus and blocks the background sidebar shortcut', async () => {
    await page.keyboard.press(`${modifier}+n`);
    const textarea = page.locator('.quick-note-textarea');
    await expect(textarea).toBeFocused();
    await page.keyboard.type('before');

    await page.keyboard.press(`${modifier}+Shift+b`);
    await expect(page.locator('.sidebar')).toBeVisible();
    await expect(textarea).toBeFocused();
    await page.keyboard.type(' after');
    await expect(textarea).toHaveValue('before after');
  });

  test('Quick Note blocks disconnected Project switching and restores Enter to connect', async ({}, testInfo) => {
    await page.evaluate(cwd => window.shelfApi.project.add({
      name: 'Second Notes Test', cwd, connection: { type: 'local' }, maxTabs: 5,
    }), userDataDir);
    await page.reload();
    await expect(page.locator('.sidebar-item')).toHaveCount(2);
    await page.locator('.sidebar-item').nth(0).click();
    await page.locator('.sidebar-item').nth(1).click();
    const prompt = page.locator('.connect-prompt');
    await expect(prompt).toContainText('Second Notes Test');
    await expect(prompt).toBeFocused();

    await page.keyboard.press(`${modifier}+n`);
    const textarea = page.locator('.quick-note-textarea');
    await expect(textarea).toBeFocused();
    await page.keyboard.type('keep this draft');
    await page.screenshot({ path: testInfo.outputPath('quick-note-focus.png') });
    await expect.soft(textarea).toHaveCSS('outline-style', 'none', { timeout: 1000 });
    await page.keyboard.press(`${modifier}+ArrowUp`);
    await expect(page.locator('.sidebar-item.active')).toContainText('Second Notes Test');
    await expect(page.locator('.quick-note-project')).toHaveText('Second Notes Test');
    await expect(textarea).toBeFocused();
    await expect(textarea).toHaveValue('keep this draft');

    await page.keyboard.press('Escape');
    await expect(page.locator('.quick-note-overlay')).not.toBeVisible();
    await expect(prompt).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('connect-prompt-focus.png') });
    await expect.soft(prompt).toHaveCSS('outline-style', 'none', { timeout: 1000 });
    const runtime = await connectToProject(page, () => page.keyboard.press('Enter'));
    await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1);
    await expect(prompt).not.toBeVisible();
  });

  test('mod+n opens quick note overlay', async () => {
    await page.keyboard.press(`${modifier}+n`);
    const dialog = page.getByRole('dialog', { name: 'Quick Note' });
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    const textarea = dialog.getByRole('textbox');
    await expect(textarea).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(textarea).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('Quick Note covers the project menu and keeps a draft dragged onto the backdrop', async () => {
    await page.locator('.sidebar-item').first().click({ button: 'right' });
    const menu = page.locator('.context-menu');
    await expect(menu).toBeVisible();
    await page.keyboard.press(`${modifier}+n`);
    const textarea = page.locator('.quick-note-textarea');
    await expect(textarea).toBeFocused();
    expect(await menu.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return Boolean(document.elementFromPoint(x + width / 2, y + height / 2)?.closest('.quick-note-overlay'));
    })).toBe(true);

    await textarea.fill('keep this draft');
    const bounds = (await textarea.boundingBox())!;
    await page.mouse.move(bounds.x + 20, bounds.y + 10);
    await page.mouse.down();
    await page.mouse.move(2, 2, { steps: 5 });
    await page.mouse.up();
    await expect(textarea).toHaveValue('keep this draft');
    await page.mouse.click(2, 2);
    await expect(textarea).toBeHidden();
    expect(await persistedNotes(page)).toEqual([]);
  });

  test('Esc cancels quick note without creating a file', async () => {
    await page.keyboard.press(`${modifier}+n`);
    const textarea = page.locator('.quick-note-textarea');
    await expect(textarea).toBeFocused({ timeout: 3_000 });
    await textarea.fill('this should not persist');
    await page.keyboard.press('Escape');
    await expect(page.locator('.quick-note-overlay')).not.toBeVisible({ timeout: 3_000 });

    expect(await persistedNotes(page)).toEqual([]);
  });

  test('Enter submits quick note and it appears in Notes list', async () => {
    await page.keyboard.press(`${modifier}+n`);
    const textarea = page.locator('.quick-note-textarea');
    await expect(textarea).toBeFocused({ timeout: 3_000 });
    await textarea.fill('# Quick capture\n\nfollow-up body');
    await page.keyboard.press('Enter');
    await expect(page.locator('.quick-note-overlay')).not.toBeVisible({ timeout: 3_000 });

    await expect.poll(() => persistedNotes(page)).toEqual([
      expect.objectContaining({ id: expect.stringMatching(/^[a-f0-9]{8}$/), body: '# Quick capture\n\nfollow-up body' }),
    ]);

    // Title auto-derived from `# heading` and shows in the list.
    await openNotesPanel(page);
    await expect(page.locator('.notes-list-title')).toContainText('Quick capture');
  });

  test('Shift+Enter inserts newline, does not submit', async () => {
    await page.keyboard.press(`${modifier}+n`);
    const textarea = page.locator('.quick-note-textarea');
    await expect(textarea).toBeFocused({ timeout: 3_000 });
    await textarea.type('line one');
    await page.keyboard.press('Shift+Enter');
    await textarea.type('line two');

    // Still open after Shift+Enter.
    await expect(page.locator('.quick-note-overlay')).toBeVisible();
    await expect(textarea).toHaveValue('line one\nline two');
  });

  test('Quick Note shows a write failure and retries the retained draft with Enter', async () => {
    await app.evaluate(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      let attempts = 0;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, payload) => {
        if (++attempts === 1) {
          await new Promise(resolve => setTimeout(resolve, 100));
          throw new Error('Injected quick note write failure');
        }
        return original(event, payload);
      });
    }, IPC.NOTES_QUICK_CREATE);

    await page.keyboard.press(`${modifier}+n`);
    const overlay = page.locator('.quick-note-overlay');
    const textarea = overlay.locator('.quick-note-textarea');
    await expect(textarea).toBeFocused();
    const body = '# Retry capture\n\nKeep this draft';
    await textarea.fill(body);
    await textarea.evaluate(target => {
      const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    });
    const thumbnail = overlay.locator('.notes-image-wrap');
    await expect(thumbnail).toBeVisible();

    await page.keyboard.press('Enter');
    await expect(overlay.getByRole('alert')).toContainText('Injected quick note write failure');
    await expect(textarea).toHaveValue(body);
    await expect(thumbnail).toBeVisible();
    await expect(textarea).toBeFocused();
    expect(await persistedNotes(page)).toEqual([]);

    await page.keyboard.press('Enter');
    await expect(overlay).toBeHidden();
    await expect.poll(() => persistedNotes(page)).toEqual([
      expect.objectContaining({ body, images: [expect.stringMatching(/\.png$/)] }),
    ]);
  });

  test('moves the pending paste and latest draft to Trash, then restores and unlinks it', async ({}, testInfo) => {
    await app.evaluate(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, ...args) => {
        await new Promise<void>(resolve => { (globalThis as any).__releaseNoteImage = resolve; });
        return original(event, ...args);
      });
    }, IPC.NOTES_SAVE_IMAGE);
    await openNotesPanel(page);
    await openBlankNote(page);
    const textarea = page.locator('.notes-textarea');
    await expect(textarea).toBeFocused();
    await page.getByRole('textbox', { name: 'Note title' }).fill('Restorable image draft');
    await textarea.fill('Latest draft text');
    await textarea.evaluate(target => {
      const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    });
    await expect.poll(() => app.evaluate(() => typeof (globalThis as any).__releaseNoteImage)).toBe('function');
    await stubNativeConfirmation(app, true);
    try {
      await expect(page.getByRole('status').filter({ hasText: 'Adding images…' })).toBeVisible();
      await page.getByRole('button', { name: 'More actions', exact: true }).click();
      await page.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    } finally {
      await app.evaluate(() => (globalThis as any).__releaseNoteImage());
    }
    await expect(page.locator('.notes-textarea')).toHaveCount(0);
    const [trashed] = await page.evaluate(id => window.shelfApi.notesTrash.list(id), PROJECT_ID);
    expect(trashed.images).toHaveLength(1);
    expect(trashed.body).toContain(`Latest draft text\n\n![](./images/${trashed.images[0]})`);
    await page.getByRole('button', { name: 'Open Trash', exact: true }).click();
    await page.getByRole('button', { name: /^Restorable image draft/ }).click();
    await expect(page.getByRole('region', { name: 'Trashed note' }).locator('img')).toBeVisible();
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect.poll(() => persistedNotes(page)).toEqual([
      expect.objectContaining({ images: trashed.images, body: trashed.body }),
    ]);
    await page.locator('.notes-view').screenshot({ scale: 'css', path: testInfo.outputPath('notes-trash.png') });
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('button', { name: /^Restorable image draft/ }).click();
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await expect(panel.getByRole('img', { name: trashed.images[0] })).toBeVisible();
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-preview-400.png') });
    await panel.getByRole('separator', { name: 'Resize Notes' }).press('Home');
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-preview-280.png') });
    await panel.getByRole('button', { name: 'Edit', exact: true }).click();
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-edit-image-280.png') });
    await panel.getByRole('button', { name: `Unlink ${trashed.images[0]}` }).click();
    await panel.getByRole('button', { name: /Back/ }).click();
    await expect.poll(() => persistedNotes(page)).toMatchObject([{ images: [] }]);
    expect(await page.evaluate(async ({ projectId, id, filename }) =>
      (await window.shelfApi.notes.readImage(projectId, id, filename))?.byteLength,
    { projectId: PROJECT_ID, id: trashed.id, filename: trashed.images[0] })).toBeGreaterThan(0);
  });

  test('paste image into quick note: thumbnail appears and the saved record references the image', async () => {
    await page.keyboard.press(`${modifier}+n`);
    const textarea = page.locator('.quick-note-textarea');
    await expect(textarea).toBeFocused({ timeout: 3_000 });

    // Dispatch a synthetic paste with a minimal 1x1 PNG. `ClipboardEvent`'s
    // clipboardData is normally readonly but Chromium accepts it via
    // ClipboardEventInit when running under Playwright.
    await page.evaluate(async () => {
      const png = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
        0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
        0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
        0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
        0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
        0x42, 0x60, 0x82,
      ]);
      const file = new File([png], 'shot.png', { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const target = document.querySelector('.quick-note-textarea') as HTMLTextAreaElement;
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });

    // Thumbnail row should render (one image-wrap element under quick-note-images).
    await expect(page.locator('.quick-note-images .notes-image-wrap')).toHaveCount(1, { timeout: 5_000 });

    expect(await persistedNotes(page)).toEqual([]);

    // Add some body text and submit.
    await textarea.fill(markdownPreview);
    await page.keyboard.press('Enter');
    await expect(page.locator('.quick-note-overlay')).not.toBeVisible({ timeout: 3_000 });

    await expect.poll(() => persistedNotes(page)).toEqual([
      expect.objectContaining({ images: [expect.stringMatching(/\.png$/)], body: markdownPreview }),
    ]);

    await openNotesPanel(page);
    await page.locator('.notes-list-title').first().click();
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
    const preview = panel.locator('.notes-preview');
    await expectSafeMarkdown(preview);
    await expect(preview.locator('br')).toHaveCount(1);
    await expect(panel.locator('.notes-images img')).toBeVisible();
  });

  test('pure-image submission (no text) creates the note', async () => {
    await page.keyboard.press(`${modifier}+n`);
    const textarea = page.locator('.quick-note-textarea');
    await expect(textarea).toBeFocused({ timeout: 3_000 });

    await page.evaluate(async () => {
      const png = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
        0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
        0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
        0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
        0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
        0x42, 0x60, 0x82,
      ]);
      const file = new File([png], 'shot.png', { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const target = document.querySelector('.quick-note-textarea') as HTMLTextAreaElement;
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });

    await expect(page.locator('.quick-note-images .notes-image-wrap')).toHaveCount(1, { timeout: 5_000 });

    // Submit with empty body — should still create the note because there's
    // at least one image attached.
    await page.keyboard.press('Enter');
    await expect(page.locator('.quick-note-overlay')).not.toBeVisible({ timeout: 3_000 });

    await expect.poll(() => persistedNotes(page)).toEqual([
      expect.objectContaining({ body: '', images: [expect.stringMatching(/\.png$/)] }),
    ]);
  });

  test('remove pasted image before submit', async () => {
    await page.keyboard.press(`${modifier}+n`);
    const textarea = page.locator('.quick-note-textarea');
    await expect(textarea).toBeFocused({ timeout: 3_000 });

    await page.evaluate(async () => {
      const png = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
        0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
        0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
        0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
        0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
        0x42, 0x60, 0x82,
      ]);
      const file = new File([png], 'shot.png', { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const target = document.querySelector('.quick-note-textarea') as HTMLTextAreaElement;
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });

    const thumb = page.locator('.quick-note-images .notes-image-wrap');
    await expect(thumb).toHaveCount(1, { timeout: 5_000 });

    // Click ✕ on the thumbnail to remove it.
    await thumb.locator('.notes-image-remove').click();
    await expect(thumb).toHaveCount(0);
  });

  test('multiple notes: list sorts by updated desc', async () => {
    await openNotesPanel(page);
    // Create A
    await openBlankNote(page);
    await page.locator('.notes-textarea').fill('# Alpha');
    await page.waitForTimeout(900);
    await page.locator('.notes-back').click();

    // Create B (most recently updated)
    await openBlankNote(page);
    await page.locator('.notes-textarea').fill('# Beta');
    await page.waitForTimeout(900);
    await page.locator('.notes-back').click();

    // List shows Beta first.
    const titles = page.locator('.notes-list-title');
    await expect(titles.first()).toHaveText('Beta', { timeout: 3_000 });
    await expect(titles.nth(1)).toHaveText('Alpha');
  });
});

test.describe('Notes panel exit', () => {
  test('header close and shortcut persist the last character', async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-notes-exit-'));
    seedProject(userDataDir);
    const app = await launchApp(userDataDir);
    try {
      const page = await app.firstWindow();
      await page.locator('.sidebar-item').first().click();
      for (const destination of ['Close Notes', 'Notes shortcut']) {
        await openNotesPanel(page);
        await openBlankNote(page);
        const editor = page.locator('.notes-textarea');
        await editor.fill(destination);
        await editor.press('End');
        await editor.press('!');
        if (destination === 'Close Notes') await page.getByRole('button', { name: destination }).click();
        else await page.keyboard.press(modifier + '+Shift+n');
        await expect(page.locator('.notes-view')).toHaveCount(0);
        expect((await persistedNotes(page)).map(note => note?.body)).toContain(destination + '!');
      }
    } finally {
      await app.close();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  });
});
