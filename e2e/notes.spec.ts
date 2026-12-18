import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { closeTestApp, connectToProject, openAgentFromProject, selectTheme, test as shelfTest } from './helpers';
import { launchElectron } from './launch-electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { IPC } from '../src/shared/ipc-channels';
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
  const body = `# 星灣博物館展覽\n\n## 開幕前巡檢\n\n${markdownTable}\n\n${wideMarkdownTable}`;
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

shelfTest('Send to Agent saves a root note and fills the composer', async ({ shelfApp: { page, userDataDir } }) => {
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Note to Agent', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await page.getByRole('group', { name: 'Note to Agent', exact: true }).click();
  const runtime = await openAgentFromProject(page);
  await openNotesPanel(runtime);
  await openBlankNote(runtime);
  await runtime.getByRole('textbox', { name: 'Markdown body' }).fill('Draft for Agent');
  await runtime.getByRole('button', { name: 'Send to Agent' }).click();
  await expect(runtime.locator('.agent-textarea:visible')).toHaveValue('Draft for Agent');
  await expect(runtime.getByRole('complementary', { name: 'Notes' })).toHaveCount(0);
  await openNotesPanel(runtime);
  await expect(runtime.getByRole('button', { name: /^Draft for Agent/ })).toBeVisible();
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

  test('opens a note from the list by keyboard', async () => {
    await openNotesPanel(page);
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await openBlankNote(page);
    const editor = panel.locator('.notes-textarea');
    await editor.fill('Keyboard note');
    await panel.locator('.notes-back').click();

    await panel.getByRole('button', { name: /^All/ }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(panel.getByRole('button', { name: /^Keyboard note/ })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(panel.locator('.notes-preview')).toContainText('Keyboard note');
  });

  test('root Notes shows summaries and wraps at 280 and 400 pixels', async ({}, testInfo) => {
    const long = 'Long title ' + 'Unbroken'.repeat(12);
    await page.evaluate(async ({ id, long }) => {
      const note = await window.shelfApi.notes.create(id);
      await window.shelfApi.notes.update(id, note.id, {
        expectedRevision: note.revision, title: long, body: 'A readable excerpt for the list.',
      });
    }, { id: PROJECT_ID, long });
    await openNotesPanel(page);
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await expect(panel.getByText('A readable excerpt for the list.')).toBeVisible();
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-list-400.png') });
    await panel.getByRole('separator', { name: 'Resize Notes' }).press('Home');
    await expect(panel).toHaveCSS('width', '280px');
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-list-280.png') });
    expect(await panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
    await panel.getByRole('button', { name: 'All', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(panel.getByRole('combobox', { name: 'Source' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(panel.getByRole('combobox', { name: 'Type' })).toBeFocused();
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

    // Marking done saves and unmounts NoteEditor. Use click: check() reads
    // the checkbox again afterward and can retry an already removed input.
    // Assert the saved state and list outcome instead of the removed DOM.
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
    await expect(panel.getByRole('combobox', { name: 'Source' })).toHaveValue('');
    await expect(panel.getByRole('combobox', { name: 'Type' })).toHaveValue('');
    await expect(panel).toHaveCSS('width', '400px');
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-silent-refresh-400.png') });

    const all = panel.getByRole('button', { name: 'All', exact: true });
    const source = panel.getByRole('combobox', { name: 'Source' });
    const type = panel.getByRole('combobox', { name: 'Type' });
    await all.click();
    await source.selectOption({ label: 'User note' });
    await type.selectOption({ label: 'General' });
    await page.evaluate(id => window.shelfApi.notes.quickCreate(id, 'Another external note'), PROJECT_ID);
    await expect(panel.getByRole('button', { name: /^Another external note/ })).toBeVisible();
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    await expect(source.locator('option:checked')).toHaveText('User note');
    await expect(type.locator('option:checked')).toHaveText('General');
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
    await remove.click();
    await expect.poll(confirmation).toMatchObject({ title: 'Move note to Trash' });
    await expect(page.locator('.notes-textarea')).toHaveValue(/body/);
    await expect.poll(() => persistedNotes(page)).toHaveLength(1);

    await stubNativeConfirmation(app, true);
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
    await panel.getByRole('button', { name: 'Preview', exact: true }).click();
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
