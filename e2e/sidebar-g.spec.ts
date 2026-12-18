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

function seedProjects(userDataDir: string, reference = false) {
  const groups = reference ? [['Shelf Terminal', 'skill-optimization', 'minor-fixing'], ['Market']] : shelves;
  const pinnedProjects = reference ? [] : pinned;
  const lockedProjects = reference ? ['skill-optimization', 'minor-fixing'] : locked;
  const projects = groups.flatMap(([parent, ...children]) => {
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
        ...(pinnedProjects.includes(name) && { pinned: true }),
        ...(lockedProjects.includes(name) && { longTermWorktree: true }),
      };
    });
  });
  fs.writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify(projects));
  fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({
    themeName: 'tokyo-night',
    sidebarWidth: reference ? 245 : 299,
  }));
}

test('aligns G3 tree locks, pins and activity at 299px and 180px', async ({}, testInfo) => {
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

    const verifyGeometry = async () => {
      const dots = await sidebar.locator('.project-agent-dot').evaluateAll(elements => elements.map(el => el.getBoundingClientRect().x));
      expect(new Set(dots).size).toBe(1);
      const pins = await sidebar.locator('.worktree-child .project-pin-icon').evaluateAll(elements => elements.map(el => el.getBoundingClientRect().x));
      expect(pins).toHaveLength(2);
      expect(new Set(pins).size).toBe(1);
      for (const name of locked) {
        const geometry = await row(name).evaluate(el => {
          const item = el.getBoundingClientRect();
          const lock = el.querySelector('.worktree-long-term-icon')!;
          const icon = lock.getBoundingClientRect();
          const svg = lock.querySelector('svg')!.getBoundingClientRect();
          return {
            width: svg.width,
            height: svg.height,
            svgCentered: svg.x + svg.width / 2 === icon.x + icon.width / 2
              && svg.y + svg.height / 2 === icon.y + icon.height / 2,
            x: icon.x + icon.width / 2 - item.x,
            y: icon.y + icon.height / 2 - item.y,
            elbow: getComputedStyle(el, '::after').display,
            mask: getComputedStyle(lock).backgroundColor === getComputedStyle(el.closest('.sidebar')!).backgroundColor,
          };
        });
        expect(geometry).toEqual({
          width: 11, height: 11, svgCentered: true, x: 20, y: 14, elbow: 'none', mask: true,
        });
      }
      expect(await selected.evaluate(el => {
        const elbow = getComputedStyle(el, '::after');
        const selection = getComputedStyle(el.querySelector('.project-name-group')!, '::before');
        return [elbow.left, elbow.top, elbow.width, selection.left];
      })).toEqual(['20px', '14px', '7px', '30px']);
    };
    const captureSidebar = async (width: number, suffix = '') => {
      const box = (await sidebar.boundingBox())!;
      const last = (await row('refactor/store-resolution-coordinator').boundingBox())!;
      await page.mouse.move(box.x + box.width + 40, box.y + 10);
      await page.screenshot({
        path: testInfo.outputPath(`sidebar-g-${width}px${suffix}.png`),
        clip: { ...box, height: last.y + last.height - box.y + 12 },
        animations: 'disabled',
      });
    };
    const captureCombinedState = async (width: number) => {
      const pin = selected.getByRole('img', { name: 'Pinned' });
      const lock = selected.getByRole('img', { name: 'Long-term worktree' });
      const pinX = (await pin.boundingBox())!.x;
      const dotX = (await dot('minor-fixing').boundingBox())!.x;
      await selected.click({ button: 'right' });
      await menu.getByRole('button', { name: 'Lock Worktree' }).click();
      await expect(lock).toBeVisible();
      await expect(dot('minor-fixing')).toHaveAttribute('data-activity', 'mixed');
      expect((await pin.boundingBox())!.x).toBe(pinX);
      expect((await dot('minor-fixing').boundingBox())!.x).toBe(dotX);
      expect(await selected.evaluate(el => getComputedStyle(el, '::after').display)).toBe('none');
      await captureSidebar(width, '-pin-lock-mixed');
      await selected.click({ button: 'right' });
      await expect(menu.getByRole('button', { name: 'Abandon' })).toBeDisabled();
      await menu.getByRole('button', { name: 'Unlock Worktree' }).click();
      await expect(lock).toHaveCount(0);
    };
    await verifyGeometry();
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
    await captureCombinedState(299);

    const handle = (await page.getByRole('separator', { name: 'Resize Projects' }).boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 20);
    await page.mouse.down();
    await page.mouse.move(180, handle.y + 20);
    await page.mouse.up();
    await expect(sidebar).toHaveCSS('width', '180px');
    await selected.click();
    await verifyGeometry();
    await expect(row('Shelf Terminal').locator('.project-agent-count')).toBeHidden();
    await captureSidebar(180);
    await captureCombinedState(180);
  } finally {
    await closeTestApp(app);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('shows adjacent unpinned long-term worktrees at 245px', async ({}, testInfo) => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-sidebar-g-reference-'));
  seedProjects(userDataDir, true);
  const app = await launchElectron({
    args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
    env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' },
  });
  try {
    const page = await app.firstWindow();
    const sidebar = page.locator('.sidebar');
    const parent = sidebar.getByRole('group', { name: 'Shelf Terminal', exact: true });
    await expect(sidebar).toHaveCSS('width', '245px');
    await parent.click();
    const runtime = await openAgentFromProject(page);
    await openAgentTab(runtime);
    await expect(parent).toHaveClass(/\bactive\b/);
    await expect(parent.locator('.project-agent-count')).toHaveText('2');
    for (const name of ['skill-optimization', 'minor-fixing']) {
      const row = sidebar.getByRole('group', { name, exact: true });
      await expect(row).not.toHaveClass(/\bactive\b/);
      await expect(row.getByRole('img', { name: 'Pinned' })).toHaveCount(0);
      await expect(row.getByRole('img', { name: 'Long-term worktree' })).toBeVisible();
    }
    const box = (await sidebar.boundingBox())!;
    const nextProject = (await sidebar.getByRole('group', { name: 'Market', exact: true }).boundingBox())!;
    await page.mouse.move(box.x + box.width + 40, box.y + 10);
    await page.screenshot({
      path: testInfo.outputPath('sidebar-g-245px-adjacent-locks.png'),
      clip: { ...box, height: nextProject.y + nextProject.height - box.y },
      animations: 'disabled',
    });
  } finally {
    await closeTestApp(app);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
