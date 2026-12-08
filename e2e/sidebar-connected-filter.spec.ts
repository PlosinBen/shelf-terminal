import {
  test,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { launchElectron } from './launch-electron';
import { connectToProject, projectContents, openAgentTab, shelfModalPage, stubLocalFonts } from './helpers';
import { IPC } from '../src/shared/ipc-channels';
import fs from 'fs';
import os from 'os';
import path from 'path';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

const PROJECTS = {
  parent: 'filter-parent',
  child: 'filter-child',
  connected: 'filter-connected',
  disconnected: 'filter-disconnected',
  hiddenParent: 'filter-hidden-parent',
  hiddenChild: 'filter-hidden-child',
} as const;

function seedProjects(userDataDir: string) {
  const cwd = (name: string) => {
    const dir = path.join(userDataDir, name);
    fs.mkdirSync(dir);
    return dir;
  };
  const localProject = (id: string, name: string) => ({
    id,
    name,
    cwd: cwd(id),
    connection: { type: 'local' },
    maxTabs: 5,
  });

  const projects = [
    localProject(PROJECTS.parent, 'Alpha'),
    {
      ...localProject(PROJECTS.child, 'Alpha'),
      parentProjectId: PROJECTS.parent,
      worktreeBranch: 'feature/connected-child',
      baseBranch: 'main',
      longTermWorktree: true,
    },
    localProject(PROJECTS.connected, 'Bravo'),
    localProject(PROJECTS.disconnected, 'Charlie'),
    localProject(PROJECTS.hiddenParent, 'Delta'),
    {
      ...localProject(PROJECTS.hiddenChild, 'Delta'),
      parentProjectId: PROJECTS.hiddenParent,
      worktreeBranch: null,
      baseBranch: 'main',
    },
    ...['first', 'second'].map((suffix) => ({
      ...localProject(`filter-orphan-${suffix}`, 'Orphan'),
      parentProjectId: 'missing-parent',
      worktreeBranch: `orphan/${suffix}`,
      baseBranch: 'main',
    })),
  ];
  fs.writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify(projects), 'utf-8');
  fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ themeName: 'tokyo-night' }), 'utf-8');
}

async function connectProject(page: Page, label: string) {
  await page.locator('.sidebar-item', { hasText: label }).click();
  const prompt = page.locator('.connect-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });
  const runtime = await connectToProject(page);
  await expect(page.locator('.sidebar-item.active')).toHaveAttribute('data-open', 'true', { timeout: 8_000 });
  return runtime;
}

test.describe('sidebar connected-only filter', () => {
  let userDataDir: string;
  let app: ElectronApplication;
  let page: Page;

  test.beforeEach(async () => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-filter-e2e-'));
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

  for (const label of ['Alpha', 'feature/connected-child']) {
    test(`pointer menu dismissal leaves ${label} selected without row focus`, async ({}, testInfo) => {
      const row = page.getByRole('group', { name: label, exact: true });
      const menu = page.getByRole('group', { name: 'Project actions' });
      const prompt = page.locator('.connect-prompt');
      await row.click();
      await prompt.focus();

      await row.click({ button: 'right' });
      await expect(menu).toBeVisible();
      await expect(row).toHaveClass(/\bactive\b/);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      const screenshot = testInfo.outputPath('pointer-menu-after-escape.png');
      await page.locator('.sidebar').screenshot({ path: screenshot });
      await testInfo.attach('Projects after right-click and Escape', { path: screenshot, contentType: 'image/png' });
      expect.soft(await row.evaluate(element => ({
        focused: document.activeElement === element,
        focusVisible: element.matches(':focus-visible'),
        hovered: element.matches(':hover'),
        outline: getComputedStyle(element).outlineStyle,
      }))).toEqual({ focused: false, focusVisible: false, hovered: true, outline: 'none' });

      await row.evaluate(element => element.addEventListener('click', () => {
        element.setAttribute('data-test-activated', 'true');
      }, { once: true }));
      await page.keyboard.press('Enter');
      await expect(row).not.toHaveAttribute('data-test-activated', 'true');
      await expect(row).toHaveAttribute('data-open', 'false');
      await expect(prompt.locator('strong')).toHaveText(label);

      await row.focus();
      await page.keyboard.press('Shift+F10');
      await expect(menu.locator('button:not(:disabled)').first()).toBeFocused();
      await page.keyboard.press('End');
      await expect(menu.locator('button:not(:disabled)').last()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(row).toBeFocused();
      await expect(row).toHaveCSS('outline-style', 'solid');
    });
  }

  test('uses the selected project label and connects that project by click or Enter', async () => {
    const row = (label: string) => page.getByRole('group', { name: label, exact: true });
    const parent = row('Alpha');
    const child = row('feature/connected-child');
    const detached = row('filter-hidden-child (detached)');
    const prompt = page.locator('.connect-prompt');
    const promptLabel = prompt.locator('strong');

    await parent.click();
    await expect(promptLabel).toHaveText('Alpha');
    await child.click();
    await expect(promptLabel).toHaveText('feature/connected-child');
    await parent.click();
    await expect(promptLabel).toHaveText('Alpha');
    await child.click();
    await expect(promptLabel).toHaveText('feature/connected-child');
    await prompt.click();
    await expect(child).toHaveAttribute('data-open', 'true');
    await expect(child.locator('.project-agent-rail')).toHaveCount(0);
    await expect(parent).toHaveAttribute('data-open', 'false');

    await detached.click();
    await expect(promptLabel).toHaveText('filter-hidden-child (detached)');
    await expect(prompt).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(detached).toHaveAttribute('data-open', 'true');
    await expect(row('Delta')).toHaveAttribute('data-open', 'false');
  });

  test('updates background Agent activity and connection health per project', async () => {
    await app.evaluate(({ ipcMain }, channel) => {
      const original = Reflect.get(ipcMain, '_invokeHandlers').get(channel);
      const ids: string[] = [];
      Reflect.set(globalThis, 'projectStatusAgentIds', ids);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, payload) => {
        ids.push(payload.tabId);
        return original(event, payload);
      });
    }, IPC.AGENT_INIT);

    const row = (label: string) => page.getByRole('group', { name: label, exact: true });
    const parent = row('Alpha');
    const child = row('feature/connected-child');
    const foreground = row('Bravo');
    const closed = row('Charlie');
    const rail = (project: ReturnType<typeof row>) => project.locator('.project-agent-rail');
    const count = parent.locator('.project-agent-count');
    const sidebar = page.locator('.sidebar');
    const childName = child.locator('.project-name');
    const agentTip = parent.locator('.project-agent-tooltip');
    const plug = parent.locator('.project-connection');
    const connectionTip = plug.locator('.project-connection-tooltip');
    const send = async (index: number, channel: string, payload: object) =>
      (await projectContents(app, index === 2 ? worker : main)).evaluate((contents, args) => {
        const ids = Reflect.get(globalThis, 'projectStatusAgentIds') as string[];
        contents.send(args.channel, ids[args.index], args.payload);
      }, { index, channel, payload });

    const main = await connectProject(page, 'Alpha');
    await expect(sidebar).toHaveCSS('width', '220px');
    await expect(parent).toHaveCSS('height', '40px');
    await expect(child).toHaveCSS('height', '40px');
    await expect(rail(parent)).toHaveCount(0);
    await expect(rail(closed)).toHaveCount(0);
    await expect(closed).toHaveAttribute('data-open', 'false');
    await expect(closed.locator('.project-name')).toHaveCSS('color', 'rgb(135, 146, 182)');
    for (const name of ['Claude', 'Claude 2']) {
      await openAgentTab(main);
      await expect(agentTip).toContainText(`${name} · Idle`);
    }
    const worker = await connectProject(page, 'feature/connected-child');
    await openAgentTab(worker);
    await expect(rail(child)).toHaveAttribute('data-activity', 'idle');
    await expect(child.locator('.project-agent-count')).toHaveCount(0);
    await connectProject(page, 'Bravo');
    await expect(rail(foreground)).toHaveCount(0);
    await expect(rail(parent)).toHaveAttribute('data-activity', 'idle');
    await expect(count).toBeVisible();
    await expect(count).toHaveText('2');
    await expect(parent.locator('.project-name')).toHaveCSS('color', await foreground.locator('.project-name').evaluate(el => getComputedStyle(el).color));
    expect(await closed.locator('.project-name').evaluate(el => getComputedStyle(el).color))
      .not.toBe(await parent.locator('.project-name').evaluate(el => getComputedStyle(el).color));

    await send(0, IPC.AGENT_STATUS, { state: 'streaming' });
    await expect(rail(parent)).toHaveAttribute('data-activity', 'mixed');
    await expect(rail(parent)).toHaveCSS('background-image', /linear-gradient\(.* 50%, .* 50%\)/);
    await expect(rail(parent)).not.toHaveCSS('background-image', /90deg/);
    await expect(count).toHaveText('1/2');
    for (const project of [parent, child]) {
      const box = (await project.boundingBox())!;
      expect(await rail(project).boundingBox()).toEqual({ x: box.x, y: box.y + 2, width: 4, height: 36 });
    }
    await rail(parent).hover();
    await expect(agentTip).toBeVisible();
    await expect(agentTip.locator('span')).toHaveText(['Claude · Running', 'Claude 2 · Idle']);
    await send(1, IPC.AGENT_STATUS, { state: 'streaming' });
    await expect(rail(parent)).toHaveAttribute('data-activity', 'running');
    await expect(count).toHaveText('2');
    await expect(rail(child)).toHaveAttribute('data-activity', 'idle');
    await send(0, IPC.AGENT_STATUS, { state: 'idle' });
    await expect(rail(parent)).toHaveAttribute('data-activity', 'mixed');
    await send(1, IPC.AGENT_STATUS, { state: 'idle' });
    await expect(rail(parent)).toHaveAttribute('data-activity', 'idle');
    await expect(count).toHaveText('2');

    await send(2, IPC.AGENT_INIT_STATUS, { state: 'starting' });
    await expect(rail(child)).toHaveCount(0);
    await expect(rail(parent)).toHaveAttribute('data-activity', 'idle');
    await send(2, IPC.AGENT_INIT_STATUS, { state: 'ready' });
    await expect(rail(child)).toHaveAttribute('data-activity', 'idle');

    await send(0, IPC.AGENT_CONNECTION_HEALTH, { state: 'healthy', rttMs: 42 });
    await expect(plug).toHaveCount(0);
    await send(0, IPC.AGENT_CONNECTION_HEALTH, { state: 'slow', rttMs: 820.4 });
    await expect(parent).toHaveClass(/health-flash/);
    await expect(plug).toHaveAttribute('data-health', 'slow');
    await expect(parent).toHaveCSS('background-image', /linear-gradient\(to left, .*0\.2\), .* 80%\)/);
    await expect(plug).toHaveCSS('width', '20px');
    await expect(plug).toHaveCSS('height', '24px');
    const icon = plug.locator('svg');
    await expect(icon).toHaveCSS('width', '14px');
    await expect(icon).toHaveCSS('height', '14px');
    const connectedPath = await icon.locator('path').getAttribute('d');
    await plug.hover();
    await expect(connectionTip).toBeVisible();
    await expect(connectionTip).toHaveText('Connection: slow · 820 ms');

    await send(1, IPC.AGENT_CONNECTION_HEALTH, { state: 'unstable', rttMs: 370 });
    await expect(plug).toHaveAttribute('data-health', 'unstable');
    await expect(connectionTip).toHaveText('Connection: unstable · 370 ms');
    for (const width of [186, 185, 160]) {
      const handle = (await page.locator('.sidebar-resize-handle').boundingBox())!;
      await page.mouse.move(handle.x + handle.width / 2, handle.y + 15);
      await page.mouse.down();
      await page.mouse.move(width, handle.y + 15);
      await page.mouse.up();
      await expect(sidebar).toHaveCSS('width', `${width}px`);
      if (width > 185) await expect(count).toBeVisible();
      else await expect(count).toBeHidden();
    }
    const [childBox, nameBox, pinBox, parentNameBox] = await Promise.all([
      child.boundingBox(), childName.boundingBox(),
      child.getByRole('img', { name: 'Long-term worktree' }).boundingBox(),
      parent.locator('.project-name').boundingBox(),
    ]);
    expect(nameBox!.x).toBe(childBox!.x + 34);
    expect(parentNameBox!.x).toBe(childBox!.x + 16);
    expect(pinBox!.x).toBe(nameBox!.x + nameBox!.width + 8);
    expect(pinBox!.x + pinBox!.width).toBeLessThan(childBox!.x + childBox!.width);
    expect(await childName.evaluate(el => el.scrollWidth)).toBeGreaterThan(nameBox!.width);
    expect(await child.evaluate(el => {
      const line = getComputedStyle(el, '::before');
      const elbow = getComputedStyle(el, '::after');
      return [line.left, line.height, elbow.top, elbow.width];
    })).toEqual(['20px', '20px', '20px', '7px']);
    const search = page.getByRole('button', { name: 'Search projects' });
    await search.focus();
    await page.keyboard.press('Tab');
    await expect(search).toBeFocused();
    await parent.focus();
    await expect(parent).toBeFocused();
    await expect(parent).toHaveCSS('outline-style', 'solid');
    await expect(agentTip).toBeVisible();
    await expect(connectionTip).toBeVisible();
    await expect(parent).toHaveAccessibleDescription(/Claude · Idle.*Claude 2 · Idle.*Connection: unstable/);
    const [rowBox, tipBox] = await Promise.all([parent.boundingBox(), connectionTip.boundingBox()]);
    expect(tipBox!.x + tipBox!.width).toBeLessThan(rowBox!.x + rowBox!.width);

    await send(0, IPC.AGENT_CONNECTION_HEALTH, { state: 'dead', rttMs: 820 });
    await expect(plug).toHaveAttribute('data-health', 'dead');
    await expect(connectionTip).toHaveText('Connection: lost');
    await expect(icon.locator('path')).not.toHaveAttribute('d', connectedPath!);
    await expect(rail(parent)).toHaveCount(0);
    await expect(count).toHaveCount(0);
    await expect(rail(child)).toHaveAttribute('data-activity', 'idle');
    await expect(child.locator('.project-connection')).toHaveCount(0);
    await send(0, IPC.AGENT_CONNECTION_HEALTH, { state: 'healthy' });
    await expect(plug).toHaveAttribute('data-health', 'unstable');
    await expect(rail(parent)).toHaveAttribute('data-activity', 'idle');
    await expect(foreground).toHaveClass(/active/);
    await expect(parent).not.toHaveClass(/health-flash/);
    await send(1, IPC.AGENT_CONNECTION_HEALTH, { state: 'dead' });
    await expect(parent).toHaveClass(/health-flash/);
  });

  test('filters standalone and worktree groups without changing active content or real order', async () => {
    await connectProject(page, 'feature/connected-child');
    const bravo = await connectProject(page, 'Bravo');

    await page.locator('.sidebar-item', { hasText: 'Charlie' }).click();
    await expect(page.locator('.connect-prompt')).toBeVisible();
    const tabCount = await page.locator('.tab-bar .tab').count();

    await page.keyboard.press(`${modifier}+\\`);

    const filterButton = page.locator('.sidebar-header-actions .sidebar-btn').nth(2);
    await expect(filterButton).toHaveAttribute('aria-pressed', 'true');
    await expect(filterButton).toHaveAttribute('aria-label', 'Show all projects');
    await expect(page.locator('.sidebar-item')).toHaveCount(3);
    await expect(page.locator('.sidebar-item').nth(0)).toContainText('Alpha');
    await expect(page.locator('.sidebar-item').nth(1)).toContainText('feature/connected-child');
    await expect(page.locator('.sidebar-item').nth(1)).toHaveClass(/worktree-child/);
    await expect(page.locator('.sidebar-item').nth(1)).not.toHaveClass(/has-sibling-below/);
    await expect(page.locator('.sidebar-item').nth(2)).toContainText('Bravo');
    await expect(page.locator('.sidebar-item', { hasText: 'Charlie' })).toHaveCount(0);
    await expect(page.locator('.sidebar-item', { hasText: 'Delta' })).toHaveCount(0);

    // The hidden active project stays active: its right-side connect prompt remains,
    // and no visible row is marked active. The shortcut also must not open Split Right.
    await expect(page.locator('.connect-prompt')).toBeVisible();
    await expect(page.locator('.sidebar-item.active')).toHaveCount(0);
    await expect(page.locator('.tab-bar .tab')).toHaveCount(tabCount);

    // Previous moves from hidden Charlie to the nearest visible real index (Bravo).
    await page.keyboard.press(`${modifier}+ArrowUp`);
    await expect(page.locator('.sidebar-item.active')).toContainText('Bravo');
    await expect(bravo.locator('.terminal-container:visible')).toBeVisible({ timeout: 5_000 });

    // Bravo is the final visible row, so next is a no-op and does not wrap.
    await page.keyboard.press(`${modifier}+ArrowDown`);
    await expect(page.locator('.sidebar-item.active')).toContainText('Bravo');

    await page.keyboard.press(`${modifier}+\\`);
    await expect(filterButton).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.sidebar-item')).toHaveCount(8);
    await expect(page.locator('.sidebar-item').nth(3)).toContainText('Charlie');
    await expect(page.locator('.sidebar-item').nth(4)).toContainText('Delta');
  });

  test('offers to show all projects when the connected-only list is empty', async () => {
    await page.locator('.sidebar-item', { hasText: 'Charlie' }).click();
    const prompt = page.locator('.connect-prompt');
    await expect(prompt).toBeFocused();
    const filter = page.locator('.sidebar-header-actions').getByRole('button', { name: 'Show connected only' });
    await filter.click();

    const list = page.locator('.sidebar-list');
    await expect(list.locator('.sidebar-item')).toHaveCount(0);
    await expect(list.getByRole('status')).toHaveText('No connected projects');
    await expect(prompt).toBeFocused();
    await list.getByRole('button', { name: 'Show all projects' }).click();
    await expect(list.locator('.sidebar-item')).toHaveCount(8);
    await expect(list.locator('.sidebar-item.active')).toContainText('Charlie');
    await expect(prompt).toBeFocused();

    await filter.click();
    const showAll = list.getByRole('button', { name: 'Show all projects' });
    await showAll.focus();
    await showAll.press('Enter');
    await expect(filter).toBeFocused();
    await expect(list.locator('.sidebar-item.active')).toContainText('Charlie');
  });

  test('ends the worktree connector when the adjacent orphan sibling is hidden', async () => {
    await connectProject(page, 'orphan/first');
    const first = page.locator('.sidebar-item', { hasText: 'orphan/first' });
    const second = page.locator('.sidebar-item', { hasText: 'orphan/second' });
    await expect(first).toHaveClass(/has-sibling-below/);
    const filter = page.locator('.sidebar-header-actions .sidebar-btn').nth(2);
    await filter.click();
    await expect(second).toHaveCount(0);
    await expect(first).toHaveClass(/worktree-child/);
    await expect(first).not.toHaveClass(/has-sibling-below/);
    await filter.click();
    await expect(second).toBeVisible();
    await expect(first).toHaveClass(/has-sibling-below/);
  });

  test('custom shortcut replaces the default connected-filter binding', async () => {
    await stubLocalFonts(page);
    const filterButton = page.locator('.sidebar-header-actions .sidebar-btn').nth(2);
    await page.keyboard.press(`${modifier}+,`);
    await page.locator('.settings-tab', { hasText: 'Shortcuts' }).click();

    const row = page.locator('.settings-group', { hasText: 'Toggle Connected Filter' });
    await row.locator('.keybinding-btn').click();
    await page.keyboard.press(`${modifier}+e`);
    await page.locator('.project-edit-footer .conn-btn-next', { hasText: 'Save' }).click();

    await page.keyboard.press(`${modifier}+\\`);
    await expect(filterButton).toHaveAttribute('aria-pressed', 'false');

    await page.keyboard.press(`${modifier}+e`);
    await expect(filterButton).toHaveAttribute('aria-pressed', 'true');
  });

  test('Settings and New Project return focus to the terminal when dismissed', async () => {
    await stubLocalFonts(page);
    const runtime = await connectProject(page, 'Bravo');
    const terminalInput = runtime.locator('.terminal-container:visible .xterm-helper-textarea');
    const actions = page.locator('.sidebar-header-actions .sidebar-btn');
    await terminalInput.focus();
    await expect(terminalInput).toBeFocused();

    await actions.nth(0).click();
    const settingsPage = await shelfModalPage(page, 'settings');
    const settings = settingsPage.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(settings.getByRole('button', { name: 'Close settings' })).toBeFocused();
    expect(await page.evaluate(() => !!document.activeElement?.closest('.sidebar-header-actions'))).toBe(false);
    await settingsPage.keyboard.down('Escape').catch(error => { if (!settingsPage.isClosed()) throw error; });
    await expect.poll(() => settingsPage.isClosed()).toBe(true);
    await expect(terminalInput).toBeFocused();

    await actions.nth(1).click();
    const pickerPage = await shelfModalPage(page, 'newProject');
    const picker = pickerPage.getByRole('dialog', { name: 'New Project', exact: true });
    await expect(picker.getByRole('textbox', { name: 'Search folders or enter a path' })).toBeFocused();
    expect(await page.evaluate(() => !!document.activeElement?.closest('.sidebar-header-actions'))).toBe(false);
    await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(() => pickerPage.isClosed()).toBe(true);
    await expect(terminalInput).toBeFocused();

    await actions.nth(2).click();
    await expect(terminalInput).toBeFocused();
    expect(await page.evaluate(() => !!document.activeElement?.closest('.sidebar-header-actions'))).toBe(false);
  });
});
