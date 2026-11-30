import { test, expect, selectTheme } from './helpers';
import { IPC } from '../src/shared/ipc-channels';
import type { Connection } from '../src/shared/types';

test.use({ homeProjectDirectories: false });

test.beforeEach(async ({ shelfApp: { app, page } }) => {
  await app.evaluate(({ ipcMain }, ipc) => {
    const replace = (channel: string, handler: Parameters<typeof ipcMain.handle>[1]) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, handler);
    };
    replace(ipc.CONNECTOR_AVAILABLE_TYPES, () => ['local', 'ssh', 'docker', 'wsl']);
    replace(ipc.CONNECTOR_CHECK, () => false);
    replace(ipc.CONNECTOR_ESTABLISH, (_event, { password }) => {
      if (password !== 'fixture-password') throw new Error('Fixture authentication failure');
    });
    replace(ipc.CONNECTOR_HOME_PATH, (_event, conn: Connection) => {
      if (conn.type === 'ssh') return `/ssh/${conn.user}@${conn.host}:${conn.port}`;
      if (conn.type === 'wsl') return `/wsl/${conn.distro}`;
      if (conn.type === 'docker') return `/docker/${conn.container}`;
      return '/local';
    });
    replace(ipc.CONNECTOR_LIST_DIR, (_event, { path }) => ({ path, entries: [] }));
  }, IPC);
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
});

test('SSH names missing fields for mouse and Enter, then allows authentication retry', async ({ shelfApp: { page } }) => {
  const picker = page.locator('.folder-picker-overlay');
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await selectTheme(page, 'saffron');
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const next = picker.getByRole('button', { name: 'Next' });
  const host = picker.getByPlaceholder('example.com');
  const user = picker.getByPlaceholder('root');
  const password = picker.getByPlaceholder('optional');
  const error = picker.getByRole('alert');

  await picker.getByRole('button', { name: 'SSH', exact: true }).click();
  await next.click();
  await expect(error).toHaveText('Enter Host and User.');
  await expect.soft(error).toHaveCSS('color', 'rgb(129, 41, 28)');
  await expect(host).toBeFocused();
  await host.fill(' fixture-host ');
  await user.fill('   ');
  await host.press('Enter');
  await expect(error).toHaveText('Enter User.');
  await expect(user).toBeFocused();
  await user.fill('fixture');
  await picker.getByPlaceholder('22').fill('');
  await user.press('Enter');
  await expect(picker.locator('.fp-browser-path')).toHaveText('/ssh/fixture@fixture-host:22');

  await picker.getByRole('button', { name: 'Back' }).click();
  await expect(host).toHaveValue(' fixture-host ');
  await password.fill('wrong');
  await next.click();
  await expect(error).toHaveText('SSH authentication failed');
  await expect(user).toHaveValue('fixture');
  await password.fill('fixture-password');
  await password.press('Enter');
  await expect(picker.locator('.fp-browser-path')).toHaveText('/ssh/fixture@fixture-host:22');
});

test('Docker requires a container and can continue after refreshing', async ({ shelfApp: { app, page } }) => {
  const docker = await app.evaluateHandle(({ ipcMain }, channel) => {
    const fixture = { calls: 0, containers: [] as string[] };
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => {
      fixture.calls++;
      return fixture.containers;
    });
    return fixture;
  }, IPC.DOCKER_LIST_CONTAINERS);
  const picker = page.locator('.folder-picker-overlay');
  const next = picker.getByRole('button', { name: 'Next' });
  await picker.getByRole('button', { name: 'Docker', exact: true }).click();
  await expect.poll(async () => (await docker.jsonValue()).calls).toBe(1);
  await expect(picker.getByText('No running containers found.')).toBeVisible();
  await next.press('Enter');
  await expect(picker.getByRole('alert')).toHaveText('Select a Container.');
  await docker.evaluate(fixture => { fixture.containers = ['fixture-container']; });
  await picker.getByTitle('Refresh container list').click();
  await expect(picker.getByRole('combobox')).toHaveValue('fixture-container');
  await next.click();
  await expect(picker.locator('.fp-browser-path')).toHaveText('/docker/fixture-container');
});

test('WSL distinguishes loading, empty, failure and available distros and preserves the selected distro on Back', async ({ shelfApp: { app, page } }) => {
  const requests = await app.evaluateHandle(({ ipcMain }, channel) => {
    const pending: Array<{ resolve: (list: string[]) => void; reject: (error: Error) => void }> = [];
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => new Promise<string[]>((resolve, reject) => pending.push({ resolve, reject })));
    return pending;
  }, IPC.WSL_LIST_DISTROS);
  const picker = page.locator('.folder-picker-overlay');
  const wsl = picker.getByRole('button', { name: 'WSL', exact: true });
  const local = picker.getByRole('button', { name: 'Local', exact: true });
  const next = picker.getByRole('button', { name: 'Next' });
  const distro = picker.getByRole('combobox');
  const waitForRequest = async (count: number) => {
    await expect.poll(() => requests.evaluate(pending => pending.length)).toBe(count);
  };

  await wsl.click();
  await waitForRequest(1);
  await expect(picker.getByText('Loading distros...')).toBeVisible();
  await next.click();
  await expect(picker.getByRole('alert')).toHaveText('Select a Distro.');
  await requests.evaluate(pending => pending[0].resolve([]));
  await expect(picker.getByText('No WSL distros found.')).toBeVisible();
  await next.press('Enter');
  await expect(picker.getByRole('alert')).toHaveText('Select a Distro.');

  await local.click();
  await expect(picker.getByRole('alert')).toHaveCount(0);
  await wsl.click();
  await waitForRequest(2);
  await requests.evaluate(pending => pending[1].reject(new Error('Fixture WSL query failed')));
  await expect(picker.getByText('Fixture WSL query failed', { exact: false })).toBeVisible();

  await local.click();
  await wsl.click();
  await waitForRequest(3);
  await local.click();
  await wsl.click();
  await waitForRequest(4);
  await requests.evaluate(pending => pending[3].resolve(['Debian', 'Fedora']));
  await expect(distro.locator('option')).toHaveText(['Debian', 'Fedora']);
  await expect(distro).toHaveValue('Debian');
  await distro.selectOption('Fedora');
  await requests.evaluate(pending => pending[2].resolve(['Stale']));
  await next.press('Enter');
  await expect(picker.locator('.fp-browser-path')).toHaveText('/wsl/Fedora');
  await picker.getByRole('button', { name: 'Back' }).click();
  await waitForRequest(5);
  await requests.evaluate(pending => pending[4].resolve(['Debian', 'Fedora']));
  await expect(distro).toHaveValue('Fedora');
  await next.click();
  await expect(picker.locator('.fp-browser-path')).toHaveText('/wsl/Fedora');
});

test('WSL empty discovery stays on the connection step', async ({ shelfApp: { app, page } }) => {
  await app.evaluate(({ ipcMain }, channel) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => []);
  }, IPC.WSL_LIST_DISTROS);
  const picker = page.locator('.folder-picker-overlay');
  await picker.getByRole('button', { name: 'WSL', exact: true }).click();
  await expect(picker.getByText('No WSL distros found.')).toBeVisible();
  await picker.getByRole('button', { name: 'Next' }).click();
  await expect(picker.locator('.fp-header')).toHaveText('New Project — Connection');
});

test('WSL process failure reaches the picker and a successful empty query remains empty', async ({ shelfApp: { app, page } }) => {
  if (process.platform !== 'win32') {
    await expect(page.evaluate(() => window.shelfApi.wsl.listDistros())).resolves.toEqual([]);
  }

  const processFixture = await app.evaluateHandle(({ ipcMain }, { channel, node }) => {
    const handlers = (ipcMain as unknown as {
      _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]>;
    })._invokeHandlers;
    const listDistros = handlers.get(channel)!;
    const childProcess = process.getBuiltinModule('child_process');
    const execFile = childProcess.execFile;
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const fixture = { calls: 0, script: 'process.stderr.write("fixture raw diagnostic"); process.exitCode = 1;' };

    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (event) => {
      // Exercise the real handler and Windows gate with a portable child process.
      Object.defineProperty(process, 'platform', { value: 'win32' });
      childProcess.execFile = (file: string, args: string[], options: unknown, callback: unknown) => {
        if (file !== 'wsl.exe' || args.join(' ') !== '-l -q') {
          throw new Error('Unexpected WSL discovery command');
        }
        fixture.calls++;
        return Reflect.apply(execFile, childProcess, [node, ['-e', fixture.script], options, callback]);
      };
      try {
        return listDistros(event);
      } finally {
        Object.defineProperty(process, 'platform', platform);
        childProcess.execFile = execFile;
      }
    });
    return fixture;
  }, { channel: IPC.WSL_LIST_DISTROS, node: process.execPath });

  const picker = page.locator('.folder-picker-overlay');
  const wsl = picker.getByRole('button', { name: 'WSL', exact: true });
  const local = picker.getByRole('button', { name: 'Local', exact: true });
  await wsl.click();
  await expect(picker.getByRole('alert')).toHaveText('Failed to list WSL distros. wsl.exe exited with code 1.');
  await expect(picker.getByText('No WSL distros found.')).toHaveCount(0);
  await expect(picker.getByRole('combobox')).toHaveCount(0);
  expect((await processFixture.jsonValue()).calls).toBe(1);

  await processFixture.evaluate(fixture => { fixture.script = ''; });
  await local.click();
  await wsl.click();
  await expect(picker.getByRole('status')).toHaveText('No WSL distros found.');
  await expect(picker.getByRole('alert')).toHaveCount(0);
  expect((await processFixture.jsonValue()).calls).toBe(2);

  await processFixture.evaluate(fixture => {
    fixture.script = 'process.stdout.write(Buffer.from("Debian\\r\\nFedora\\r\\n", "utf16le"));';
  });
  await local.click();
  await wsl.click();
  await expect(picker.getByRole('combobox').locator('option')).toHaveText(['Debian', 'Fedora']);
  expect((await processFixture.jsonValue()).calls).toBe(3);
});
