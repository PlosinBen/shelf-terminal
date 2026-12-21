import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { launchElectron } from './launch-electron';
import {
  closeTestApp, connectToProject, globalRequestPanel, modalDismissed, openAgentTab,
  sendAgentPrompt, shelfModalPanel, stubFocusedShelfWindow, stubLocalFonts,
} from './helpers';
import { WEB_DOWNLOAD, WEB_SESSION_PARTITION } from '../src/shared/web-session';
import { SHELF_UPLOAD_DIR_REL } from '../src/shared/shelf-paths';

test('downloads authenticated bytes into a Worker worktree and manages its independent grant', async ({}, info) => {
  test.setTimeout(90_000);
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'shelf-browser-download-'));
  const repo = path.join(root, 'repo');
  const worker = path.join(root, 'worker');
  const userData = path.join(root, 'data');
  const home = path.join(root, 'home');
  for (const directory of [repo, userData, home]) fs.mkdirSync(directory, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Shelf Test', '-c', 'user.email=test@example.test', ...args,
  ], { cwd: repo, env: { ...process.env, HOME: home }, stdio: 'pipe' });
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'fixture');
  git('worktree', 'add', '-b', 'report-worker', worker);
  fs.writeFileSync(path.join(userData, 'projects.json'), JSON.stringify([
    { id: 'base', name: 'Reports', cwd: repo, connection: { type: 'local' }, maxTabs: 5, defaultTabs: [{ name: 'Terminal' }] },
  ]));

  const bytes = Buffer.from([0, 255, 128, 13, 10, 42]);
  const uploaded = path.join(worker, SHELF_UPLOAD_DIR_REL);
  fs.mkdirSync(uploaded, { recursive: true });
  const stale = path.join(uploaded, `${(Date.now() - 86_400_000).toString(36)}0-stale.bin`);
  fs.writeFileSync(stale, 'stale');

  let origin: string;
  let hits = 0;
  let disallowedHits = 0;
  const server = createServer((request, response) => {
    if (request.url === '/redirect-target') {
      disallowedHits++;
      response.end();
      return;
    }
    if (request.url === '/redirect') {
      response.writeHead(302, { Location: origin.replace('127.0.0.1', 'localhost') + '/redirect-target' }).end();
      return;
    }
    if (request.url === '/oversize') {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      response.write(Buffer.alloc(WEB_DOWNLOAD.maxBytes));
      response.end(Buffer.from([0]));
      return;
    }
    if (request.url === '/interrupted') {
      response.writeHead(200, { 'Content-Length': '20' });
      response.write(bytes, () => response.destroy());
      return;
    }
    if (request.headers.cookie !== 'shelf_fixture=signed-in') {
      response.writeHead(401).end();
      return;
    }
    if (request.url === '/status') {
      response.end('signed-in response');
      return;
    }
    hits++;
    response.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="../../report.bin"',
    }).end(bytes);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let app: ElectronApplication | undefined;
  let page: Page;
  let agent: Page;
  const launchWorker = async (first: boolean) => {
    app = await launchElectron({
      args: [path.join(__dirname, '..'), `--user-data-dir=${userData}`],
      env: { ...process.env, NODE_ENV: 'test', SHELF_TEST_MODE: '1', HOME: home },
    });
    page = await app.firstWindow();
    await page.waitForSelector('.app');
    await stubFocusedShelfWindow(app, page);
    await page.locator('.sidebar-item').filter({ hasText: 'Reports' }).first().click();
    if (first) await connectToProject(page);
    await page.locator('.sidebar-item.worktree-child').click();
    agent = await connectToProject(page);
    await openAgentTab(agent);
    await expect(agent.locator('.agent-textarea:visible')).toBeEditable();
  };
  const result = (snippet: string) => expect(agent.locator('.agent-msg-reply').last()).toContainText(snippet);
  const download = (pathname: string) => sendAgentPrompt(agent, `${WEB_DOWNLOAD.tool}:${origin}${pathname}`);
  const screenshot = async (name: string) => {
    const file = info.outputPath(name + '.png');
    await page.screenshot({ path: file, animations: 'disabled' });
    await info.attach(name, { path: file, contentType: 'image/png' });
  };

  try {
    await launchWorker(true);
    await app!.evaluate(({ session }, { origin, partition }) => session.fromPartition(partition).cookies.set({
      url: origin, name: 'shelf_fixture', value: 'signed-in', expirationDate: Date.now() / 1000 + 3600,
    }), { origin, partition: WEB_SESSION_PARTITION });

    await sendAgentPrompt(agent, `webfetch:${origin}/status`);
    const fetch = await globalRequestPanel(page);
    await expect(fetch).toContainText('Let the agent use');
    await screenshot('fetch-authorization');
    await fetch.getByRole('button', { name: 'Always allow this origin', exact: true }).click();
    await result('signed-in response');

    await download('/file?secret=synthetic');
    const prompt = await globalRequestPanel(page);
    await expect(prompt).toContainText('download a file');
    await expect(prompt).toContainText(origin);
    await expect(prompt).toContainText(`Local · ${worker}`);
    await expect(prompt).not.toContainText('synthetic');
    await screenshot('download-authorization');
    await page.keyboard.press('Escape');
    await modalDismissed(prompt);
    await result('Browser download permission denied');
    expect(hits).toBe(0);

    await download('/file');
    await (await globalRequestPanel(page)).getByRole('button', { name: 'Allow once', exact: true }).click();
    await expect.poll(() => fs.readdirSync(uploaded).filter(name => name.endsWith('report.bin')).length).toBe(1);
    await result('"size":6');

    await download('/file');
    await (await globalRequestPanel(page)).getByRole('button', { name: 'Always allow downloads here', exact: true }).click();
    await expect.poll(() => fs.readdirSync(uploaded).filter(name => name.endsWith('report.bin')).length).toBe(2);
    const names = fs.readdirSync(uploaded).filter(name => name.endsWith('report.bin'));
    for (const name of names) expect(fs.readFileSync(path.join(uploaded, name))).toEqual(bytes);
    expect(fs.existsSync(path.join(repo, SHELF_UPLOAD_DIR_REL))).toBe(false);
    await expect.poll(() => fs.existsSync(stale)).toBe(false);

    await download('/redirect');
    await result('Redirects are blocked');
    expect(disallowedHits).toBe(0);
    await download('/oversize');
    await result('exceeds the 25 MiB limit');
    await download('/interrupted');
    await result('was interrupted');
    expect(fs.readdirSync(uploaded).sort()).toEqual(names.sort());

    await closeTestApp(app!);
    app = undefined;
    await launchWorker(false);
    await download('/file');
    await expect.poll(() => hits).toBe(3);
    await result('"size":6');
    const restartedNames = fs.readdirSync(uploaded).filter(name => !names.includes(name));
    expect(restartedNames).toHaveLength(1);
    expect(fs.readFileSync(path.join(uploaded, restartedNames[0]))).toEqual(bytes);

    await stubLocalFonts(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = await shelfModalPanel(page, '.settings-panel');
    await settings.getByRole('tab', { name: 'Web', exact: true }).click();
    const revoke = settings.getByRole('button', { name: 'Revoke download', exact: true });
    await expect(revoke).toBeVisible();
    await expect(settings.locator('.web-grants-project')).toHaveText('report-worker');
    await settings.locator('.web-grants').scrollIntoViewIfNeeded();
    await screenshot('settings-independent-revoke');
    await revoke.click();
    await expect(revoke).toHaveCount(0);
    await expect(settings.getByRole('button', { name: 'Revoke', exact: true })).toBeVisible();
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
    await download('/file');
    const again = await globalRequestPanel(page);
    await again.getByRole('button', { name: 'Deny', exact: true }).click();
    await modalDismissed(again);

    // Chromium's regular download action still gets blocked in the shared guest partition.
    await agent.locator('.tab-add').click();
    await agent.locator('.context-menu-item', { hasText: 'Web' }).click();
    const guest = agent.locator('webview:visible');
    await expect(guest).toBeVisible();
    const blocked = await app!.evaluateHandle(({ session }, partition) => {
      const receipt = { blocked: false };
      session.fromPartition(partition).once('will-download', event => { receipt.blocked = event.defaultPrevented; });
      return receipt;
    }, WEB_SESSION_PARTITION);
    const address = agent.locator('.web-tab-address:visible');
    await address.fill(origin + '/file');
    await address.press('Enter');
    await expect.poll(() => blocked.evaluate(receipt => receipt.blocked)).toBe(true);
    expect(fs.readdirSync(uploaded).filter(name => !names.includes(name))).toEqual(restartedNames);
  } finally {
    if (app) await closeTestApp(app);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
