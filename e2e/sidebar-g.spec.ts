import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IPC } from '../src/shared/ipc-channels';
import { closeTestApp, openAgentFromProject, openAgentTab, projectContents } from './helpers';
import { launchElectron } from './launch-electron';

const shelves = [
  ['Shelf Terminal', 'skill-optimization', 'minor-fixing', 'fix-agent-recovery', 'sidebar-density',
    'review-worktree-merge', 'refactor-ipc', 'verify-autopilot', 'release-notes'],
  ['Market', 'refactor/store-resolution-coordinator'],
];
const pinned = ['Shelf Terminal', 'skill-optimization', 'minor-fixing'];
const locked = ['skill-optimization', 'fix-agent-recovery'];

function seedProjects(userDataDir: string) {
  const projects = shelves.flatMap(([parent, ...children]) => {
    const base = path.join(userDataDir, parent);
    fs.mkdirSync(base);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: base, stdio: 'pipe' });
    git('init', '-b', 'main');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'Initial');
    return [parent, ...children].map((name, i) => {
      const cwd = path.join(userDataDir, name);
      if (i > 0) git('worktree', 'add', '-b', name, cwd);
      return {
        id: name,
        name: parent,
        cwd,
        connection: { type: 'local' },
        maxTabs: 5,
        ...(i > 0 && { parentProjectId: parent, worktreeBranch: name, baseBranch: 'main' }),
        ...(pinned.includes(name) && { pinned: true }),
        ...(locked.includes(name) && { longTermWorktree: true }),
      };
    });
  });
  fs.writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify(projects));
  fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ themeName: 'tokyo-night', sidebarWidth: 299 }));
}

test('shows all four Pin and Lock combinations and fixed worktree activity at 299px and 180px', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-sidebar-g-'));
  seedProjects(userDataDir);
  const app = await launchElectron({
    args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
    env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' },
  });
  try {
    const page = await app.firstWindow();
    const sidebar = page.locator('.sidebar');
    const row = (name: string) => sidebar.getByRole('group', { name, exact: true });
    const dot = (name: string) => row(name).locator('.project-agent-dot');
    const selected = row('minor-fixing');
    const menu = page.getByRole('group', { name: 'Project actions' });
    await expect(sidebar).toHaveCSS('width', '299px');
    const shell = await projectContents(app, page);
    await app.evaluate(({ ipcMain }, channel) => {
      const original = Reflect.get(ipcMain, '_invokeHandlers').get(channel);
      Reflect.set(globalThis, 'sidebarGAgentTabId', null);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, payload) => {
        Reflect.set(globalThis, 'sidebarGAgentTabId', payload.tabId);
        return original(event, payload);
      });
    }, IPC.AGENT_INIT);

    for (const [name, state] of [
      ['Shelf Terminal', 'idle'],
      ['minor-fixing', 'mixed'],
      ['fix-agent-recovery', 'running'],
      ['sidebar-density', 'idle'],
      ['refactor-ipc', 'mixed'],
      ['verify-autopilot', 'running'],
      ['Market', 'idle'],
    ] as const) {
      await row(name).click();
      await openAgentFromProject(page);
      if (name === 'Shelf Terminal' || state === 'mixed') await openAgentTab(page);
      if (state !== 'idle') {
        await shell.evaluate((contents, channel) => {
          contents.send(channel, Reflect.get(globalThis, 'sidebarGAgentTabId'), { state: 'streaming' });
        }, IPC.AGENT_STATUS);
      }
      const indicator = name === 'Shelf Terminal' || name === 'Market'
        ? row(name).locator('.project-agent-rail')
        : dot(name);
      await expect(indicator).toHaveAttribute('data-activity', state);
    }

    await sidebar.getByRole('button', { name: 'Show connected only' }).click();
    await selected.click();
    await expect(selected).toHaveClass(/\bactive\b/);
    await expect(sidebar.locator('.worktree-scan-warning')).toHaveCount(0);
    for (const name of ['skill-optimization', 'minor-fixing', 'fix-agent-recovery', 'sidebar-density']) {
      await expect(row(name).getByRole('img', { name: 'Pinned' })).toHaveCount(Number(pinned.includes(name)));
      await expect(row(name).getByRole('img', { name: 'Long-term worktree' })).toHaveCount(Number(locked.includes(name)));
    }
    await expect(dot('skill-optimization')).not.toHaveAttribute('data-activity');
    await expect(row('sidebar-density').locator('.project-name')).toHaveCSS('font-size', '13px');
    await expect(sidebar.locator('.worktree-child .project-agent-count')).toHaveCount(0);
    await expect(row('Shelf Terminal').locator('.project-agent-count')).toHaveText('2');

    const captureSidebar = async (width: number) => {
      const box = (await sidebar.boundingBox())!;
      const last = (await row('refactor/store-resolution-coordinator').boundingBox())!;
      await page.mouse.move(box.x + box.width + 40, box.y + 10);
      await page.screenshot({
        path: testInfo.outputPath(`sidebar-g-${width}px.png`),
        clip: { ...box, height: last.y + last.height - box.y + 12 },
        animations: 'disabled',
      });
    };
    await captureSidebar(299);
    await selected.click({ button: 'right', position: { x: 92, y: 14 } });
    await expect(menu.getByRole('button', { name: 'Unpin Worktree' })).toBeVisible();
    await expect(menu.getByRole('button', { name: 'Lock Worktree' })).toBeVisible();
    const menuBox = (await menu.boundingBox())!;
    const sidebarBox = (await sidebar.boundingBox())!;
    await page.screenshot({
      path: testInfo.outputPath('sidebar-g-worktree-menu.png'),
      clip: { ...sidebarBox, width: Math.max(sidebarBox.width, menuBox.x + menuBox.width + 8), height: menuBox.y + menuBox.height - sidebarBox.y + 8 },
      animations: 'disabled',
    });
    await page.keyboard.press('Escape');
    await row('Shelf Terminal').click({ button: 'right' });
    await expect(menu.getByRole('button', { name: 'Unpin Project' })).toBeVisible();
    await menu.screenshot({ path: testInfo.outputPath('sidebar-g-project-menu.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');

    const handle = (await page.getByRole('separator', { name: 'Resize Projects' }).boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 20);
    await page.mouse.down();
    await page.mouse.move(180, handle.y + 20);
    await page.mouse.up();
    await expect(sidebar).toHaveCSS('width', '180px');
    await selected.click();
    const dotPositions = await sidebar.locator('.project-agent-dot').evaluateAll(dots => dots.map(element => element.getBoundingClientRect().x));
    expect(new Set(dotPositions).size).toBe(1);
    await expect(row('Shelf Terminal').locator('.project-agent-count')).toBeHidden();
    await captureSidebar(180);
  } finally {
    await closeTestApp(app);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
