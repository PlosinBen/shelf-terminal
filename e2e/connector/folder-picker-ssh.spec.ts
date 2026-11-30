import { test, expect } from './ssh-helpers';
import { SSH_TEST } from './ssh-config';

test.use({ seedSshProject: false });
test.setTimeout(60_000);

test('Folder Picker shows SSH authentication failure and accepts corrected credentials', async ({ shelfApp: { page } }) => {
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  const picker = page.locator('.folder-picker-overlay');
  const ssh = picker.getByRole('button', { name: 'SSH', exact: true });
  const next = picker.getByRole('button', { name: 'Next', exact: true });
  await ssh.click();

  const host = picker.getByPlaceholder('example.com');
  const port = picker.getByPlaceholder('22');
  const user = picker.getByPlaceholder('root');
  const password = picker.getByPlaceholder('optional');
  await host.fill(SSH_TEST.host);
  await port.fill(String(SSH_TEST.port));
  await user.fill(SSH_TEST.user);
  await password.fill('incorrect-test-password');
  await next.click();

  await expect(next).toBeVisible({ timeout: 20_000 });
  const error = picker.locator('.conn-form-body').getByRole('alert');
  await expect(error).toHaveText('SSH authentication failed');
  await expect(ssh).toHaveClass(/active/);
  await expect(host).toHaveValue(SSH_TEST.host);
  await expect(port).toHaveValue(String(SSH_TEST.port));
  await expect(user).toHaveValue(SSH_TEST.user);
  await expect(password).toBeEditable();

  await password.fill(SSH_TEST.password);
  await next.click();
  await expect(picker.locator('.fp-browser-path')).toHaveText(/^\//, { timeout: 20_000 });
  await expect(picker.locator('.fp-browser-loading-overlay')).toBeHidden();
  await expect(picker.getByText('SSH authentication failed')).toHaveCount(0);
  await expect(picker.locator('.fp-browser-error')).toHaveCount(0);

  await picker.getByText('..', { exact: true }).click();
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(picker).toBeHidden();
  await expect(page.locator('.sidebar-item')).toContainText(`${SSH_TEST.user}@${SSH_TEST.host}:`);

  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  await ssh.click();
  await expect(error).toHaveCount(0);
});
