import type { Page } from '@playwright/test';
import { SSH_TEST } from './ssh-config';
import { test, expect } from './ssh-helpers';
import { projectPage, readActiveTerminalText, globalRequestPanel, modalDismissed } from '../helpers';

test.setTimeout(60_000);

async function connectSeededSshProject(page: Page) {
  const runtime = page.context().pages().find(candidate => candidate !== page
    && new URL(candidate.url()).searchParams.get('projectWindow') === 'ssh-test');
  if (runtime) return runtime;

  await page.locator('.sidebar-item', { hasText: 'SSH Test' }).click({ button: 'right' });
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Enter SSH password to connect')).toBeVisible();
  await page.getByLabel('SSH password').fill(SSH_TEST.password);
  await page.locator('.ssh-project-connect-error').getByRole('button', { name: 'Connect', exact: true }).click();
  await expect.poll(async () => {
    const error = await page.locator('.ssh-project-connect-error [role="alert"]').allTextContents();
    if (error.length) return error.join(' ');
    return page.context().pages().some(candidate => candidate !== page) ? 'connected' : 'waiting for project';
  }).toBe('connected');
  return projectPage(page, 'ssh-test');
}

test('SSH password auth establishes ControlMaster and runs commands', async ({ shelfApp: { page } }) => {
  const runtime = await connectSeededSshProject(page);
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1, { timeout: 15_000 });
  await page.waitForTimeout(3000);

  // Type a command and verify output (xterm buffer, not DOM — WebGL renderer)
  await runtime.keyboard.type('echo __SSH_E2E_TEST__\n');
  await expect.poll(
    async () => await readActiveTerminalText(runtime),
    { timeout: 10_000 },
  ).toContain('__SSH_E2E_TEST__');

  const url = 'https://ssh.example.com/oauth?state=exact-ssh-state';
  await runtime.keyboard.type(`"$BROWSER" '${url}'\n`);
  const popup = await globalRequestPanel(page, '.external-url-intent-overlay');
  await expect(popup).toBeVisible({ timeout: 10_000 });
  await expect(popup.locator('.external-url-intent-url')).toHaveText(url);
  await expect(popup.locator('.external-url-intent-source')).toContainText('Requested by:');
  await popup.page().keyboard.press('Escape').catch(error => { if (!popup.page().isClosed()) throw error; });
  await modalDismissed(popup);
  await expect.poll(async () => readActiveTerminalText(runtime)).not.toContain('6973;external-url;1;');
});

test('SSH ControlMaster multiplexes second session without re-auth', async ({ shelfApp: { page } }) => {
  const runtime = await connectSeededSshProject(page);
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1, { timeout: 5_000 });

  // Open second tab — should not prompt for password (ControlMaster reuse)
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await runtime.keyboard.press(`${modifier}+t`);
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(2, { timeout: 5_000 });

  await runtime.locator('.tab-bar .tab').nth(1).click();
  await runtime.waitForTimeout(3000);

  await runtime.locator('.terminal-container:visible .xterm-screen').click({ force: true });
  await runtime.waitForTimeout(500);

  await runtime.keyboard.type('echo __SSH_TAB2__\n');
  await expect.poll(
    async () => await readActiveTerminalText(runtime),
    { timeout: 10_000 },
  ).toContain('__SSH_TAB2__');
});

test('uploadFile streams a file to the remote host via SSH ControlMaster', async ({ shelfApp: { page } }) => {
  await connectSeededSshProject(page);
  const result = await page.evaluate(async () => {
    // Minimal valid 1x1 PNG
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
      0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
      0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
      0x00, 0x00, 0x02, 0x00, 0x01, 0xe2, 0x21, 0xbc,
      0x33, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
      0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
    return window.shelfApi.connector.uploadFile(
      { type: 'ssh', host: '127.0.0.1', port: 2222, user: 'testuser' },
      '/tmp',
      'paste.png',
      png.buffer,
    );
  });

  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.remotePath).toMatch(/^\/tmp\/\.tmp\/shelf\/[a-z0-9]+-paste\.png$/);
  }
});

test('clearUploads wipes the SSH upload dir and is idempotent', async ({ shelfApp: { page } }) => {
  await connectSeededSshProject(page);
  const ssh = { type: 'ssh' as const, host: '127.0.0.1', port: 2222, user: 'testuser' };

  // Push two distinct files so we have more than one entry to clean.
  const uploads = await page.evaluate(async (conn) => {
    const a = await window.shelfApi.connector.uploadFile(
      conn,
      '/tmp',
      'cleanup-a.txt',
      new TextEncoder().encode('alpha').buffer,
    );
    const b = await window.shelfApi.connector.uploadFile(
      conn,
      '/tmp',
      'cleanup-b.txt',
      new TextEncoder().encode('beta').buffer,
    );
    return { a, b };
  }, ssh);

  expect(uploads.a.ok).toBe(true);
  expect(uploads.b.ok).toBe(true);

  // First clear: should remove the freshly-uploaded files (and any leftover
  // entries from earlier tests in the same worker).
  const first = await page.evaluate(
    (conn) => window.shelfApi.connector.clearUploads(conn, '/tmp'),
    ssh,
  );
  expect(first.ok).toBe(true);
  if (first.ok) {
    expect(first.removed).toBeGreaterThanOrEqual(2);
  }

  // Second clear: directory must still exist but be empty — count is 0.
  // This is the strongest portable proof that the prior call actually wiped
  // the contents (without depending on listDir, which only returns dirs).
  const second = await page.evaluate(
    (conn) => window.shelfApi.connector.clearUploads(conn, '/tmp'),
    ssh,
  );
  expect(second.ok).toBe(true);
  if (second.ok) {
    expect(second.removed).toBe(0);
  }

  // Re-upload after clear must still succeed — the .tmp/shelf dir is intact.
  const reupload = await page.evaluate(
    (conn) => window.shelfApi.connector.uploadFile(
      conn,
      '/tmp',
      'after-clear.txt',
      new TextEncoder().encode('gamma').buffer,
    ),
    ssh,
  );
  expect(reupload.ok).toBe(true);
});
