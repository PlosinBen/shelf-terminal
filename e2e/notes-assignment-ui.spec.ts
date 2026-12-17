import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { expect, type Page } from '@playwright/test';
import { test } from './helpers';

test.use({ homeProjectDirectories: false });

type FixtureControl = {
  receipts: unknown[];
  changeRevision(id: string): void;
  raceNextConfirmation(id: string): void;
  openWorktree(selection: { workNote: { id: string; revision: number } }): void;
};

async function receipts(page: Page) {
  return page.evaluate(() => (window as Window & { noteAssignmentFixture: FixtureControl }).noteAssignmentFixture.receipts);
}

test('Work Note selection and Assigned surfaces preserve revisions and show Main outcomes', async ({ shelfApp: { app } }, testInfo) => {
  const folder = testInfo.outputPath('fixture');
  await mkdir(folder, { recursive: true });
  await build({
    entryPoints: [path.join(__dirname, 'fixtures/note-assignment-renderer.tsx')], outfile: path.join(folder, 'fixture.js'),
    bundle: true, jsx: 'automatic', alias: { '@shared': path.resolve(__dirname, '../src/shared') }, define: { 'import.meta.env.DEV': 'false', 'process.env.NODE_ENV': '"production"' },
  });
  const file = path.join(folder, 'index.html');
  await writeFile(file, '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><main id="root"></main><script src="fixture.js"></script>');
  const [page] = await Promise.all([
    app.waitForEvent('window'),
    app.evaluate(async ({ BrowserWindow }, file) => {
      const window = new BrowserWindow({ show: false, width: 1000, height: 820 });
      await window.loadFile(file);
    }, file),
  ]);

  const notes = page.getByRole('complementary', { name: 'Notes' });
  const noteRow = notes.getByRole('button', { name: /^Work Note picker and Assigned display/ });
  await expect(noteRow).toContainText('Assigned · Codex · Notes UI');

  await page.getByRole('button', { name: 'Open New Worktree' }).click();
  const dialog = page.getByRole('dialog', { name: 'New Worktree' });
  await dialog.getByRole('button', { name: 'Select Work Note', exact: true }).click();
  await expect(dialog.getByRole('radio', { name: /Work Note picker and Assigned display/ })).toBeDisabled();
  await expect(dialog.getByText('Already assigned to another worker')).toHaveCount(2);
  await dialog.locator('.worktree-dialog').screenshot({ path: testInfo.outputPath('work-note-assigned-picker.png'), scale: 'css' });
  await dialog.getByRole('button', { name: 'Select Reference Notes' }).click();
  await dialog.getByRole('checkbox', { name: /Work Note picker and Assigned display/ }).check();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await notes.screenshot({ path: testInfo.outputPath('assigned-list-400.png'), scale: 'css' });
  await notes.getByRole('separator', { name: 'Resize Notes' }).press('Home');
  await expect(notes).toHaveCSS('width', '280px');
  expect(await notes.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
  await notes.screenshot({ path: testInfo.outputPath('assigned-list-280.png'), scale: 'css' });
  await noteRow.click();
  await expect(notes.getByRole('button', { name: 'Mark done', exact: true })).toHaveCount(0);
  await expect(notes.getByRole('button', { name: 'Move to Trash' })).toBeDisabled();
  await notes.screenshot({ path: testInfo.outputPath('assigned-detail-280.png'), scale: 'css' });
  await page.getByRole('button', { name: 'Open Autopilot' }).click();
  await page.getByRole('button', { name: /^Details for Worker/ }).click();
  await expect(page.locator('.autopilot-worker').getByText('Assigned · Codex · Notes UI')).toHaveCount(2);
  await page.getByRole('button', { name: 'Open Notes' }).click();
  await noteRow.click();
  await expect(notes).toHaveCSS('width', '400px');
  await notes.screenshot({ path: testInfo.outputPath('assigned-detail-400.png'), scale: 'css' });

  await notes.getByRole('button', { name: 'Edit', exact: true }).click();
  await notes.getByRole('textbox', { name: 'Markdown body' }).fill('Latest draft goes through the ordinary save slot.');
  await page.evaluate(() => (window as Window & { noteAssignmentFixture: FixtureControl }).noteAssignmentFixture.raceNextConfirmation('work'));
  await notes.getByRole('button', { name: 'Accept & mark done' }).click();
  await expect(notes.getByRole('alert')).toContainText('Work Note or assignment changed');
  await expect(notes.getByRole('textbox', { name: 'Markdown body' })).toHaveValue('Latest draft goes through the ordinary save slot.');
  expect(await receipts(page)).not.toContainEqual(expect.objectContaining({ operation: 'change' }));
  await notes.getByRole('button', { name: 'Discard draft and reload' }).click();
  await expect(notes.getByRole('button', { name: 'Accept & mark done' })).toBeEnabled();
  await notes.getByRole('button', { name: 'Accept & mark done' }).click();
  await expect(notes.getByRole('button', { name: 'Mark active' })).toBeVisible();
  expect(await receipts(page)).toEqual(expect.arrayContaining([
    expect.objectContaining({ operation: 'update', patch: expect.objectContaining({ expectedRevision: 1, body: 'Latest draft goes through the ordinary save slot.' }) }),
    expect.objectContaining({ operation: 'confirmation', prompt: expect.stringContaining('Codex · Notes UI') }),
    expect.objectContaining({ operation: 'change', input: { id: 'work', revision: 3, assignmentId: 'first-assignment', delegationId: 'delegation', action: 'accept' } }),
  ]));

  await page.getByRole('button', { name: 'Open Autopilot' }).click();
  await page.getByRole('button', { name: /^Details for Worker/ }).click();
  const worker = page.locator('.autopilot-worker');
  await expect(worker.getByText('Disconnected', { exact: true })).toBeVisible();
  await expect(worker.getByText('Assigned · Codex · Notes UI')).toBeVisible();
  await expect(worker.getByText('References · Unified Notes rollout').filter({ visible: true })).toBeVisible();
  await worker.getByText('Work Note history').click();
  await expect(worker.getByText('Work Note picker and Assigned display')).toBeVisible();
  await worker.screenshot({ path: testInfo.outputPath('assigned-worker-offline.png'), scale: 'css' });
  await worker.getByRole('button', { name: 'Reclaim assignment' }).click();
  await expect(worker.getByText('Assigned · Codex · Notes UI')).toHaveCount(0);
  expect(await receipts(page)).toEqual(expect.arrayContaining([
    expect.objectContaining({ operation: 'confirmation', prompt: expect.stringContaining('does not guarantee that the current round stops') }),
    expect.objectContaining({ operation: 'change', input: { id: 'second', revision: 1, assignmentId: 'second-assignment', delegationId: 'delegation', action: 'reclaim' } }),
  ]));

  await page.evaluate(() => (window as Window & { noteAssignmentFixture: FixtureControl }).noteAssignmentFixture.openWorktree({ workNote: { id: 'long', revision: 1 } }));
  const create = dialog.getByRole('button', { name: 'Create & dispatch' });
  await expect(create).toBeEnabled();
  await dialog.getByRole('button', { name: 'Select Reference Notes' }).click();
  await expect(dialog.getByRole('checkbox', { name: /ValidateNotesAssignment/ })).toBeDisabled();
  await dialog.getByRole('checkbox', { name: /Unified Notes rollout/ }).check();
  await dialog.getByRole('button', { name: 'Change Work Note' }).click();
  await expect(dialog.getByRole('radio', { name: /Unified Notes rollout/ })).toBeDisabled();
  await dialog.locator('.worktree-dialog').screenshot({ path: testInfo.outputPath('work-note-picker.png'), scale: 'css' });

  await page.evaluate(() => (window as Window & { noteAssignmentFixture: FixtureControl }).noteAssignmentFixture.changeRevision('long'));
  await create.click();
  await expect(dialog.getByRole('alert')).toContainText('A selected Note changed');
  await expect(dialog.getByRole('region', { name: 'Work and reference Notes' }).locator('..')).toBeFocused();
  await expect(dialog.getByRole('textbox', { name: 'New branch name' })).toHaveValue('notes-review');
  expect(await receipts(page)).not.toContainEqual({ operation: 'lifecycle' });
  await dialog.getByRole('radio', { name: /ValidateNotesAssignment/ }).check();
  await expect(create).toBeEnabled();
  await dialog.getByRole('button', { name: '+ New Work Note' }).click();
  await dialog.getByRole('textbox', { name: 'New Work Note title' }).fill('New Work Note');
  await dialog.getByRole('button', { name: 'Create & select' }).click();
  await expect(dialog.getByRole('button', { name: 'Change Work Note' })).toBeFocused();
  await create.click();
  await expect(dialog).toBeHidden();
  expect(await receipts(page)).toEqual(expect.arrayContaining([
    expect.objectContaining({ operation: 'handoff', input: expect.objectContaining({ notePaths: [],
      workNote: { id: 'created-4', revision: 1 }, referenceNotes: [{ id: 'ref', revision: 1 }] }) }),
  ]));

  await page.getByRole('button', { name: 'Open New Worktree' }).click();
  await expect(create).toBeDisabled();
  await dialog.getByRole('checkbox', { name: /Start development work/ }).uncheck();
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect((await receipts(page)).filter(receipt => (receipt as { operation: string }).operation === 'handoff')).toHaveLength(1);
  await page.close();
});
