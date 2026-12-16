import { test, expect, findGlobalRequestPanel, modalDismissed, projectPage, shelfModalPanel } from '../helpers';
import type { ElectronApplication, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { LINK_OPEN, LOCAL_DOCUMENT_SCHEME } from '../../src/shared/link-open-intent';
import { WEB_SESSION_PARTITION } from '../../src/shared/web-session';

test.use({ homeProjectDirectories: false });
test.setTimeout(60_000);
const docker = (...args: string[]) => execFileSync('docker', args, { timeout: 15_000 }).toString().trim();
const documentFixtures = `
  mkdir -p "$1"
  printf '%s' '# Worker Markdown

![Worker image](./preview.png)' > "$1/README.md"
  printf '%s' '<link rel="stylesheet" href="./style.css"><h1>Worker HTML</h1>
    <script src="./preview.js"></script><script src="./host-only.js"></script>
    <img id="alias" src="./alias.png"><img id="escape" src="./..%2Foutside.png">' > "$1/index.html"
  printf '%s' 'h1 { color: rgb(12, 34, 56); }' > "$1/style.css"
  printf '%s' 'window.workerResource = true' > "$1/preview.js"
  printf '%s' 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC' | base64 -d > "$1/preview.png"
  cp "$1/preview.png" "$1/../outside.png"
  ln -s ../outside.png "$1/alias.png"
  printf '%s' 'invalid signature' > "$1/wrong.png"
`;

async function verifyDocumentTabs(app: ElectronApplication, shell: Page, projectId: string, remoteLabel: string) {
  await shell.evaluate(({ id, attrs }) => {
    const owner = document.createElement('div');
    owner.setAttribute(attrs.projectAttribute, id);
    owner.setAttribute(attrs.noteAttribute, 'document-fixture');
    const anchor = document.createElement('a');
    anchor.id = 'remote-document-link';
    anchor.textContent = 'Document fixture';
    owner.appendChild(anchor);
    document.body.appendChild(owner);
  }, { id: projectId, attrs: LINK_OPEN });
  const anchor = shell.locator('#remote-document-link');
  const clickLink = async (url: string) => {
    await anchor.evaluate((element, href) => element.setAttribute('href', href), url);
    await anchor.click();
  };
  const previewPanel = () => shelfModalPanel(shell, '.link-preview-panel');
  const open = async (name: string) => {
    await clickLink('./' + name);
    const preview = await previewPanel();
    await expect(preview.locator('.link-preview-content')).toContainText('Worker');
    await preview.getByRole('button', { name: 'Open in Web tab' }).click();
    await modalDismissed(preview);
  };
  const guestAt = (url: string, script: string) => app.evaluate(({ webContents }, { url, script }) => {
    const guest = webContents.getAllWebContents().find(contents =>
      contents.getType() === 'webview' && contents.getURL() === url);
    return guest?.executeJavaScript(script);
  }, { url, script });
  const guest = (name: string, script: string) => guestAt(`${LOCAL_DOCUMENT_SCHEME}://preview/${name}`, script);
  await open('README.md');
  const page = await projectPage(shell, projectId);
  const web = page.locator('.web-tab:visible');
  await expect(web.locator('.web-tab-address')).toHaveValue(/README\.md$/);
  await expect(web.locator('.web-tab-identity')).toHaveText(remoteLabel);
  await expect(web.locator('.web-tab-identity')).toHaveAttribute('title', 'This document is stored on the remote project');
  await expect.poll(() => guest('README.md', `[
    document.querySelector('h1')?.textContent,
    document.querySelector('img')?.naturalWidth,
    document.querySelectorAll('.reading-width-handle').length
  ]`)).toEqual(['Worker Markdown', 1, 2]);
  const partition = await web.locator('webview').getAttribute('partition');
  expect(partition).toMatch(/^shelf-document-/);
  expect(await app.evaluate(({ session }, { scheme, web }) =>
    session.fromPartition(web).protocol.isProtocolHandled(scheme),
  { scheme: LOCAL_DOCUMENT_SCHEME, web: WEB_SESSION_PARTITION })).toBe(false);

  await open('index.html');
  await expect(web.locator('.web-tab-address')).toHaveValue(/index\.html$/);
  await expect(web.locator('.web-tab-identity')).toHaveText(remoteLabel);
  await expect.poll(() => guest('index.html', `[
    document.querySelector('h1')?.textContent,
    getComputedStyle(document.querySelector('h1')).color,
    window.workerResource === true,
    typeof window.hostResource,
    document.querySelector('#alias').naturalWidth,
    document.querySelector('#escape').naturalWidth
  ]`)).toEqual(['Worker HTML', 'rgb(12, 34, 56)', true, 'undefined', 0, 0]);

  await clickLink('./preview.png');
  await expect(web.locator('.web-tab-address')).toHaveValue(/preview\.png$/);
  await expect(web.locator('.web-tab-identity')).toHaveText(remoteLabel);
  await expect.poll(() => guest('preview.png', "document.querySelector('img')?.naturalWidth")).toBe(1);
  await clickLink('./wrong.png');
  const preview = await previewPanel();
  await expect(preview).toContainText('Image content does not match');
  await preview.getByRole('button', { name: 'Close' }).click();
  await modalDismissed(preview);

  let hostHits = 0;
  const server = createServer((_request, response) => {
    hostHits++;
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    response.end('<main>Host loopback page</main>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    await clickLink(url);
    await expect(web.locator('.web-tab-address')).toHaveValue(url);
    await expect(web.locator('webview')).toHaveAttribute('partition', WEB_SESSION_PARTITION);
    await expect(web.locator('.web-tab-identity')).toHaveText('Local');
    await expect(web.locator('.web-tab-identity')).toHaveAttribute('title', /local network and browser sign-in/);
    await expect.poll(() => hostHits, { timeout: 20_000 }).toBeGreaterThan(0);
    await expect.poll(() => guestAt(url, "document.querySelector('main')?.textContent")).toBe('Host loopback page');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

test('SSH preview uses an explicitly authenticated source connector and preserves raw file intent', async ({ shelfApp: { app, page } }) => {
  test.skip(process.platform === 'win32', 'Password fixture requires the Unix ControlMaster lifecycle');
  const container = `shelf-link-preview-ssh-${randomUUID()}`;
  docker('run', '-d', '--name', container, '-p', '127.0.0.1::2222', '-e', 'USER_NAME=preview', '-e', 'USER_PASSWORD=preview-pass', '-e', 'PASSWORD_ACCESS=true', 'linuxserver/openssh-server:latest');
  try {
    await expect.poll(() => docker('exec', container, 'sh', '-c', 'netstat -lnt | grep -q ":2222 " && echo ready || echo waiting'), { timeout: 20_000 }).toBe('ready');
    const port = Number(docker('port', container, '2222/tcp').split(':').at(-1));
    const connection = { type: 'ssh' as const, host: '127.0.0.1', port, user: 'preview' };
    docker('exec', container, 'sh', '-c', 'mkdir -p /tmp/preview-worker; printf "%s\\n%s" "SSH remote first" "SSH remote second" > /tmp/preview-worker/source.txt');
    docker('exec', container, 'sh', '-c', documentFixtures, 'fixture', '/tmp/preview-worker');
    const project = await page.evaluate(connection => window.shelfApi.project.add({ name: 'SSH Preview', cwd: '/tmp/preview-worker', connection, maxTabs: 5 }), connection);
    await page.reload();
    const input = { url: './source.txt#L2', reason: 'Preview source', source: { kind: 'project-note' as const, projectId: project.id, noteId: 'ssh-note' } };
    const disconnected = await page.evaluate(input => window.shelfApi.linkOpen(input), input);
    expect(disconnected).toMatchObject({ kind: 'message', url: './source.txt#L2' });
    expect(disconnected.kind === 'message' && disconnected.title).toContain('disconnected');
    // Authentication is an explicit test/user operation, never performed by read.
    await page.evaluate(connection => window.shelfApi.connector.connect(connection, 'preview-pass'), connection);
    await page.evaluate(({ projectId, attrs }) => {
      const owner = document.createElement('div');
      owner.setAttribute(attrs.projectAttribute, projectId); owner.setAttribute(attrs.noteAttribute, 'ssh-note');
      const a = document.createElement('a'); a.id = 'ssh-preview-link'; a.href = './source.txt#L2'; a.textContent = 'SSH source';
      owner.appendChild(a); document.body.appendChild(owner);
    }, { projectId: project.id, attrs: LINK_OPEN });
    await page.locator('#ssh-preview-link').click();
    const preview = page.getByRole('dialog', { name: 'Link preview' });
    await expect(preview.locator('.link-preview-selected')).toContainText('SSH remote second');
    await expect(preview.locator('.link-preview-original')).toHaveText('./source.txt#L2');
    await expect.poll(async () => !!await findGlobalRequestPanel(page, '.external-url-intent-overlay')).toBe(false);
    await preview.getByRole('button', { name: 'Close' }).click();
    await verifyDocumentTabs(app, page, project.id, 'SSH');
  } finally {
    docker('rm', '-f', container);
  }
});

test('remote Docker preview reads only source-worker bytes and fails explicitly without fallback', async ({ shelfApp: { app, page, userDataDir } }) => {
  test.skip(process.platform === 'win32', 'The Docker host-file collision fixture requires a POSIX host path');
  const container = `shelf-link-preview-${randomUUID()}`;
  const cwd = path.join(userDataDir, 'remote-project');
  const filename = "source 'quoted'.html";
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, filename), 'HOST CONTENT MUST NEVER BE READ');
  fs.writeFileSync(path.join(cwd, 'README.md'), '# Host Markdown');
  fs.writeFileSync(path.join(cwd, 'index.html'), '<h1>Host HTML</h1>');
  fs.writeFileSync(path.join(cwd, 'style.css'), 'h1 { color: red; }');
  fs.writeFileSync(path.join(cwd, 'preview.png'), 'HOST CONTENT MUST NEVER BE READ');
  fs.writeFileSync(path.join(cwd, 'host-only.js'), 'window.hostResource = true');
  docker('run', '-d', '--name', container, '--network', 'none', '--user', '65534:65534', 'alpine:3.19', 'sleep', '300');
  try {
    docker('exec', '--user', '0', container, 'sh', '-c',
      'mkdir -p "$1"; printf "%s\\n%s" "<script>window.remoteExecuted=true</script>" "remote line two" > "$1/$2"; printf "\\000" > "$1/binary"; head -c 1048577 /dev/zero > "$1/large"; printf secret > "$1/private"; chmod 600 "$1/private"',
      'fixture', cwd, filename);
    docker('exec', '--user', '0', container, 'sh', '-c', documentFixtures, 'fixture', cwd);
    const project = await page.evaluate(({ cwd, container }) => window.shelfApi.project.add({ name: 'Remote Preview', cwd, connection: { type: 'docker', container }, maxTabs: 5 }), { cwd, container });
    await page.reload();
    await expect(page.locator('.sidebar-item', { hasText: 'Remote Preview' })).toBeVisible();
    await page.evaluate(({ id, attrs }) => {
      const owner = document.createElement('div');
      owner.setAttribute(attrs.projectAttribute, id);
      owner.setAttribute(attrs.noteAttribute, 'remote-note');
      const a = document.createElement('a'); a.id = 'remote-preview-link'; a.textContent = 'Remote file';
      owner.appendChild(a); document.body.appendChild(owner);
    }, { id: project.id, attrs: LINK_OPEN });
    const preview = page.getByRole('dialog', { name: 'Link preview' });
    const open = async (url: string) => {
      await page.locator('#remote-preview-link').evaluate((a, href) => a.setAttribute('href', href), url);
      await page.locator('#remote-preview-link').click();
      await expect(preview).toBeVisible();
      await expect(preview.locator('.link-preview-original')).toHaveText(url);
    };
    for (const url of [`./${encodeURIComponent(filename)}#L2`, `file://${cwd}/${encodeURIComponent(filename)}#L2`, `${cwd}/${encodeURIComponent(filename)}:2:1`]) {
      await open(url);
      await expect(preview.getByRole('heading')).toHaveText(filename);
      await expect(preview.getByRole('button', { name: 'Close' })).toBeFocused();
      await expect(preview.getByRole('button', { name: 'Open in Web tab' })).toBeVisible();
      await preview.getByRole('button', { name: 'Copy link' }).press('Enter');
      await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(url);
      await expect(preview.locator('.link-preview-selected')).toContainText('remote line two');
      await expect(preview.locator('.link-preview-content')).toContainText('<script>window.remoteExecuted=true</script>');
      expect(await page.evaluate(() => (window as unknown as { remoteExecuted?: boolean }).remoteExecuted)).toBeUndefined();
      await preview.getByRole('button', { name: 'Close' }).click();
    }
    for (const [url, reason] of [['./missing', 'regular file'], ['./binary', 'Binary'], ['./large', '1 MiB'], ['./private', 'permissions'], ['.', 'regular file']]) {
      await open(url);
      await expect(preview).toContainText(reason);
      await expect(preview.locator('.link-preview-content')).toHaveCount(0);
      await expect.poll(async () => !!await findGlobalRequestPanel(page, '.external-url-intent-overlay')).toBe(false);
      await preview.getByRole('button', { name: 'Close' }).click();
    }
    await verifyDocumentTabs(app, page, project.id, 'Docker');
    docker('stop', '-t', '0', container);
    const disconnected = await page.evaluate(async ({ projectId, filename }) => {
      const source = { kind: 'project-note' as const, projectId, noteId: 'remote-note' };
      return [
        await window.shelfApi.linkOpen({ url: './' + encodeURIComponent(filename), reason: 'Read source', source }),
        await window.shelfApi.openLocalDocument({ url: './index.html', reason: 'Open document', source }),
      ];
    }, { projectId: project.id, filename });
    for (const result of disconnected) {
      expect(result).toMatchObject({ kind: 'message', title: 'Remote connection is disconnected' });
    }
  } finally {
    docker('rm', '-f', container);
  }
});

test('WSL previews documents and images through the selected distro', async ({ shelfApp: { app, page } }) => {
  test.skip(process.platform !== 'win32', 'Requires a Windows host with wsl.exe and an installed distro');
  const distro = process.env.SHELF_WSL_TEST_DISTRO || 'Ubuntu';
  const wsl = (...args: string[]) => execFileSync('wsl.exe', ['-d', distro, '--', ...args], { timeout: 15_000 });
  const root = '/tmp/shelf-link-preview-' + randomUUID();
  const cwd = root + '/documents';
  try {
    wsl('sh', '-c', documentFixtures, 'fixture', cwd);
    const project = await page.evaluate(({ cwd, distro }) => window.shelfApi.project.add({
      name: 'WSL Preview', cwd, connection: { type: 'wsl', distro }, maxTabs: 5,
    }), { cwd, distro });
    await page.reload();
    await verifyDocumentTabs(app, page, project.id, 'WSL');
  } finally {
    wsl('rm', '-rf', root);
  }
});
