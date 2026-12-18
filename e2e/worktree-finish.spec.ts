import { IPC } from '../src/shared/ipc-channels';
import { DELEGATION } from '../src/shared/agent-delegation';
import { createWorktreeRetentionNote, expectWorktreeRetentionNote } from './fixtures/worktree-note';
import { closeTestApp } from './helpers';
import { connectToProject, openAgentFromProject, worktreePanel, modalDismissed } from './helpers';
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { launchElectron } from './launch-electron';
import { execFileSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';

/**
 * Finish worktree E2E — the user-initiated finish gate (#lifecycle).
 *
 * The worktree child's sidebar right-click menu → "Finish" opens the confirm
 * popup; on approve the renderer runs lock+ff merge-back → teardown → delete
 * branch. Base sits on `main` (topology b), so the ff lands via the base-tree
 * merge --ff-only path. Success = the worktree sub-project disappears.
 */

const BASE_ID = 'wt-finish-base';
const SUB_ID = 'wt-finish-sub';

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@example.com',
  GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@example.com',
};

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, env: GIT_ENV as NodeJS.ProcessEnv }).toString();
}

function makeRepoWithWorktree(): { root: string; base: string; feature: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-wtf-'));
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

function seed(userDataDir: string, base: string, feature: string) {
  const projects = [
    {
      id: BASE_ID, name: 'Finish Base', cwd: base, connection: { type: 'local' }, maxTabs: 5,
      featureNoteDir: 'notes/future',
    },
    {
      id: SUB_ID, name: 'Finish Base', cwd: feature, connection: { type: 'local' }, maxTabs: 5,
      parentProjectId: BASE_ID, worktreeBranch: 'feature', baseBranch: 'main',
      featureNoteDir: '.agent/features',
    },
  ];
  fs.writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify(projects), 'utf-8');
}

function writeFeatureNote(cwd: string, rel: string, body: string) {
  const abs = path.join(cwd, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body, 'utf-8');
}

/** Right-click the worktree child row and click a menu item ("Finish" / "Abandon"). */
async function openCloseMenu(page: Page, item: 'Finish' | 'Abandon') {
  const subItem = page.locator('.sidebar-item.worktree-child', { hasText: 'feature' });
  await subItem.click({ button: 'right' });
  await page.locator('.context-menu').waitFor({ state: 'visible', timeout: 5_000 });
  await page.locator('.context-menu-item', { hasText: item }).click();
}

test.describe('finish worktree gate', () => {
  let userDataDir: string;
  let root: string;
  let base: string;
  let feature: string;
  let app: ElectronApplication;
  let page: Page;

  test.beforeEach(async ({}, testInfo) => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-wtf-ud-'));
    ({ root, base, feature } = makeRepoWithWorktree());
    seed(userDataDir, base, feature);
    if (testInfo.title.includes('unconfigured')) {
      const configPath = path.join(userDataDir, 'projects.json');
      const projects = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      delete projects[1].featureNoteDir;
      fs.writeFileSync(configPath, JSON.stringify(projects));
    }
    app = await launchElectron({
      args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
      env: { ...process.env, HOME: userDataDir, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } as Record<string, string>,
    });
    page = await app.firstWindow();
    await page.waitForSelector('.app', { timeout: 10_000 });
  });

  test.afterEach(async () => {
    await app.close().catch(() => {});
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('Escape cancels an idle finish gate without merging or removing the worktree', async () => {
    const baseTip = git(base, ['rev-parse', 'HEAD']).trim();
    await openCloseMenu(page, 'Finish');
    let gate = await worktreePanel(page, '.worktree-close-dialog');
    await expect(gate).toBeVisible();
    await expect(gate.page().getByRole('dialog', { name: 'Finish Worktree' })).toHaveClass(/\bshelf-modal-surface\b/);
    await gate.page().keyboard.press('Escape').catch(error => { if (!gate.page().isClosed()) throw error; });
    await modalDismissed(gate);

    await openCloseMenu(page, 'Finish');
    gate = await worktreePanel(page, '.worktree-close-dialog');
    await expect(gate).toBeFocused();
    const bounds = (await gate.locator('.project-requester').boundingBox())!;
    await gate.page().mouse.move(bounds.x + 20, bounds.y + bounds.height / 2);
    await gate.page().mouse.down();
    await gate.page().mouse.move(2, 2, { steps: 5 });
    await gate.page().mouse.up();
    await expect(gate).toBeVisible();
    await gate.page().mouse.click(2, 2).catch(error => { if (!gate.page().isClosed()) throw error; });
    await modalDismissed(gate);

    expect(git(base, ['rev-parse', 'HEAD']).trim()).toBe(baseTip);
    expect(fs.existsSync(feature)).toBe(true);
    await expect(page.locator('.sidebar-item.worktree-child')).toBeVisible();
  });

  test('approve fast-forwards base, removes the worktree, deletes the branch', async () => {
    const featureTip = git(feature, ['rev-parse', 'HEAD']).trim();

    const note = await createWorktreeRetentionNote(page, SUB_ID);
    await openCloseMenu(page, 'Finish');

    const popup = await worktreePanel(page);
    await expect(popup).toBeVisible({ timeout: 5_000 });
    await expect(popup).toContainText('feature');
    await expect(popup.getByLabel('Only merge')).not.toBeChecked();
    await popup.locator('.conn-btn-next').click();
    await modalDismissed(popup, 8_000);

    // The worktree sub-project disappeared (success = disappearance).
    await expect(page.locator('.sidebar-item.worktree-child', { hasText: 'feature' })).toHaveCount(0, { timeout: 8_000 });
    await expect(page.locator('.sidebar-item.active', { hasText: 'Finish Base' })).toHaveCount(1);
    const banner = page.locator('.project-notice-banner');
    await expect(banner).toContainText('Merged feature → main and closed the worktree');
    await expect(banner).toHaveAttribute('data-severity', 'success');
    await banner.locator('.project-notice-dismiss').click();
    await expect(banner).toHaveCount(0);
    // base `main` fast-forwarded to the feature tip.
    expect(git(base, ['rev-parse', 'main']).trim()).toBe(featureTip);
    // The worktree dir is gone and the branch was deleted.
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

  for (const operation of ['Finish', 'Abandon'] as const) {
    test(`${operation} preserves a clean commit added while awaiting confirmation`, async ({}, info) => {
      await page.locator('.sidebar-item.worktree-child').click();
      await openAgentFromProject(page);
      const gate = await app.evaluateHandle(({ ipcMain }, { prepare, confirm }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
        const original = handlers.get(prepare)!;
        const state = { entered: false, release: () => {} };
        ipcMain.removeHandler(prepare);
        ipcMain.handle(prepare, (event, request) => request.discard ? original(event, request) : false);
        ipcMain.removeHandler(confirm);
        ipcMain.handle(confirm, async () => {
          state.entered = true;
          await new Promise<void>(resolve => { state.release = resolve; });
          return true;
        });
        return state;
      }, { prepare: DELEGATION.IPC.PREPARE_CLOSE, confirm: IPC.DIALOG_CONFIRM });

      const original = git(feature, ['rev-parse', 'HEAD']).trim();
      await openCloseMenu(page, operation);
      const popup = await worktreePanel(page);
      await popup.getByRole('button', { name: operation, exact: true }).click();
      await expect.poll(() => gate.evaluate(state => state.entered), { timeout: 15_000 }).toBe(true);
      let advanced: string;
      try {
        git(feature, ['commit', '--allow-empty', '-m', 'Commit during confirmation']);
        advanced = git(feature, ['rev-parse', 'HEAD']).trim();
        expect(git(feature, ['status', '--porcelain'])).toBe('');
      } finally {
        await gate.evaluate(state => state.release());
        await gate.dispose();
      }
      expect(advanced).not.toBe(original);
      await expect(popup.locator('.worktree-error')).toContainText('Worktree source changed', { timeout: 3000 });
      await popup.screenshot({ path: info.outputPath(`${operation.toLowerCase()}-source-changed.png`) });
      expect(git(feature, ['rev-parse', 'HEAD']).trim()).toBe(advanced);
      expect(git(base, ['rev-parse', 'refs/heads/feature']).trim()).toBe(advanced);
      if (operation === 'Finish') expect(git(base, ['rev-parse', 'main']).trim()).toBe(original);
    });
  }

  test('long-term child forces merge-only and is removed with its parent', async ({}, info) => {
    const child = page.locator('.sidebar-item.worktree-child');
    const pin = child.getByRole('img', { name: 'Long-term worktree' });
    await expect(pin).toHaveCount(0);
    for (const enable of [true, false, true]) {
      await child.click({ button: 'right' });
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      const setting = page.getByRole('checkbox', { name: 'Long-term worktree' });
      await expect(setting).toBeChecked({ checked: !enable });
      const labelGap = await setting.evaluate(input => {
        const text = document.createRange();
        text.selectNodeContents(input.parentElement!);
        text.setStartAfter(input);
        return text.getBoundingClientRect().left - input.getBoundingClientRect().right;
      });
      expect(labelGap).toBeGreaterThanOrEqual(6);
      await setting.setChecked(enable);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(setting).toHaveCount(0);
      if (enable) await expect(pin).toBeVisible();
      else await expect(pin).toHaveCount(0);
    }
    await page.reload();
    await child.click({ button: 'right' });
    await expect(page.getByRole('button', { name: 'Abandon' })).toBeDisabled();
    await page.getByRole('button', { name: 'Finish', exact: true }).click();
    const popup = await worktreePanel(page);
    await expect(popup.getByLabel('Only merge')).toBeChecked();
    await expect(popup.getByLabel('Only merge')).toBeDisabled();
    await popup.getByRole('button', { name: 'Finish', exact: true }).click();
    await modalDismissed(popup, 8_000);
    await expect(page.locator('.project-notice-banner')).toContainText('Merged feature → main');
    expect(git(base, ['rev-parse', 'main'])).toBe(git(feature, ['rev-parse', 'HEAD']));
    await expect(page.evaluate(id => window.shelfApi.project.delete(id), SUB_ID)).rejects.toThrow(/Long-term worktree/);
    const remove = await page.evaluate(async id => window.shelfApi.git.worktreeRemove(id, await window.shelfApi.worktree.source(id)), SUB_ID);
    expect(remove.ok).toBe(false);
    await page.locator('.sidebar-item:not(.worktree-child)', { hasText: 'Finish Base' }).click({ button: 'right' });
    await page.locator('.context-menu').getByRole('button', { name: 'Remove', exact: true }).click();
    const removeDialog = page.getByRole('dialog', { name: 'Remove Project' });
    await expect(removeDialog.getByText(/Preserve legacy notes and attachments/)).toBeVisible();
    await removeDialog.screenshot({ path: info.outputPath('keep-checkout-legacy-files.png') });
    await removeDialog.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(child).toHaveCount(0);
    expect(await page.evaluate(() => window.shelfApi.project.getAll())).toHaveLength(0);
    expect(fs.existsSync(feature)).toBe(true);
  });

  test('checking Only merge only merges and preserves the worktree environment', async () => {
    const rel = '.agent/features/carried.md';
    const body = '# Keep this note in the worktree\n';
    fs.writeFileSync(path.join(feature, '.gitignore'), '.agent/features/\n', 'utf-8');
    git(feature, ['add', '.gitignore']);
    git(feature, ['commit', '-m', 'ignore feature notes']);
    writeFeatureNote(feature, rel, body);
    const featureTip = git(feature, ['rev-parse', 'HEAD']).trim();

    const child = page.locator('.sidebar-item.worktree-child', { hasText: 'feature' });
    await child.click();
    const runtime = await connectToProject(page);
    await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1);
    const terminal = await runtime.locator('.terminal-container:visible').elementHandle();
    await runtime.locator('.tab-add').click({ button: 'right' });
    await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Claude', exact: true }).click();
    const textarea = runtime.locator('.agent-textarea:visible');
    await expect(textarea).toBeVisible({ timeout: 5_000 });
    await textarea.fill('merge-only-conversation');
    await textarea.press('Enter');
    await expect(runtime.locator('.agent-msg-reply:visible')).toContainText('merge-only-conversation');
    const tabLabels = await runtime.locator('.tab-bar .tab-label').allTextContents();

    await openCloseMenu(page, 'Finish');

    const popup = await worktreePanel(page);
    await expect(popup).toBeVisible({ timeout: 5_000 });
    await popup.locator('.worktree-checkbox input[type="checkbox"]').check();
    await popup.locator('.conn-btn-next').click();
    await modalDismissed(popup, 8_000);

    await expect(child).toHaveClass(/active/);
    await expect(page.locator('.project-notice-banner > span')).toHaveText('Merged feature → main');
    await expect(runtime.locator('.tab-bar .tab-label')).toHaveText(tabLabels);
    await expect(runtime.locator('.agent-msg-reply:visible')).toContainText('merge-only-conversation');
    await expect(textarea).toBeVisible();
    expect(git(base, ['rev-parse', 'main']).trim()).toBe(featureTip);
    expect(fs.existsSync(feature)).toBe(true);
    expect(git(base, ['branch', '--list', 'feature']).trim()).toContain('feature');
    expect(fs.readFileSync(path.join(feature, rel), 'utf-8')).toBe(body);
    expect(fs.existsSync(path.join(base, rel))).toBe(false);
    // The terminal view is retained, rather than disposed and recreated.
    await runtime.locator('.tab-bar .tab').first().click();
    await expect(runtime.locator('.terminal-container:visible')).toBeVisible();
    expect(await terminal!.evaluate((element) => element.isConnected)).toBe(true);
    expect(git(feature, ['status', '--porcelain']).trim()).toBe('');
  });

  test('merge-only keeps the current focus when finishing a background worktree', async () => {
    const featureTip = git(feature, ['rev-parse', 'HEAD']).trim();
    const baseProject = page.locator('.sidebar-item', { hasText: 'Finish Base' }).first();
    await baseProject.click();
    await openCloseMenu(page, 'Finish');
    const popup = await worktreePanel(page);
    await expect(popup).toBeVisible();
    // Opening a sidebar context menu focuses its owner. Switch project using
    // the existing keyboard shortcut while the gate remains open.
    await popup.page().keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+ArrowUp`);
    await expect(baseProject).toHaveClass(/active/);
    await popup.locator('.worktree-checkbox input[type="checkbox"]').check();
    await popup.locator('.conn-btn-next').click();
    await modalDismissed(popup, 8_000);
    await expect(baseProject).toHaveClass(/active/);
    await expect(page.locator('.sidebar-item.worktree-child', { hasText: 'feature' })).toHaveCount(1);
    expect(git(base, ['rev-parse', 'main']).trim()).toBe(featureTip);
    expect(fs.existsSync(feature)).toBe(true);
    await page.locator('.sidebar-item.worktree-child', { hasText: 'feature' }).click();
    await expect(page.locator('.connect-prompt')).toBeVisible();
    await expect(page.locator('.project-notice-banner > span')).toHaveText('Merged feature → main');
  });

  for (const retry of ['merge-only', 'remove-note'] as const) {
    test(`remaining notes block before merge; retry with ${retry}`, async () => {
      const rel = retry === 'merge-only' ? '.agent/features/attachments/sketch.html' : '.agent/features/carried.md';
      fs.writeFileSync(path.join(feature, '.gitignore'), '.agent/\n');
      git(feature, ['add', '.gitignore']);
      git(feature, ['commit', '-m', 'ignore notes']);
      writeFeatureNote(feature, rel, '---\nstatus: pending\n---\nKeep context');
      const before = git(base, ['rev-parse', 'main']).trim();
      const tip = git(feature, ['rev-parse', 'HEAD']).trim();
      expect(git(feature, ['status', '--porcelain']).trim()).toBe('');
      await openCloseMenu(page, 'Finish');
      const popup = await worktreePanel(page);
      await popup.getByRole('button', { name: 'Finish', exact: true }).click();
      await expect(popup.locator('.worktree-error')).toContainText(rel);
      await expect(popup.locator('.worktree-error')).toContainText('No merge or cleanup');
      await expect(popup.getByRole('button', { name: 'Send to agent' })).toBeDisabled();
      expect(git(base, ['rev-parse', 'main']).trim()).toBe(before);
      expect(fs.existsSync(path.join(feature, rel))).toBe(true);
      expect(fs.existsSync(path.join(base, rel))).toBe(false);
      expect(git(base, ['branch', '--list', 'feature']).trim()).toContain('feature');
      await expect(page.locator('.sidebar-item.worktree-child')).toHaveCount(1);
      if (retry === 'merge-only') {
        await popup.getByLabel('Only merge').check();
        await expect(popup.locator('.worktree-error')).toHaveCount(0);
      } else {
        fs.unlinkSync(path.join(feature, rel));
      }
      await popup.getByRole('button', { name: 'Finish', exact: true }).click();
      await modalDismissed(popup, 8_000);
      expect(git(base, ['rev-parse', 'main']).trim()).toBe(tip);
      expect(fs.existsSync(feature)).toBe(retry === 'merge-only');
    });
  }

  test('note listing failure blocks cleanup but allows Only merge', async () => {
    fs.writeFileSync(path.join(feature, '.gitignore'), '.agent/\n');
    git(feature, ['add', '.gitignore']);
    git(feature, ['commit', '-m', 'ignore notes']);
    fs.mkdirSync(path.join(feature, '.agent'));
    fs.writeFileSync(path.join(feature, '.agent/features'), 'not a directory');
    const before = git(base, ['rev-parse', 'main']).trim();
    await openCloseMenu(page, 'Finish');
    const popup = await worktreePanel(page);
    await popup.getByRole('button', { name: 'Finish', exact: true }).click();
    await expect(popup.locator('.worktree-error')).toContainText('Unable to verify the retired Feature Note Directory');
    expect(git(base, ['rev-parse', 'main']).trim()).toBe(before);
    expect(fs.existsSync(feature)).toBe(true);
    await popup.getByLabel('Only merge').check();
    await popup.getByRole('button', { name: 'Finish', exact: true }).click();
    await modalDismissed(popup, 8_000);
    expect(git(base, ['rev-parse', 'main']).trim()).toBe(git(feature, ['rev-parse', 'HEAD']).trim());
  });

  for (const variant of ['tracked', 'unconfigured'] as const) {
    test(`finish accepts ${variant} note scope`, async () => {
      fs.writeFileSync(path.join(feature, '.gitignore'), '.agent/\n');
      git(feature, ['add', '.gitignore']);
      git(feature, ['commit', '-m', 'ignore notes']);
      const rel = '.agent/features/reference.md';
      writeFeatureNote(feature, rel, 'context');
      if (variant === 'tracked') {
        git(feature, ['add', '-f', rel]);
        git(feature, ['commit', '-m', 'track reference']);
      }
      await openCloseMenu(page, 'Finish');
      const popup = await worktreePanel(page);
      await popup.getByRole('button', { name: 'Finish', exact: true }).click();
      await modalDismissed(popup, 8_000);
      expect(fs.existsSync(feature)).toBe(false);
    });
  }

  test('long finish errors scroll without hiding the footer in a short window', async () => {
    await page.setViewportSize({ width: 800, height: 500 });
    for (let i = 0; i < 70; i++) {
      fs.writeFileSync(path.join(feature, `untracked-${String(i).padStart(3, '0')}-${'x'.repeat(120)}.txt`), 'keep');
    }
    await openCloseMenu(page, 'Finish');
    const popup = await worktreePanel(page);
    await popup.getByLabel('Only merge').check();
    await popup.locator('.project-edit-footer').getByRole('button', { name: 'Finish', exact: true }).click();
    await expect(popup.locator('.worktree-error')).toContainText('untracked-069', { timeout: 8000 });
    const body = popup.locator('.worktree-gate-body');
    const cancel = popup.locator('.project-edit-footer').getByRole('button', { name: 'Cancel', exact: true });
    const finish = popup.locator('.project-edit-footer').getByRole('button', { name: 'Finish', exact: true });
    await expect(cancel).toBeInViewport();
    await expect(finish).toBeInViewport();
    await expect.poll(() => body.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true);
    await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(popup.getByRole('button', { name: 'Send to agent' })).toBeInViewport();
    await expect(cancel).toBeInViewport();
    await cancel.click();
    await expect(popup).toHaveCount(0);
    expect(fs.existsSync(feature)).toBe(true);
  });

  test('cancel merges nothing and keeps the worktree', async () => {
    const mainBefore = git(base, ['rev-parse', 'main']).trim();

    await openCloseMenu(page, 'Finish');

    const popup = await worktreePanel(page);
    await expect(popup).toBeVisible({ timeout: 5_000 });
    await popup.locator('.conn-btn-cancel').click();
    await modalDismissed(popup, 5_000);

    // Nothing merged/removed.
    expect(git(base, ['rev-parse', 'main']).trim()).toBe(mainBefore);
    expect(fs.existsSync(feature)).toBe(true);
    await expect(page.locator('.sidebar-item.worktree-child', { hasText: 'feature' })).toHaveCount(1);
  });

  for (const onlyMerge of [false, true]) {
    test(`modified tracked file blocks finish (onlyMerge=${onlyMerge})`, async () => {
      const mainBefore = git(base, ['rev-parse', 'main']).trim();
      fs.writeFileSync(path.join(feature, 'f.txt'), 'uncommitted edit');

      await openCloseMenu(page, 'Finish');

      const popup = await worktreePanel(page);
      await expect(popup).toBeVisible({ timeout: 5_000 });
      if (onlyMerge) await popup.getByLabel('Only merge').check();
      await popup.locator('.conn-btn-next').click();

      const err = popup.locator('.worktree-error');
      await expect(err).toContainText('git status --porcelain', { timeout: 8_000 });
      await expect(err).toContainText('f.txt');
      expect(git(base, ['rev-parse', 'main']).trim()).toBe(mainBefore);
      expect(fs.existsSync(feature)).toBe(true);
      expect(fs.readFileSync(path.join(feature, 'f.txt'), 'utf-8')).toBe('uncommitted edit');
      await expect(page.locator('.sidebar-item.worktree-child', { hasText: 'feature' })).toHaveCount(1);
      await expect(page.locator('.project-notice-banner')).toHaveCount(0);
    });

    test(`untracked file blocks finish (onlyMerge=${onlyMerge})`, async () => {
      const mainBefore = git(base, ['rev-parse', 'main']).trim();
      fs.writeFileSync(path.join(feature, 'scratch.txt'), 'keep me');

      await openCloseMenu(page, 'Finish');

      const popup = await worktreePanel(page);
      await expect(popup).toBeVisible({ timeout: 5_000 });
      if (onlyMerge) await popup.getByLabel('Only merge').check();
      await popup.locator('.conn-btn-next').click();

      const err = popup.locator('.worktree-error');
      await expect(err).toContainText('git status --porcelain', { timeout: 8_000 });
      await expect(err).toContainText('scratch.txt');
      expect(git(base, ['rev-parse', 'main']).trim()).toBe(mainBefore);
      expect(fs.existsSync(feature)).toBe(true);
      expect(fs.readFileSync(path.join(feature, 'scratch.txt'), 'utf-8')).toBe('keep me');
      await expect(page.locator('.sidebar-item.worktree-child', { hasText: 'feature' })).toHaveCount(1);
      await expect(page.locator('.project-notice-banner')).toHaveCount(0);
    });

  }

  test('worktree agent proposal opens the Finish gate without merging', async () => {
    await page.locator('.sidebar-item.worktree-child', { hasText: 'feature' }).click();
    const runtime = await connectToProject(page);
    await runtime.locator('.tab-add').click({ button: 'right' });
    await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Claude', exact: true }).click();
    const textarea = runtime.locator('.agent-textarea:visible');
    await expect(textarea).toBeVisible({ timeout: 5_000 });
    await textarea.fill('delay:800|worktree_finish');
    await textarea.press('Enter');

    const baseProject = page.locator('.sidebar-item', { hasText: 'Finish Base' }).first();
    const childProject = page.locator('.sidebar-item.worktree-child', { hasText: 'feature' });
    await baseProject.click();
    await expect(baseProject).toHaveClass(/active/);

    const popup = await worktreePanel(page);
    await expect(popup).toBeVisible({ timeout: 8_000 });
    await expect(childProject).toHaveClass(/active/);
    await expect(popup.locator('.project-requester')).toHaveText('Requested by: feature');
    await popup.locator('.conn-btn-cancel').click();
    await expect(childProject).toHaveClass(/active/);
    expect(fs.existsSync(feature)).toBe(true);
  });

  test('agent-proposed Finish merges a long-term child only after confirmation and keeps it open', async () => {
    const child = page.locator('.sidebar-item.worktree-child');
    await child.click({ button: 'right' });
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Long-term worktree' }).check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'Long-term worktree' })).toHaveCount(0);
    await child.click();
    const runtime = await connectToProject(page);
    await runtime.locator('.tab-add').click({ button: 'right' });
    await runtime.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Claude', exact: true }).click();
    const input = runtime.locator('.agent-textarea:visible');
    const targetBefore = git(base, ['rev-parse', 'main']);
    const source = git(feature, ['rev-parse', 'HEAD']);
    await input.fill('worktree_finish');
    await input.press('Enter');
    const gate = await worktreePanel(page);
    await expect(gate.getByLabel('Only merge')).toBeChecked();
    await expect(gate.getByLabel('Only merge')).toBeDisabled();
    await expect(runtime.locator('.agent-msg-reply:visible')).toContainText('Only merge locked on');
    expect(git(base, ['rev-parse', 'main'])).toBe(targetBefore);
    await gate.getByRole('button', { name: 'Finish', exact: true }).click();
    await modalDismissed(gate, 8_000);
    await expect(page.locator('.project-notice-banner')).toContainText('Merged feature → main');
    expect(git(base, ['rev-parse', 'main'])).toBe(source);
    expect(git(feature, ['branch', '--show-current']).trim()).toBe('feature');
    await expect(child).toHaveClass(/active/);
    await expect(input).toBeVisible();
  });
});
