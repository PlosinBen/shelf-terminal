import { test, expect } from './docker-helpers';
import { connectToProject, readActiveTerminalText, globalRequestPanel, modalDismissed } from '../helpers';

test.setTimeout(30_000);

test('Docker exec spawns terminal and runs commands', async ({ shelfApp: { page } }) => {
  const runtime = await connectToProject(page);

  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1, { timeout: 10_000 });
  await page.waitForTimeout(2000);

  await runtime.keyboard.type('echo __DOCKER_E2E__\n');
  // WebGL renderer paints rows to canvas; read from xterm buffer instead.
  await expect.poll(
    async () => await readActiveTerminalText(runtime),
    { timeout: 10_000 },
  ).toContain('__DOCKER_E2E__');

  const url = 'https://docker.example.com/oauth?state=exact-docker-state';
  await runtime.keyboard.type(`"$BROWSER" '${url}'\n`);
  const popup = await globalRequestPanel(page, '.external-url-intent-overlay');
  await expect(popup).toBeVisible({ timeout: 10_000 });
  await expect(popup.locator('.external-url-intent-url')).toHaveText(url);
  await expect(popup.locator('.external-url-intent-source')).toContainText('Requested by:');
  await popup.page().keyboard.press('Escape').catch(error => { if (!popup.page().isClosed()) throw error; });
  await modalDismissed(popup);
  await expect.poll(async () => readActiveTerminalText(runtime)).not.toContain('6973;external-url;1;');
});

test('uploadFile streams a file into the container via docker exec', async ({ shelfApp: { page } }) => {
  const result = await page.evaluate(async () => {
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
      { type: 'docker', container: 'shelf-test-container' },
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

test('clearUploads wipes the Docker upload dir and is idempotent', async ({ shelfApp: { page } }) => {
  const docker = { type: 'docker' as const, container: 'shelf-test-container' };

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
  }, docker);

  expect(uploads.a.ok).toBe(true);
  expect(uploads.b.ok).toBe(true);

  const first = await page.evaluate(
    (conn) => window.shelfApi.connector.clearUploads(conn, '/tmp'),
    docker,
  );
  expect(first.ok).toBe(true);
  if (first.ok) {
    expect(first.removed).toBeGreaterThanOrEqual(2);
  }

  // Idempotency: directory still exists but is empty after the first clear.
  const second = await page.evaluate(
    (conn) => window.shelfApi.connector.clearUploads(conn, '/tmp'),
    docker,
  );
  expect(second.ok).toBe(true);
  if (second.ok) {
    expect(second.removed).toBe(0);
  }

  // Re-upload after clear still works — the dir is intact, not deleted.
  const reupload = await page.evaluate(
    (conn) => window.shelfApi.connector.uploadFile(
      conn,
      '/tmp',
      'after-clear.txt',
      new TextEncoder().encode('gamma').buffer,
    ),
    docker,
  );
  expect(reupload.ok).toBe(true);
});
