import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { expect, type Page } from '@playwright/test';
import { selectTheme, test } from './helpers';

const exec = promisify(execFile);
test.use({ homeProjectDirectories: false });

async function openImport(page: Page, projectId: string, mode: 'local' | 'remote') {
  await page.locator(`.sidebar-item[data-project-id="${projectId}"]`).click();
  const panel = page.getByRole('complementary', { name: 'Notes' });
  if (!(await panel.isVisible())) await page.getByRole('button', { name: 'Notes', exact: true }).click();
  await panel.getByRole('button', { name: 'New note' }).click();
  const newNote = page.getByRole('dialog', { name: 'New note' });
  await expect(newNote.getByRole('button', { name: 'Import local files' })).toBeVisible();
  await newNote.getByRole('button', { name: `Import ${mode} files` }).click();
  return page.getByRole('dialog', { name: `Import ${mode} files` });
}

test('imports local text through Notes into the selected root and retries a partial failure', async ({ shelfApp }, testInfo) => {
  const { app, page, userDataDir } = shelfApp;
  await selectTheme(page, 'tokyo-night');
  const source = path.join(userDataDir, 'Project retro.md');
  const retry = path.join(userDataDir, 'Open questions.txt');
  const body = '---\r\norigin: agent\r\n---\r\n![Sketch](./sketch.png)\r\n';
  await writeFile(source, body);
  const rootDir = path.join(userDataDir, 'project');
  const childDir = path.join(userDataDir, 'branch');
  await Promise.all([mkdir(rootDir), mkdir(childDir)]);
  const { root, child } = await page.evaluate(async ({ rootDir, childDir }) => {
    const root = await window.shelfApi.project.add({
      name: 'Import root', cwd: rootDir, maxTabs: 5, connection: { type: 'local' },
    });
    const child = await window.shelfApi.project.add({
      name: 'Import branch', cwd: childDir, maxTabs: 5, connection: { type: 'local' }, parentProjectId: root.id,
    });
    return { root, child };
  }, { rootDir, childDir });
  // Only the native file picker is stubbed. Import uses the production preload, IPC, and root repository.
  await app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files });
  }, [source, retry]);
  await page.reload();
  const dialog = await openImport(page, child.id, 'local');
  await expect(dialog.getByRole('checkbox', { name: 'Project retro.md' })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Open questions.txt' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Import selected' }).click();
  await expect(dialog.getByRole('status')).toContainText('Imported 1 file. 1 failed.');
  await expect(dialog.getByRole('status')).toContainText('Relative-path images');
  await expect(dialog.getByRole('checkbox', { name: 'Project retro.md' })).toHaveCount(0);
  await expect(dialog.getByRole('checkbox', { name: 'Open questions.txt' })).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath('notes-import-local-partial.png'), scale: 'css' });
  await writeFile(retry, 'Questions\n');
  await dialog.getByRole('button', { name: 'Import selected' }).click();
  await expect(dialog.getByRole('status')).toContainText('Imported 2 files.');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.notes-list-title').getByText('Project retro.md')).toBeVisible();
  const notes = await page.evaluate(async id => {
    const list = await window.shelfApi.notes.listRoot(id);
    return Promise.all(list.map(note => window.shelfApi.notes.getRoot(id, note.id)));
  }, root.id);
  expect(notes).toHaveLength(2);
  expect(notes).toEqual(expect.arrayContaining([
    expect.objectContaining({ title: 'Project retro.md', body, images: [], origin: 'user', source: { projectId: child.id } }),
    expect.objectContaining({ title: 'Open questions.txt', body: 'Questions\n' }),
  ]));
  expect(await readFile(source, 'utf8')).toBe(body);
});

for (const python of [true, false]) {
  test(`opens remote import through Notes on Docker ${python ? 'with' : 'without'} Python`, async ({ shelfApp }, testInfo) => {
    const image = python ? process.env.SHELF_NOTES_IMPORT_DOCKER_IMAGE : process.env.SHELF_NOTES_IMPORT_NO_PYTHON_IMAGE;
    test.skip(!image, 'Requires the selected Notes import Docker fixture image.');
    const { app, page, userDataDir } = shelfApp;
    const container = `shelf-notes-ui-${randomUUID()}`;
    await exec('docker', ['run', '--rm', '--network=none', '-d', '--name', container, image!, 'sleep', '150']);
    try {
      await exec('docker', ['exec', container, 'sh', '-c',
        "mkdir -p /tmp/planning/Archive && printf 'Release\\n' > '/tmp/planning/Release checklist.md' && printf 'Decisions\\n' > '/tmp/planning/Decision log.txt' && touch /tmp/planning/Archive/Previous.md"]);
      const project = await page.evaluate(container => window.shelfApi.project.add({
        name: 'Planning', cwd: '/tmp/planning', maxTabs: 5, connection: { type: 'docker', container },
      }), container);
      await page.reload();
      if (python) {
        const local = path.join(userDataDir, 'Desktop brief.txt');
        await writeFile(local, 'Local text for a remote project.\n');
        await app.evaluate(({ dialog }, file) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
        }, local);
        const localDialog = await openImport(page, project.id, 'local');
        await localDialog.getByRole('button', { name: 'Import selected' }).click();
        await expect(localDialog.getByRole('status')).toContainText('Imported 1 file.');
        await localDialog.getByRole('button', { name: 'Done' }).click();
      }
      const dialog = await openImport(page, project.id, 'remote');
      if (!python) {
        await expect(dialog.getByRole('alert')).toContainText(/Python/);
        await expect(dialog.getByRole('alert')).toContainText(/local/i);
        await page.screenshot({ path: testInfo.outputPath('notes-import-no-python.png'), scale: 'css' });
        return;
      }
      const choice = dialog.getByRole('checkbox', { name: 'Release checklist.md' });
      const decisions = dialog.getByRole('checkbox', { name: 'Decision log.txt' });
      const folder = dialog.getByLabel('Change folder');
      await expect(choice).not.toBeChecked();
      await folder.selectOption({ label: 'Archive' });
      await expect(dialog.getByRole('checkbox', { name: 'Previous.md' })).not.toBeChecked();
      await folder.selectOption({ label: 'Parent folder' });
      await dialog.getByRole('checkbox', { name: 'Select all files' }).check();
      await decisions.uncheck();
      await page.screenshot({ path: testInfo.outputPath('notes-import-remote-selection.png'), scale: 'css' });
      await dialog.getByRole('button', { name: 'Import selected' }).click();
      await expect(dialog.getByRole('status')).toContainText('Imported 1 file.');
      const notes = await page.evaluate(async id => {
        const list = await window.shelfApi.notes.listRoot(id);
        return Promise.all(list.map(note => window.shelfApi.notes.getRoot(id, note.id)));
      }, project.id);
      expect(notes).toHaveLength(2);
      expect(notes).toEqual(expect.arrayContaining([
        expect.objectContaining({ title: 'Release checklist.md', body: 'Release\n', source: { projectId: project.id } }),
        expect.objectContaining({ title: 'Desktop brief.txt', body: 'Local text for a remote project.\n', source: { projectId: project.id } }),
      ]));
      expect((await exec('docker', ['exec', container, 'cat', '/tmp/planning/Release checklist.md'])).stdout).toBe('Release\n');
    } finally {
      await exec('docker', ['rm', '-f', container]).catch(() => {});
    }
  });
}
