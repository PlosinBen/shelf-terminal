import { test, expect, selectTheme, stubLocalFonts } from './helpers';
import { SSH_CONNECT_FAILURE } from '../src/shared/ssh-connect-failure';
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
    replace(ipc.SSH_SERVERS, () => [
      { host: 'online-alias', identityFile: '/path/to/key' }, { host: 'offline-alias' },
    ]);
    replace(ipc.CONNECTOR_CHECK, (_event, conn) => conn.host === 'online-alias');
    replace(ipc.CONNECTOR_ESTABLISH, (_event, { connection, password }) => {
      if (connection.host !== 'online-alias' && password !== 'fixture-password') throw new Error('Fixture authentication failure');
    });
    replace(ipc.CONNECTOR_HOME_PATH, (_event, conn: Connection) => {
      if (conn.type === 'ssh') return `/ssh/${conn.host}`;
      if (conn.type === 'wsl') return `/wsl/${conn.distro}`;
      if (conn.type === 'docker') return `/docker/${conn.container}`;
      return '/local';
    });
    replace(ipc.CONNECTOR_LIST_DIR, (_event, { path }) => ({ path, entries: [] }));
  }, IPC);
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
});

test('New Project keeps connection segments joined in a narrow window', async ({ shelfApp: { app, page } }, testInfo) => {
  const picker = page.getByRole('dialog', { name: 'New Project' });
  const group = picker.getByRole('group', { name: 'Connection type' });
  const buttons = group.getByRole('button');
  const checkSegments = async (labels: string[], selected: string) => {
    await expect(buttons).toHaveText(labels);
    await expect(group.getByRole('button', { pressed: true })).toHaveText(selected);
    await expect(group).toHaveCSS('border-width', '1px');
    await expect(group).not.toHaveCSS('border-top-left-radius', '0px');
    const geometry = await group.evaluate(element => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return {
        left, right, top, bottom,
        viewport: window.innerWidth,
        segments: Array.from(element.querySelectorAll('button'), button => {
          const rect = button.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        }),
      };
    });
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(geometry.viewport);
    let edge = geometry.left + 1;
    for (const [index, segment] of geometry.segments.entries()) {
      expect(segment.left).toBeCloseTo(edge);
      expect(segment.top).toBeCloseTo(geometry.top + 1);
      expect(segment.bottom).toBeCloseTo(geometry.bottom - 1);
      await expect(buttons.nth(index)).toHaveCSS('border-width', index === 0 ? '0px' : '0px 0px 0px 1px');
      await expect(buttons.nth(index)).toHaveCSS('border-radius', '0px');
      edge = segment.right;
    }
    expect(edge).toBeCloseTo(geometry.right - 1);
    const active = group.getByRole('button', { pressed: true });
    const accent = await active.evaluate(element => {
      const color = getComputedStyle(element).getPropertyValue('--accent');
      const probe = document.createElement('span');
      probe.style.color = color;
      element.append(probe);
      const resolved = getComputedStyle(probe).color;
      probe.remove();
      return resolved;
    });
    await expect(active).toHaveCSS('background-color', accent);
  };

  await page.setViewportSize({ width: 300, height: 640 });
  await checkSegments(['Local', 'SSH', 'Docker', 'WSL'], 'Local');
  const local = group.getByRole('button', { name: 'Local' });
  const ssh = group.getByRole('button', { name: 'SSH' });
  const wsl = group.getByRole('button', { name: 'WSL' });
  await local.focus();
  await page.keyboard.press('End');
  await expect(wsl).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await expect(ssh).toBeFocused();
  await expect(ssh).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(picker.getByLabel('Host', { exact: true })).toBeFocused();
  await checkSegments(['Local', 'SSH', 'Docker', 'WSL'], 'SSH');
  await page.screenshot({ path: testInfo.outputPath('new-project-four-narrow.png') });
  await local.click();
  await expect(picker.getByRole('textbox', { name: 'Search folders or enter a path' })).toBeFocused();
  await picker.getByRole('button', { name: 'Cancel' }).click();

  await app.evaluate(({ ipcMain }, channel) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => ['local', 'ssh', 'docker']);
  }, IPC.CONNECTOR_AVAILABLE_TYPES);
  await page.setViewportSize({ width: 800, height: 640 });
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await checkSegments(['Local', 'SSH', 'Docker'], 'Local');
  await page.screenshot({ path: testInfo.outputPath('new-project-three.png') });
});

test('Local browsing lists the configured starting folder once', async ({ shelfApp: { app, page } }) => {
  const picker = page.getByRole('dialog');
  await picker.getByRole('button', { name: 'Cancel' }).click();
  const requests = await app.evaluateHandle(({ ipcMain }, channel) => {
    const paths: string[] = [];
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (_event, { path }) => {
      paths.push(path);
      return { path, entries: ['child'] };
    });
    return paths;
  }, IPC.CONNECTOR_LIST_DIR);
  await stubLocalFonts(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.locator('.settings-panel');
  await settings.getByLabel('Default Local Path').fill('/starting/project');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settings).toBeHidden();
  await requests.evaluate(paths => { paths.length = 0; });
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await expect(picker.locator('[aria-current="location"]')).toHaveAttribute('title', '/starting/project');
  expect(await requests.jsonValue()).toEqual(['/starting/project']);
});

test('SSH preflight keeps failures inline, clears the password and invalidates test details on edit', async ({ shelfApp: { page } }) => {
  const picker = page.getByRole('dialog');
  await expect(picker).toHaveCount(1);
  await expect(picker.getByRole('textbox')).toBeFocused();
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await selectTheme(page, 'saffron');
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await picker.getByRole('button', { name: 'SSH', exact: true }).click();
  const host = picker.getByLabel('Host', { exact: true });
  const port = picker.getByLabel('Port (optional)');
  const password = picker.getByLabel('Password (optional)');
  const testConnection = picker.getByRole('button', { name: 'Test Connection' });

  await testConnection.click();
  await expect(picker.getByRole('alert')).toContainText('Enter a hostname');
  await expect(picker.getByRole('alert')).toHaveCSS('color', 'rgb(129, 41, 28)');
  await expect(host).toBeFocused();
  await expect(host).toHaveAttribute('aria-invalid', 'true');
  await expect(host).toHaveAccessibleDescription('Enter a hostname, IP address, or SSH alias.');
  await host.fill('fixture-host');
  await expect(host).not.toHaveAttribute('aria-invalid');
  await port.fill('00000');
  await testConnection.click();
  await expect(picker.getByRole('alert')).toContainText('1 to 65535');
  await expect(port).toHaveAttribute('aria-invalid', 'true');
  await expect(port).toHaveAccessibleDescription('Enter a port from 1 to 65535.');
  await port.press('End');
  await port.press('Backspace');
  await expect(port).toHaveValue('0000');
  await expect(port).toHaveAttribute('aria-invalid', 'true');
  await expect(port).toHaveAccessibleDescription('Enter a port from 1 to 65535.');
  await port.fill('');
  await password.fill('wrong');
  await testConnection.click();
  await expect(picker.getByRole('alert')).toContainText('Fixture authentication failure');
  await expect(picker.getByRole('textbox', { name: 'Search folders or enter a path' })).toHaveCount(0);

  await password.fill('fixture-password');
  await expect(picker.getByRole('button', { name: 'Failed', exact: true })).toHaveCount(0);
  const panel = picker.locator('.folder-picker');
  const before = await panel.boundingBox();
  await testConnection.click();
  await expect(picker.getByText('Succeeded')).toBeVisible();
  expect((await panel.boundingBox())?.height).toBe(before?.height);
  await expect(password).toHaveValue('');
  await picker.getByRole('button', { name: 'Close', exact: true }).click();
  await picker.getByRole('button', { name: 'Connected', exact: true }).click();
  await expect(picker.getByText('Succeeded')).toBeVisible();
  await picker.getByLabel('Identity file (optional)').fill('/new/key');
  await expect(picker.getByText('Succeeded')).toHaveCount(0);
  await expect(picker.getByRole('button', { name: 'Connect & Browse' })).toBeVisible();
});

test('Windows SSH explains when the target cannot authenticate for browsing', async ({ shelfApp: { app, page } }) => {
  await app.evaluate(({ ipcMain }, { channel, reason }) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => { throw new Error(reason); });
  }, { channel: IPC.CONNECTOR_ESTABLISH, reason: SSH_CONNECT_FAILURE.WINDOWS_NONINTERACTIVE_AUTH });
  const picker = page.getByRole('dialog');
  await picker.getByRole('button', { name: 'SSH', exact: true }).click();
  await picker.getByLabel('Host', { exact: true }).fill('password-only');
  await picker.getByRole('button', { name: 'Test Connection' }).click();
  await expect(picker.getByRole('alert')).toContainText(SSH_CONNECT_FAILURE.WINDOWS_NONINTERACTIVE_AUTH);
  await picker.getByRole('button', { name: 'Connect & Browse' }).click();
  await expect(picker.getByRole('alert')).toContainText(SSH_CONNECT_FAILURE.WINDOWS_NONINTERACTIVE_AUTH);
  await expect(picker.getByRole('textbox', { name: 'Search folders or enter a path' })).toHaveCount(0);
});

test('SSH recent chips focus password or Browse according to the target status', async ({ shelfApp: { page } }) => {
  const picker = page.getByRole('dialog');
  await picker.getByRole('button', { name: 'SSH', exact: true }).click();
  const online = picker.getByRole('button', { name: /^online-alias/ });
  await expect(online).toHaveAttribute('title', / · Connected$/);
  const password = picker.getByLabel('Password (optional)');
  await password.fill('discard-me');
  await picker.getByRole('button', { name: 'offline-alias' }).click();
  await expect(password).toBeFocused();
  await expect(password).toHaveValue('');
  await online.click();
  const browse = picker.getByRole('button', { name: 'Browse Folders →' });
  await expect(browse).toBeFocused();
  await expect(picker.getByLabel('Identity file (optional)')).toHaveValue('/path/to/key');
  await expect(picker.getByLabel('Port (optional)')).toHaveValue('');
  await expect(picker.getByLabel('User (optional)')).toHaveValue('');
  await page.keyboard.press('Enter');
  await expect(picker.locator('[aria-current="location"]')).toHaveAttribute('title', '/ssh/online-alias');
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
  const next = picker.getByRole('button', { name: 'Browse Folders →' });
  await picker.getByRole('button', { name: 'Docker', exact: true }).click();
  await expect.poll(async () => (await docker.jsonValue()).calls).toBe(1);
  await expect(picker.getByText('No running containers found.')).toBeVisible();
  await expect(next).toBeDisabled();
  await docker.evaluate(fixture => { fixture.containers = ['fixture-container']; });
  await picker.getByTitle('Refresh container list').click();
  await expect(picker.getByRole('combobox')).toHaveValue('fixture-container');
  await next.click();
  await expect(picker.locator('[aria-current="location"]')).toHaveAttribute('title', '/docker/fixture-container');
});

test('WSL distinguishes loading, empty, failure and available distros and preserves the selected distro on Change', async ({ shelfApp: { app, page } }) => {
  const requests = await app.evaluateHandle(({ ipcMain }, channel) => {
    const pending: Array<{ resolve: (list: string[]) => void; reject: (error: Error) => void }> = [];
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => new Promise<string[]>((resolve, reject) => pending.push({ resolve, reject })));
    return pending;
  }, IPC.WSL_LIST_DISTROS);
  const picker = page.locator('.folder-picker-overlay');
  const wsl = picker.getByRole('button', { name: 'WSL', exact: true });
  const local = picker.getByRole('button', { name: 'Local', exact: true });
  const next = picker.getByRole('button', { name: 'Browse Folders →' });
  const distro = picker.getByRole('combobox');
  const waitForRequest = async (count: number) => {
    await expect.poll(() => requests.evaluate(pending => pending.length)).toBe(count);
  };

  await wsl.click();
  await waitForRequest(1);
  await expect(picker.getByText('Loading distros...')).toBeVisible();
  await expect(next).toBeDisabled();
  await requests.evaluate(pending => pending[0].resolve([]));
  await expect(picker.getByText('No WSL distros found.')).toBeVisible();
  await expect(next).toBeDisabled();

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
  await expect(picker.locator('[aria-current="location"]')).toHaveAttribute('title', '/wsl/Fedora');
  await picker.getByRole('button', { name: 'Change' }).click();
  await waitForRequest(5);
  await requests.evaluate(pending => pending[4].resolve(['Debian', 'Fedora']));
  await expect(distro).toHaveValue('Fedora');
  await next.click();
  await expect(picker.locator('[aria-current="location"]')).toHaveAttribute('title', '/wsl/Fedora');
});

test('WSL empty discovery stays on the connection step', async ({ shelfApp: { app, page } }) => {
  await app.evaluate(({ ipcMain }, channel) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => []);
  }, IPC.WSL_LIST_DISTROS);
  const picker = page.locator('.folder-picker-overlay');
  await picker.getByRole('button', { name: 'WSL', exact: true }).click();
  await expect(picker.getByText('No WSL distros found.')).toBeVisible();
  await expect(picker.getByRole('button', { name: 'Browse Folders →' })).toBeDisabled();
  await expect(picker.locator('.fp-header')).toHaveText('New Project');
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
