import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeTestApp, expect, modalDismissed, shelfModalPanel, stubLocalFonts, stubNativeConfirmation, test } from './helpers';
import { launchElectron } from './launch-electron';
import { NOTES_TRASH_DAY_MS } from '../src/shared/notes-trash';

test.use({ homeProjectDirectories: false, isolatedLocalHome: true });

const restoredId = '0123abcd';
const deletedId = '4567abcd';
const activeId = '8901abcd';
const stamp = 1767225600000;

function seedNote(base: string, rootProjectId: string, id: string, title: string, trash: boolean, trashedAt = stamp) {
  const directory = path.join(base, 'projects', rootProjectId, trash ? 'trash' : 'notes', `${trash ? `${trashedAt}__` : ''}${id}-draft`);
  fs.mkdirSync(directory, { recursive: true });
  const metadata = {
    id, rootProjectId, title, origin: 'user', source: { projectId: rootProjectId },
    category: 'note', isDone: true, revision: 1, images: [],
    createdAt: new Date(stamp).toISOString(), updatedAt: new Date(stamp).toISOString(),
  };
  fs.writeFileSync(path.join(directory, 'note.md'), `---\n${JSON.stringify(metadata)}\n---\n# Earlier draft\nKeep this text when restored.\n`);
  return directory;
}

test('restores from Trash and requires native confirmation for permanent deletion and Empty Trash', async ({ shelfApp }) => {
  const { app, page, userDataDir } = shelfApp;
  const root = await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Trash fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), userDataDir);
  const restored = seedNote(userDataDir, root.id, restoredId, 'Restored draft', true);
  const deleted = seedNote(userDataDir, root.id, deletedId, 'Deleted draft', true);
  const active = seedNote(userDataDir, root.id, activeId, 'Active storage', false);
  const list = () => page.evaluate(id => window.shelfApi.notesTrash.list(id), root.id);
  expect((await list()).map(note => note.id)).toEqual([restoredId, deletedId]);

  const target = { id: deletedId, expectedRevision: 1 };
  const rejectSingle = await stubNativeConfirmation(app, false);
  expect(await page.evaluate(({ id, target }) => window.shelfApi.notesTrash.purge(id, target), { id: root.id, target })).toBe(0);
  expect(await rejectSingle()).toMatchObject({ message: 'Permanently delete “Deleted draft” from Trash?', defaultId: 1 });
  expect(fs.existsSync(deleted)).toBe(true);

  const result = await page.evaluate(({ id, noteId }) =>
    window.shelfApi.notesTrash.restore(id, { id: noteId, expectedRevision: 1 }), { id: root.id, noteId: restoredId });
  expect(result).toMatchObject({ ok: true, note: { id: restoredId, revision: 2, isDone: true } });
  expect(fs.existsSync(restored)).toBe(false);
  expect(fs.existsSync(path.join(userDataDir, 'projects', root.id, 'notes', `${restoredId}-draft`, 'note.md'))).toBe(true);

  const rejectEmpty = await stubNativeConfirmation(app, false);
  expect(await page.evaluate(id => window.shelfApi.notesTrash.purge(id, 'all'), root.id)).toBe(0);
  expect(await rejectEmpty()).toMatchObject({ title: 'Empty Trash', message: 'Permanently delete 1 note from Trash?' });
  expect(fs.existsSync(deleted)).toBe(true);
  await stubNativeConfirmation(app, true);
  expect(await page.evaluate(id => window.shelfApi.notesTrash.purge(id, 'all'), root.id)).toBe(1);
  expect(await list()).toEqual([]);
  expect(fs.existsSync(deleted)).toBe(false);
  expect(fs.existsSync(active)).toBe(true);
});

for (const policy of ['default', 0]) {
  test(`startup sweep with retention ${policy} protects recent, undated and active notes`, async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-trash-sweep-'));
    const rootId = 'trash-sweep-root';
    let app: Awaited<ReturnType<typeof launchElectron>> | undefined;
    try {
      if (policy === 0) fs.writeFileSync(path.join(base, 'settings.json'), JSON.stringify({ notesTrashRetentionDays: policy }));
      fs.writeFileSync(path.join(base, 'projects.json'), JSON.stringify([
        { id: rootId, name: 'Sweep fixture', cwd: base, connection: { type: 'local' }, maxTabs: 5 },
      ]));
      const recent = seedNote(base, rootId, restoredId, 'Recent', true, Date.now());
      const expired = seedNote(base, rootId, deletedId, 'Expired', true, Date.now() - 40 * NOTES_TRASH_DAY_MS);
      const active = seedNote(base, rootId, activeId, 'Active', false);
      const undated = seedNote(base, rootId, 'abcd6789', 'Without trash time', true);
      fs.writeFileSync(path.join(base, 'projects', rootId, 'notes', '.legacy-cutover-v1'), `${rootId}\n`);
      const withoutStamp = path.join(path.dirname(undated), path.basename(undated).slice(15));
      fs.renameSync(undated, withoutStamp);
      app = await launchElectron({
        args: [path.join(__dirname, '..'), `--user-data-dir=${base}`],
        env: { ...process.env, HOME: base, SHELF_TEST_MODE: '1', NODE_ENV: 'test' },
      });
      const page = await app.firstWindow();
      await page.waitForSelector('.app');
      await expect.poll(() => page.evaluate(id => window.shelfApi.notesTrash.list(id).then(notes => notes.map(note => note.id).sort()), rootId))
        .toEqual(policy ? [restoredId, 'abcd6789'] : [restoredId, deletedId, 'abcd6789']);
      expect(fs.existsSync(expired)).toBe(policy === 0);
      for (const directory of [active, recent, withoutStamp]) expect(fs.existsSync(directory)).toBe(true);
    } finally {
      if (app) await closeTestApp(app);
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
}

test('corrupt Config recovery retains old Trash across restart until a valid policy is saved', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-trash-recovery-'));
  const rootId = 'trash-recovery-root';
  let app: Awaited<ReturnType<typeof launchElectron>> | undefined;
  const launch = async () => {
    app = await launchElectron({
      args: [path.join(__dirname, '..'), `--user-data-dir=${base}`],
      env: { ...process.env, HOME: base, SHELF_TEST_MODE: '1', NODE_ENV: 'test', SHELF_BOOTSTRAP_DIALOG_RESPONSE: 'continue' },
    });
    const page = await app.firstWindow();
    await page.waitForSelector('.app');
    return page;
  };
  const close = async () => {
    if (!app) return;
    await closeTestApp(app);
    app = undefined;
  };
  try {
    const config = path.join(base, 'settings.json');
    fs.writeFileSync(config, '{"notesTrashRetentionDays":90,');
    fs.writeFileSync(path.join(base, 'projects.json'), JSON.stringify([
      { id: rootId, name: 'Recovery fixture', cwd: base, connection: { type: 'local' }, maxTabs: 5 },
    ]));
    const older = seedNote(base, rootId, deletedId, 'Older than the default', true, Date.now() - 40 * NOTES_TRASH_DAY_MS);
    const noteDir = path.join(base, 'projects', rootId, 'notes');
    fs.mkdirSync(noteDir);
    fs.writeFileSync(path.join(noteDir, '.legacy-cutover-v1'), `${rootId}\n`);
    let page = await launch();
    expect(await page.evaluate(() => window.shelfApi.settings.load())).toMatchObject({ notesTrashRetentionDays: 0 });
    expect(await page.evaluate(id => window.shelfApi.notesTrash.list(id), rootId)).toMatchObject([{ id: deletedId }]);
    await close();
    expect(fs.existsSync(config)).toBe(false);
    expect(fs.readdirSync(base).some(name => name.startsWith('settings.json.corrupt.'))).toBe(true);

    page = await launch();
    expect(await page.evaluate(id => window.shelfApi.notesTrash.list(id), rootId)).toMatchObject([{ id: deletedId }]);
    expect(fs.existsSync(older)).toBe(true);
    expect(await page.evaluate(async () => {
      const baseline = await window.shelfApi.settings.load();
      return window.shelfApi.settings.save({ ...baseline, notesTrashRetentionDays: 30 }, baseline);
    })).toMatchObject({ notesTrashRetentionDays: 30 });
    await close();

    page = await launch();
    await expect.poll(() => page.evaluate(id => window.shelfApi.notesTrash.list(id), rootId)).toEqual([]);
    expect(fs.existsSync(older)).toBe(false);
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('saves Notes Trash Retention in the isolated global Config', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  await stubLocalFonts(page);
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = await shelfModalPanel(page, '.settings-panel');
  const days = settings.getByRole('spinbutton', { name: 'Notes Trash Retention (days)' });
  await expect(days).toHaveValue('30');
  await days.fill('45');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await modalDismissed(settings);
  const saved = JSON.parse(fs.readFileSync(path.join(userDataDir, 'settings.json'), 'utf8'));
  expect(saved.settings.notesTrashRetentionDays).toBe(45);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(days).toHaveValue('45');
  await days.scrollIntoViewIfNeeded();
  await settings.screenshot({ path: testInfo.outputPath('notes-trash-retention-settings.png') });
});

test('cuts over legacy attachments before child cleanup and never reimports a purged root note', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-trash-cutover-'));
  const root = { id: 'cutover-root', name: 'Cutover fixture', cwd: base, connection: { type: 'local' }, maxTabs: 5 };
  const child = { ...root, id: 'cutover-child', name: 'Child', cwd: path.join(base, 'child'), parentProjectId: root.id, worktreeBranch: 'child' };
  const childNote = 'abcdef01';
  const rootNote = 'abcdef02';
  let app: Awaited<ReturnType<typeof launchElectron>> | undefined;
  async function open() {
    app = await launchElectron({
      args: [path.join(__dirname, '..'), `--user-data-dir=${base}`],
      env: { ...process.env, HOME: base, SHELF_TEST_MODE: '1', NODE_ENV: 'test' },
    });
    const page = await app.firstWindow();
    await page.waitForSelector('.app');
    return page;
  }
  try {
    fs.writeFileSync(path.join(base, 'projects.json'), JSON.stringify([root, child]));
    const legacy = (projectId: string, id: string, body: string) => {
      const dir = path.join(base, 'projects', projectId, 'notes');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${id}.md`);
      fs.writeFileSync(file, body);
      return file;
    };
    const source = legacy(root.id, rootNote, 'Root legacy source\n');
    legacy(child.id, childNote, '---\ntitle: Child note\nis_done: true\nimages: ["paste.png"]\n---\nAttached content\n');
    const childImages = path.join(base, 'projects', child.id, 'images');
    fs.mkdirSync(childImages, { recursive: true });
    fs.writeFileSync(path.join(childImages, 'paste.png'), Buffer.from([1, 2, 3]));
    let page = await open();
    expect(fs.existsSync(path.join(base, 'projects', root.id, 'notes', '.legacy-cutover-v1'))).toBe(false);
    await page.evaluate(id => window.shelfApi.project.delete(id, [id]), child.id);
    await expect.poll(() => fs.existsSync(childImages)).toBe(false);
    const active = await page.evaluate(id => window.shelfApi.notes.listRoot(id), root.id);
    expect(active.find(note => note.id === childNote)).toMatchObject({
      source: { projectId: child.id }, excerpt: 'Attached content', revision: 1,
    });
    expect(active.every(note => !('body' in note))).toBe(true);

    const moved = await page.evaluate(({ projectId, noteId }) => window.shelfApi.notes.deleteAllDone(projectId, [
      { id: noteId, expectedRevision: 1 },
    ]), { projectId: root.id, noteId: childNote });
    expect(moved).toEqual([{ id: childNote, status: 'moved' }]);
    const bytes = await page.evaluate(async ({ projectId, id }) => Array.from(new Uint8Array(
      (await window.shelfApi.notesTrash.readImage(projectId, { id, expectedRevision: 1 }, 'paste.png'))!,
    )), { projectId: root.id, id: childNote });
    expect(bytes).toEqual([1, 2, 3]);
    expect(await page.evaluate(({ projectId, id }) => window.shelfApi.notesTrash.restore(projectId, { id, expectedRevision: 1 }),
      { projectId: root.id, id: childNote })).toMatchObject({ ok: true, note: { revision: 2, images: ['paste.png'] } });
    await page.evaluate(({ projectId, id }) => window.shelfApi.notes.delete(projectId, id, 1), { projectId: root.id, id: rootNote });
    await stubNativeConfirmation(app!, true);
    expect(await page.evaluate(id => window.shelfApi.notesTrash.purge(id, 'all'), root.id)).toBe(1);
    expect(fs.existsSync(source)).toBe(true);
    await closeTestApp(app!);
    app = undefined;

    page = await open();
    expect(await page.evaluate(id => window.shelfApi.notes.listRoot(id), root.id)).toMatchObject([{ id: childNote, revision: 2 }]);
    expect(await page.evaluate(id => window.shelfApi.notesTrash.list(id), root.id)).toEqual([]);
  } finally {
    if (app) await closeTestApp(app);
    fs.rmSync(base, { recursive: true, force: true });
  }
});
