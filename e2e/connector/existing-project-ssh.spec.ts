import { test, expect } from './ssh-helpers';
import { SSH_TEST } from './ssh-config';
import { connectToProject, readActiveTerminalText } from '../helpers';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const invalidPassword = 'invalid-saved-fixture-password';
test.use({ savedSshPassword: invalidPassword });

test('confirms a changed host key, prompts for a password and retries authentication and opens a working terminal', async ({ shelfApp: { page, userDataDir } }) => {
  const previousKey = path.join(userDataDir, 'old-fixture-key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', previousKey]);
  const knownHosts = path.join(userDataDir, 'ssh_known_hosts');
  const oldEntry = `[${SSH_TEST.host}]:${SSH_TEST.port} ${fs.readFileSync(`${previousKey}.pub`, 'utf8')}`;
  fs.writeFileSync(knownHosts, oldEntry);
  const confirmations = await page.evaluateHandle(() => {
    const messages: string[] = [];
    window.confirm = message => {
      messages.push(message);
      return messages.length > 1;
    };
    return messages;
  });
  const connect = async () => {
    await page.locator('.sidebar-item', { hasText: 'SSH Test' }).click({ button: 'right' });
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
  };

  await connect();
  await expect.poll(() => confirmations.jsonValue()).toEqual([expect.stringContaining('New fingerprint: SHA256:')]);
  expect(fs.readFileSync(knownHosts, 'utf8')).toBe(oldEntry);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.tab-bar .tab')).toHaveCount(0);

  await connect();
  await expect(page.getByText('Enter SSH password to connect')).toBeVisible({ timeout: 10_000 });
  expect(await confirmations.jsonValue()).toHaveLength(2);
  expect(fs.readFileSync(knownHosts, 'utf8')).not.toBe(oldEntry);
  await expect(page.locator('.tab-bar .tab')).toHaveCount(0);

  const password = page.getByLabel('SSH password');
  await expect(password).toHaveAttribute('type', 'password');
  await expect(password).toHaveValue('');
  await password.fill('another-invalid-fixture-password');
  await page.locator('.ssh-project-connect-error').getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('SSH authentication failed', { timeout: 10_000 });
  await expect(password).toHaveValue('');
  await password.fill(SSH_TEST.password);
  const runtime = await connectToProject(page, () => page.getByRole('button', { name: 'Retry connection' }).click());

  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1);
  await expect.poll(() => readActiveTerminalText(runtime)).toMatch(/[$#]\s*$/);
  await runtime.keyboard.type('printf "__SSH_RETRY_%s__\\n" OK\n');
  await expect.poll(() => readActiveTerminalText(runtime)).toContain('__SSH_RETRY_OK__');
  expect(await confirmations.jsonValue()).toHaveLength(2);
});
