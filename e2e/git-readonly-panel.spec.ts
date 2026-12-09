import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { connectToProject, expect, test } from './helpers';
import { IPC } from '../src/shared/ipc-channels';
import type { GitReviewRequest } from '../src/shared/git-review';
import type { Connection } from '../src/shared/types';

test.use({ homeProjectDirectories: false });

function fixture(cwd: string) {
  mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Shelf', '-c', 'user.email=shelf@example.invalid', ...args], { cwd });
  git('init', '-b', 'main');
  writeFileSync(join(cwd, 'tracked.txt'), 'baseline\n');
  git('add', '.');
  git('commit', '-m', 'Initial checkout');
  git('switch', '-c', 'topic');
  writeFileSync(join(cwd, 'topic.txt'), 'topic-only line\n');
  git('add', '.');
  git('commit', '-m', 'Topic commit');
  git('switch', 'main');
  git('merge', '--no-ff', 'topic', '-m', 'Merge topic');
  writeFileSync(join(cwd, 'tracked.txt'), 'staged value\n');
  git('add', '.');
  writeFileSync(join(cwd, 'tracked.txt'), 'working value\n');
  writeFileSync(join(cwd, 'untracked-file-with-a-long-name.txt'), 'new working file\n');
  return git;
}

async function addProject(page: Page, name: string, cwd: string, connection: Connection = { type: 'local' }) {
  return page.evaluate(input => window.shelfApi.project.add(input), { name, cwd, connection, maxTabs: 5 });
}

const select = (page: Page, name: string) => page.getByRole('group', { name, exact: true }).click();
const panelOf = (page: Page) => page.getByRole('complementary', { name: 'Git', exact: true });
const dialogOf = (page: Page) => page.getByRole('dialog', { name: 'Git diff' });

test('Git uses the same compact header, filters and empty state as Notes', async ({ shelfApp: { page, userDataDir } }, testInfo) => {
  const cwd = join(userDataDir, 'clean-repo');
  fixture(cwd)('reset', '--hard', 'HEAD');
  execFileSync('git', ['clean', '-fd'], { cwd });
  await addProject(page, 'Clean repository', cwd);
  await page.reload();
  await select(page, 'Clean repository');

  await page.getByRole('button', { name: 'Notes', exact: true }).click();
  const notes = page.getByRole('complementary', { name: 'Notes', exact: true });
  const notesEmpty = notes.getByText('No notes yet');
  await expect(notesEmpty).toBeVisible();
  const notesFilter = notes.getByRole('button', { name: /^Active\b/ });
  await notes.screenshot({ path: testInfo.outputPath('notes-panel.png') });
  const titleStyle = await notes.getByText('Notes', { exact: true }).evaluate(el => {
    const { fontSize, fontWeight } = getComputedStyle(el);
    return { fontSize, fontWeight };
  });
  const headerHeight = (await notes.locator('.right-panel-header').boundingBox())!.height;
  const filterStyle = await notesFilter.evaluate(el => {
    const { backgroundColor, borderColor, color, fontSize, padding } = getComputedStyle(el);
    return { backgroundColor, borderColor, color, fontSize, padding };
  });
  const emptyStyle = await notesEmpty.evaluate(el => {
    const { color, fontSize, padding, textAlign } = getComputedStyle(el);
    return { color, fontSize, padding, textAlign };
  });

  await page.getByRole('button', { name: 'Git', exact: true }).click();
  const panel = panelOf(page);
  const empty = panel.getByRole('status');
  const changes = panel.getByRole('button', { name: 'Changes' });
  const commits = panel.getByRole('button', { name: 'Commits' });
  await expect(empty).toHaveText('Working tree is clean.');
  await panel.screenshot({ path: testInfo.outputPath('git-panel.png') });
  await expect(panel.getByText('Git', { exact: true })).toHaveCSS('font-size', titleStyle.fontSize);
  await expect(panel.getByText('Git', { exact: true })).toHaveCSS('font-weight', titleStyle.fontWeight);
  expect((await panel.locator('.right-panel-header').boundingBox())!.height).toBe(headerHeight);
  await expect(changes).toHaveAttribute('aria-pressed', 'true');
  await expect(changes).toHaveCSS('font-size', filterStyle.fontSize);
  await expect(changes).toHaveCSS('padding', filterStyle.padding);
  await expect(changes).toHaveCSS('background-color', filterStyle.backgroundColor);
  await expect(changes).toHaveCSS('border-color', filterStyle.borderColor);
  await expect(changes).toHaveCSS('color', filterStyle.color);
  await expect(empty).toHaveCSS('color', emptyStyle.color);
  await expect(empty).toHaveCSS('font-size', emptyStyle.fontSize);
  await expect(empty).toHaveCSS('padding', emptyStyle.padding);
  await expect(empty).toHaveCSS('text-align', emptyStyle.textAlign);

  await panel.getByRole('button', { name: 'Refresh Git' }).press('Enter');
  await expect(empty).toHaveText('Working tree is clean.');
  await commits.press('Space');
  await expect(commits).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('button', { name: /Initial checkout/ })).toBeVisible();
  await changes.press('Enter');
  await expect(changes).toBeFocused();
  await expect(empty).toHaveText('Working tree is clean.');
});

test('Changes compares HEAD to disk and Commits reviews first-parent and initial diffs', async ({ shelfApp: { app, page, userDataDir } }) => {
  const cwd = join(userDataDir, 'review-repo');
  const git = fixture(cwd);
  await addProject(page, 'Review repository', cwd);
  await addProject(page, 'Plain directory', userDataDir);
  await page.reload();
  await select(page, 'Review repository');
  const runtime = await connectToProject(page);
  await page.getByRole('button', { name: 'Git', exact: true }).click();
  const panel = panelOf(page);
  const dialog = dialogOf(page);
  await expect(panel.getByRole('heading')).toHaveText(['Staged', 'Unstaged', 'Untracked']);
  const tracked = panel.getByRole('button', { name: 'tracked.txt M', exact: true });
  await expect(tracked).toHaveCount(2);
  for (const row of await tracked.all()) {
    await row.click();
    await expect(dialog.locator('.git-diff-delete code')).toHaveText('baseline');
    await expect(dialog.locator('.git-diff-add code')).toHaveText('working value');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(row).toBeFocused();
  }

  await tracked.last().click();
  await dialog.getByRole('button', { name: 'Next file' }).click();
  await dialog.getByRole('button', { name: 'Split' }).click();
  await expect(dialog.locator('.git-diff-pair .git-diff-blank')).toHaveCount(1);
  await expect(dialog.locator('.git-diff-add code')).toHaveText('new working file');
  await dialog.getByRole('button', { name: 'Copy path:1' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Copied');
  const filename = 'untracked-file-with-a-long-name.txt';
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`${filename}:1`);
  await dialog.getByRole('button', { name: 'Close Git diff' }).click();
  await expect(runtime.locator('.terminal-container:visible')).toHaveCount(1);

  await panel.getByRole('button', { name: 'Commits' }).click();
  await panel.getByRole('button', { name: /Merge topic/ }).click();
  await panel.getByRole('button', { name: 'topic.txt A' }).click();
  await expect(dialog.locator('.git-diff-add code')).toHaveText('topic-only line');
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: /Initial checkout/ }).click();
  await panel.getByRole('button', { name: 'tracked.txt A' }).click();
  await expect(dialog.locator('.git-diff-add code')).toHaveText('baseline');
  await page.keyboard.press('Escape');
  git('switch', 'topic');
  await panel.getByRole('button', { name: 'Refresh Git' }).click();
  await expect(panel.getByRole('button', { name: /HEAD -> topic/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: /Merge topic/ })).toHaveCount(0);

  await page.setViewportSize({ width: 425, height: 390 });
  await panel.getByRole('button', { name: 'Changes' }).click();
  await panel.getByRole('button', { name: new RegExp(filename) }).click();
  await expect(dialog).toBeVisible();
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(425);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1200, height: 760 });
  await select(page, 'Plain directory');
  await expect(panel.getByRole('status')).toHaveText('This project is outside a Git worktree.');
});

test('loading diff dismisses with Escape and stale file and project responses stay out of the selection', async ({ shelfApp: { app, page, userDataDir } }) => {
  const cwd = join(userDataDir, 'review-repo');
  fixture(cwd);
  const project = await addProject(page, 'Slow repository', cwd);
  await addProject(page, 'Plain directory', userDataDir);
  await page.reload();
  await app.evaluate(({ ipcMain }, { channel, projectId }) => {
    const handlers = Reflect.get(ipcMain, '_invokeHandlers') as Map<string, Parameters<typeof ipcMain.handle>[1]>;
    const original = handlers.get(channel)!;
    const completed = { changes: 0, diff: 0 };
    Reflect.set(ipcMain, 'gitReviewCompleted', completed);
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, id: string, request: GitReviewRequest) => {
      const result = await original(event, id, request);
      if (id === projectId && (request.kind === 'changes' || (request.kind === 'diff' && request.file.path === 'tracked.txt'))) {
        await new Promise(resolve => setTimeout(resolve, 700));
        completed[request.kind]++;
      }
      return result;
    });
  }, { channel: IPC.GIT_REVIEW, projectId: project.id });
  await select(page, 'Slow repository');
  await page.getByRole('button', { name: 'Git', exact: true }).click();
  const panel = panelOf(page);
  const completed = (kind: 'changes' | 'diff') => app.evaluate(({ ipcMain }, kind) =>
    Reflect.get(ipcMain, 'gitReviewCompleted')[kind] as number, kind);
  const tracked = panel.getByRole('button', { name: 'tracked.txt M' }).last();
  const dialog = dialogOf(page);
  await tracked.click();
  await expect(dialog.getByRole('status', { name: '' }).filter({ hasText: 'Loading' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(tracked).toBeFocused();

  await tracked.click();
  await dialog.getByRole('button', { name: 'Next file' }).click();
  await expect(dialog.locator('.git-diff-add code')).toHaveText('new working file');
  await expect.poll(() => completed('diff')).toBe(2);
  await expect(dialog.locator('.git-diff-add code')).toHaveText('new working file');
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: 'Refresh Git' }).click();
  await select(page, 'Plain directory');
  await expect.poll(() => completed('changes')).toBe(2);
  await expect(panel.getByRole('status')).toHaveText('This project is outside a Git worktree.');
  await select(page, 'Slow repository');
  await expect(tracked).toBeVisible();
});

test('Docker project reads its own checkout and bounds the diff before transfer', async ({ shelfApp: { page } }) => {
  test.skip(process.env.SHELF_E2E_GIT_DOCKER !== '1', 'Set SHELF_E2E_GIT_DOCKER=1 with a running Docker daemon');
  const docker = (...args: string[]) => execFileSync('docker', args, { timeout: 30_000 }).toString().trim();
  const container = docker('run', '--rm', '-d', 'golang:1.26-bookworm', 'sleep', '120');
  try {
    docker('exec', container, 'sh', '-c', 'mkdir /review && cd /review && git init -b main && printf "Docker base\\n" > remote.txt && git add . && git -c user.name=Shelf -c user.email=shelf@example.invalid commit -m "Docker root" && printf "Docker working\\n" > remote.txt && head -c 300000 /dev/zero | tr "\\000" x > oversized.txt');
    await addProject(page, 'Docker repository', '/review', { type: 'docker', container });
    await page.reload();
    await select(page, 'Docker repository');
    await page.getByRole('button', { name: 'Git', exact: true }).click();
    const panel = panelOf(page);
    const dialog = dialogOf(page);
    await panel.getByRole('button', { name: 'remote.txt M' }).click();
    await expect(dialog.locator('.git-diff-add code')).toHaveText('Docker working');
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: 'oversized.txt ?' }).click();
    await expect(dialog).toContainText('256 KiB');
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: 'Commits' }).click();
    await panel.getByRole('button', { name: /Docker root/ }).click();
    await panel.getByRole('button', { name: 'remote.txt A' }).click();
    await expect(dialog.locator('.git-diff-add code')).toHaveText('Docker base');
  } finally {
    docker('stop', '-t', '0', container);
  }
});

test('SSH project shows disconnected state and reads over the authenticated connector', async ({ shelfApp: { page } }) => {
  test.skip(process.env.SHELF_E2E_GIT_SSH !== '1' || process.platform === 'win32',
    'Set SHELF_E2E_GIT_SSH=1 on a Unix host with Docker and OpenSSH');
  test.setTimeout(120_000);
  const docker = (...args: string[]) => execFileSync('docker', args, { timeout: 60_000 }).toString().trim();
  const user = 'review';
  const password = 'fixture-password';
  const container = docker('run', '--rm', '-d', '-p', '127.0.0.1::2222',
    '-e', `USER_NAME=${user}`, '-e', `USER_PASSWORD=${password}`, '-e', 'PASSWORD_ACCESS=true', 'linuxserver/openssh-server:latest');
  try {
    docker('exec', container, 'apk', 'add', '--no-cache', 'git');
    const cwd = '/tmp/review worktree';
    docker('exec', '--user', '911', container, 'sh', '-c',
      'mkdir "$1" && cd "$1" && git init -b main && printf "SSH base\\n" > "remote quote.txt" && git add . && git -c user.name=Shelf -c user.email=shelf@example.invalid commit -m "SSH root" && printf "SSH working\\n" > "remote quote.txt"',
      'fixture', cwd);
    const port = Number(docker('port', container, '2222/tcp').split(':').at(-1));
    const connection = { type: 'ssh', host: '127.0.0.1', port, user } as const;
    await addProject(page, 'SSH repository', cwd, connection);
    await page.reload();
    await select(page, 'SSH repository');
    await page.getByRole('button', { name: 'Git', exact: true }).click();
    const panel = panelOf(page);
    await expect(panel.getByRole('status')).toHaveText('Project connection is disconnected.');
    await page.evaluate(({ connection, password }) => window.shelfApi.connector.connect(connection, password), { connection, password });
    await panel.getByRole('button', { name: 'Refresh Git' }).click();
    await panel.getByRole('button', { name: 'remote quote.txt M' }).click();
    const dialog = dialogOf(page);
    await expect(dialog.locator('.git-diff-delete code')).toHaveText('SSH base');
    await expect(dialog.locator('.git-diff-add code')).toHaveText('SSH working');
  } finally {
    docker('stop', '-t', '0', container);
  }
});
