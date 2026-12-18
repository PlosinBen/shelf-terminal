import { createWorktreeRetentionNote, expectWorktreeRetentionNote } from './fixtures/worktree-note';
import { closeTestApp } from './helpers';
import { worktreePanel, modalDismissed } from './helpers';
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { launchElectron } from './launch-electron';
import { execFileSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';

/**
 * Abandon worktree E2E — the user-initiated abandon gate (#lifecycle).
 *
 * Abandon = teardown → force-delete branch, NO merge-back: the base branch never
 * moves and the feature's unmerged commits are discarded (guarded by the popup's
 * loss warning). Opened from the worktree child's right-click menu.
 */

const BASE_ID = 'wt-abandon-base';
const SUB_ID = 'wt-abandon-sub';

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@example.com',
  GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@example.com',
};

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, env: GIT_ENV as NodeJS.ProcessEnv }).toString();
}

function makeRepoWithWorktree(): { root: string; base: string; feature: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-wta-'));
  const base = path.join(root, 'repo');
  fs.mkdirSync(base);
  git(base, ['init', '-b', 'main']);
  fs.writeFileSync(path.join(base, 'a.txt'), 'c1');
  git(base, ['add', 'a.txt']);
  git(base, ['commit', '-m', 'c1']);
  const feature = path.join(root, 'repo-feature');
  git(base, ['worktree', 'add', '-b', 'feature', feature]);
  fs.writeFileSync(path.join(feature, 'f.txt'), 'f1');
  git(feature, ['add', 'f.txt']);
  git(feature, ['commit', '-m', 'f1']);
  return { root, base, feature };
}

function seed(userDataDir: string, base: string, feature: string, configured: boolean) {
  const other = path.join(path.dirname(base), 'other');
  fs.mkdirSync(other);
  const projects = [
    {
      id: 'wt-abandon-other', name: 'Unrelated Project', cwd: other,
      connection: { type: 'local' }, maxTabs: 5,
    },
    {
      id: BASE_ID, name: 'Abandon Base', cwd: base, connection: { type: 'local' }, maxTabs: 5,
      ...(configured ? { featureNoteDir: 'notes/future' } : {}),
    },
    {
      id: SUB_ID, name: 'Abandon Base', cwd: feature, connection: { type: 'local' }, maxTabs: 5,
      parentProjectId: BASE_ID, worktreeBranch: 'feature', baseBranch: 'main',
      ...(configured ? { featureNoteDir: '.agent/features' } : {}),
    },
  ];
  fs.writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify(projects), 'utf-8');
}

function writeFeatureNote(cwd: string, rel: string, body: string) {
  const abs = path.join(cwd, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body, 'utf-8');
}

function readLogText(userDataDir: string): string {
  const root = path.join(userDataDir, 'logs');
  if (!fs.existsSync(root)) return '';
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else files.push(abs);
    }
  };
  walk(root);
  return files.map((file) => fs.readFileSync(file, 'utf-8')).join('\n');
}

async function openCloseMenu(page: Page, item: 'Finish' | 'Abandon') {
  const subItem = page.locator('.sidebar-item.worktree-child', { hasText: 'feature' });
  await subItem.click({ button: 'right' });
  await page.locator('.context-menu').waitFor({ state: 'visible', timeout: 5_000 });
  await page.locator('.context-menu-item', { hasText: item }).click();
}

test.describe('abandon worktree gate', () => {
  let userDataDir: string;
  let root: string;
  let base: string;
  let feature: string;
  let app: ElectronApplication;
  let page: Page;

  test.beforeEach(async ({}, testInfo) => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-wta-ud-'));
    ({ root, base, feature } = makeRepoWithWorktree());
    seed(userDataDir, base, feature, !testInfo.title.includes('disabled child'));
    app = await launchElectron({
      args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
      env: { ...process.env, HOME: userDataDir, SHELF_TEST_MODE: '1', NODE_ENV: 'test', LOG_LEVEL: 'info' } as Record<string, string>,
    });
    page = await app.firstWindow();
    await page.waitForSelector('.app', { timeout: 10_000 });
  });

  test.afterEach(async () => {
    await app.close().catch(() => {});
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('approve removes the worktree + branch WITHOUT moving base', async () => {
    const mainBefore = git(base, ['rev-parse', 'main']).trim();

    const note = await createWorktreeRetentionNote(page, SUB_ID);
    await openCloseMenu(page, 'Abandon');

    const popup = await worktreePanel(page);
    await expect(popup).toBeVisible({ timeout: 5_000 });
    // Unmerged feature commit + delete-branch checked → the loss warning shows.
    await expect(popup).toContainText('permanently discards');
    await popup.locator('.conn-btn-danger').click();
    await modalDismissed(popup, 8_000);

    // Sub-project gone; base untouched; worktree + branch removed.
    await expect(page.locator('.sidebar-item.worktree-child', { hasText: 'feature' })).toHaveCount(0, { timeout: 8_000 });
    await expect(page.locator('.sidebar-item.active')).toContainText('Abandon Base');
    expect(git(base, ['rev-parse', 'main']).trim()).toBe(mainBefore); // base NOT moved
    expect(fs.existsSync(feature)).toBe(false);
    expect(git(base, ['branch', '--list', 'feature']).trim()).toBe('');
    await expectWorktreeRetentionNote(page, BASE_ID, note);
    await closeTestApp(app);
    app = await launchElectron({ args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
      env: { ...process.env, HOME: userDataDir, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } });
    page = await app.firstWindow();
    await page.waitForSelector('.app');
    await expectWorktreeRetentionNote(page, BASE_ID, note);
  });

  test('already-merged branch → popup shows the safe-delete notice, deletes cleanly', async () => {
    // Fast-forward main up to the feature so its commits are merged. Base is on
    // main → the ff lands in the base worktree.
    git(base, ['merge', '--ff-only', 'feature']);

    await openCloseMenu(page, 'Abandon');

    const popup = await worktreePanel(page);
    await expect(popup).toBeVisible({ timeout: 5_000 });
    // Adaptive: merged → reassuring "already merged", NOT the discard warning.
    await expect(popup).toContainText('already merged');
    await expect(popup).not.toContainText('permanently discards');
    await popup.locator('.conn-btn-danger').click();
    await modalDismissed(popup, 8_000);

    await expect(page.locator('.sidebar-item.worktree-child', { hasText: 'feature' })).toHaveCount(0, { timeout: 8_000 });
    expect(fs.existsSync(feature)).toBe(false);
    expect(git(base, ['branch', '--list', 'feature']).trim()).toBe('');
  });

  test('cancel keeps everything', async () => {
    await openCloseMenu(page, 'Abandon');

    const popup = await worktreePanel(page);
    await expect(popup).toBeVisible({ timeout: 5_000 });
    await expect(popup.page().getByRole('dialog', { name: 'Abandon Worktree' })).toHaveClass(/\bshelf-modal-surface\b/);
    await popup.locator('.conn-btn-cancel').click();
    await modalDismissed(popup, 5_000);

    expect(fs.existsSync(feature)).toBe(true);
    expect(git(base, ['branch', '--list', 'feature']).trim()).toContain('feature');
    await expect(page.locator('.sidebar-item.worktree-child', { hasText: 'feature' })).toHaveCount(1);
    await expect(page.locator('.sidebar-item.worktree-child', { hasText: 'feature' })).toHaveClass(/active/);
  });

  test('notes require explicit discard and never move to parent', async ({}, info) => {
    fs.writeFileSync(path.join(feature, '.gitignore'), '.agent/features/\n');
    git(feature, ['add', '.gitignore']);
    git(feature, ['commit', '-m', 'ignore notes']);
    const rel = '.agent/features/discard.md';
    writeFeatureNote(feature, rel, 'abandoned work');
    for (let i = 0; i < 20; i++) {
      writeFeatureNote(feature, `.agent/features/note-${i}.md`, 'abandoned work');
    }
    await page.setViewportSize({ width: 420, height: 380 });
    await openCloseMenu(page, 'Abandon');
    const popup = await worktreePanel(page);
    const abandon = popup.getByRole('button', { name: 'Abandon', exact: true });
    const discard = popup.getByLabel('Discard the listed legacy files');
    await abandon.press('Enter');
    await expect(discard).toBeInViewport({ ratio: 1 });
    await expect(discard).toBeFocused();
    await expect(discard).not.toBeChecked();
    await popup.screenshot({ path: info.outputPath('legacy-abandon-confirm.png') });
    await expect(abandon).toBeDisabled();
    await expect(popup).toContainText(rel);
    expect(fs.existsSync(feature)).toBe(true);
    expect(fs.existsSync(path.join(base, rel))).toBe(false);
    await popup.page().keyboard.press('Space');
    await expect(discard).toBeChecked();
    await popup.page().keyboard.press('ArrowDown');
    await expect(popup.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await popup.page().keyboard.press('ArrowDown');
    await expect(abandon).toBeFocused();
    await popup.page().keyboard.press('Enter');
    await modalDismissed(popup, 8_000);
    expect(fs.existsSync(feature)).toBe(false);
    expect(fs.existsSync(path.join(base, rel))).toBe(false);
  });

  test('disabled child omits restore messaging and skips note restore', async () => {
    const rel = '.agent/features/legacy.md';
    fs.writeFileSync(path.join(feature, '.gitignore'), '.agent/features/\n', 'utf-8');
    git(feature, ['add', '.gitignore']);
    git(feature, ['commit', '-m', 'ignore feature notes']);
    writeFeatureNote(feature, rel, 'legacy note');

    await openCloseMenu(page, 'Abandon');

    const popup = await worktreePanel(page);
    await expect(popup).not.toContainText('feature notes will be restored');
    await popup.locator('.conn-btn-danger').click();
    await modalDismissed(popup, 8_000);

    expect(fs.existsSync(feature)).toBe(false);
    expect(fs.existsSync(path.join(base, rel))).toBe(false);
  });

  test('checkout deletion refuses ignored legacy attachments before Shelf project removal', async () => {
    const rel = '.agent/features/assets/diagram.png';
    fs.writeFileSync(path.join(feature, '.gitignore'), '.agent/features/\n');
    git(feature, ['add', '.gitignore']);
    git(feature, ['commit', '-m', 'ignore legacy files']);
    writeFeatureNote(feature, rel, 'synthetic attachment');
    const note = await createWorktreeRetentionNote(page, SUB_ID);
    // The connected child's sidebar exposes Finish and Abandon. Call the real
    // Main IPC used by the Remove Project dialog's checkout deletion option.
    const blocked = await page.evaluate(async id => window.shelfApi.git.worktreeRemove(id, await window.shelfApi.worktree.source(id)), SUB_ID);
    expect(blocked).toMatchObject({ ok: false, error: expect.stringContaining('Preserve the original files and attachments') });
    expect(fs.existsSync(path.join(feature, rel))).toBe(true);
    await expect(page.locator('.sidebar-item.worktree-child')).toHaveCount(1);
    fs.renameSync(path.join(feature, rel), path.join(root, 'preserved-diagram.png'));
    expect(await page.evaluate(async id => window.shelfApi.git.worktreeRemove(id, await window.shelfApi.worktree.source(id)), SUB_ID)).toEqual({ ok: true });
    await page.evaluate(id => window.shelfApi.project.delete(id, [id]), SUB_ID);
    expect(fs.existsSync(feature)).toBe(false);
    expect(fs.existsSync(path.join(root, 'preserved-diagram.png'))).toBe(true);
    await closeTestApp(app);
    app = await launchElectron({ args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
      env: { ...process.env, HOME: userDataDir, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } });
    page = await app.firstWindow();
    await page.waitForSelector('.app');
    await expectWorktreeRetentionNote(page, BASE_ID, note);
  });

  test('parent name collision does not block discard or change parent contents', async () => {
    const rel = '.agent/features/carried.md';
    fs.writeFileSync(path.join(feature, '.gitignore'), '.agent/\n');
    git(feature, ['add', '.gitignore']);
    git(feature, ['commit', '-m', 'ignore notes']);
    writeFeatureNote(base, rel, 'base note');
    writeFeatureNote(feature, rel, 'worktree note');
    await openCloseMenu(page, 'Abandon');
    const popup = await worktreePanel(page);
    await popup.getByRole('button', { name: 'Abandon', exact: true }).click();
    await popup.getByLabel('Discard the listed legacy files').check();
    await popup.getByRole('button', { name: 'Abandon', exact: true }).click();
    await modalDismissed(popup, 8_000);
    expect(fs.existsSync(feature)).toBe(false);
    expect(fs.readFileSync(path.join(base, rel), 'utf-8')).toBe('base note');
  });

  test('listing failure blocks abandon and is logged without changing files', async () => {
    // A file where the configured directory should be makes real listing fail.
    fs.mkdirSync(path.join(feature, '.agent'));
    fs.writeFileSync(path.join(feature, '.agent/features'), 'not a directory');
    await openCloseMenu(page, 'Abandon');
    const popup = await worktreePanel(page);
    await popup.getByRole('button', { name: 'Abandon', exact: true }).click();
    await expect(popup.locator('.worktree-error')).toContainText('Unable to verify the retired Feature Note Directory');
    await expect(page.locator('.sidebar-item.worktree-child', { hasText: 'feature' })).toHaveClass(/active/);
    await expect.poll(() => readLogText(userDataDir)).toContain('"failedStep":"legacyCheckoutFiles"');
    expect(readLogText(userDataDir)).toContain('"operation":"abandon"');
    expect(fs.readFileSync(path.join(feature, '.agent/features'), 'utf8')).toBe('not a directory');
    expect(fs.existsSync(path.join(base, '.agent'))).toBe(false);
    expect(git(base, ['branch', '--list', 'feature']).trim()).toContain('feature');
  });

  test('cancel preserves notes and reopening resets discard consent', async () => {
    const rel = '.agent/features/cancel.md';
    writeFeatureNote(feature, rel, 'keep me');
    await openCloseMenu(page, 'Abandon');
    const popup = await worktreePanel(page);
    await popup.getByRole('button', { name: 'Abandon', exact: true }).click();
    await popup.getByLabel('Discard the listed legacy files').check();
    await popup.getByRole('button', { name: 'Cancel', exact: true }).click();
    await modalDismissed(popup);
    expect(fs.readFileSync(path.join(feature, rel), 'utf8')).toBe('keep me');
    expect(fs.existsSync(path.join(base, rel))).toBe(false);
    await openCloseMenu(page, 'Abandon');
    const reopened = await worktreePanel(page);
    await reopened.getByRole('button', { name: 'Abandon', exact: true }).click();
    await expect(reopened.getByLabel('Discard the listed legacy files')).not.toBeChecked();
    await expect(reopened.getByRole('button', { name: 'Abandon', exact: true })).toBeDisabled();
  });

  test('new notes invalidate consent and failed removal keeps child notes', async () => {
    const first = '.agent/features/first.md';
    const second = '.agent/features/second.md';
    // Untracked non-ignored notes also exercise Git's non-force removal guard.
    writeFeatureNote(feature, first, 'first');
    await openCloseMenu(page, 'Abandon');
    const popup = await worktreePanel(page);
    await popup.getByRole('button', { name: 'Abandon', exact: true }).click();
    await popup.getByLabel('Discard the listed legacy files').check();
    writeFeatureNote(feature, second, 'second');
    await popup.getByRole('button', { name: 'Abandon', exact: true }).click();
    await expect(popup).toContainText(second);
    await expect(popup.getByLabel('Discard the listed legacy files')).toBeFocused();
    await expect(popup.getByLabel('Discard the listed legacy files')).not.toBeChecked();
    await popup.getByLabel('Discard the listed legacy files').check();
    await popup.getByRole('button', { name: 'Abandon', exact: true }).click();
    await expect(popup.locator('.worktree-error')).toContainText('untracked files');
    expect(fs.readFileSync(path.join(feature, first), 'utf8')).toBe('first');
    expect(fs.readFileSync(path.join(feature, second), 'utf8')).toBe('second');
    expect(fs.existsSync(path.join(base, '.agent'))).toBe(false);
  });
  test('keeping branch still requires note discard and leaves parent untouched', async () => {
    const rel = '.agent/features/carried.md';
    fs.writeFileSync(path.join(feature, '.gitignore'), '.agent/\n');
    git(feature, ['add', '.gitignore']);
    git(feature, ['commit', '-m', 'ignore notes']);
    writeFeatureNote(feature, rel, 'keep context');
    const before = git(base, ['rev-parse', 'main']).trim();
    await openCloseMenu(page, 'Abandon');
    const popup = await worktreePanel(page);
    await popup.locator('.worktree-checkbox input').uncheck();
    await popup.getByRole('button', { name: 'Abandon', exact: true }).click();
    await popup.getByLabel('Discard the listed legacy files').check();
    await popup.getByRole('button', { name: 'Abandon', exact: true }).click();
    await modalDismissed(popup, 8_000);
    expect(git(base, ['rev-parse', 'main']).trim()).toBe(before);
    expect(git(base, ['branch', '--list', 'feature']).trim()).toContain('feature');
    expect(fs.existsSync(feature)).toBe(false);
    expect(fs.existsSync(path.join(base, rel))).toBe(false);
  });

});
