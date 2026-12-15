import {
  test,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { launchElectron } from './launch-electron';
import fs from 'fs';
import os from 'os';
import path from 'path';

const longProjectName = 'Bravo with a project name that extends beyond the Sidebar width';

function seedProjects(userDataDir: string) {
  const cwd = (name: string) => {
    const dir = path.join(userDataDir, name);
    fs.mkdirSync(dir);
    return dir;
  };
  const project = (id: string, name: string) => ({
    id,
    name,
    cwd: cwd(id),
    connection: { type: 'local' },
    maxTabs: 5,
  });

  fs.writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify([
    project('search-alpha', 'Alpha'),
    {
      ...project('search-child', 'Hidden Child Name'),
      parentProjectId: 'search-alpha',
      worktreeBranch: 'feature/project-search',
      baseBranch: 'main',
    },
    project('search-alpine', 'Alpine'),
    project('search-bravo', longProjectName),
  ]), 'utf-8');
}

test.describe('sidebar project names', () => {
  let userDataDir: string;
  let app: ElectronApplication;
  let page: Page;

  test.beforeEach(async () => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-project-search-e2e-'));
    seedProjects(userDataDir);
    app = await launchElectron({
      args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
      env: { ...process.env, SHELF_TEST_MODE: '1', NODE_ENV: 'test' } as Record<string, string>,
    });
    page = await app.firstWindow();
    await page.waitForSelector('.app', { timeout: 10_000 });
  });

  test.afterEach(async () => {
    await app.close().catch(() => {});
    fs.rmSync(userDataDir, { recursive: true, force: true });
  });

  test('exposes the full displayed name when it is truncated', async () => {
    const label = page.locator('.sidebar-item .project-name', { hasText: longProjectName });
    await expect(label).toBeVisible();
    expect(await label.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    await expect(label).toHaveAttribute('title', longProjectName);
  });
});
