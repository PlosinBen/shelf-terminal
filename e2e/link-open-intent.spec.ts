import { expect, test, connectToProject, modalDismissed, openAgentTab, projectPage, selectTheme, sendAgentPrompt, shelfModalPanel, stubLocalFonts, globalRequestPanel, findGlobalRequestPanel } from './helpers';
import { LINK_OPEN, LOCAL_DOCUMENT_SCHEME } from '../src/shared/link-open-intent';
import { IPC } from '../src/shared/ipc-channels';
import { WEB_SESSION_PARTITION } from '../src/shared/web-session';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

// These cases own no home-directory fixture and can run beside other checkouts.
test.use({ homeProjectDirectories: false });

test('Agent image links open isolated Web tabs directly and return to the conversation', async ({ shelfApp: { app, page: shell, userDataDir } }, testInfo) => {
  const dir = fs.mkdtempSync(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'shelf-link-images-'));
  try {
    const largeName = 'large screenshot.png';
    const smallName = 'quota-tooltip-narrow-hover.png';
    const large = path.join(dir, largeName);
    const small = path.join(dir, smallName);
    const smallSource = process.env.SHELF_E2E_SCREENSHOT;
    await shell.evaluate(cwd => window.shelfApi.project.add({
      name: 'Image links', cwd, connection: { type: 'local' }, maxTabs: 5,
    }), userDataDir);
    await shell.reload();
    await shell.locator('.sidebar-item', { hasText: 'Image links' }).click();
    const page = await connectToProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'text:Image comparison');
    const agent = page.locator('.agent-view:visible');
    await expect(agent).toContainText('Image comparison');
    if (smallSource) fs.copyFileSync(smallSource, small);
    else await page.screenshot({ path: small });
    const jpegName = 'comparison.jpg';
    const jpeg = path.join(dir, jpegName);
    const images = await app.evaluate(({ nativeImage }, small) => {
      const screenshot = nativeImage.createFromPath(small);
      if (screenshot.isEmpty()) throw new Error('Could not decode screenshot fixture');
      return {
        png: screenshot.resize({ width: 3200 }).toPNG().toString('base64'),
        jpeg: screenshot.resize({ width: 320 }).toJPEG(90).toString('base64'),
      };
    }, small);
    fs.writeFileSync(large, Buffer.from(images.png, 'base64'));
    fs.writeFileSync(jpeg, Buffer.from(images.jpeg, 'base64'));
    const binary = path.join(dir, 'binary.png');
    fs.writeFileSync(binary, Buffer.from([0, 1, 2, 3]));
    const corrupt = path.join(dir, 'corrupt.png');
    fs.writeFileSync(corrupt, Buffer.from(images.png, 'base64').subarray(0, 12));
    const asLink = (name: string, filename: string) => `[${name}](${pathToFileURL(filename).href})`;
    await sendAgentPrompt(page, `text:${[
      asLink('Before', large), asLink('After', small), asLink('JPEG', jpeg),
      asLink('Binary', binary), asLink('Corrupt', corrupt),
      asLink('Missing', path.join(dir, 'missing.png')),
    ].join(' ')}`);
    const preview = page.getByRole('dialog', { name: 'Link preview' });
    for (const [name, error] of [
      ['Binary', 'Binary files cannot be previewed'], ['Corrupt', 'Binary files cannot be previewed'], ['Missing', 'ENOENT'],
    ]) {
      await agent.getByRole('link', { name }).click();
      await expect(preview).toContainText(error);
      await preview.getByRole('button', { name: 'Close' }).click();
    }

    const open = async (name: string) => {
      await agent.getByRole('link', { name }).click();
      await expect(page.locator('.web-tab:visible')).toBeVisible();
      await expect(preview).toHaveCount(0);
    };
    const inspect = (filename: string) => app.evaluate(({ webContents }, filename) => {
      const guest = webContents.getAllWebContents().find(item =>
        item.getType() === 'webview' && item.getURL().endsWith('/' + encodeURIComponent(filename)));
      return guest?.executeJavaScript(`(() => {
        const image = document.querySelector('img');
        if (!image?.naturalWidth) return null;
        const { top, left, right, bottom, width, height } = image.getBoundingClientRect();
        return {
          naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight, width, height,
          fits: top >= 0 && left >= 0 && right <= innerWidth && bottom <= innerHeight,
          isolated: typeof window.shelfApi === 'undefined' && typeof window.require === 'undefined',
        };
      })()`);
    }, filename);
    const capture = async (filename: string, label: string) => {
      const png = await app.evaluate(async ({ webContents }, filename) => {
        const guest = webContents.getAllWebContents().find(item =>
          item.getType() === 'webview' && item.getURL().endsWith('/' + encodeURIComponent(filename)));
        if (!guest) throw new Error('Image guest is missing');
        return (await guest.capturePage()).toPNG().toString('base64');
      }, filename);
      const file = testInfo.outputPath(label + '.png');
      fs.writeFileSync(file, Buffer.from(png, 'base64'));
      await testInfo.attach(label, { path: file, contentType: 'image/png' });
    };
    const clickImage = () => app.evaluate(({ webContents }, filename) => {
      const guest = webContents.getAllWebContents().find(item =>
        item.getType() === 'webview' && item.getURL().endsWith('/' + encodeURIComponent(filename)));
      if (!guest) throw new Error('Image guest is missing');
      return guest.executeJavaScript(`(() => {
        const rect = document.querySelector('img').getBoundingClientRect();
        return { x: Math.floor((rect.left + Math.min(rect.right, innerWidth)) / 2),
          y: Math.floor((rect.top + Math.min(rect.bottom, innerHeight)) / 2) };
      })()`).then(point => {
        guest.sendInputEvent({ ...point, type: 'mouseDown', button: 'left', clickCount: 1 });
        guest.sendInputEvent({ ...point, type: 'mouseUp', button: 'left', clickCount: 1 });
      });
    }, largeName);
    const tab = (name: string) => page.locator('.tab-bar .tab', { hasText: name });
    const agentTab = page.locator('.tab-bar .tab.active .tab-activate');
    const original = (await agentTab.getAttribute('aria-label'))!;
    await open('Before');
    await expect(tab(largeName)).toBeVisible();
    await expect.poll(() => inspect(largeName)).toMatchObject({ naturalWidth: 3200, fits: true, isolated: true });
    await capture(largeName, 'large-image-fit');
    await clickImage();
    await expect.poll(() => inspect(largeName)).toMatchObject({ width: 3200, fits: false });
    await capture(largeName, 'large-image-original-size');
    await clickImage();
    await expect.poll(() => inspect(largeName)).toMatchObject({ fits: true });

    await page.getByRole('button', { name: original, exact: true }).click();
    await open('After');
    await expect(tab(smallName)).toBeVisible();
    await expect(tab(largeName)).toBeVisible();
    await expect.poll(() => inspect(smallName)).toMatchObject({ fits: true, isolated: true });
    await capture(smallName, 'conversation-screenshot-fit');
    await tab(largeName).locator('.tab-activate').click();
    await expect(page.locator('.web-tab:visible .web-tab-address')).toHaveValue(/large%20screenshot\.png$/);
    await tab(largeName).locator('.tab-close').click();
    await expect(agent).toBeVisible();
    await expect(tab(smallName)).toBeVisible();
    await tab(smallName).locator('.tab-activate').click();
    await tab(smallName).locator('.tab-close').click();
    await expect(agent.getByRole('link', { name: 'Before' })).toBeVisible();
    await open('JPEG');
    await expect.poll(() => inspect(jpegName)).toMatchObject({ naturalWidth: 320, fits: true, isolated: true });
    await tab(jpegName).locator('.tab-close').click();
    await expect(agent).toBeVisible();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('saved tab limits apply immediately to local document previews and the tab bar', async ({ shelfApp: { page: shell, userDataDir } }) => {
  fs.writeFileSync(path.join(userDataDir, 'limit.html'), '<h1>Tab limit demo</h1>');
  await shell.evaluate(async cwd => {
    await window.shelfApi.project.add({ name: 'Tab limit project', cwd, connection: { type: 'local' }, maxTabs: 5 });
  }, userDataDir);
  await shell.reload();
  await stubLocalFonts(shell);
  const project = shell.locator('.sidebar-item', { hasText: 'Tab limit project' });
  await project.click();
  const page = await connectToProject(shell);
  const tabs = page.locator('.tab-bar .tab');
  const add = page.getByRole('button', { name: 'New tab' });
  const saveLimit = async (value: string) => {
    await shell.getByRole('button', { name: 'Settings', exact: true }).click();
    const panel = await shelfModalPanel(shell, 'settings', '.settings-panel');
    await panel.getByLabel('Max Tabs', { exact: true }).fill(value);
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await modalDismissed(panel);
  };

  await expect(tabs).toHaveCount(1);
  await saveLimit('1');
  const full = 'Tab limit reached (1 of 1 tabs)';
  await expect(add).toBeDisabled();
  await add.hover();
  await expect(page.getByRole('tooltip', { name: full })).toBeVisible();
  await page.mouse.move(0, 150);
  const tabTrigger = tabs.first().locator('.tab-activate');
  await tabTrigger.focus();
  await page.keyboard.press('Tab');
  await expect(tabTrigger).toBeFocused();
  await add.focus();
  await page.keyboard.press('Tab');
  await expect(add).toBeFocused();
  await expect(add).toHaveAccessibleDescription(full);
  await expect(page.getByRole('tooltip', { name: full })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('group', { name: 'New tab types' })).toHaveCount(0);

  await shell.getByRole('button', { name: 'Notes', exact: true }).click();
  await shell.locator('.notes-new-btn').click();
  await shell.locator('.notes-textarea').fill('[Demo](./limit.html)');
  await shell.locator('.notes-mode-btn', { hasText: 'Preview' }).click();
  const demo = shell.locator('.notes-preview').getByRole('link', { name: 'Demo' });
  await demo.click();
  const preview = await shelfModalPanel(shell, 'linkPreview', '.link-preview-panel');
  await preview.getByRole('button', { name: 'Open in Web tab' }).press('Enter');
  await expect(preview.getByRole('alert')).toHaveText(full);
  await expect(tabs).toHaveCount(1);
  await preview.getByRole('button', { name: 'Close', exact: true }).click();
  await modalDismissed(preview);

  await saveLimit('2');
  await expect(add).toBeEnabled();
  await demo.click();
  const reopened = await shelfModalPanel(shell, 'linkPreview', '.link-preview-panel');
  await reopened.getByRole('button', { name: 'Open in Web tab' }).click();
  await modalDismissed(reopened);
  await expect(page.locator('.web-tab:visible .web-tab-address')).toHaveValue(/\/limit\.html$/);
  await expect(tabs).toHaveCount(2);

  await saveLimit('1');
  await expect(tabs).toHaveCount(2);
  await expect(add).toHaveAccessibleDescription('Tab limit reached (2 of 1 tabs)');
  await tabs.last().locator('.tab-close').click();
  await expect(tabs).toHaveCount(1);
  await expect(add).toBeDisabled();

  await shell.reload();
  await project.click();
  await expect(tabs).toHaveCount(1);
  await expect(add).toHaveAccessibleDescription(full);
});

test('local document tabs from Notes render interactive HTML and Markdown in their source project', async ({ shelfApp: { app, page, userDataDir } }) => {
  const cwd = path.join(userDataDir, 'document-project');
  const other = path.join(userDataDir, 'other-project');
  fs.mkdirSync(cwd);
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(cwd, 'demo page.html'), `<!doctype html><link rel="stylesheet" href="./style.css">
    <h1>Interactive demo</h1><button onclick="this.textContent = 'Running'">Start</button>
    <img id="local" src="./icon.svg"><img id="alias" src="./alias.svg">
    <a id="intro" href="./intro.md">Introduction</a><a id="missing" href="./missing.html">Missing</a>
    <a id="outside" href="https://example.invalid/">Outside</a>`);
  fs.writeFileSync(path.join(cwd, 'style.css'), 'h1 { color: rgb(12, 34, 56); }');
  const icon = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12"/></svg>';
  fs.writeFileSync(path.join(cwd, 'icon.svg'), icon);
  fs.writeFileSync(path.join(other, 'outside.svg'), icon);
  if (process.platform !== 'win32') fs.symlinkSync(path.join(other, 'outside.svg'), path.join(cwd, 'alias.svg'));
  fs.writeFileSync(path.join(cwd, 'intro.md'), '# Introduction\n\nA paragraph.\n\n```js\nconst value = 1;\n```\n\n[HTML](./demo%20page.html)');
  fs.writeFileSync(path.join(cwd, 'notes.txt'), 'Plain text');
  const id = await page.evaluate(async ({ cwd, other }) => {
    const project = await window.shelfApi.project.add({ name: 'Documents', cwd, connection: { type: 'local' }, maxTabs: 5 });
    await window.shelfApi.project.add({ name: 'Other project', cwd: other, connection: { type: 'local' }, maxTabs: 5 });
    return project.id;
  }, { cwd, other });
  await page.reload();
  const source = page.locator('.sidebar-item', { hasText: 'Documents' });
  const elsewhere = page.locator('.sidebar-item', { hasText: 'Other project' });
  await source.click();
  await page.locator('.right-tab-btn', { hasText: 'Notes' }).click();
  await page.locator('.notes-new-btn').click();
  await page.locator('.notes-textarea').fill('[Demo](./demo%20page.html) [Markdown](./intro.md) [Plain](./notes.txt)');
  await page.locator('.notes-mode-btn', { hasText: 'Preview' }).click();
  const notes = page.locator('.notes-preview');
  const preview = page.getByRole('dialog', { name: 'Link preview' });
  const open = preview.getByRole('button', { name: 'Open in Web tab' });
  await notes.getByRole('link', { name: 'Plain' }).click();
  await expect(preview.locator('.link-preview-content')).toContainText('Plain text');
  await expect(open).toHaveCount(0);
  await preview.getByRole('button', { name: 'Close' }).click();

  const runGuest = (code: string) => app.evaluate(({ webContents }, javascript) => {
    const guest = webContents.getAllWebContents().find(item => item.getType() === 'webview');
    return guest?.executeJavaScript(javascript);
  }, code);
  const clickGuest = (selector: string) => app.evaluate(async ({ webContents }, selector) => {
    const guest = webContents.getAllWebContents().find(item => item.getType() === 'webview');
    if (!guest) throw new Error('Expected document guest');
    const point = await guest.executeJavaScript(`(() => {
      const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    })()`);
    guest.sendInputEvent({ ...point, type: 'mouseDown', button: 'left', clickCount: 1 });
    guest.sendInputEvent({ ...point, type: 'mouseUp', button: 'left', clickCount: 1 });
  }, selector);
  await notes.getByRole('link', { name: 'Demo' }).click();
  await expect(preview.locator('.link-preview-content')).toContainText('<button onclick=');
  // Change the active project while the preview is open, without consuming the modal click.
  await elsewhere.evaluate((element: HTMLElement) => element.click());
  await open.click();
  await expect(preview).toHaveCount(0);
  const runtime = await projectPage(page, id);
  const activeWeb = runtime.locator('.web-tab:visible');
  await expect(activeWeb.locator('.web-tab-identity')).toHaveCount(0);
  await expect(activeWeb.locator('.web-tab-address')).toHaveValue(/\/demo%20page\.html$/);
  await expect.poll(() => runGuest(`document.querySelector('h1')?.textContent`)).toBe('Interactive demo');
  expect(await runGuest(`document.querySelectorAll('.reading-width-handle').length`)).toBe(0);
  await expect.poll(() => runGuest(`getComputedStyle(document.querySelector('h1')).color`)).toBe('rgb(12, 34, 56)');
  await expect.poll(() => runGuest(`document.querySelector('#local').naturalWidth`)).toBe(12);
  expect(await runGuest(`document.querySelector('#alias').naturalWidth`)).toBe(0);
  expect(await runGuest(`[typeof window.shelfApi, typeof window.require]`)).toEqual(['undefined', 'undefined']);
  const partition = await activeWeb.locator('webview').getAttribute('partition');
  if (!partition) throw new Error('Expected isolated document partition');
  const protocolState = () => app.evaluate(({ session }, { partition, web, scheme }) =>
    [partition, web].map(name => session.fromPartition(name).protocol.isProtocolHandled(scheme)),
  { partition, web: WEB_SESSION_PARTITION, scheme: LOCAL_DOCUMENT_SCHEME });
  expect(await protocolState()).toEqual([true, false]);
  await clickGuest('button');
  await expect.poll(() => runGuest(`document.querySelector('button').textContent`)).toBe('Running');
  await clickGuest('#outside');
  await expect(activeWeb.locator('.web-tab-address')).toHaveValue(/\/demo%20page\.html$/);
  await clickGuest('#intro');
  await expect(activeWeb.locator('.web-tab-address')).toHaveValue(/\/intro\.md$/);
  await expect.poll(() => runGuest(`['h1','p','pre code','a'].map(selector => document.querySelector(selector)?.textContent?.trim())`))
    .toEqual(['Introduction', 'A paragraph.', 'const value = 1;', 'HTML']);
  await activeWeb.getByRole('button', { name: 'Back', exact: true }).click();
  await expect.poll(() => runGuest(`document.querySelector('h1')?.textContent`)).toBe('Interactive demo');
  const forward = activeWeb.getByRole('button', { name: 'Forward', exact: true });
  await forward.click();
  await expect.poll(() => runGuest(`document.querySelector('h1')?.textContent`)).toBe('Introduction');
  await clickGuest('a');
  await expect.poll(() => runGuest(`document.querySelector('h1')?.textContent`)).toBe('Interactive demo');
  await clickGuest('#missing');
  await expect.poll(() => runGuest(`document.body?.textContent?.trim()`)).toBe('Could not load local document resource.');
  await activeWeb.getByRole('button', { name: 'Back', exact: true }).click();
  await expect.poll(() => runGuest(`document.querySelector('h1')?.textContent`)).toBe('Interactive demo');
  await elsewhere.click();
  await expect(activeWeb).toHaveCount(0);
  await source.click();
  await expect(activeWeb).toBeVisible();
  await activeWeb.getByRole('button', { name: 'Reload', exact: true }).click();
  await expect.poll(() => runGuest(`document.querySelector('button')?.textContent`)).toBe('Start');
  await runtime.locator('.tab-bar .tab', { hasText: 'demo page.html' }).locator('.tab-close').click();
  await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(item => item.getType() === 'webview').length)).toBe(0);
  await expect.poll(protocolState).toEqual([false, false]);

  await page.getByRole('button', { name: /\(untitled\)/ }).click();
  await page.locator('.notes-mode-btn', { hasText: 'Preview' }).click();
  await notes.getByRole('link', { name: 'Markdown' }).click();
  const markdownPreview = await shelfModalPanel(page, 'linkPreview', '.link-preview-panel');
  const openMarkdown = markdownPreview.getByRole('button', { name: 'Open in Web tab' });
  fs.unlinkSync(path.join(cwd, 'intro.md'));
  await openMarkdown.click();
  await expect(markdownPreview.getByRole('alert')).toContainText('ENOENT');
  await expect(openMarkdown).toBeFocused();
  await expect(markdownPreview.locator('.link-preview-content')).toContainText('# Introduction');
  fs.writeFileSync(path.join(cwd, 'intro.md'), '# Reopened');
  await openMarkdown.click();
  await expect.poll(() => runGuest(`document.querySelector('h1')?.textContent`)).toBe('Reopened');
});

for (const [theme, extension] of [['catppuccin-mocha', 'md'], ['catppuccin-latte', 'markdown']]) {
  test(`short .${extension} Web preview has a white canvas in ${theme}`, async ({ shelfApp: { app, page: shell, userDataDir } }, testInfo) => {
    const filename = `short.${extension}`;
    fs.writeFileSync(path.join(userDataDir, filename), '# Short preview\n\nReadable text.');
    await shell.evaluate(async cwd => {
      await window.shelfApi.project.add({ name: 'Markdown project', cwd, connection: { type: 'local' }, maxTabs: 5 });
    }, userDataDir);
    await shell.reload();
    await selectTheme(shell, theme);
    await shell.locator('.sidebar-item', { hasText: 'Markdown project' }).click();
    const page = await connectToProject(shell);
    await shell.getByRole('button', { name: 'Notes', exact: true }).click();
    await shell.locator('.notes-new-btn').click();
    await shell.locator('.notes-textarea').fill(`[Markdown](./${filename})`);
    await shell.locator('.notes-mode-btn', { hasText: 'Preview' }).click();
    await shell.locator('.notes-preview').getByRole('link', { name: 'Markdown' }).click();
    const preview = await shelfModalPanel(shell, 'linkPreview', '.link-preview-panel');
    await preview.getByRole('button', { name: 'Open in Web tab' }).click();
    await modalDismissed(preview);
    await expect(page.locator('.web-tab:visible .web-tab-address')).toHaveValue(new RegExp(`/${filename}$`));

    const inspectGuest = () => app.evaluate(async ({ webContents }) => {
      const guest = webContents.getAllWebContents().find(item => item.getType() === 'webview');
      if (!guest) throw new Error('Expected document guest');
      return guest.executeJavaScript(`(() => {
        const paragraph = document.querySelector('main p');
        return paragraph && { text: paragraph.textContent, color: getComputedStyle(paragraph).color };
      })()`);
    });
    await expect.poll(inspectGuest).toMatchObject({ text: 'Readable text.' });
    const capture = await app.evaluate(async ({ webContents }) => {
      const guest = webContents.getAllWebContents().find(item => item.getType() === 'webview');
      if (!guest) throw new Error('Expected document guest');
      const image = await guest.capturePage();
      const { width, height } = image.getSize();
      const pixels = [[1, 40], [width - 2, 40], [Math.floor(width / 2), height - 2]]
        .map(([x, y]) => [...image.crop({ x, y, width: 1, height: 1 }).toBitmap()].slice(0, 4));
      return { png: image.toPNG().toString('base64'), pixels };
    });
    const screenshot = testInfo.outputPath(`${theme}-markdown.png`);
    fs.writeFileSync(screenshot, Buffer.from(capture.png, 'base64'));
    await testInfo.attach('Markdown guest', { path: screenshot, contentType: 'image/png' });
    expect(capture.pixels, 'left margin, right margin, and below the short document').toEqual([
      [255, 255, 255, 255], [255, 255, 255, 255], [255, 255, 255, 255],
    ]);
    expect(await inspectGuest()).toMatchObject({ color: 'rgb(32, 32, 32)' });
  });
}

test('local Markdown width follows both handles and belongs to the current document', async ({ shelfApp: { app, page: shell, userDataDir } }, testInfo) => {
  const filename = 'reading.md';
  const cells = [
    '以六欄表格驗證本機文件的閱讀寬度與換行行為',
    'Long English prose wraps and aligns within its assigned column.',
    '跨語言的內容會隨文件寬度即時重新排列',
    'LongUnbrokenEnglishIdentifierNeedsToWrapInsideTheTableCell',
    '[Another document](./another.markdown)',
    '同一份文件保留閱讀位置及原始字體大小',
  ];
  const row = `| ${cells.join(' | ')} |`;
  fs.writeFileSync(path.join(userDataDir, filename), [
    '# Reading width', '', '<script>window.userDocumentRan = true</script>', '',
    '| One | Two | Three | Four | Five | Six |', '| --- | --- | --- | --- | --- | --- |',
    ...Array(24).fill(row),
  ].join('\n'));
  fs.writeFileSync(path.join(userDataDir, 'another.markdown'), '# Another document');
  await shell.evaluate(async cwd => {
    await window.shelfApi.project.add({ name: 'Reading width project', cwd, connection: { type: 'local' }, maxTabs: 5 });
  }, userDataDir);
  await shell.reload();
  await shell.locator('.sidebar-item', { hasText: 'Reading width project' }).click();
  const page = await connectToProject(shell);
  const win = await app.browserWindow(page);
  await win.evaluate(window => window.setContentSize(1500, 820));
  const notesToggle = shell.getByRole('button', { name: 'Notes', exact: true });
  await notesToggle.click();
  await shell.locator('.notes-new-btn').click();
  await shell.getByPlaceholder('Title', { exact: true }).fill('Reading fixture');
  await shell.locator('.notes-textarea').fill(`[Reading](./${filename})`);
  await shell.locator('.notes-mode-btn', { hasText: 'Preview' }).click();
  const open = async () => {
    await shell.locator('.notes-preview').getByRole('link', { name: 'Reading' }).click();
    const preview = await shelfModalPanel(shell, 'linkPreview', '.link-preview-panel');
    await preview.getByRole('button', { name: 'Open in Web tab' }).click();
    await modalDismissed(preview);
    await expect(page.locator('.web-tab:visible .web-tab-address')).toHaveValue(/\/reading\.md$/);
    await notesToggle.click();
  };
  await open();

  const guest = () => app.evaluateHandle(({ webContents }) => {
    const document = webContents.getAllWebContents().find(item => item.getType() === 'webview');
    if (!document) throw new Error('Expected Markdown guest');
    return document;
  });
  let document = await guest();
  const inspect = () => document.evaluate(contents => contents.executeJavaScript(`(() => {
    const main = document.querySelector('main');
    const table = main?.querySelector('table');
    const handles = document.querySelectorAll('.reading-width-handle');
    if (!main || handles.length !== 2) return null;
    const { left, right, width } = main.getBoundingClientRect();
    const viewport = document.documentElement.clientWidth;
    return {
      viewport, left, right, width, scrollY, scrollWidth: document.documentElement.scrollWidth,
      font: getComputedStyle(main).fontSize, selection: getSelection()?.toString(),
      cursor: getComputedStyle(handles[0]).cursor,
      columns: table?.rows[0].cells.length,
      rowHeight: table?.rows[1].getBoundingClientRect().height,
      tableWidth: table?.getBoundingClientRect().width,
      scripts: document.scripts.length, userDocumentRan: window.userDocumentRan === true,
      requested: document.documentElement.style.getPropertyValue('--requested-reading-width'),
    };
  })()`));
  const screenshot = async (name: string) => {
    const output = testInfo.outputPath(`${name}.png`);
    await page.locator('webview:visible').screenshot({ path: output });
    await testInfo.attach(name, { path: output, contentType: 'image/png' });
  };
  const drag = async (side: 'left' | 'right', offsets: number[]) => {
    const before = await inspect();
    const point = await document.evaluate(async (contents, side) => {
      contents.focus();
      const point = await contents.executeJavaScript(`(() => {
        const rect = document.querySelector('[data-side="${side}"]').getBoundingClientRect();
        return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
      })()`);
      contents.sendInputEvent({ ...point, type: 'mouseMove' });
      contents.sendInputEvent({ ...point, type: 'mouseDown', button: 'left', clickCount: 1 });
      return point;
    }, side);
    for (const offset of offsets) {
      await document.evaluate((contents, point) => {
        contents.sendInputEvent({ ...point, type: 'mouseMove', modifiers: ['leftbuttondown'] });
      }, { ...point, x: point.x + offset });
      const width = Math.min(before.viewport - 24, before.width + 2 * (side === 'left' ? -offset : offset));
      await expect.poll(inspect).toMatchObject({ width, tableWidth: width, selection: '' });
    }
    await document.evaluate((contents, point) => {
      contents.sendInputEvent({ ...point, type: 'mouseUp', button: 'left', clickCount: 1 });
    }, { ...point, x: point.x + offsets.at(-1)! });
  };
  const reset = (side: 'left' | 'right') => document.evaluate(async (contents, side) => {
    const point = await contents.executeJavaScript(`(() => {
      const rect = document.querySelector('[data-side="${side}"]').getBoundingClientRect();
      return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
    })()`);
    for (const clickCount of [1, 2]) {
      contents.sendInputEvent({ ...point, type: 'mouseDown', button: 'left', clickCount });
      contents.sendInputEvent({ ...point, type: 'mouseUp', button: 'left', clickCount });
    }
  }, side);

  await expect.poll(inspect).toMatchObject({ width: 832, font: '16px', cursor: 'ew-resize', columns: 6, scripts: 0, userDocumentRan: false });
  await expect.poll(async () => (await inspect()).viewport).toBeGreaterThan(1100);
  const initial = await inspect();
  expect(initial.left).toBeCloseTo(initial.viewport - initial.right, 0);
  await screenshot('markdown-default');
  const maxWidth = initial.viewport - 24;
  await drag('right', [40, 100, Math.ceil((maxWidth - 832) / 2)]);
  const wide = await inspect();
  expect(wide).toMatchObject({ font: initial.font, selection: '', tableWidth: wide.width });
  expect(wide.left).toBeCloseTo(wide.viewport - wide.right, 0);
  expect(wide.rowHeight).toBeLessThan(initial.rowHeight);
  await screenshot('markdown-wide');
  await reset('right');
  await expect.poll(inspect).toMatchObject({ width: 832, requested: '' });

  await document.evaluate(contents => contents.executeJavaScript('window.scrollTo(0, 650)'));
  await drag('left', [-40, -90]);
  await expect.poll(inspect).toMatchObject({ width: 1012, selection: '' });
  expect((await inspect()).scrollY).toBeGreaterThan(0);
  await reset('left');
  await expect.poll(inspect).toMatchObject({ width: 832, requested: '' });
  await drag('left', [-90]);
  const tab = page.locator('.tab-bar .tab', { hasText: filename });
  await page.locator('.tab-bar .tab').filter({ hasNotText: filename }).first().locator('.tab-activate').click();
  await expect(page.locator('.web-tab:visible')).toHaveCount(0);
  await tab.locator('.tab-activate').click();
  await expect.poll(inspect).toMatchObject({ width: 1012 });

  await win.evaluate(window => window.setContentSize(400, 700));
  await expect.poll(async () => (await inspect()).viewport).toBeLessThan(600);
  const narrow = await inspect();
  expect(narrow).toMatchObject({ width: narrow.viewport - 24, scrollWidth: narrow.viewport, font: initial.font });
  await win.evaluate(window => window.setContentSize(1500, 820));
  await expect.poll(inspect).toMatchObject({ width: 1012 });
  await document.evaluate(async contents => {
    const point = await contents.executeJavaScript(`(() => {
      const link = document.querySelector('main a');
      link.scrollIntoView({ block: 'center' });
      const rect = link.getClientRects()[0];
      return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
    })()`);
    contents.focus();
    contents.sendInputEvent({ ...point, type: 'mouseDown', button: 'left', clickCount: 1 });
    contents.sendInputEvent({ ...point, type: 'mouseUp', button: 'left', clickCount: 1 });
  });
  await expect(page.locator('.web-tab:visible .web-tab-address')).toHaveValue(/\/another\.markdown$/);
  await expect.poll(inspect).toMatchObject({ width: 832, requested: '' });
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect.poll(inspect).toMatchObject({ width: 832, columns: 6, requested: '' });
  await drag('left', [-60]);
  await tab.locator('.tab-close').click();
  await document.dispose();
  await notesToggle.click();
  await shell.locator('.notes-list-item', { hasText: 'Reading fixture' }).click();
  await shell.locator('.notes-mode-btn', { hasText: 'Preview' }).click();
  await open();
  document = await guest();
  await expect.poll(inspect).toMatchObject({ width: 832, columns: 6, requested: '' });
  await document.dispose();
});

test('disconnected remote document requests never read the matching host file', async ({ shelfApp: { page, userDataDir } }) => {
  fs.writeFileSync(path.join(userDataDir, 'host.html'), '<h1>Host file</h1>');
  const result = await page.evaluate(async cwd => {
    const remote = await window.shelfApi.project.add({
      name: 'Remote', cwd, maxTabs: 5, connection: { type: 'ssh', host: 'example.invalid', port: 22, user: 'fixture' },
    });
    return window.shelfApi.openLocalDocument({
      url: './host.html', reason: 'Open a link from Shelf',
      source: { kind: 'project-note', projectId: remote.id, noteId: 'test-note' },
    });
  }, userDataDir);
  expect(result).toMatchObject({ kind: 'message', title: 'Remote connection is disconnected' });
});

test('a host document tab in a remote project shows the Local marker', async ({ shelfApp: { page, userDataDir } }) => {
  fs.writeFileSync(path.join(userDataDir, 'host.html'), '<h1>Host file</h1>');
  const ids = await page.evaluate(async cwd => {
    const local = await window.shelfApi.project.add({
      name: 'Local document source', cwd, maxTabs: 5, connection: { type: 'local' },
    });
    const remote = await window.shelfApi.project.add({
      name: 'Remote tab destination', cwd: '/tmp', maxTabs: 5,
      connection: { type: 'ssh', host: 'example.invalid', port: 22, user: 'fixture' },
    });
    return { local: local.id, remote: remote.id };
  }, userDataDir);
  await page.reload();
  await page.locator('.sidebar-item', { hasText: 'Remote tab destination' }).click();
  await page.evaluate(async ({ local, remote }) => {
    const result = await window.shelfApi.openLocalDocument({
      url: './host.html', reason: 'Open a host document',
      source: { kind: 'project-note', projectId: local, noteId: 'test-note' },
    });
    if (result.kind !== 'document') throw new Error('Expected host document tab');
    await window.shelfApi.projectWindow.openTab(remote, { kind: 'web', ...result.tab });
  }, ids);
  const runtime = await projectPage(page, ids.remote);
  const web = runtime.locator('.web-tab:visible');
  await expect(web.locator('.web-tab-address')).toHaveValue(/host\.html$/);
  await expect(web.locator('.web-tab-identity')).toHaveText('Local');
  await expect(web.locator('.web-tab-identity')).toHaveAttribute('title', /stored on your machine/);
});

async function openPmReply(app: import('@playwright/test').ElectronApplication, page: import('@playwright/test').Page) {
  // Supply history at its IPC boundary; render the actual PM reply markup.
  await app.evaluate(({ ipcMain }, channel) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, () => [{ role: 'assistant', content: '[PM web](https://example.invalid/pm?original=%2f)', timestamp: 1 }]);
  }, IPC.PM_HISTORY);
  await page.locator('.right-tab-btn', { hasText: 'PM', exact: true }).click();
  await expect(page.locator('.pm-msg-md a')).toBeVisible();
}

test('PM replies without an active project show a copyable missing-destination error', async ({ shelfApp: { app, page } }) => {
  await openPmReply(app, page);
  await page.locator('.pm-msg-md a').click();
  const preview = page.getByRole('dialog', { name: 'Link preview' });
  await expect(preview).toContainText('A destination project is required');
  await expect(preview.locator('.link-preview-original')).toHaveText('https://example.invalid/pm?original=%2f');
  await preview.getByRole('button', { name: 'Copy link', exact: true }).click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('https://example.invalid/pm?original=%2f');
  expect(await page.evaluate(() => window.shelfApi.project.getAll())).toEqual([]);
  await expect.poll(async () => !!await findGlobalRequestPanel(page, '.external-url-intent-overlay')).toBe(false);
});

test('PM replies keep PM source and the click-time destination across project switches', async ({ shelfApp: { app, page, userDataDir } }) => {
  const ids: string[] = [];
  for (const name of ['PM Target A', 'PM Target B']) {
    const cwd = path.join(userDataDir, name);
    fs.mkdirSync(cwd);
    const project = await page.evaluate(({ cwd, name }) => window.shelfApi.project.add({ name, cwd, connection: { type: 'local' }, maxTabs: 5 }), { cwd, name });
    ids.push(project.id);
  }
  await page.reload();
  await page.locator('.sidebar-item', { hasText: 'PM Target A' }).click();
  await openPmReply(app, page);
  await page.locator('.pm-msg-md a').click();
  const runtime = await projectPage(page, ids[0]);
  await expect(runtime.locator('.web-tab:visible .web-tab-address')).toHaveValue('https://example.invalid/pm?original=%2f');
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1);
  await app.evaluate(({ ipcMain }, channel) => {
    const state = globalThis as typeof globalThis & { capturedPmLink?: unknown; releasePmLink?: () => void };
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (_event, input) => {
      state.capturedPmLink = input;
      await new Promise<void>(resolve => { state.releasePmLink = resolve; });
      return { kind: 'web', projectId: input.destinationProjectId, url: input.url };
    });
  }, LINK_OPEN.submit);
  await page.locator('.pm-msg-md a').click();
  await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { capturedPmLink?: unknown }).capturedPmLink)).toEqual({
    url: 'https://example.invalid/pm?original=%2f', reason: 'Open a link from Shelf', source: { kind: 'pm-reply' },
    destinationProjectId: ids[0], destination: undefined,
  });
  await page.locator('.sidebar-item', { hasText: 'PM Target B' }).click();
  await expect(page.locator('.connect-prompt')).toBeVisible();
  await app.evaluate(() => (globalThis as typeof globalThis & { releasePmLink?: () => void }).releasePmLink!());
  await expect(page.locator('.sidebar-item.active')).toContainText('PM Target A');
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(2);
  await page.locator('.sidebar-item', { hasText: 'PM Target B' }).click();
  await expect(page.locator('.connect-prompt')).toBeVisible();
});

async function openSkillsPreview(page: import('@playwright/test').Page) {
  await page.locator('.right-tab-btn', { hasText: 'Skills' }).click();
  await page.locator('.skills-view .notes-new-btn').click();
  const editor = page.locator('.skills-view .notes-textarea');
  await expect(editor).toHaveValue(/name: my-skill/);
  await editor.fill('---\nname: my-skill\ndescription: links\n---\n[Skill web](https://example.invalid/skill?original=%2f)');
  await page.locator('.skills-view .notes-mode-btn', { hasText: 'Preview' }).click();
}

test('Skills Preview without an active project shows a copyable missing-destination error', async ({ shelfApp: { app, page } }) => {
  await openSkillsPreview(page);
  await page.locator('.skills-view .notes-preview a').click();
  const preview = page.getByRole('dialog', { name: 'Link preview' });
  await expect(preview).toContainText('A destination project is required');
  await expect(preview.locator('.link-preview-original')).toHaveText('https://example.invalid/skill?original=%2f');
  await preview.getByRole('button', { name: 'Copy link', exact: true }).click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('https://example.invalid/skill?original=%2f');
  expect(await page.evaluate(() => window.shelfApi.project.getAll())).toEqual([]);
  await expect.poll(async () => !!await findGlobalRequestPanel(page, '.external-url-intent-overlay')).toBe(false);
});

test('Skills Preview keeps Skills source and fixes destination at click time across a project switch', async ({ shelfApp: { app, page, userDataDir } }) => {
  const ids: string[] = [];
  for (const name of ['Skills Target A', 'Skills Target B']) {
    const cwd = path.join(userDataDir, name);
    fs.mkdirSync(cwd);
    const project = await page.evaluate(({ cwd, name }) => window.shelfApi.project.add({ name, cwd, connection: { type: 'local' }, maxTabs: 5 }), { cwd, name });
    ids.push(project.id);
  }
  await page.reload();
  await page.locator('.sidebar-item', { hasText: 'Skills Target A' }).click();
  await openSkillsPreview(page);
  await page.locator('.skills-view .notes-preview a').click();
  const runtime = await projectPage(page, ids[0]);
  await expect(runtime.locator('.web-tab:visible .web-tab-address')).toHaveValue('https://example.invalid/skill?original=%2f');
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(1);

  // Delay only the IPC response: the unit tests exercise main routing, while
  // this seam proves renderer capture and response handling across the switch.
  await app.evaluate(({ ipcMain }, channel) => {
    const state = globalThis as typeof globalThis & { capturedSkillLink?: unknown; releaseSkillLink?: () => void };
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (_event, input) => {
      state.capturedSkillLink = input;
      await new Promise<void>(resolve => { state.releaseSkillLink = resolve; });
      return { kind: 'web', projectId: input.destinationProjectId, url: input.url };
    });
  }, LINK_OPEN.submit);
  await page.locator('.skills-view .notes-preview a').click();
  await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { capturedSkillLink?: unknown }).capturedSkillLink)).toEqual({
    url: 'https://example.invalid/skill?original=%2f', reason: 'Open a link from Shelf',
    source: { kind: 'skills-preview', skillName: 'my-skill', filePath: 'SKILL.md' },
    destinationProjectId: ids[0], destination: undefined,
  });
  await page.locator('.sidebar-item', { hasText: 'Skills Target B' }).click();
  await expect(page.locator('.connect-prompt')).toBeVisible();
  await app.evaluate(() => (globalThis as typeof globalThis & { releaseSkillLink?: () => void }).releaseSkillLink!());
  await expect(page.locator('.sidebar-item.active')).toContainText('Skills Target A');
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(2);
  await page.locator('.sidebar-item', { hasText: 'Skills Target B' }).click();
  await expect(page.locator('.connect-prompt')).toBeVisible();
});

test('anchor capture preserves original relative href and declared source', async ({ shelfApp: { app, page } }) => {
  await app.evaluate(({ ipcMain }, channel) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (_event, input) => {
      (globalThis as typeof globalThis & { capturedLink?: unknown }).capturedLink = input;
      return { kind: 'opened' };
    });
  }, LINK_OPEN.submit);

  await page.evaluate(() => {
    const owner = document.createElement('div');
    owner.dataset.linkProjectId = 'original-project';
    owner.dataset.linkViewId = 'original-view';
    const link = document.createElement('a');
    link.id = 'relative-file-link';
    link.setAttribute('href', './src/example.ts#L12');
    link.textContent = 'Source file';
    owner.appendChild(link);
    document.body.appendChild(owner);
  });
  await page.locator('#relative-file-link').click();
  await expect.poll(() => app.evaluate(() => (
    (globalThis as typeof globalThis & { capturedLink?: unknown }).capturedLink
  ))).toMatchObject({
    url: './src/example.ts#L12',
    source: { kind: 'project-tab', projectId: 'original-project', tabId: 'original-view' },
  });
});

test('mailto is copy-only and explicit external mailto retains the decision gate', async ({ shelfApp: { app, page } }) => {
  const url = 'mailto:ben@example.com?subject=original%20value';
  await page.evaluate(({ url, attr }) => {
    for (const external of [false, true]) {
      const link = document.createElement('a');
      link.id = external ? 'external-mail' : 'default-mail';
      link.href = url;
      link.textContent = link.id;
      if (external) link.setAttribute(attr, 'external');
      document.body.appendChild(link);
    }
  }, { url, attr: LINK_OPEN.destinationAttribute });
  const rendererUrl = page.url();
  await page.locator('#default-mail').click();
  const preview = page.getByRole('dialog', { name: 'Link preview' });
  await expect(preview).toContainText('Shelf cannot preview email links');
  await expect(preview.locator('.link-preview-original')).toHaveText(url);
  await expect(preview.getByRole('button')).toHaveCount(2);
  const copy = preview.getByRole('button', { name: 'Copy link', exact: true });
  const close = preview.getByRole('button', { name: 'Close', exact: true });
  await expect(close).toBeFocused();
  await page.evaluate(() => {
    const writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = async () => {
      navigator.clipboard.writeText = writeText;
      throw new Error('clipboard denied');
    };
  });
  await copy.click();
  await expect(preview.getByRole('alert')).toHaveText('Could not copy link');
  await expect(copy).toBeFocused();
  await copy.click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(url);
  await expect(preview.getByRole('status')).toHaveText('Link copied');
  await expect(preview.getByRole('alert')).toHaveCount(0);
  await close.click();
  await page.locator('#external-mail').click();
  const external = await globalRequestPanel(page, '.external-url-intent-overlay');
  await expect(external).toBeVisible();
  await expect(external.locator('.external-url-intent-url')).toHaveText(url);
  await external.locator('.agent-perm-option', { hasText: 'Cancel' }).click();
  expect(page.url()).toBe(rendererUrl);
});

test('project links preview inert text and open web tabs without external fallback', async ({ shelfApp: { app, page, userDataDir } }, testInfo) => {
  const cwd = path.join(userDataDir, 'project');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'source.html'), '<script>window.previewExecuted=true</script>\nsecond line');
  const project = await page.evaluate(cwd => window.shelfApi.project.add({ name: 'Link Source', cwd, connection: { type: 'local' }, maxTabs: 5 }), cwd);
  const otherCwd = path.join(userDataDir, 'other-project');
  fs.mkdirSync(otherCwd);
  fs.writeFileSync(path.join(otherCwd, 'source.html'), 'WRONG PROJECT');
  await page.evaluate(cwd => window.shelfApi.project.add({ name: 'Other Project', cwd, connection: { type: 'local' }, maxTabs: 5 }), otherCwd);
  await page.reload();
  await expect(page.locator('.sidebar-item', { hasText: 'Link Source' })).toBeVisible();
  await page.locator('.sidebar-item', { hasText: 'Other Project' }).click();
  await page.evaluate(({ id, attrs }) => {
    const owner = document.createElement('div');
    owner.setAttribute(attrs.projectAttribute, id);
    owner.setAttribute(attrs.noteAttribute, 'note-source');
    for (const [name, href] of [['file', './source.html#L2'], ['web', 'https://example.invalid/'], ['bad', 'javascript:alert(1)'], ['missing', './missing']]) {
      const a = document.createElement('a');
      a.id = `project-${name}`; a.href = href; a.textContent = name;
      owner.appendChild(a);
    }
    document.body.appendChild(owner);
  }, { id: project.id, attrs: LINK_OPEN });
  await page.locator('#project-file').click();
  const preview = page.getByRole('dialog', { name: 'Link preview' });
  await expect(preview.getByRole('heading')).toHaveText('source.html');
  const close = preview.getByRole('button', { name: 'Close' });
  await expect(close).toBeFocused();
  const copy = preview.getByRole('button', { name: 'Copy link' });
  await expect(copy).toHaveText('./source.html#L2');
  await expect(copy).toHaveAttribute('title', 'Copy link');
  for (const gesture of ['text', 'icon', 'Enter', 'Space']) {
    await app.evaluate(({ clipboard }) => clipboard.writeText('clipboard sentinel'));
    if (gesture === 'text') await copy.locator('span').click();
    else if (gesture === 'icon') await copy.locator('svg').click();
    else await copy.press(gesture);
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('./source.html#L2');
    await expect(preview.getByRole('status')).toHaveText('Link copied');
  }
  await expect(preview.locator('.link-preview-content')).toContainText('<script>window.previewExecuted=true</script>');
  await expect(preview.locator('.link-preview-selected')).toContainText('second line');
  expect(await page.evaluate(() => (window as unknown as { previewExecuted?: boolean }).previewExecuted)).toBeUndefined();
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  const link = page.locator('#project-file');
  await link.evaluate(a => a.setAttribute('href', 'source.html'));
  await link.click();
  await expect(preview.getByText('source.html', { exact: true })).toHaveCount(1);
  await expect(copy).toHaveText('source.html');
  await close.click();

  const directory = 'long-preview-directory-'.repeat(6);
  fs.mkdirSync(path.join(cwd, directory));
  fs.copyFileSync(path.join(cwd, 'source.html'), path.join(cwd, directory, 'source.html'));
  const longUrl = `${pathToFileURL(path.join(cwd, directory, 'source.html')).href}#L2`;
  await link.evaluate((a, href) => a.setAttribute('href', href), longUrl);
  await link.click();
  await expect(preview.getByRole('heading')).toHaveText('source.html');
  await expect(copy).toHaveText(longUrl);
  const windowHandle = await app.browserWindow(page);
  for (const requested of [1000, 320]) {
    const width = await windowHandle.evaluate((win, requested) => {
      win.setContentSize(requested, 700);
      return win.getContentSize()[0];
    }, requested);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
    await expect.poll(() => copy.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(close).toBeFocused();
    await expect(preview.getByRole('button', { name: 'Open in Web tab' })).toBeInViewport();
    const screenshot = testInfo.outputPath(`link-preview-${requested === 1000 ? 'wide' : 'narrow'}-${width}px.png`);
    await page.screenshot({ path: screenshot });
    await testInfo.attach(path.basename(screenshot), { path: screenshot, contentType: 'image/png' });
  }
  await copy.press('Space');
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(longUrl);
  await expect(preview.getByRole('status')).toBeInViewport();
  await expect(copy).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await windowHandle.evaluate(win => win.setContentSize(1000, 700));
  await page.locator('#project-web').click();
  const runtime = await projectPage(page, project.id);
  await expect(runtime.locator('.web-tab:visible .web-tab-address')).toHaveValue('https://example.invalid/');
  await expect.poll(async () => !!await findGlobalRequestPanel(page, '.external-url-intent-overlay')).toBe(false);
  for (const id of ['bad', 'missing']) {
    await page.locator(`#project-${id}`).click();
    const errorPreview = await shelfModalPanel(page, 'linkPreview', '.link-preview-panel');
    await expect(errorPreview).toBeVisible();
    await expect(errorPreview.locator('.link-preview-content')).toHaveCount(0);
    await expect.poll(async () => !!await findGlobalRequestPanel(page, '.external-url-intent-overlay')).toBe(false);
    await errorPreview.getByRole('button', { name: 'Close' }).click();
    await modalDismissed(errorPreview);
  }
  // Exercise the actual Agent and Notes markup, rather than only a declared
  // source fixture, so a missing owner annotation on either surface fails.
  await openAgentTab(runtime);
  await sendAgentPrompt(runtime, 'text:[Agent source](./source.html#L2)');
  await runtime.locator('.agent-view:visible a', { hasText: 'Agent source' }).click();
  const agentPreview = runtime.getByRole('dialog', { name: 'Link preview' });
  await expect(agentPreview.locator('.link-preview-selected')).toContainText('second line');
  await agentPreview.getByRole('button', { name: 'Open in Web tab' }).click();
  await expect.poll(() => app.evaluate(({ webContents }, scheme) =>
    webContents.getAllWebContents().find(item => item.getURL() === `${scheme}://preview/source.html`)
      ?.executeJavaScript('window.previewExecuted'), LOCAL_DOCUMENT_SCHEME)).toBe(true);
  await runtime.locator('.tab-bar .tab', { hasText: 'source.html' }).locator('.tab-close').click();
  await page.locator('.right-tab-btn', { hasText: 'Notes' }).click();
  await page.locator('.notes-new-btn').click();
  await page.locator('.notes-textarea').fill('[Note source](./source.html#L2)');
  await page.locator('.notes-mode-btn', { hasText: 'Preview' }).click();
  await page.locator('.notes-preview a', { hasText: 'Note source' }).click();
  const notePreview = await shelfModalPanel(page, 'linkPreview', '.link-preview-panel');
  await expect(notePreview.locator('.link-preview-selected')).toContainText('second line');
  await notePreview.getByRole('button', { name: 'Close' }).click();
  await modalDismissed(notePreview);
  await page.locator('.right-tab-btn', { hasText: 'Notes' }).click();
  const before = await runtime.locator('.tab-bar .tab').count();
  await sendAgentPrompt(runtime, 'browser_open:https://example.invalid/approval');
  const browserPrompt = await globalRequestPanel(page);
  await expect(browserPrompt.locator('.browser-open-url')).toHaveText('https://example.invalid/approval');
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(before);
  await browserPrompt.locator('.agent-perm-option', { hasText: 'Deny' }).click();
  await modalDismissed(browserPrompt);
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(before);
  await expect(runtime.locator('.agent-status-label:visible')).toHaveText('idle');
  await sendAgentPrompt(runtime, 'auth_required');
  const auth = runtime.locator('.agent-auth-pane:visible');
  await auth.locator('.agent-reset-btn', { hasText: 'Log in' }).click();
  const external = await globalRequestPanel(page, '.external-url-intent-overlay');
  await expect(external).toBeVisible();
  await external.locator('.agent-perm-option', { hasText: 'Cancel' }).click();
  await modalDismissed(external);
  await auth.locator('a.agent-auth-link').click();
  const manual = await globalRequestPanel(page, '.external-url-intent-overlay');
  await expect(manual.locator('.external-url-intent-url')).toHaveText('https://github.com/login/device?user_code=FAKE-CODE');
  await manual.locator('.agent-perm-option', { hasText: 'Cancel' }).click();
  await modalDismissed(manual);
  await expect(runtime.locator('.tab-bar .tab')).toHaveCount(before);
});
