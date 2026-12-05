import { test, expect } from './ssh-helpers';
import fs from 'node:fs';
import path from 'node:path';
import { SSH_TEST } from './ssh-config';

test.use({ seedSshProject: false });
test.setTimeout(60_000);

test('Folder Picker shows SSH authentication failure and accepts corrected credentials', async ({ shelfApp: { page, userDataDir } }) => {
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  const picker = page.locator('.folder-picker-overlay');
  const ssh = picker.getByRole('button', { name: 'SSH', exact: true });
  const next = picker.getByRole('button', { name: 'Connect & Browse', exact: true });
  await ssh.click();

  const host = picker.getByLabel('Host', { exact: true });
  const port = picker.getByLabel('Port (optional)', { exact: true });
  const user = picker.getByLabel('User (optional)', { exact: true });
  const password = picker.getByLabel('Password (optional)', { exact: true });
  await host.fill(SSH_TEST.host);
  await port.fill(String(SSH_TEST.port));
  await user.fill(SSH_TEST.user);
  await password.fill('incorrect-test-password');
  await next.click();

  await expect(next).toBeVisible({ timeout: 20_000 });
  const error = picker.getByRole('alert');
  await expect(error).toContainText('SSH authentication failed');
  await expect(ssh).toHaveClass(/active/);
  await expect(host).toHaveValue(SSH_TEST.host);
  await expect(port).toHaveValue(String(SSH_TEST.port));
  await expect(user).toHaveValue(SSH_TEST.user);
  await expect(password).toBeEditable();

  await password.fill(SSH_TEST.password);
  await picker.getByRole('button', { name: 'Test Connection' }).click();
  await expect(picker.getByText('Succeeded')).toBeVisible();
  await expect(password).toHaveValue('');
  await picker.getByRole('button', { name: 'Browse Folders →' }).click();
  await expect(picker.locator('[aria-current="location"]')).toBeVisible({ timeout: 20_000 });
  await expect(picker.getByText('SSH authentication failed')).toHaveCount(0);
  await expect(picker.locator('.fp-browser-error')).toHaveCount(0);

  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(picker).toBeHidden();
  await expect(page.locator('.sidebar-item')).toContainText(`${SSH_TEST.user}@${SSH_TEST.host}:`);
  const document = fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf-8');
  expect(JSON.parse(document).schemaVersion).toBe(5);
  expect(document).not.toContain('"password"');
  expect(fs.readFileSync(path.join(userDataDir, 'ssh-servers.json'), 'utf-8')).not.toContain('"password"');

  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  await ssh.click();
  await expect(error).toHaveCount(0);
});
