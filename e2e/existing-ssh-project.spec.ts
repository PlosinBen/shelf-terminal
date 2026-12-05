import { connectToProject } from './helpers';
import { test as base, expect, type ElectronApplication, type Page } from '@playwright/test';
import { launchElectron } from './launch-electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROJECT_MUTATION } from '../src/shared/project-mutations';
import { IPC } from '../src/shared/ipc-channels';
import { SSH_CONNECT_FAILURE, SSH_HOST_KEY_CHANGED } from '../src/shared/ssh-connect-failure';

const savedPassword = 'fixture-private-password';

const test = base.extend<{ shelf: { app: ElectronApplication; page: Page } }>({
  shelf: async ({}, use) => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-existing-ssh-'));
    fs.writeFileSync(path.join(userDataDir, 'projects.json'), JSON.stringify([
      {
        id: 'remote', name: 'Remote', maxTabs: 4, cwd: '/tmp',
        connection: { type: 'ssh', host: '127.0.0.1', port: 2222, user: 'fixture', password: savedPassword },
        defaultTabs: [{ name: 'Startup', kind: 'web' }],
      },
      { id: 'local', name: 'Local', maxTabs: 4, cwd: userDataDir, connection: { type: 'local' } },
    ]));
    const app = await launchElectron({
      args: [path.join(__dirname, '..'), `--user-data-dir=${userDataDir}`],
      env: { ...process.env, SHELF_TEST_MODE: '1', TMPDIR: userDataDir },
    });
    try {
      const page = await app.firstWindow();
      await page.waitForSelector('.app', { timeout: 10_000 });
      await use({ app, page });
    } finally {
      await app.close();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  },
});

async function connectFromSidebar(page: Page) {
  await page.locator('.sidebar-item', { hasText: 'Remote' }).click({ button: 'right' });
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}

test('sidebar Connect preflights a legacy SSH project and prompts for a transient password', async ({ shelf: { app, page } }) => {
  const attempts = await app.evaluateHandle(({ ipcMain }, { channel, reason }) => {
    const attempts: Array<string | undefined> = [];
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (_event, { password }) => {
      attempts.push(password);
      if (!password) throw new Error(reason);
    });
    return attempts;
  }, { channel: IPC.CONNECTOR_ESTABLISH, reason: SSH_CONNECT_FAILURE.AUTHENTICATION });

  await connectFromSidebar(page);
  const error = page.getByText('Enter SSH password to connect', { exact: true });
  await expect(error).toBeVisible({ timeout: 3000 });
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText(savedPassword, { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('SSH password')).toHaveValue('');
  await expect(page.locator('.tab-bar .tab')).toHaveCount(0);

  await page.locator('.sidebar-item', { hasText: 'Local' }).click();
  await expect(error).toHaveCount(0);
  await page.locator('.sidebar-item', { hasText: 'Remote' }).click();
  await expect(error).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(error).toHaveCount(0);
  await expect(page.locator('.connect-prompt')).toBeVisible();
  await expect(page.locator('.tab-bar .tab')).toHaveCount(0);
  await connectFromSidebar(page);
  const runtime = await connectToProject(page, async () => {
    await page.getByLabel('SSH password').fill('transient-fixture-password');
    await page.locator('.ssh-project-connect-error').getByRole('button', { name: 'Connect', exact: true }).click();
  });
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1);
  expect(await attempts.jsonValue()).toEqual([undefined, undefined, 'transient-fixture-password']);

});

test('Windows SSH preserves Web startup when remote tabs need noninteractive authentication', async ({ shelf: { app, page } }) => {
  await page.evaluate(async kind => {
    const project = (await window.shelfApi.project.getAll()).find(item => item.id === 'remote')!;
    await window.shelfApi.project.update(project.id, {
      kind,
      edits: [{ field: 'defaultTabs', before: project.defaultTabs, value: [...project.defaultTabs, { name: 'Terminal' }] }],
    });
  }, PROJECT_MUTATION.EDIT);
  await page.reload();
  await app.evaluate(({ ipcMain }, { channel, reason }) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => { throw new Error(reason); });
  }, { channel: IPC.CONNECTOR_ESTABLISH, reason: SSH_CONNECT_FAILURE.WINDOWS_NONINTERACTIVE_AUTH });

  const runtime = await connectToProject(page, () => connectFromSidebar(page));
  await expect(runtime.locator('.tab-bar .tab-label')).toHaveText(['Startup']);
  await expect(runtime.getByText('Windows SSH needs noninteractive authentication', { exact: false })).toBeVisible();
  await expect(page.getByLabel('SSH password')).toHaveCount(0);
});

test('declines a changed host key, then confirms and shows a failed retry once', async ({ shelf: { app, page } }) => {
  const fingerprint = 'SHA256:YWJj';
  const requests = await app.evaluateHandle(({ ipcMain }, { establish, removeKey, hostKeyError, retryError }) => {
    const requests: string[] = [];
    let keyRemoved = false;
    ipcMain.removeHandler(establish);
    ipcMain.handle(establish, () => {
      requests.push('connect');
      if (!keyRemoved) throw new Error(hostKeyError);
      if (requests.length === 4) throw new Error(retryError);
    });
    ipcMain.removeHandler(removeKey);
    ipcMain.handle(removeKey, () => {
      requests.push('remove key');
      keyRemoved = true;
    });
    return requests;
  }, {
    establish: IPC.CONNECTOR_ESTABLISH,
    removeKey: IPC.SSH_REMOVE_HOST_KEY,
    hostKeyError: `${SSH_HOST_KEY_CHANGED} fingerprint:${fingerprint}`,
    retryError: SSH_CONNECT_FAILURE.REFUSED,
  });
  const confirmations = await page.evaluateHandle(() => {
    const messages: string[] = [];
    window.confirm = message => {
      messages.push(message);
      return messages.length > 1;
    };
    return messages;
  });

  await connectFromSidebar(page);
  await expect.poll(() => confirmations.jsonValue()).toEqual([expect.stringContaining(fingerprint)]);
  expect(await requests.jsonValue()).toEqual(['connect']);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.tab-bar .tab')).toHaveCount(0);

  await connectFromSidebar(page);
  await expect(page.getByRole('alert')).toHaveText(SSH_CONNECT_FAILURE.REFUSED);
  expect(await requests.jsonValue()).toEqual(['connect', 'connect', 'remove key', 'connect']);
  expect(await confirmations.jsonValue()).toHaveLength(2);
  await expect(page.getByLabel('SSH password')).toHaveCount(0);

  const runtime = await connectToProject(page, () => page.getByRole('button', { name: 'Retry connection' }).click());
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await confirmations.jsonValue()).toHaveLength(2);
});
