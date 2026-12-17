import { execFile } from 'node:child_process';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { expect, type Page } from '@playwright/test';
import type { NotesImportApi, NotesImportMode } from '../src/shared/notes-import';
import { createNotesImportSession } from '../src/main/notes-import';
import { remoteImportSource } from '../src/main/notes-import-sources';
import { createMarkdownNoteRepository } from '../src/main/records/markdown-note-repository';
import { selectTheme, test } from './helpers';

const exec = promisify(execFile);

async function mountImport(page: Page, api: NotesImportApi, mode: NotesImportMode) {
  await page.exposeFunction('notesImportFixture', async (method: keyof NotesImportApi, args: unknown[]) =>
    Reflect.apply(api[method], api, args),
  );
  const bundle = await build({
    stdin: {
      contents: `
        import { createRoot } from 'react-dom/client';
        import { NotesImportDialog } from './src/renderer/components/NotesImportDialog';
        const node = document.createElement('div');
        document.body.append(node);
        const root = createRoot(node);
        root.render(<NotesImportDialog projectId="child" mode=${JSON.stringify(mode)}
          onClose={() => root.unmount()} onChanged={() => { node.dataset.changed = 'true'; }} />);
      `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    loader: { '.css': 'empty' },
    define: {
      'process.env.NODE_ENV': '"production"',
      'window.shelfApi.notesImport': 'notesImportFixtureApi',
    },
    banner: { js: `
      const notesImportFixtureApi = {
        start: (...args) => window.notesImportFixture('start', args),
        browse: (...args) => window.notesImportFixture('browse', args),
        commit: (...args) => window.notesImportFixture('commit', args),
        close: (...args) => window.notesImportFixture('close', args),
      };
    ` },
  });
  await page.addStyleTag({ path: 'src/renderer/components/notes-import-dialog.css' });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
}

test.use({ homeProjectDirectories: false });

test('imports local text into the selected root with image and partial failure feedback', async ({ shelfApp }, testInfo) => {
  const { page, userDataDir } = shelfApp;
  await selectTheme(page, 'tokyo-night');
  const source = path.join(userDataDir, 'Project retro.md');
  const retry = path.join(userDataDir, 'Open questions.txt');
  const body = '---\r\norigin: agent\r\n---\r\n![Sketch](./sketch.png)\r\n';
  await writeFile(source, body);
  const repo = createMarkdownNoteRepository(userDataDir);
  const session = createNotesImportSession('child');
  await mountImport(page, {
    start: async () => session.local([source, retry]),
    browse: async () => { throw new Error('Unexpected remote browse'); },
    commit: (_projectId, _sessionId, ids) => session.commit(ids, (_id, input) => repo.create('root', input)),
    close: async () => {},
  }, 'local');
  const dialog = page.getByRole('dialog', { name: 'Import local files' });
  await expect(dialog.getByRole('checkbox', { name: 'Project retro.md' })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Open questions.txt' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Import selected' }).click();
  await expect(dialog.getByRole('status')).toContainText('Imported 1 file. 1 failed.');
  await expect(dialog.getByRole('status')).toContainText('Relative-path images');
  await expect(dialog.getByRole('checkbox', { name: 'Project retro.md' })).toHaveCount(0);
  await expect(dialog.getByRole('checkbox', { name: 'Open questions.txt' })).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath('notes-import-local-partial.png') });

  await writeFile(retry, 'Questions\n');
  await dialog.getByRole('button', { name: 'Import selected' }).click();
  await expect(dialog.getByRole('status')).toContainText('Imported 2 files.');
  expect(await repo.list('root')).toEqual(expect.arrayContaining([
    expect.objectContaining({ title: 'Project retro.md', body, images: [], origin: 'user' }),
    expect.objectContaining({ title: 'Open questions.txt', body: 'Questions\n' }),
  ]));
  expect(await repo.list('root')).toHaveLength(2);
  expect(await readFile(source, 'utf8')).toBe(body);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);
});

test('browses a remote folder one level at a time and imports only checked files', async ({ shelfApp }, testInfo) => {
  test.skip(process.platform === 'win32', 'The isolated POSIX transport fixture runs on macOS and Linux.');
  const { page, userDataDir } = shelfApp;
  await selectTheme(page, 'tokyo-night');
  const root = await realpath(userDataDir);
  const folder = path.join(root, 'Planning');
  await mkdir(path.join(folder, 'Archive'), { recursive: true });
  await writeFile(path.join(folder, 'Release checklist.md'), 'Release\n');
  await writeFile(path.join(folder, 'Decision log.txt'), 'Decisions\n');
  await writeFile(path.join(folder, 'Image.png'), 'Ignored');
  await writeFile(path.join(folder, 'Archive', 'Previous.md'), 'Archived');
  const repo = createMarkdownNoteRepository(root);
  const session = createNotesImportSession('child');
  const remote = remoteImportSource({
    exec: (cwd, command) => exec('/bin/sh', ['-c', command], { cwd }),
  });
  await mountImport(page, {
    start: () => session.remote(remote, folder),
    browse: (_projectId, _sessionId, id) => session.browse(remote, id),
    commit: (_projectId, _sessionId, ids) => session.commit(ids, (_id, input) => repo.create('root', input)),
    close: async () => {},
  }, 'remote');

  const dialog = page.getByRole('dialog', { name: 'Import remote files' });
  const all = dialog.getByRole('checkbox', { name: 'Select all files' });
  const checklist = dialog.getByRole('checkbox', { name: 'Release checklist.md' });
  const decisions = dialog.getByRole('checkbox', { name: 'Decision log.txt' });
  const changeFolder = dialog.getByLabel('Change folder');
  await expect(dialog.getByRole('checkbox')).toHaveCount(3);
  await expect(checklist).not.toBeChecked();
  await all.check();
  await expect(checklist).toBeChecked();
  await expect(decisions).toBeChecked();
  await changeFolder.selectOption({ label: 'Archive' });
  await expect(dialog.getByRole('checkbox', { name: 'Previous.md' })).not.toBeChecked();
  await expect(decisions).toHaveCount(0);
  await changeFolder.selectOption({ label: 'Parent folder' });
  await expect(decisions).not.toBeChecked();
  await all.check();
  await decisions.uncheck();
  await expect(all).toHaveJSProperty('indeterminate', true);
  await page.screenshot({ path: testInfo.outputPath('notes-import-remote-selection.png') });

  await dialog.getByRole('button', { name: 'Import selected' }).click();
  await expect(dialog.getByRole('status')).toContainText('Imported 1 file.');
  expect(await repo.list('root')).toEqual([expect.objectContaining({ title: 'Release checklist.md', body: 'Release\n' })]);
  expect(await readFile(path.join(folder, 'Release checklist.md'), 'utf8')).toBe('Release\n');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await rm(folder, { recursive: true });
});

test('offers local import when a remote project has no compatible Python reader', async ({ shelfApp }, testInfo) => {
  test.skip(process.platform === 'win32', 'The isolated POSIX transport fixture runs on macOS and Linux.');
  const { page, userDataDir } = shelfApp;
  await selectTheme(page, 'tokyo-night');
  const emptyPath = path.join(userDataDir, 'empty-path');
  await mkdir(emptyPath);
  const remote = remoteImportSource({
    exec: (cwd, command) => exec('/bin/sh', ['-c', command], { cwd, env: { PATH: emptyPath } }),
  });
  const session = createNotesImportSession('child');
  await mountImport(page, {
    start: () => session.remote(remote, '/work'),
    browse: async () => { throw new Error('Unexpected folder selection'); },
    commit: async () => { throw new Error('Unexpected import'); },
    close: async () => {},
  }, 'remote');

  const dialog = page.getByRole('dialog', { name: 'Import remote files' });
  const message = dialog.getByRole('alert');
  await expect(message).toContainText('Remote import requires a compatible Python 3.7+ installation.');
  await expect(message).toContainText('Save the files to this computer and use Import local files.');
  await expect(message).not.toContainText(/Traceback|Command failed|python3 -I/);
  await expect(dialog.getByRole('button', { name: 'Import selected' })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('notes-import-remote-python-unavailable.png') });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
});
