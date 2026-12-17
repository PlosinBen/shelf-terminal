import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { connectToProject, openAgentFromProject, test as shelfTest } from './helpers';
import { launchElectron } from './launch-electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import type { NotesFixture } from './fixtures/notes-panel';
import { NOTE_REVISION_CONFLICT, type MarkdownNote } from '../src/shared/markdown-note';
import { BOARD_SCOPE, RECORD_ORIGIN } from '../src/shared/agent-message-board';
import { PROJECT_MUTATION } from '../src/shared/project-mutations';
import { IPC } from '../src/shared/ipc-channels';
import { stubNativeConfirmation } from './helpers';
import { expectSafeMarkdown, markdownPreview } from './fixtures/markdown-preview';

// Notes is a per-project panel, so we need a project on disk before launch.
// Each test gets a fresh userData with a single seeded project — this is
// closer to config-bootstrap.spec.ts than the worker-scoped fixture in
// helpers.ts. Persisted Notes are verified through the public IPC reader.

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const PROJECT_ID = 'test-project-notes';

async function launchApp(userDataDir: string): Promise<ElectronApplication> {
  return launchElectron({
    args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
    env: { ...process.env } as Record<string, string>,
  });
}

function seedProject(userDataDir: string) {
  const cwd = path.join(userDataDir, 'project');
  fs.mkdirSync(cwd);
  const project = {
    id: PROJECT_ID,
    name: 'Notes Test',
    cwd,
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

async function persistedNotes(page: Page) {
  return page.evaluate(async projectId => {
    const summaries = await window.shelfApi.notes.list(projectId);
    return Promise.all(summaries.map(note => window.shelfApi.notes.get(projectId, note.id)));
  }, PROJECT_ID);
}

shelfTest.use({ homeProjectDirectories: false });
shelfTest('Notes form cycles title, status and body without landing on its actions', async ({ shelfApp: { page, userDataDir } }) => {
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Note focus project', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  await page.reload();
  await page.getByRole('group', { name: 'Note focus project', exact: true }).click();
  await openNotesPanel(page);
  const panel = page.getByRole('complementary', { name: 'Notes' });
  await panel.getByRole('button', { name: 'New note' }).click();
  const title = panel.getByPlaceholder('Title');
  const done = panel.getByRole('checkbox', { name: 'Done' });
  const editor = panel.locator('.notes-textarea');
  await expect(editor).toBeFocused();
  await title.click();
  await page.keyboard.press('Tab');
  await expect(done).toBeFocused();
  await expect(done).toHaveCSS('outline-style', 'solid');
  await expect(done).toHaveCSS('outline-width', '2px');
  await page.keyboard.press('Tab');
  await expect(editor).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(title).toBeFocused();
  await expect(title).toHaveCSS('outline-style', 'none');
  await page.keyboard.press('Shift+Tab');
  await expect(editor).toBeFocused();
});

shelfTest('Send to Agent saves the note and stages its content in the composer', async ({ shelfApp: { page, userDataDir } }) => {
  const project = 'Note to Agent';
  await page.evaluate(({ cwd, name }) => window.shelfApi.project.add({
    name, cwd, connection: { type: 'local' }, maxTabs: 5,
  }), { cwd: userDataDir, name: project });
  await page.reload();
  await page.getByRole('group', { name: project, exact: true }).click();
  const runtime = await openAgentFromProject(page);
  await openNotesPanel(runtime);
  const panel = runtime.getByRole('complementary', { name: 'Notes' });
  await panel.getByRole('button', { name: 'New note' }).click();
  await panel.getByRole('textbox', { name: 'Markdown body' }).fill('Draft for Agent');
  await panel.getByRole('button', { name: 'Send to Agent' }).click();
  await expect(runtime.locator('.agent-textarea:visible')).toHaveValue('Draft for Agent');
  await expect(panel).toHaveCount(0);
  await openNotesPanel(runtime);
  await expect(panel.getByRole('button', { name: /^Draft for Agent/ })).toBeVisible();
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
    await app.close().catch(() => {});
    fs.rmSync(userDataDir, { recursive: true, force: true });
  });

  function fixtureNote(id: string, options: Partial<MarkdownNote> = {}): MarkdownNote {
    return {
      id, rootProjectId: PROJECT_ID, origin: RECORD_ORIGIN.USER, source: { projectId: PROJECT_ID },
      title: id, body: 'Original body', category: 'note', images: [], isDone: false, revision: 1,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...options,
    };
  }

  async function openVersionedFixture(notes: MarkdownNote[], options: Partial<NotesFixture> = {}) {
    await page.evaluate(fixture => {
      window.notesFixture = fixture;
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true,
        value: async (text: string) => { fixture.copied = text; },
      });
    }, { notes, trash: [], writes: [], moves: [], ...options });
    await openNotesPanel(page);
    return page.getByRole('complementary', { name: 'Notes' });
  }

  test('NotesData saves the immediate draft before Trash and restores it', async () => {
    const panel = await openVersionedFixture([fixtureNote('Original')]);
    await panel.getByRole('button', { name: /^Original/ }).click();
    await panel.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.evaluate(async () => {
      const title = document.querySelector<HTMLInputElement>('.notes-title-input')!;
      const body = document.querySelector<HTMLTextAreaElement>('.notes-textarea')!;
      const setter = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setter(title, 'Latest title');
      setter(body, 'Latest body');
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([new Uint8Array(1)], 'fixture.png', { type: 'image/png' }));
      body.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
      await new Promise(requestAnimationFrame);
      document.querySelector<HTMLButtonElement>('.notes-delete-btn')!.click();
    });
    await panel.getByRole('button', { name: 'Trash', exact: true }).click();
    await expect(panel.getByRole('heading', { name: 'Trash', exact: true })).toHaveCount(1);
    await expect(panel.getByRole('button', { name: /Back/ })).toHaveCount(1);
    await panel.getByRole('button', { name: 'Restore Latest title' }).click({ timeout: 2000 });
    const fixture = await page.evaluate(() => window.notesFixture!);
    expect(fixture.moves).toEqual([[{ id: 'Original', expectedRevision: 2 }]]);
    expect(fixture.notes[0]).toMatchObject({ title: 'Latest title', body: 'Latest body\n\n![](./images/fixture.png)', images: ['fixture.png'] });
  });

  for (const error of ['failure', 'conflict', 'removed'] as const) {
    test(`NotesData preserves the draft when Trash save reports ${error}`, async ({}, testInfo) => {
      const panel = await openVersionedFixture([fixtureNote('Original')], { error });
      await panel.getByRole('button', { name: /^Original/ }).click();
      await panel.getByRole('button', { name: 'Edit', exact: true }).click();
      const body = panel.getByRole('textbox', { name: 'Markdown body' });
      await body.fill('Unsaved Markdown');
      await panel.getByRole('button', { name: 'Move to Trash' }).click();
      await expect(panel.getByRole('alert')).toContainText(
        error === 'failure' ? 'Fixture write failed' : error === 'conflict' ? 'changed elsewhere' : 'no longer exists',
        { timeout: 2000 },
      );
      await expect(body).toHaveValue('Unsaved Markdown');
      expect(await page.evaluate(() => window.notesFixture!.moves)).toEqual([]);
      if (error === 'removed') {
        await panel.getByRole('separator', { name: 'Resize Notes' }).press('Home');
        await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-missing-draft-280.png') });
        await panel.getByRole('button', { name: 'Copy draft' }).click();
        expect(await page.evaluate(() => window.notesFixture!.copied)).toContain('Unsaved Markdown');
        await stubNativeConfirmation(app, false);
        await panel.getByRole('button', { name: 'Discard draft and leave' }).click();
        await expect(body).toHaveValue('Unsaved Markdown');
        await stubNativeConfirmation(app, true);
        await panel.getByRole('button', { name: 'Discard draft and leave' }).click();
        await expect(body).toHaveCount(0);
      }
    });
  }

  test('NotesData cancellation leaves the saved draft editable', async () => {
    const panel = await openVersionedFixture([fixtureNote('Original')], { cancel: true });
    await panel.getByRole('button', { name: /^Original/ }).click();
    await panel.getByRole('button', { name: 'Edit', exact: true }).click();
    const body = panel.getByRole('textbox', { name: 'Markdown body' });
    await body.fill('Saved before confirmation');
    await panel.getByRole('button', { name: 'Move to Trash' }).click();
    await expect(body).toHaveValue('Saved before confirmation');
    await body.fill('Still editable');
    await panel.getByRole('button', { name: /Back/ }).click();
    expect(await page.evaluate(() => window.notesFixture!)).toMatchObject({
      notes: [{ body: 'Still editable' }], moves: [], trash: [],
    });
  });

  test('NotesData list uses summaries and import targets follow the connection', async ({}, testInfo) => {
    const viewId = await page.evaluate(async ({ projectId, mutation }) => {
      const project = (await window.shelfApi.project.getAll()).find(item => item.id === projectId)!;
      await window.shelfApi.project.update(projectId, {
        kind: mutation,
        edits: [{
          field: 'defaultTabs',
          before: project.defaultTabs,
          value: [...project.defaultTabs, { kind: 'agent', provider: 'claude', name: 'Documentation reviewer' }],
        }],
      });
      const saved = (await window.shelfApi.project.getAll()).find(item => item.id === projectId)!;
      const id = Object.entries(saved.agentViews).find(([, view]) => view.name === 'Documentation reviewer')?.[0];
      if (!id) throw new Error('Named Agent View fixture was not saved.');
      await window.shelfApi.project.add({
        name: 'Remote Notes Fixture', cwd: '/project', connection: { type: 'ssh', host: '127.0.0.1' }, maxTabs: 5,
      });
      return id;
    }, { projectId: PROJECT_ID, mutation: PROJECT_MUTATION.EDIT });
    await page.reload();
    const unknown = '50bb396a-61df-42cd-9724-f8f5fbef911f';
    const panel = await openVersionedFixture([
      fixtureNote('Named source', {
        origin: RECORD_ORIGIN.AGENT, body: 'A short preview for the list.',
        source: { projectId: PROJECT_ID, sessionId: 'provider-session', viewId },
      }),
      fixtureNote('Known project', { origin: RECORD_ORIGIN.AGENT }),
      fixtureNote('Unknown source', { origin: RECORD_ORIGIN.AGENT, source: { projectId: unknown } }),
    ]);
    await expect(panel.getByText('A short preview for the list.')).toBeVisible();
    await expect(panel.getByText(/Documentation reviewer · From Notes Test/)).toBeVisible();
    await expect(panel.getByText(/Agent · From Notes Test/)).toBeVisible();
    await expect(panel.getByText(/Agent · From Unavailable project/)).toBeVisible();
    await expect(panel.getByText(unknown)).toHaveCount(0);
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-provenance-400.png') });
    await panel.getByRole('separator', { name: 'Resize Notes' }).press('Home');
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-provenance-280.png') });
    await panel.getByRole('button', { name: 'New note' }).click();
    await expect(page.getByRole('button', { name: 'Import local files' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Import remote files' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.locator('.sidebar-item', { hasText: 'Remote Notes Fixture' }).click();
    await panel.getByRole('button', { name: 'New note' }).click();
    await expect(page.getByRole('button', { name: 'Import local files' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Import remote files' })).toBeVisible();
    const menu = page.getByRole('dialog', { name: 'New note' });
    await expect(menu).toHaveCSS('width', '360px');
    await expect(menu.getByRole('heading', { name: 'New note' })).toBeVisible();
    await menu.screenshot({ scale: 'css', path: testInfo.outputPath('notes-new-remote.png') });
  });

  test('NotesData leaves existing untitled notes unchanged after reading', async () => {
    const panel = await openVersionedFixture([
      fixtureNote('heading', { title: '', body: '# Existing heading' }),
      fixtureNote('first-line', { title: '', body: 'Existing first line' }),
    ]);
    for (const text of ['Existing heading', 'Existing first line']) {
      await panel.getByRole('button', { name: new RegExp(text) }).click();
      await expect(panel.getByRole('heading', { name: 'Untitled note' })).toBeVisible();
      await panel.getByRole('button', { name: /Back/ }).click();
    }
    expect(await page.evaluate(() => window.notesFixture!.writes)).toEqual([]);
  });

  test('NotesData snapshots only visible Done items for batch Trash', async ({}, testInfo) => {
    const panel = await openVersionedFixture([
      fixtureNote('Visible Done', { isDone: true, revision: 3 }),
      fixtureNote('Hidden Done', { isDone: true, origin: RECORD_ORIGIN.AGENT }),
      fixtureNote('Active'),
    ]);
    await panel.getByRole('button', { name: 'Done', exact: true }).click();
    await panel.getByRole('combobox', { name: 'Source' }).selectOption(RECORD_ORIGIN.USER);
    await expect(panel.getByRole('button', { name: /^Visible Done/ })).toBeVisible();
    const move = panel.getByRole('button', { name: 'Move 1 note to Trash' });
    await expect(move).toBeVisible({ timeout: 2000 });
    await panel.getByRole('separator', { name: 'Resize Notes' }).press('Home');
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-batch-trash-280.png') });
    const canceled = await stubNativeConfirmation(app, false);
    await move.click();
    await expect.poll(canceled).toMatchObject({ title: 'Move notes to Trash', message: 'Move 1 visible Done note to Trash?' });
    expect(await page.evaluate(() => window.notesFixture!.moves)).toEqual([]);
    await stubNativeConfirmation(app, true);
    await page.evaluate(() => {
      const fixture = window.notesFixture!;
      fixture.notes.push({ ...fixture.notes[0], id: 'new', title: 'New Done' });
    });
    await move.click();
    await expect.poll(() => page.evaluate(() => window.notesFixture!.moves)).toEqual([[{ id: 'Visible Done', expectedRevision: 3 }]]);
    expect(await page.evaluate(() => window.notesFixture!.notes.map(note => note.id))).toEqual(['Hidden Done', 'Active', 'new']);
  });

  test('Notes toggle shows in footer', async () => {
    const btn = page.locator('.right-tab-btn', { hasText: 'Notes' });
    await expect(btn).toBeVisible({ timeout: 5_000 });
  });

  test('opens a note from the list by keyboard', async () => {
    await openNotesPanel(page);
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await panel.getByRole('button', { name: 'New note' }).click();
    const editor = panel.locator('.notes-textarea');
    await editor.fill('Keyboard note');
    await panel.locator('.notes-back').click();

    await panel.getByRole('button', { name: /^Keyboard note/ }).focus();
    await expect(panel.getByRole('button', { name: /^Keyboard note/ })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(editor).toHaveValue('Keyboard note');
  });

  test('unified Notes filters, renders narrow rows, and keeps legacy App notes read-only', async ({}, testInfo) => {
    await app.evaluate(({ ipcMain }, { list, get, scopes, origins, projectId }) => {
      const record = {
        id: 'a1b2c3', title: `Research ${'LongTitle'.repeat(8)}`, category: 'research',
        createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
        origin: origins.AGENT, source: { projectId, sessionId: 'test-session' },
        scope: scopes.PROJECT, body: 'Project observation',
      };
      const legacy = { ...record, id: 'd4e5f6', title: 'Shared observation', body: 'Legacy App content', scope: scopes.APP };
      ipcMain.removeHandler(list);
      ipcMain.handle(list, (_event, _projectId, scope) => scope === scopes.PROJECT ? [record] : [legacy]);
      ipcMain.removeHandler(get);
      ipcMain.handle(get, (_event, _projectId, id) => id === record.id ? record : legacy);
    }, { list: IPC.AGENT_BOARD_LIST, get: IPC.AGENT_BOARD_GET, scopes: BOARD_SCOPE, origins: RECORD_ORIGIN, projectId: PROJECT_ID });

    await page.evaluate(projectId => window.shelfApi.notes.quickCreate(projectId, '# Personal notes\n\nReview the project plan.'), PROJECT_ID);
    await openNotesPanel(page);
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await expect(panel.getByRole('button', { name: /^Personal notes/ })).toBeVisible();
    const entry = panel.getByRole('button', { name: /^Research LongTitle/ });
    const separator = page.getByRole('separator', { name: 'Resize Notes' });
    await expect(entry).toBeVisible();
    await expect(panel).toHaveCSS('width', '400px');
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-list-400.png') });
    await separator.press('Home');
    await expect(panel).toHaveCSS('width', '280px');
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-list-280.png') });
    expect(await panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
    const title = entry.getByText(/^Research LongTitle/);
    expect(await title.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length;
    })).toBeGreaterThan(1);

    const source = panel.getByRole('combobox', { name: 'Source' });
    await source.selectOption(RECORD_ORIGIN.USER);
    await expect(entry).toHaveCount(0);
    await source.selectOption(RECORD_ORIGIN.AGENT);
    await panel.getByRole('combobox', { name: 'Type' }).selectOption('research');
    await entry.press('Enter');
    await expect(panel.getByText('Project observation')).toBeVisible();
    await panel.getByRole('button', { name: /Back/ }).click();
    await expect(source).toHaveValue(RECORD_ORIGIN.AGENT);
    await panel.getByRole('button', { name: 'Legacy App notes' }).click();
    await panel.getByRole('button', { name: /Shared observation/ }).click();
    await expect(panel.getByText('Legacy App content')).toBeVisible();
    await expect(panel.getByText('Read-only legacy App note')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  });

  test('Notes filters are reachable with Tab', async () => {
    await openNotesPanel(page);
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await panel.getByRole('button', { name: 'All', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(panel.getByRole('combobox', { name: 'Source' })).toBeFocused({ timeout: 1000 });
    await page.keyboard.press('Tab');
    await expect(panel.getByRole('combobox', { name: 'Type' })).toBeFocused({ timeout: 1000 });
    await page.keyboard.press('Shift+Tab');
    await expect(panel.getByRole('combobox', { name: 'Source' })).toBeFocused({ timeout: 1000 });
  });

  test('revision conflicts preserve the draft and reject a stale close', async ({}, testInfo) => {
    await app.evaluate(({ ipcMain }, { channels, conflict, origin, projectId }) => {
      const note = {
        id: 'versioned-note', rootProjectId: projectId, title: 'Concurrent work', body: 'Previous body',
        category: 'feature', origin, source: { projectId }, isDone: false, images: [],
        createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', revision: 1,
      };
      let writes = 0;
      ipcMain.removeHandler(channels.NOTES_LIST);
      ipcMain.handle(channels.NOTES_LIST, () => {
        const { body: _body, ...summary } = note;
        return writes ? [summary, { ...summary, id: 'new-note', title: 'Agent update' }] : [summary];
      });
      ipcMain.removeHandler(channels.NOTES_GET);
      ipcMain.handle(channels.NOTES_GET, () => note);
      ipcMain.removeHandler(channels.NOTES_UPDATE);
      ipcMain.handle(channels.NOTES_UPDATE, (_event, { patch }) => {
        writes += 1;
        if (writes > 1 || patch.expectedRevision !== 1) throw new Error('Unexpected write after conflict');
        note.revision = 2;
        note.body = 'Saved elsewhere';
        return { ok: false, code: conflict, currentRevision: note.revision };
      });
    }, { channels: IPC, conflict: NOTE_REVISION_CONFLICT, origin: RECORD_ORIGIN.AGENT, projectId: PROJECT_ID });
    await openNotesPanel(page);
    const panel = page.getByRole('complementary', { name: 'Notes' });
    const separator = page.getByRole('separator', { name: 'Resize Notes' });
    await panel.getByRole('button', { name: /^Concurrent work/ }).click();
    await expect(panel.getByText('Previous body')).toBeVisible();
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-preview-400.png') });
    await separator.press('Home');
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-preview-280.png') });
    await panel.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = panel.getByRole('textbox', { name: 'Markdown body' });
    await editor.fill('My concurrent draft');
    await expect(panel.getByRole('alert')).toContainText('revision 2');
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-conflict-280.png') });
    await panel.getByRole('button', { name: 'Close Notes' }).click();
    await expect(editor).toHaveValue('My concurrent draft');
    await expect(panel.getByRole('alert')).toContainText('Your draft is still here');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await stubNativeConfirmation(app, true);
    await panel.getByRole('button', { name: 'Discard draft and reload' }).click();
    await expect(panel.getByText('Saved elsewhere')).toBeVisible();
    await panel.getByRole('button', { name: /Back/ }).click();
    await expect(panel.getByRole('status')).toContainText('New notes are available');
    await expect(panel.getByRole('button', { name: /^Agent update/ })).toBeVisible();
  });

  test('versioned attachment unlink updates the note and preserves image bytes', async ({}, testInfo) => {
    await app.evaluate(({ ipcMain }, { channels, conflict, origin, projectId }) => {
      const note = {
        id: 'attachment-note', rootProjectId: projectId, title: 'Attachment check', body: 'Text body',
        category: 'note', origin, source: { projectId }, isDone: false, images: [] as string[],
        revision: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
      };
      let image: ArrayBuffer | null = null;
      ipcMain.removeHandler(channels.NOTES_LIST);
      ipcMain.handle(channels.NOTES_LIST, () => {
        const { body: _body, ...summary } = note;
        return [summary];
      });
      ipcMain.removeHandler(channels.NOTES_GET);
      ipcMain.handle(channels.NOTES_GET, () => note);
      ipcMain.removeHandler(channels.NOTES_SAVE_IMAGE);
      ipcMain.handle(channels.NOTES_SAVE_IMAGE, (_event, { buffer }) => {
        image = buffer;
        return 'shot.png';
      });
      ipcMain.removeHandler(channels.NOTES_READ_IMAGE);
      ipcMain.handle(channels.NOTES_READ_IMAGE, (_event, { filename }) => filename === 'shot.png' ? image : null);
      ipcMain.removeHandler(channels.NOTES_UPDATE);
      ipcMain.handle(channels.NOTES_UPDATE, (_event, { patch }) => {
        const { expectedRevision, ...draft } = patch;
        if (expectedRevision !== note.revision) return { ok: false, code: conflict, currentRevision: note.revision };
        Object.assign(note, draft, { revision: note.revision + 1 });
        return { ok: true, note };
      });
    }, { channels: IPC, conflict: NOTE_REVISION_CONFLICT, origin: RECORD_ORIGIN.USER, projectId: PROJECT_ID });

    await openNotesPanel(page);
    const panel = page.getByRole('complementary', { name: 'Notes' });
    await panel.getByRole('button', { name: /^Attachment check/ }).click();
    await panel.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = panel.getByRole('textbox', { name: 'Markdown body' });
    await editor.evaluate(async target => {
      const canvas = document.createElement('canvas');
      canvas.width = 600;
      canvas.height = 150;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#1e1e2e';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#a6e3a1';
      context.font = '24px monospace';
      context.fillText('Attachment fixture', 24, 70);
      const image = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve));
      if (!image) throw new Error('Failed to create fixture image');
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([image], 'shot.png', { type: 'image/png' }));
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
    await expect(editor).toHaveValue(/\.\/images\/shot\.png/);
    await expect(panel.getByRole('img', { name: 'shot.png' })).toHaveJSProperty('naturalWidth', 600);
    await panel.getByRole('separator', { name: 'Resize Notes' }).press('Home');
    expect(await panel.locator('.notes-body').evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
    await panel.screenshot({ scale: 'css', path: testInfo.outputPath('notes-edit-attachment-280.png') });
    await panel.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect.poll(() => persistedNotes(page)).toEqual([expect.objectContaining({ images: ['shot.png'] })]);
    await panel.getByRole('button', { name: 'Edit', exact: true }).click();
    await panel.getByRole('button', { name: 'Unlink shot.png' }).click();
    await panel.getByRole('button', { name: 'Mark done' }).click();
    await expect(panel.getByText('No notes match these filters.')).toBeVisible();
    await expect.poll(() => persistedNotes(page)).toEqual([
      expect.objectContaining({ isDone: true, images: [], body: expect.not.stringContaining('./images/shot.png') }),
    ]);
    expect(await page.evaluate(async id => (await window.shelfApi.notes.readImage(id, 'shot.png'))?.byteLength, PROJECT_ID)).toBeGreaterThan(0);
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
    await page.getByRole('button', { name: 'New note' }).click();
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
    await page.getByTitle('New skill').click();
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
    await page.getByRole('button', { name: 'New note' }).click();
    await draft.fill('Autopilot was open first');
    await expect(autopilotPanel).toBeVisible();
    await autopilotPanel.getByRole('button', { name: 'Close Autopilot' }).click();
    await expect(autopilotPanel).toHaveCount(0);
    await expect(draft).toHaveValue('Autopilot was open first');
  });

  test('footer collapse deletes a blank new note', async () => {
    await openNotesPanel(page);
    await page.getByRole('button', { name: 'New note' }).click();
    await expect(page.locator('.notes-textarea')).toBeVisible();
    await page.getByRole('button', { name: 'Notes', exact: true }).click();
    await expect(page.locator('.notes-view')).toHaveCount(0);
    expect(await persistedNotes(page)).toEqual([]);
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
    await page.locator('.notes-new-btn').click();

    // Editor is now visible — meta row + textarea.
    await expect(page.locator('.notes-title-input')).toBeVisible({ timeout: 3_000 });
    await expect(page.locator('.notes-textarea')).toBeVisible();
  });

  test('typing # heading auto-derives title in list', async () => {
    await openNotesPanel(page);
    await page.locator('.notes-new-btn').click();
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
    await page.locator('.notes-new-btn').click();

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

  test('Done checkbox flips note between Active and Done filter', async () => {
    await openNotesPanel(page);
    await page.locator('.notes-new-btn').click();
    await page.locator('.notes-textarea').fill('# Task\n\nthings to do');
    await page.waitForTimeout(900);

    // Marking done saves and unmounts NoteEditor. Use click: check() reads
    // the checkbox again afterward and can retry an already removed input.
    // Assert the saved state and list outcome instead of the removed DOM.
    const doneToggle = page.locator('.notes-done-toggle input');
    await expect(doneToggle).not.toBeChecked();
    await doneToggle.click();

    // Active tab is empty.
    await expect(page.locator('.notes-empty')).toHaveText('No notes match these filters.');

    await expect.poll(() => persistedNotes(page)).toEqual([expect.objectContaining({ isDone: true })]);

    // Done tab has the note.
    await page.locator('.notes-filter-tab', { hasText: 'Done' }).click();
    await expect(page.locator('.notes-list-title')).toContainText('Task');

    await expect(page.getByRole('button', { name: 'Done', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });

  test('Delete requires confirmation before removing the note from disk', async () => {
    await openNotesPanel(page);
    await page.locator('.notes-new-btn').click();
    await page.locator('.notes-textarea').fill('# To delete\n\nbody');
    await page.waitForTimeout(900);

    await expect.poll(() => persistedNotes(page)).toHaveLength(1);

    const remove = page.getByRole('button', { name: 'Delete', exact: true });
    const confirmation = await stubNativeConfirmation(app, false);
    await remove.click();
    await expect.poll(confirmation).toMatchObject({ title: 'Delete note' });
    await expect(page.locator('.notes-textarea')).toHaveValue(/body/);
    await expect.poll(() => persistedNotes(page)).toHaveLength(1);

    await stubNativeConfirmation(app, true);
    await remove.click();

    // Back in list, no notes.
    await expect(page.locator('.notes-empty')).toContainText('No notes yet', { timeout: 3_000 });

    await expect.poll(() => persistedNotes(page)).toEqual([]);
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
      await panel.getByTitle(panelName === 'Notes' ? 'New note' : 'New skill', { exact: true }).click();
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

  for (const quick of [false, true]) {
    test(`audit staging is visible while ${quick ? 'Quick Note' : 'Notes'} saves a pasted image`, async () => {
      await app.evaluate(({ ipcMain }, channel) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async (event, ...args) => {
          await new Promise<void>(resolve => { (globalThis as any).__releaseNoteImage = resolve; });
          return original(event, ...args);
        });
      }, IPC.NOTES_SAVE_IMAGE);
      if (quick) {
        await page.keyboard.press(`${modifier}+n`);
      } else {
        await openNotesPanel(page);
        await page.locator('.notes-new-btn').click();
      }
      const textarea = page.locator(quick ? '.quick-note-textarea' : '.notes-textarea');
      await expect(textarea).toBeFocused();
      await textarea.evaluate(target => {
        const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
        target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
      });
      await expect.poll(() => app.evaluate(() => typeof (globalThis as any).__releaseNoteImage)).toBe('function');
      try {
        await expect(page.getByRole('status').filter({ hasText: 'Adding images…' })).toBeVisible();
        if (quick) {
          await textarea.press('Enter');
          await expect(textarea).toBeFocused();
          expect(await persistedNotes(page)).toEqual([]);
        }
      } finally {
        await app.evaluate(() => (globalThis as any).__releaseNoteImage());
      }
      await expect(page.getByRole('status').filter({ hasText: 'Adding images…' })).toHaveCount(0);
      await expect(page.locator('.notes-image-wrap')).toHaveCount(1);
      if (quick) await textarea.press('Enter');
      else await page.locator('.notes-back').click();
      await expect.poll(() => persistedNotes(page)).toEqual([
        expect.objectContaining({ images: [expect.stringMatching(/\.png$/)] }),
      ]);
    });
  }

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

    // Image bytes landed in projects/<id>/images/.
    const imagesDir = path.join(userDataDir, 'projects', PROJECT_ID, 'images');
    expect(fs.existsSync(imagesDir)).toBe(true);
    const imgFiles = fs.readdirSync(imagesDir).filter((f) => f.endsWith('.png'));
    expect(imgFiles.length).toBe(1);
    const imageFilename = imgFiles[0];

    // Add some body text and submit.
    await textarea.fill(markdownPreview);
    await page.keyboard.press('Enter');
    await expect(page.locator('.quick-note-overlay')).not.toBeVisible({ timeout: 3_000 });

    await expect.poll(() => persistedNotes(page)).toEqual([
      expect.objectContaining({ images: [imageFilename], body: markdownPreview }),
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
    await page.locator('.notes-new-btn').click();
    await page.locator('.notes-textarea').fill('# Alpha');
    await page.waitForTimeout(900);
    await page.locator('.notes-back').click();

    // Create B (most recently updated)
    await page.locator('.notes-new-btn').click();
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
        await page.getByRole('button', { name: 'New note' }).click();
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
