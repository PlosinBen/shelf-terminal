import { FAKE_SESSION_WRITES_LOST } from '../src/agent-server/providers/fake/test-env';
import { test, expect, connectToProject, projectContents, openAgentTab, readActiveTerminalText, selectTheme, sendAgentPrompt, shelfModalPanel, globalRequestPanel, modalDismissed } from './helpers';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { IPC } from '../src/shared/ipc-channels';
import { AGENT_INPUT_SOURCE, createAgentInputMessage } from '../src/shared/agent-input';
import { MCP_TOOL_CARD_LABEL } from '../src/shared/mcp';
import { LINK_OPEN } from '../src/shared/link-open-intent';
import { translateCodexAppServerNotification } from '../src/agent-server/providers/codex/app-server-translate';
import { getTheme } from '../src/renderer/themes';
import { expectMarkdownTableStyle, expectSafeMarkdown, markdownPreview, markdownTable } from './fixtures/markdown-preview';
import { expectPanelContrast, withPanelThemes } from './fixtures/panel-contrast';

/**
 * Agent rendering flows beyond picker — exercises every other major wire
 * event the renderer must handle: permission_request, streaming chunks
 * pairing with finalize, fold cards (tool success + error), error events,
 * auth_required pane, and stop mid-execution.
 *
 * All driven via the fake provider (SHELF_TEST_MODE=1, see helpers.ts).
 * Scenarios documented in `src/agent-server/providers/fake/index.ts`.
 */

test.use({ isolatedLocalHome: true, homeProjectDirectories: false });

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

async function setupProject(page: Page) {
  await page.locator('.sidebar-btn', { hasText: '+' }).click();
  await expect(page.locator('.folder-picker-overlay')).toBeVisible({ timeout: 5_000 });
  await expect(page.locator('.fp-browser-path')).toContainText('/', { timeout: 5_000 });
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.locator('.folder-picker-overlay')).not.toBeVisible({ timeout: 3_000 });

  const prompt = page.locator('.connect-prompt');
  await expect(prompt).toBeVisible({ timeout: 5_000 });
  return connectToProject(page);
}

async function setupAttachmentProject(page: Page, userDataDir: string) {
  const cwd = path.join(userDataDir, 'attachment-workspace');
  fs.mkdirSync(cwd);
  await page.evaluate(cwd => window.shelfApi.project.add({
    name: 'Attachment fixture', cwd, connection: { type: 'local' }, maxTabs: 5,
  }), cwd);
  await page.reload();
  await page.locator('.sidebar-item', { hasText: 'Attachment fixture' }).click();
  return connectToProject(page);
}

async function writeReplyImageFixture(page: Page, file: string, width: number, height: number, type: 'image/png' | 'image/jpeg') {
  const data = await page.evaluate(({ width, height, type }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#233351';
    context.fillRect(0, 0, width, height);
    context.fillStyle = '#85cbd0';
    context.fillRect(width * 0.08, height * 0.2, width * 0.84, height * 0.1);
    context.fillRect(width * 0.08, height * 0.4, width * 0.55, height * 0.1);
    context.fillStyle = '#d7e0fa';
    context.font = `${Math.round(height * 0.13)}px sans-serif`;
    context.fillText('Agent Reply', width * 0.08, height * 0.78, width * 0.84);
    return canvas.toDataURL(type).split(',')[1];
  }, { width, height, type });
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
}

async function storedAgentMessages(page: Page): Promise<any[]> {
  return page.evaluate(async () => {
    const projects = await window.shelfApi.project.getAll();
    const sessions = projects.flatMap(project => Object.keys(project.agentViews));
    const rows = await Promise.all(sessions.map(async sessionId =>
      (await window.shelfApi.agentHistory.loadLatest(sessionId, 500)).map(message => ({ ...message, sessionId }))));
    return rows.flat();
  });
}

async function stubLocalFontEnumeration(page: Page) {
  // Native font enumeration can outlive Settings and stall Electron teardown on macOS.
  const stub = () => {
    Object.defineProperty(window, 'queryLocalFonts', { value: async () => [], configurable: true });
  };
  await page.addInitScript(stub);
  await page.evaluate(stub);
}

test.describe('agent flows via fake provider', () => {
  for (const theme of ['catppuccin-mocha', 'catppuccin-latte']) {
    test(`keeps Agent conversation and controls visible in ${theme}`, async ({ shelfApp: { page: shell } }, info) => {
      await selectTheme(shell, theme);
      const page = await setupProject(shell);
      await openAgentTab(page);

      const pane = page.locator('.agent-view:visible');
      const composer = pane.locator('.agent-textarea');
      const status = pane.locator('.agent-status-bar');
      await sendAgentPrompt(page, 'text:Workspace review complete. The changes are ready to inspect.');
      await expect(pane.locator('.agent-msg-user')).toBeInViewport();
      await expect(pane.locator('.agent-msg-reply')).toContainText('Workspace review complete.');
      await expect(pane.locator('.agent-msg-reply')).toBeInViewport();
      await expect(status.locator('.agent-status-label')).toHaveText('idle');
      const code = 'npm run check';
      await sendAgentPrompt(page, ['text:', '```sh', code, '```'].join('\n'));
      const codeBlock = pane.locator('.agent-msg-user + .agent-msg-reply .agent-markdown pre');
      await expect(codeBlock).toHaveText(code);
      await expect(codeBlock).toBeInViewport();
      await expect(status.locator('.agent-status-label')).toHaveText('idle');

      const selectedTheme = getTheme(theme);
      const opacity = selectedTheme.colorScheme === 'light' ? 13 : 14;
      const bubbleTint = `color-mix(in srgb, ${selectedTheme.terminal.cyan} ${opacity}%, transparent)`;
      const colors = await pane.evaluate((el, { bubbleTint, surface }) => {
        const probe = document.createElement('span');
        el.appendChild(probe);
        probe.style.color = bubbleTint;
        const bubble = getComputedStyle(probe).color;
        probe.style.color = surface;
        const code = getComputedStyle(probe).color;
        probe.remove();
        return { bubble, code };
      }, { bubbleTint, surface: selectedTheme.ui.surface });
      await expect(codeBlock).toHaveCSS('background-color', colors.code);

      const userMessages = pane.locator('.agent-msg-user');
      await expect(userMessages).toHaveCount(2);
      await expect(pane.locator('.agent-messages > .agent-msg-user:first-child')).toHaveCount(1);
      for (const [index, marginTop] of ['0px', '12px'].entries()) {
        const message = userMessages.nth(index);
        await expect(message).toBeInViewport();
        await expect(message).toHaveCSS('border-radius', '4px');
        await expect(message).toHaveCSS('margin-top', marginTop);
        await expect(message).toHaveCSS('background-color', colors.bubble);
      }
      await expect(status.getByRole('button', { name: 'Clear History' })).toBeInViewport();
      await composer.fill('Summarize the changes by file.');
      await expect(composer).toBeInViewport();
      await expect(pane.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();

      await pane.screenshot({ path: info.outputPath(`agent-view-${theme}.png`), animations: 'disabled' });
    });
  }

  test('workspace Tab skips Agent actions, history links, MCP headers and work tabs', async ({ shelfApp: { app, page: shell } }) => {
    const page = await setupProject(shell);
    await app.evaluate(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, payload) => {
        Object.assign(globalThis, { workspaceFocusTabId: payload.tabId });
        return original(event, payload);
      });
    }, IPC.AGENT_INIT);
    await openAgentTab(page);
    await (await projectContents(app, page)).evaluate((target, { channel, label }) => {
      const tabId = (globalThis as typeof globalThis & { workspaceFocusTabId: string }).workspaceFocusTabId;
      target.send(channel, tabId, {
        type: 'reply', msgId: 'focus-link', content: '[Focus fixture](mailto:agent@example.invalid)',
      });
      target.send(channel, tabId, {
        type: 'fold_markdown', msgId: 'focus-mcp', label, subtitle: 'Focus MCP', body: { content: 'MCP details' },
      });
    }, { channel: IPC.AGENT_MESSAGE, label: MCP_TOOL_CARD_LABEL });

    const pane = page.locator('.agent-view:visible');
    const composer = pane.locator('.agent-textarea');
    const mcp = pane.getByRole('button', { name: /Focus MCP/ });
    const link = pane.getByRole('link', { name: 'Focus fixture' });
    const tabs = page.locator('.tab-bar .tab');
    await expect(link).toBeVisible();
    await expect(mcp).toBeVisible();

    // New actions can appear on either side of the composer after mount.
    // They must obey the same policy without any focus annotation.
    await composer.evaluate(input => {
      for (const position of ['beforebegin', 'afterend'] as const) {
        const action = document.createElement('button');
        action.textContent = 'Dynamically inserted action';
        action.addEventListener('click', () => { action.textContent = 'Unexpected activation'; });
        input.insertAdjacentElement(position, action);
      }
    });

    await composer.fill('text:sent with the keyboard');
    for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      await expect(composer).toBeFocused();
    }
    await expect(pane.getByRole('button', { name: 'Send', exact: true })).not.toBeFocused();
    await expect(pane.getByRole('button', { name: 'Unexpected activation' })).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(pane.locator('.agent-msg-reply').last()).toContainText('sent with the keyboard');

    await sendAgentPrompt(page, 'delay:20000|text:must stay running after Tab and Enter');
    const stop = pane.getByRole('button', { name: 'Stop', exact: true });
    await expect(stop).toBeEnabled();
    await composer.focus();
    await page.keyboard.press('Tab');
    await expect(stop).not.toBeFocused();
    await page.keyboard.press('Enter');
    await expect(stop).toBeVisible();


    const expanded = await mcp.getAttribute('aria-expanded');
    await composer.focus();
    await mcp.locator('.fold-subtitle').click();
    await expect(mcp).toHaveAttribute('aria-expanded', expanded === 'true' ? 'false' : 'true');
    await page.keyboard.press('Escape');
    await expect(composer).toBeFocused();
    await expect(pane.locator('.agent-messages:focus-visible')).toHaveCount(0);
    await link.click();
    const preview = page.getByRole('dialog', { name: 'Link preview' });
    await expect(preview).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(preview).toBeHidden();
    await stop.click();
    await expect(pane.locator('.agent-msg-system', { hasText: 'Stopped by user' })).toBeVisible();
    const terminalInput = await app.evaluateHandle(({ ipcMain }, channel) => {
      const received: string[] = [];
      ipcMain.on(channel, (_event, payload: { data: string }) => received.push(payload.data));
      return received;
    }, IPC.PTY_INPUT);
    await tabs.first().click();
    const terminal = page.locator('.xterm:visible .xterm-helper-textarea');
    await expect(terminal).toBeFocused();
    await page.keyboard.press('Tab');
    await expect.poll(() => terminalInput.jsonValue()).toContain('\t');
    await expect(terminal).toBeFocused();
  });

  test('clicking Agent history content keeps Escape and Enter with the composer', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const pane = page.locator('.agent-view:visible');
    const composer = pane.locator('.agent-textarea');
    const history = pane.getByRole('region', { name: 'Agent messages' });
    await sendAgentPrompt(page, 'text:History paragraph with **nested words** and `inline code`.\n\n```text\nTerminal sample\n```');
    const reply = pane.locator('.agent-msg-reply').first();
    const code = reply.locator('pre code');
    await expect(code).toBeVisible();
    for (const [index, target] of [history, reply.locator('p'), reply.locator('strong'), reply.locator('p code'), code].entries()) {
      const message = `composer kept this key sequence ${index}`;
      await composer.fill(`text:${message}`);
      await target.scrollIntoViewIfNeeded();
      const box = (await target.boundingBox())!;
      await page.mouse.click(box.x + (index === 0 ? box.width - 18 : 3), box.y + box.height / 2);
      await page.keyboard.press('Escape');
      await expect(history).not.toBeFocused();
      await expect(pane.locator('.agent-messages:focus-visible')).toHaveCount(0);
      await expect(composer).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(pane.locator('.agent-msg-reply').last()).toHaveText(message);
    }
  });

  test('Agent history has no focus ring after pointer selection and Escape', async ({ shelfApp: { app, page: shell } }, testInfo) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'text:History paragraph with **selectable words**.');
    const pane = page.locator('.agent-view:visible');
    const history = pane.getByRole('region', { name: 'Agent messages' });
    const composer = pane.locator('.agent-textarea');
    const words = history.locator('.agent-msg-reply strong');
    await expect(words).toBeVisible();

    for (const start of ['composer', 'body', 'Projects header'] as const) {
      for (const target of ['blank', 'text', 'selection'] as const) {
        await page.evaluate(() => {
          window.getSelection()?.removeAllRanges();
          (document.activeElement as HTMLElement).blur();
        });
        if (start === 'composer') await composer.focus();
        if (start === 'Projects header') await shell.locator('.sidebar-header').click({ position: { x: 40, y: 5 } });

        if (target === 'blank') {
          await history.click({ position: { x: 5, y: 5 } });
        } else if (target === 'text') {
          await words.click();
        } else {
          const box = (await words.boundingBox())!;
          const y = box.y + box.height / 2;
          await page.mouse.move(box.x, y);
          await page.mouse.down();
          await page.mouse.move(box.x + box.width, y, { steps: 5 });
          await page.mouse.up();
          await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain('selectable words');
        }

        for (const key of ['click', 'first Escape', 'second Escape']) {
          if (key !== 'click') await page.keyboard.press('Escape');
          const state = await history.evaluate(element => {
            const style = getComputedStyle(element);
            return {
              active: document.activeElement?.className || document.activeElement?.tagName,
              focusVisible: element.matches(':focus-visible'),
              outlineStyle: style.outlineStyle,
              outlineWidth: style.outlineWidth,
            };
          });
          const label = `${start} / ${target} / ${key}`;
          expect.soft(state.outlineStyle, `${label}: ${JSON.stringify(state)}`).toBe('none');
        }

        if (target === 'selection') {
          await expect(history).toBeFocused();
          expect(await page.evaluate(() => window.getSelection()?.toString())).toContain('selectable words');
        }
      }
    }
    await page.keyboard.press(`${modifier}+c`);
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('selectable words');
    await page.screenshot({ path: testInfo.outputPath('history-selection-after-escape.png') });
  });

  test('pointer toggles of Agent history folds return Escape and Enter to the composer', async ({ shelfApp: { app, page: shell } }, testInfo) => {
    await selectTheme(shell, 'catppuccin-mocha');
    const page = await setupProject(shell);
    await app.evaluate(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, payload) => {
        Object.assign(globalThis, { historyFoldTabId: payload.tabId });
        return original(event, payload);
      });
    }, IPC.AGENT_INIT);
    await openAgentTab(page);
    const folds = [
      { type: 'fold_markdown', label: MCP_TOOL_CARD_LABEL, subtitle: 'fixture.inspect', body: { content: '**Arguments:** fixture input' } },
      { type: 'fold_text', label: 'Thinking', body: { content: 'Thinking details' } },
      { type: 'fold_code', label: 'Command', body: { content: 'Command details' } },
      { type: 'fold_diff', label: 'Edit', body: { diff: { oldString: 'Before', newString: 'After' } } },
    ];
    await (await projectContents(app, page)).evaluate((target, { channel, folds }) => {
      const { historyFoldTabId } = globalThis as typeof globalThis & { historyFoldTabId: string };
      for (const fold of folds) target.send(channel, historyFoldTabId, { ...fold, msgId: fold.type });
    }, { channel: IPC.AGENT_MESSAGE, folds });

    const pane = page.locator('.agent-view:visible');
    const composer = pane.locator('.agent-textarea');
    const history = pane.getByRole('region', { name: 'Agent messages' });
    for (const { type, label, subtitle } of folds) {
      const foldButton = page.getByRole('button', { name: subtitle ? `${label} ${subtitle}` : label, exact: true });
      const card = history.locator('.agent-msg-fold').filter({ has: foldButton });
      const header = card.locator('button.fold-header');
      const body = card.locator('.fold-body');
      for (let toggle = 0; toggle < 2; toggle++) {
        await page.locator('.tab-bar').click({ position: { x: 300, y: 5 } });
        await expect(composer).not.toBeFocused();
        const expanded = await header.getAttribute('aria-expanded') === 'true';
        await header.click();
        await expect(header).toHaveAttribute('aria-expanded', String(!expanded));
        if (expanded) await expect(body).toHaveCount(0);
        else await expect(body.first()).toBeVisible();
        const measure = () => header.evaluate(element => {
          const describe = (target: Element) => {
            const style = getComputedStyle(target);
            return { className: target.className, focusVisible: target.matches(':focus-visible'), outline: style.outline };
          };
          return {
            active: describe(document.activeElement!),
            header: describe(element),
            history: describe(element.closest('.agent-messages')!),
          };
        });
        const click = await measure();
        const dispatch = await page.evaluateHandle(() => {
          const key: { event?: KeyboardEvent; target?: string; reachedWindowBubble: boolean } = { reachedWindowBubble: false };
          window.addEventListener('keydown', event => {
            key.event = event;
            key.target = (event.target as HTMLElement).className;
          }, { capture: true, once: true });
          window.addEventListener('keydown', () => { key.reachedWindowBubble = true; }, { once: true });
          return key;
        });
        await page.keyboard.press('Escape');
        const escape = await measure();
        const keydown = await dispatch.evaluate(key => ({
          target: key.target, trusted: key.event?.isTrusted,
          prevented: key.event?.defaultPrevented, reachedWindowBubble: key.reachedWindowBubble,
        }));
        await dispatch.dispose();
        await testInfo.attach(`${type}-${toggle}-focus`, { body: JSON.stringify({ click, keydown, escape }, null, 2), contentType: 'application/json' });
        if (type === 'fold_markdown') {
          const screenshot = testInfo.outputPath(`mcp-${expanded ? 'collapsed' : 'expanded'}-after-escape.png`);
          await pane.screenshot({ path: screenshot, caret: 'initial' });
          await testInfo.attach(path.basename(screenshot), { path: screenshot, contentType: 'image/png' });
        }
        expect.soft(escape.active.className, JSON.stringify({ click, keydown, escape })).toBe('agent-textarea');
        expect.soft(keydown.target).toBe('agent-textarea');
        expect.soft(escape.header.focusVisible).toBe(false);
        expect.soft(escape.history.focusVisible).toBe(false);
        await expect.soft(header).toHaveCSS('outline-style', 'none', { timeout: 500 });
        await expect(history).toHaveCSS('outline-style', 'none');
      }
    }
    await page.keyboard.type('text:sent after history Escape');
    await page.keyboard.press('Enter');
    await expect(pane.locator('.agent-msg-reply').last()).toHaveText('sent after history Escape');
  });

  test('Projects header and shell body do not start sequential focus traversal', async ({ shelfApp: { page: shell, userDataDir } }) => {
    const projects = ['First project', 'Current project'].map(name => ({ name, cwd: path.join(userDataDir, name) }));
    for (const { cwd } of projects) fs.mkdirSync(cwd);
    await shell.evaluate(async projects => {
      for (const project of projects) {
        await window.shelfApi.project.add({ ...project, connection: { type: 'local' }, maxTabs: 5 });
      }
    }, projects);
    await shell.reload();
    await shell.getByRole('group', { name: 'Current project', exact: true }).click();
    await expect(shell.locator('.sidebar-item')).toHaveCount(2);
    const header = shell.locator('.sidebar-header');
    const selected = shell.locator('.sidebar-item.active');
    for (const clickHeader of [true, false]) {
      await shell.evaluate(() => (document.activeElement as HTMLElement).blur());
      if (clickHeader) await header.click({ position: { x: 40, y: 5 } });
      for (const key of ['Tab', 'Tab', 'Enter', 'Shift+Tab', 'Shift+Tab', 'Enter']) {
        await shell.keyboard.press(key);
        await expect(shell.locator(':focus')).toHaveCount(0);
        await expect(selected).toContainText('Current project');
        await expect(shell.locator('.project-agent-tooltip:visible, .project-connection-tooltip:visible')).toHaveCount(0);
      }
    }
    await header.evaluate(element => {
      for (const position of ['beforebegin', 'afterend'] as const) {
        const action = document.createElement('button');
        action.textContent = 'New workspace action';
        action.addEventListener('click', () => { action.textContent = 'Unexpected activation'; });
        element.insertAdjacentElement(position, action);
      }
    });
    await header.click({ position: { x: 40, y: 5 } });
    for (const key of ['Tab', 'Tab', 'Enter', 'Shift+Tab', 'Shift+Tab', 'Enter']) {
      await shell.keyboard.press(key);
      await expect(shell.locator(':focus')).toHaveCount(0);
    }
    await expect(shell.getByRole('button', { name: 'Unexpected activation' })).toHaveCount(0);
  });

  test.describe('command result reading', () => {
    test('Codex MCP arguments and text results wrap at the available width', async ({ shelfApp: { app, page: shell } }) => {
      const page = await setupProject(shell);
      await app.evaluate(({ ipcMain }, channel) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, payload) => {
          (globalThis as any).__mcpWrapTab = payload.tabId;
          return original(event, payload);
        });
      }, IPC.AGENT_INIT);
      await openAgentTab(page);

      const url = 'https://example.test/' + 'segment'.repeat(25);
      const args = {
        branch: 'fix/example',
        content: '請先重現窄窗的工具卡。 Check wrapping and preserve the original text. '.repeat(3)
          + '\n  保留第二行 indentation。',
        url,
      };
      const plain = `工作完成。 Completed with the following URL:\n  ${url}\n\n  保留縮排。`;
      const json = JSON.stringify({ url }, null, 2);
      const aligned = `NAME    VALUE\nentry   ${url}`;
      const translated = [
        plain,
        json,
        ['```json', json, '```'].join('\n'),
        ['```console', aligned, '```'].join('\n'),
      ].map((result, index) => {
        const [message] = translateCodexAppServerNotification('item/completed', { item: {
          id: `mcp-wrap-${index}`, type: 'mcpToolCall', status: 'completed',
          server: 'shelf', tool: 'shelf_create_task_worktree', arguments: args,
          result: { content: [{ type: 'text', text: result }] },
        } });
        if (message?.type !== 'message') throw new Error('Expected a Codex tool message');
        const { msgType, ...fields } = message;
        return { ...fields, type: msgType };
      });
      await (await projectContents(app, page)).evaluate((target, { channel, translated, url }) => {
        const send = (message: object) => target.send(channel, (globalThis as any).__mcpWrapTab, message);
        translated.forEach(send);
        send({ type: 'reply', msgId: 'wrap-control-reply', content: ['```text', url, '```'].join('\n') });
        send({ type: 'fold_code', msgId: 'wrap-control-terminal', label: 'Terminal control', body: { content: url } });
        send({ type: 'fold_diff', msgId: 'wrap-control-diff', label: 'Diff control',
          body: { diff: { oldString: url, newString: url + '/updated' } } });
      }, { channel: IPC.AGENT_MESSAGE, translated, url });

      const cards = page.locator('.agent-msg-fold:visible').filter({ hasText: 'shelf.shelf_create_task_worktree' });
      await expect(cards).toHaveCount(4);
      const output = cards.first().locator('pre').first();
      const measure = (el: Element) => ({ width: el.clientWidth, scroll: el.scrollWidth, height: el.clientHeight });
      const resize = (width: number) => app.evaluate(({ BrowserWindow }, width) => {
        BrowserWindow.getAllWindows()[0].setContentSize(width, 850);
      }, width);
      await resize(1100);
      const wide = await output.evaluate(measure);
      expect(wide.scroll).toBeLessThanOrEqual(wide.width);
      await resize(480);
      await expect.poll(async () => (await output.evaluate(measure)).width).toBeLessThan(wide.width);
      const narrow = await output.evaluate(measure);
      expect(narrow.scroll).toBeLessThanOrEqual(narrow.width);
      expect(narrow.height).toBeGreaterThan(wide.height);

      for (const [index, expected] of [plain, json, json + '\n'].entries()) {
        const card = cards.nth(index);
        const [argumentsBlock, resultBlock] = await card.locator('pre').all();
        await expect(argumentsBlock).toBeVisible();
        await expect(resultBlock).toBeVisible();
        expect(await argumentsBlock.locator('code').textContent()).toBe(JSON.stringify(args, null, 2));
        expect(await resultBlock.locator('code').textContent()).toBe(expected);
        for (const block of [argumentsBlock, resultBlock]) {
          const { width, scroll } = await block.evaluate(measure);
          expect(scroll).toBeLessThanOrEqual(width);
        }
        for (const [blockIndex, raw] of [JSON.stringify(args, null, 2), expected].entries()) {
          await card.getByRole('button', { name: 'Copy code block', exact: true }).nth(blockIndex).press('Enter');
          await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(raw);
        }
      }
      const terminal = page.locator('.agent-msg-fold').filter({ hasText: 'Terminal control' });
      await terminal.locator('.fold-header').click();
      const terminalOutput = terminal.getByLabel('Output', { exact: true });
      expect(await terminalOutput.textContent()).toBe(url);
      await expect(terminalOutput).toHaveCSS('white-space', 'pre-wrap');
      const alignedResult = cards.last().locator('pre').last();
      expect(await alignedResult.textContent()).toBe(aligned + '\n');
      for (const block of [
        alignedResult,
        page.locator('.agent-msg-reply pre').last(),
        page.locator('.agent-diff-sbs-panel').last(),
      ]) {
        const { width, scroll } = await block.evaluate(measure);
        expect(scroll).toBeGreaterThan(width);
      }
      await resize(1100);
      await expect.poll(() => output.evaluate(measure)).toEqual(wide);
    });

    test('completed reply Markdown copies inline code and preserves selection, links and fenced controls', async ({ shelfApp: { app, page: shell } }, testInfo) => {
      await selectTheme(shell, 'tokyo-night');
      const page = await setupProject(shell);
      await app.evaluate(({ ipcMain }, channel) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, payload) => {
          (globalThis as any).__replyCopyTab = payload.tabId;
          return original(event, payload);
        });
      }, IPC.AGENT_INIT);
      await openAgentTab(page);
      await expect(page.locator('.agent-view:visible .agent-conn-overlay')).toBeHidden();
      const body = '  - Preserve <tags> & indentation';
      const window = await app.browserWindow(shell);
      const resize = async (width: number) => {
        const actualWidth = await window.evaluate((win, value) => {
          win.setContentSize(value, 800);
          return win.getContentSize()[0];
        }, width);
        await expect.poll(() => shell.evaluate(() => innerWidth)).toBe(actualWidth);
      };
      await resize(1068);
      const codeText = 'fix: <A>  & B';
      const longPath = 'src/renderer/components/agent/' + 'Workspace'.repeat(13) + '/AgentMessage.tsx';
      const content = [
        '我會沿用原樣稿的字級、配色和間距，搭配 `frontend-design` 做兩個變化。',
        '先比較 `Notes` 和 `Skills` 的詳情頁。兩邊都用 `--space-3`，再檢查窄欄時標題有沒有換行。',
        '要確認按鈕位置，可以先看 `src/renderer/components/AgentMessage.tsx`，再到 `src/renderer/styles/agent.css` 對照樣式。',
        '長路徑 `' + longPath + '` 也會換行。',
        '最後執行 `npm run check`，或點 [`PR Title`](mailto:agent@example.invalid)。',
        'Exact copy `' + codeText + '`.',
        ['```markdown', body, '```'].join('\n'),
      ].join('\n\n');
      await (await projectContents(app, page)).evaluate((target, { status, stream, content }) => {
        const tabId = (globalThis as any).__replyCopyTab;
        target.send(status, tabId, { state: 'streaming' });
        target.send(stream, tabId, { type: 'text', msgId: 'pr-copy', content });
      }, { status: IPC.AGENT_STATUS, stream: IPC.AGENT_STREAM, content });
      const reply = page.locator('.agent-msg-reply').filter({ hasText: 'Exact copy' });
      await expect(reply.locator('.agent-cursor')).toBeVisible();
      await expect(reply.locator('pre code')).toHaveText(body);
      await expect(reply.locator('button')).toHaveCount(0);
      const firstParagraphHeight = () => reply.locator('p').first().evaluate(el => el.getBoundingClientRect().height);
      const streamingHeight = await firstParagraphHeight();
      await (await projectContents(app, page)).evaluate((target, channel) => {
        target.send(channel, (globalThis as any).__replyCopyTab, { state: 'idle' });
      }, IPC.AGENT_STATUS);
      await expect(reply.locator('.agent-cursor')).toHaveCount(0);
      const uiFamily = await page.locator('body').evaluate(el => getComputedStyle(el).fontFamily);
      const monoFamily = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim());
      await expect(reply.locator('p').first()).toHaveCSS('font-family', uiFamily);
      await expect(reply.locator('pre code')).toHaveCSS('font-family', monoFamily);
      const inlineButtons = reply.getByRole('button', { name: 'Copy inline code' });
      await expect(inlineButtons).toHaveCount(9);
      expect(await firstParagraphHeight()).toBe(streamingHeight);
      const screenshot = (state = '') => reply.screenshot({
        animations: 'disabled',
        path: testInfo.outputPath(`inline-copy-tokyo-night${state}.png`),
      });
      const inlineCode = reply.locator('p code').filter({ hasText: 'fix:' });
      const inlineCopy = inlineCode.getByRole('button', { name: 'Copy inline code' });
      const frontendCopy = inlineButtons.first();
      await expect(inlineCode).toHaveCSS('font-family', monoFamily);
      const readClipboard = () => app.evaluate(({ clipboard }) => clipboard.readText());
      await app.evaluate(({ clipboard }) => clipboard.writeText('clipboard sentinel'));
      await page.mouse.move(1, 1);
      await expect(frontendCopy).toHaveCSS('opacity', '0.72');
      const normal = await frontendCopy.boundingBox();
      await screenshot();
      await frontendCopy.hover();
      await expect(frontendCopy).toHaveCSS('opacity', '1');
      expect(await frontendCopy.boundingBox()).toEqual(normal);
      await screenshot('-hover');
      const composer = page.locator('.agent-view:visible .agent-textarea');
      await composer.focus();
      await composer.press('Tab');
      await expect(composer).toBeFocused();
      await frontendCopy.click();
      await expect(composer).toBeFocused();
      await expect(frontendCopy).toHaveAttribute('data-copied', 'true');
      await expect.poll(readClipboard).toBe('frontend-design');
      expect(await frontendCopy.boundingBox()).toEqual(normal);
      await screenshot('-success');
      await expect(frontendCopy).toHaveAttribute('data-copied', 'false');

      await inlineCode.click({ position: { x: 6, y: 6 } });
      await expect.poll(readClipboard).toBe('frontend-design');
      const range = await inlineCode.evaluate(code => {
        const text = document.createRange();
        text.setStart(code, 0);
        text.setEndBefore(code.querySelector('button')!);
        return text.getBoundingClientRect().toJSON();
      });
      await page.mouse.move(range.left + 1, range.top + range.height / 2);
      await page.mouse.down();
      await page.mouse.move(range.right - 1, range.top + range.height / 2, { steps: 8 });
      await page.mouse.up();
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('fix: <A> & B');
      await expect.poll(readClipboard).toBe('frontend-design');
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      await inlineCopy.focus();
      await page.keyboard.press('Space');
      await expect(inlineCopy).toBeFocused();
      await expect(inlineCopy).toHaveCSS('opacity', '1');
      await expect.poll(readClipboard).toBe(codeText);
      await page.evaluate(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true,
          value: () => Promise.reject(new Error('Clipboard unavailable')),
        });
      });
      try {
        await page.keyboard.press('Enter');
        await expect(reply.getByRole('status')).toContainText('Could not copy code');
        await expect(inlineCopy).toHaveAttribute('data-copied', 'false');
        await expect.poll(readClipboard).toBe(codeText);
      } finally {
        await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, 'writeText'));
      }
      const copy = reply.getByRole('button', { name: 'Copy code block', exact: true });
      const link = reply.getByRole('link', { name: 'PR Title' });
      await expect(link.locator('code')).toHaveText('PR Title');
      await expect(link.locator('button')).toHaveCount(0);
      await link.focus();
      await page.keyboard.press('Tab');
      await expect(link).toBeFocused();
      await link.click();
      await expect(page.getByRole('dialog', { name: 'Link preview' })).toBeVisible();
      await page.keyboard.press('Escape');
      await copy.focus();
      await expect(copy).toBeFocused();
      await expect(copy).toHaveCSS('opacity', '1');
      await page.keyboard.press('Enter');
      await expect.poll(readClipboard).toBe(body + '\n');
      await expect(reply.getByRole('status')).toHaveCount(0);

      await composer.focus();
      await page.mouse.move(1, 1);
      await resize(560);
      const wrappedCode = reply.locator('p code').filter({ hasText: longPath });
      expect(await wrappedCode.evaluate(code => {
        const tail = code.querySelector('.reply-inline-copy-tail')!;
        const button = tail.querySelector('button')!;
        const text = document.createRange();
        text.selectNode(tail.firstChild!);
        const suffix = text.getBoundingClientRect();
        const icon = button.getBoundingClientRect();
        const messages = code.closest('.agent-messages')!;
        return {
          wraps: code.getClientRects().length > 1,
          iconFollowsText: icon.left >= suffix.right && icon.top < suffix.bottom && icon.right <= messages.getBoundingClientRect().right,
          noHorizontalScroll: messages.scrollWidth === messages.clientWidth,
        };
      })).toEqual({ wraps: true, iconFollowsText: true, noHorizontalScroll: true });
      await expect(inlineButtons).toHaveCount(9);
      await screenshot('-narrow');
      await wrappedCode.getByRole('button').click();
      await expect.poll(readClipboard).toBe(longPath);
    });

    test('Markdown code blocks preview independently and diff cards retain full reading', async ({ shelfApp: { app, page: shell } }, info) => {
      const page = await setupProject(shell);
      await app.evaluate(({ ipcMain }, channel) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, payload) => {
          (globalThis as any).__readingTab = payload.tabId;
          return original(event, payload);
        });
      }, IPC.AGENT_INIT);
      await openAgentTab(page);
      const code = '<literal> & indentation';
      const long = Array.from({ length: 40 }, (_, i) => `long output ${i}`).join('\n');
      const longJson = JSON.stringify(long.split('\n'), null, 2);
      const wrapped = JSON.stringify({ value: 'x'.repeat(900) });
      const prose = Array.from({ length: 50 }, (_, i) => `Paragraph ${i}`).join('\n\n');
      await (await projectContents(app, page)).evaluate((target, { channel, code, long, longJson, wrapped, prose, mcpLabel, table }) => {
        const send = (message: object) => target.send(channel, (globalThis as any).__readingTab, message);
        send({ type: 'fold_markdown', msgId: 'long-markdown', label: 'Long Markdown',
          body: { content: ['Tool input `--check`', '', '```text', code, '```', '', prose, '', '```text', long, '```'].join('\n') } });
        send({ type: 'reply', msgId: 'preview-reply', content: [table, '', '```text', long, '```'].join('\n') });
        for (const [subtitle, args, result] of [
          ['Long arguments', longJson, code], ['Long result', '{}', long],
          ['Both long', longJson, ['```json', longJson, '```'].join('\n')], ['Wrap on resize', wrapped, code],
        ]) {
          send({ type: 'fold_markdown', msgId: subtitle, label: mcpLabel, subtitle,
            body: { content: ['Arguments:', '```json', args, '```', '', 'Result:', result].join('\n') } });
        }
        send({ type: 'fold_diff', msgId: 'long-diff', label: 'Long diff', body: { diff: {
          oldString: Array.from({ length: 50 }, (_, i) => `${i} before ${'x'.repeat(200)}`).join('\n'),
          newString: Array.from({ length: 50 }, (_, i) => `${i} after ${'y'.repeat(200)}`).join('\n'),
        } } });
      }, { channel: IPC.AGENT_MESSAGE, code, long, longJson, wrapped, prose, mcpLabel: MCP_TOOL_CARD_LABEL, table: markdownTable });
      const markdown = page.locator('.agent-msg-fold', { hasText: 'Long Markdown' });
      const diff = page.locator('.agent-msg-fold', { hasText: 'Long diff' });
      const pane = page.locator('.agent-view:visible');
      const resize = (width: string) => pane.evaluate((el, value) => { el.style.width = value; }, width);
      await resize('650px');
      const replyTable = pane.locator('.agent-msg-reply .agent-markdown table');
      await expectMarkdownTableStyle(replyTable);
      await expect(replyTable).toHaveCSS('display', 'table');
      const headerLink = replyTable.locator('th a');
      await withPanelThemes(page, async label => {
        await page.mouse.move(0, 0);
        await expectPanelContrast(headerLink, `${label} table header`);
        await headerLink.hover();
        await expectPanelContrast(headerLink, `${label} table header hover`);
        if (label === 'Catppuccin Latte') await page.screenshot({ path: info.outputPath('agent-latte-table-header-hover.png') });
      });
      const metrics = (el: Element) => ({ height: el.clientHeight, total: el.scrollHeight });
      const mdBody = markdown.locator('.fold-body-markdown');
      const diffBody = diff.locator('.fold-body-diff');
      await expect(mdBody).toBeVisible();
      await expect(mdBody.locator('p code')).toHaveText('--check');
      await expect(mdBody.getByRole('button', { name: 'Copy inline code' })).toHaveCount(0);
      const markdownHeight = await mdBody.evaluate(metrics);
      expect(markdownHeight.height).toBe(markdownHeight.total);
      await expect(mdBody).toHaveCSS('overflow-y', 'visible');
      const mcp = (subtitle: string) => pane.locator('.agent-msg-fold').filter({ has: page.getByText(subtitle, { exact: true }) });
      const toggle = (scope: ReturnType<Page['locator']>) => scope.getByRole('button', { name: 'Show full code block' });
      const assertPreview = async (block: ReturnType<Page['locator']>, clipped: boolean) => {
        await expect.poll(() => block.evaluate(el => el.clientHeight < el.scrollHeight)).toBe(clipped);
      };
      const mdBlocks = mdBody.locator('pre');
      await assertPreview(mdBlocks.first(), false);
      await assertPreview(mdBlocks.last(), true);
      await expect(toggle(mdBody)).toHaveCount(1);
      await assertPreview(pane.locator('.agent-msg-reply pre').last(), true);
      for (const [subtitle, argsClipped, resultClipped] of [
        ['Long arguments', true, false], ['Long result', false, true],
        ['Both long', true, true], ['Wrap on resize', false, false],
      ] as const) {
        const card = mcp(subtitle);
        await assertPreview(card.locator('pre').nth(0), argsClipped);
        await assertPreview(card.locator('pre').nth(1), resultClipped);
        await expect(toggle(card)).toHaveCount(Number(argsClipped) + Number(resultClipped));
      }
      await resize('280px');
      await assertPreview(mcp('Wrap on resize').locator('pre').first(), true);
      await expect(toggle(mcp('Wrap on resize'))).toHaveCount(1);
      const both = mcp('Both long');
      const args = both.locator('pre').first();
      const result = both.locator('pre').last();
      const argsToggle = toggle(both).first();
      await expect(args).toHaveCSS('overflow-y', 'hidden');
      await argsToggle.focus();
      await page.keyboard.press('Tab');
      await expect(argsToggle).toBeFocused();
      await page.keyboard.press('Enter');
      await assertPreview(args, false);
      await assertPreview(result, true);
      const collapse = both.getByRole('button', { name: 'Show preview' }).first();
      await expect(collapse).toBeFocused();
      await toggle(both).press('Space');
      await assertPreview(result, false);
      await collapse.press('Enter');
      await assertPreview(args, true);
      await assertPreview(result, false);
      await both.getByRole('button', { name: 'Copy code block' }).first().press('Enter');
      await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(longJson);
      await both.locator('.fold-header').press('Enter');
      await expect(both.locator('pre')).toHaveCount(0);
      await both.locator('.fold-header').press('Enter');
      await expect(toggle(both)).toHaveCount(2);
      const diffPreview = await diffBody.evaluate(metrics);
      const diffGrid = diff.locator('.agent-diff-sbs');
      expect(await diffGrid.evaluate(el => el.scrollWidth)).toBeLessThanOrEqual(280);
      for (const panel of await diffGrid.locator('.agent-diff-sbs-panel').all()) {
        expect(await panel.evaluate(el => {
          el.scrollLeft = 100;
          return el.scrollLeft;
        })).toBe(100);
      }
      expect(diffPreview.height).toBeLessThan(diffPreview.total);
      await diff.getByRole('button', { name: 'Show full diff' }).press('Enter');
      expect((await diffBody.evaluate(metrics)).height).toBeGreaterThan(diffPreview.height);
      await diff.getByRole('button', { name: 'Show preview' }).press('Enter');
      expect((await diffBody.evaluate(metrics)).height).toBe(diffPreview.height);
      await markdown.getByRole('button', { name: 'Copy code block' }).first().press('Enter');
      await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(code + '\n');
      await resize('650px');
      await assertPreview(mcp('Wrap on resize').locator('pre').first(), false);
      await expect(toggle(mcp('Wrap on resize'))).toHaveCount(0);
    });

    test('structured outcomes hide success and preserve exceptions through history', async ({ shelfApp: { app, page: shell } }) => {
      let page = await setupProject(shell);
      await app.evaluate(({ ipcMain }, channel) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, payload) => {
          (globalThis as any).__outcomeTab = payload.tabId;
          return original(event, payload);
        });
      }, IPC.AGENT_INIT);
      await openAgentTab(page);
      await (await projectContents(app, page)).evaluate((target, channel) => {
        const tabId = (globalThis as any).__outcomeTab;
        const send = (id: string, execution?: unknown, body = 'partial output', errorMessage?: string) => target.send(channel, tabId, {
          type: 'fold_code', msgId: id, label: id, body: { content: body }, ...(execution ? { execution } : {}),
          ...(errorMessage ? { errorMessage } : {}),
        });
        send('outcome-ok', { state: 'succeeded', exitCode: 0 }, '');
        send('outcome-ok-output', { state: 'succeeded' }, 'successful output');
        send('outcome-failed', { state: 'failed', exitCode: 130 });
        send('outcome-failed', { state: 'running' }, 'partial output\nlate output');
        send('outcome-legacy-exit', { state: 'failed', exitCode: 1 }, 'earlier command output', 'Command failed with exit code 1');
        send('outcome-tool-error', { state: 'failed' }, '', 'Could not start the shell');
        send('outcome-declined', { state: 'declined' }, '');
        send('outcome-interrupted', { state: 'interrupted' });
        send('outcome-pending', { state: 'pending' });
        send('outcome-running', { state: 'running' });
        send('outcome-malformed', { state: 'succeeded', exitCode: '0' });
        send('outcome-legacy');
      }, IPC.AGENT_MESSAGE);
      const card = (name: string) => page.locator('.agent-msg-fold').filter({ has: page.locator('.fold-label', { hasText: new RegExp(`^${name}$`) }) });
      const expectResults = async () => {
        await expect(card('outcome-ok').locator('.fold-execution')).toHaveCount(0);
        await expect(card('outcome-ok-output').locator('.fold-execution')).toHaveCount(0);
        await expect(card('outcome-failed').locator('.fold-execution')).toHaveText('Exited with code 130');
        await expect(card('outcome-legacy-exit').locator('.fold-execution')).toHaveText('Exited with code 1');
        await expect(card('outcome-legacy-exit').locator('.fold-body-code')).toHaveText('earlier command output');
        await expect(card('outcome-legacy-exit').locator('.fold-error-banner')).toHaveCount(0);
        await expect(card('outcome-tool-error').locator('.fold-error-banner')).toHaveText('Could not start the shell');
        await expect(card('outcome-declined').locator('.fold-execution')).toHaveText('Not executed: declined');
        await expect(card('outcome-interrupted').locator('.fold-execution')).toHaveText('Interrupted');
        await expect(card('outcome-malformed').locator('.fold-execution')).toHaveText('Result unknown');
        await expect(card('outcome-legacy').locator('.fold-execution')).toHaveCount(0);
      };
      await expectResults();
      await card('outcome-ok-output').locator('.fold-header').click();
      await expect(card('outcome-ok-output').locator('.fold-body-code')).toHaveText('successful output');
      await expect(card('outcome-ok-output').locator('.fold-execution')).toHaveCount(0);
      await expect(card('outcome-pending').locator('.fold-execution')).toHaveText('Waiting');
      await expect(card('outcome-running').locator('.fold-execution')).toHaveText('Running');
      await expect(card('outcome-failed').locator('.fold-body-code')).toContainText('late output');
      await card('outcome-failed').locator('.fold-header').click();
      await expect(card('outcome-failed').locator('.fold-body-code')).toHaveCount(0);
      await expect(card('outcome-failed').locator('.fold-execution')).toBeVisible();
      await expect.poll(async () => (await storedAgentMessages(page)).filter(m => m.id.startsWith('outcome-')).length,
        { timeout: 15000 }).toBe(11);
      expect((await storedAgentMessages(page)).find(m => m.id === 'outcome-ok')).toMatchObject({ execution: { state: 'succeeded', exitCode: 0 } });
      await page.locator('.tab-bar .tab.active').click({ button: 'right' });
      await page.locator('.context-menu-item', { hasText: 'Save to Default', exact: true }).click();
      await expect.poll(async () => (await page.evaluate(() => window.shelfApi.project.getAll()))[0].defaultTabs.some(t => t.kind === 'agent')).toBe(true);
      await shell.locator('.sidebar-item').first().click({ button: 'right' });
      await shell.locator('.context-menu-item', { hasText: 'Disconnect', exact: true }).click();
      await expect(shell.locator('.connect-prompt')).toBeVisible();
      page = await connectToProject(shell);
      await page.locator('.tab-bar .tab').last().click();
      await expectResults();
      await expect(card('outcome-pending').locator('.fold-execution')).toHaveText('Result unknown');
      await expect(card('outcome-running').locator('.fold-execution')).toHaveText('Result unknown');
      await expect(card('outcome-running').locator('.fold-body-code')).toHaveText('partial output');
    });

    test('failed fold cards reveal details once and keep their error summary visible', async ({ shelfApp: { app, page: shell } }) => {
      const page = await setupProject(shell);
      await app.evaluate(({ ipcMain }, channel) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, payload) => {
          (globalThis as any).__failedFoldTab = payload.tabId;
          return original(event, payload);
        });
      }, IPC.AGENT_INIT);
      await openAgentTab(page);

      const cards = [
        { type: 'fold_text', body: { content: 'Plain text details' } },
        { type: 'fold_code', body: { content: 'Command output details' } },
        { type: 'fold_markdown', body: { content: '**Markdown details**' } },
        { type: 'fold_diff', body: { diff: { oldString: 'Before', newString: 'After' } } },
      ];
      const send = async (batch: object[]) => {
        await (await projectContents(app, page)).evaluate((target, { channel, batch }) => {
            for (const message of batch) target.send(channel, (globalThis as any).__failedFoldTab, message);
        }, { channel: IPC.AGENT_MESSAGE, batch });
      };
      const failure = (type: string) => `Failed ${type}`;
      const snapshots = cards.map(card => ({ ...card, msgId: card.type, label: card.type }));
      await send(snapshots);
      const view = page.locator('.agent-view:visible');
      for (const { type } of cards) {
        const header = view.getByRole('button', { name: type, exact: true });
        if (type === 'fold_markdown' || type === 'fold_diff') await header.click();
        await expect(header).toHaveAttribute('aria-expanded', 'false');
      }

      const failed = snapshots.map(card => ({ ...card, errorMessage: failure(card.type) }));
      await send(failed);
      for (const snapshot of failed) {
        const { type } = snapshot;
        const header = view.getByRole('button', { name: type, exact: true });
        const card = view.locator('.agent-msg-fold').filter({ has: page.getByRole('button', { name: type, exact: true }) });
        const body = card.locator('.fold-body');
        const banner = card.getByText(failure(type), { exact: true });
        await expect(header).toHaveAttribute('aria-expanded', 'true');
        await expect(body).toBeVisible();
        await header.click();
        await expect(header).toHaveAttribute('aria-expanded', 'false');
        await expect(body).toHaveCount(0);
        await expect(banner).toBeVisible();

        await send([{ ...snapshot, errorMessage: failure(type) + ' (updated)' }]);
        await expect(card.getByText(failure(type) + ' (updated)', { exact: true })).toBeVisible();
        await expect(header).toHaveAttribute('aria-expanded', 'false');
        await header.press('Enter');
        await expect(header).toBeFocused();
        await expect(header).toHaveCSS('outline-width', '2px');
        await expect(body).toBeVisible();
        await header.press('Space');
        await expect(header).toBeFocused();
        await expect(body).toHaveCount(0);
        await expect(card.locator('.fold-error-banner')).toBeVisible();
        await header.click();
        await expect(header).toHaveAttribute('aria-expanded', 'true');
        await expect(body).toBeVisible();
      }

      await send(cards.map(({ type }) => ({
        type, msgId: `empty-${type}`, label: `empty-${type}`, errorMessage: failure(type),
        ...(type === 'fold_code' ? { body: { content: '' } } : {}),
      })));
      for (const { type } of cards) {
        const card = view.locator('.agent-msg-fold').filter({ hasText: `empty-${type}` });
        await expect(card.locator('.fold-error-banner')).toBeVisible();
        await expect(card.getByRole('button')).toHaveCount(0);
        await expect(card.locator('.fold-body')).toHaveCount(0);
      }
    });

    test('failed output can toggle a compact preview and copy complete received text', async ({ shelfApp: { app, page: shell } }) => {
      await stubLocalFontEnumeration(shell);
      let page = await setupProject(shell);
      await app.evaluate(({ ipcMain }, channel) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, payload) => {
          (globalThis as any).__commandReadingTab = payload.tabId;
          return original(event, payload);
        });
      }, IPC.AGENT_INIT);
      await openAgentTab(page);
      const command = '/bin/zsh -lc \'printf "first; line"\nfalse\'';
      const output = Array.from({ length: 45 }, (_, i) => `line ${i + 1}`).join('\n') + '\n<failure-at-tail>';
      const sendCard = async (failed: boolean, content = output) => (await projectContents(app, page)).evaluate((target, { channel, command, output, failed }) => {
        target.send(channel, (globalThis as any).__commandReadingTab, {
          type: 'fold_code', msgId: 'command-reading', label: 'Command', subtitle: command,
          body: { content: output }, ...(failed ? { errorMessage: 'Command failed with exit code 1' } : {}),
        });
      }, { channel: IPC.AGENT_MESSAGE, command, output: content, failed });
      await sendCard(false, 'alpha');
      let card = page.locator('.agent-msg-fold').filter({ has: page.locator('.fold-label', { hasText: 'Command' }) });
      let header = card.locator('.fold-header');
      await header.click();
      await expect(card.locator('.fold-body-code')).toBeVisible();
      await expect(card.locator('.fold-command-text')).toHaveText(command);
      await expect(card.locator('.fold-reading-controls button')).toHaveCount(0);
      const wrapped = 'wrapped output '.repeat(600);
      await sendCard(false, wrapped);
      const outputBlock = card.locator('.fold-body-code');
      await expect(outputBlock).toHaveCSS('overflow-y', 'clip');
      await expect(card.getByRole('button', { name: 'Show full output', exact: true })).toBeVisible();
      const visibleRows = await outputBlock.locator('span').evaluate(el =>
        el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
      expect(visibleRows).toBeCloseTo(16, 1);
      await card.getByRole('button', { name: 'Show full output', exact: true }).click();
      await expect(outputBlock).toHaveText(wrapped.trim());
      await card.getByRole('button', { name: 'Show preview' }).click();
      const setOutputWidth = (width: string) => outputBlock.evaluate((el, value) => { el.style.width = value; }, width);
      const showFullOutput = card.getByRole('button', { name: 'Show full output', exact: true });
      await setOutputWidth('600px');
      const resizeOutput = 'wrapped output '.repeat(40).trim();
      await sendCard(false, resizeOutput);
      await expect(outputBlock).toHaveText(resizeOutput);
      await expect(showFullOutput).toHaveCount(0);
      await setOutputWidth('120px');
      await expect(showFullOutput).toBeVisible();
      await setOutputWidth('600px');
      await expect(showFullOutput).toHaveCount(0);
      await setOutputWidth('');
      await sendCard(false, 'alpha');
      await expect(card.locator('.fold-reading-controls button')).toHaveCount(0);
      await header.hover();
      const hoverBackground = await header.evaluate(el => getComputedStyle(el).backgroundColor);
      const bodyBackground = await card.locator('.fold-body-code').evaluate(el => getComputedStyle(el).backgroundColor);
      expect(hoverBackground).not.toBe(bodyBackground);
      await page.mouse.move(0, 0);
      const idleBackground = await header.evaluate(el => getComputedStyle(el).backgroundColor);
      expect(hoverBackground).not.toBe(idleBackground);
      const expectCopyAligned = async () => {
        for (const block of await card.locator('.fold-body-container').all()) {
          const offset = await block.evaluate(el => {
            const pre = el.querySelector('pre')!;
            const button = el.querySelector('button')!;
            const style = getComputedStyle(pre);
            const firstLineCenter = pre.getBoundingClientRect().top + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2;
            const rect = button.getBoundingClientRect();
            return Math.abs(rect.top + rect.height / 2 - firstLineCenter);
          });
          expect(offset).toBeLessThan(1);
        }
      };
      await expectCopyAligned();
      const colors = await card.evaluate(el => {
        const style = getComputedStyle(el);
        return { muted: style.getPropertyValue('--text-muted').trim(), text: style.getPropertyValue('--text').trim() };
      });
      const resolvedColor = async (value: string) => page.evaluate(value => {
        const el = document.createElement('span');
        el.style.color = value;
        document.body.append(el);
        const color = getComputedStyle(el).color;
        el.remove();
        return color;
      }, value);
      await expect(card.locator('.fold-command-text')).toHaveCSS('color', await resolvedColor(colors.muted));
      await expect(card.locator('.fold-body-code')).toHaveCSS('color', await resolvedColor(colors.text));
      const detailsBox = await card.locator('.fold-command-text').boundingBox();
      const outputBox = await card.locator('.fold-body-code').boundingBox();
      expect(outputBox!.y - detailsBox!.y - detailsBox!.height).toBeCloseTo(12, 0);
      await expect(header.locator('.fold-subtitle')).toHaveCount(0);
      await expect(card.getByRole('button', { name: /^(Show|Hide) details$/ })).toHaveCount(0);
      await header.click();
      await expect(header.locator('.fold-subtitle')).toHaveText(command);
      await expect(card.locator('.fold-command-text')).toHaveCount(0);
      await sendCard(true);
      await expect(card.locator('.fold-body-code')).toBeVisible();
      const toggle = card.getByRole('button', { name: 'Show full output (46 lines)' });
      await expect(outputBlock).toHaveText(output.split('\n').slice(0, 16).join('\n'));
      await page.keyboard.press(`${modifier}+,`);
      const settings = await shelfModalPanel(shell, '.settings-panel');
      await settings.getByRole('tab', { name: 'Appearance', exact: true }).click();
      const lineSetting = settings.getByLabel('Command output preview lines');
      const save = settings.getByRole('button', { name: 'Save', exact: true });
      await expect(lineSetting).toHaveValue('16');
      await lineSetting.fill('0');
      await save.click();
      await expect(lineSetting).toBeFocused();
      await expect(lineSetting).toHaveAttribute('aria-invalid', 'true');
      await lineSetting.fill('5');
      await save.click();
      await modalDismissed(settings);
      await expect(outputBlock).toHaveText(output.split('\n').slice(0, 5).join('\n'));
      await expect.poll(() => page.evaluate(async () => (await window.shelfApi.settings.load()).commandPreviewLines)).toBe(5);
      await expect(toggle).toHaveText('');
      await expect(toggle).toHaveAttribute('title', 'Show full output (46 lines)');
      const buttonBox = (await toggle.boundingBox())!;
      const previewBox = (await outputBlock.boundingBox())!;
      expect(buttonBox.y).toBeCloseTo(previewBox.y + previewBox.height, 0);
      expect(buttonBox.x + buttonBox.width / 2).toBeCloseTo(previewBox.x + previewBox.width / 2, 0);
      await expectCopyAligned();
      await header.click();
      await expect(card.locator('.fold-body-code')).toHaveCount(0);
      await expect(card.locator('.fold-error-banner')).toBeVisible();
      await sendCard(true);
      await expect(card.locator('.fold-body-code')).toHaveCount(0);
      await header.focus();
      await page.keyboard.press('Enter');
      await expect(card.locator('.fold-body-code')).not.toContainText('<failure-at-tail>');
      const copyOutput = card.locator('.fold-body-container').getByRole('button', { name: 'Copy output', exact: true });
      await expect(copyOutput).toBeVisible();
      await expect(copyOutput).toHaveText('');
      const heightBeforeCopy = (await card.boundingBox())!.height;
      await copyOutput.click();
      await expect(copyOutput).toHaveAttribute('data-copied', 'true');
      await expect(copyOutput.locator('svg rect')).toHaveCount(0);
      await expect(card.getByRole('status')).toHaveCount(0);
      expect((await card.boundingBox())!.height).toBe(heightBeforeCopy);
      await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(output);
      await expect(copyOutput).toHaveAttribute('data-copied', 'false');
      await expect(copyOutput.locator('svg rect')).toHaveCount(1);
      await expect(card.locator('.fold-reading-controls button')).toHaveCount(1);
      await card.getByRole('button', { name: 'Show full output (46 lines)', exact: true }).click();
      await expect(card.locator('.fold-body-code')).toHaveText(output);
      const outputStyle = await card.locator('.fold-body-code').evaluate(el => {
        const style = getComputedStyle(el);
        return { overflows: el.scrollHeight > el.clientHeight, scrollbar: style.scrollbarColor, background: style.backgroundColor };
      });
      expect(outputStyle.overflows).toBe(true);
      expect(outputStyle.scrollbar.startsWith(outputStyle.background + ' ')).toBe(false);
      await card.getByRole('button', { name: 'Copy output', exact: true }).click();
      await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(output);
      const collapse = card.getByRole('button', { name: 'Show preview', exact: true });
      await expect(collapse).toHaveAttribute('aria-expanded', 'true');
      await collapse.focus();
      await page.keyboard.press('Enter');
      await expect(card.locator('.fold-body-code')).not.toContainText('<failure-at-tail>');
      await card.getByRole('button', { name: 'Show full output (46 lines)', exact: true }).click();
      await expect(card.locator('.fold-body-code')).toHaveText(output);
      await expect(card.locator('.fold-command-text')).toHaveText(command);
      const copyDetails = card.locator('.fold-body-container').getByRole('button', { name: 'Copy details', exact: true });
      await expect(copyDetails).toHaveText('');
      await copyDetails.focus();
      await page.keyboard.press('Enter');
      await expect(copyDetails).toHaveAttribute('data-copied', 'true');
      await expect(card.getByRole('status')).toHaveCount(0);
      await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(command);
      await expect(card.locator('.fold-body-code')).toBeVisible();
      // Copy errors must be visible without losing the received content.
      await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('clipboard denied'); }; });
      await card.getByRole('button', { name: 'Copy output', exact: true }).click();
      await expect(card.getByRole('status')).toContainText('Could not copy output');
      await expect(copyOutput).toHaveAttribute('data-copied', 'false');
      await expect(card.locator('.fold-body-code')).toHaveText(output);
      await header.focus();
      await page.keyboard.press('Space');
      await expect(header).toHaveAttribute('aria-expanded', 'false');
      await expect(card.locator('.fold-error-banner')).toBeVisible();
      await expect.poll(async () => (await storedAgentMessages(page)).find(m => m.id === 'command-reading')?.body?.content,
        { timeout: 15000 }).toBe(output);
      await page.locator('.tab-bar .tab.active').click({ button: 'right' });
      await page.locator('.context-menu-item', { hasText: 'Save to Default', exact: true }).click();
      await expect.poll(async () => (await page.evaluate(() => window.shelfApi.project.getAll()))[0].defaultTabs.some(t => t.kind === 'agent')).toBe(true);
      await shell.locator('.sidebar-item').first().click({ button: 'right' });
      await shell.locator('.context-menu-item', { hasText: 'Disconnect', exact: true }).click();
      await expect(shell.locator('.connect-prompt')).toBeVisible();
      page = await connectToProject(shell);
      card = page.locator('.agent-msg-fold').filter({ has: page.locator('.fold-label', { hasText: 'Command' }) });
      header = card.locator('.fold-header');
      await page.locator('.tab-bar .tab').last().click();
      // Expansion is deliberately mount-local; failure and full received output survive history reload.
      await expect(card.locator('.fold-body-code')).toBeVisible();
      await expect(header).toHaveAttribute('aria-expanded', 'true');
      await card.getByRole('button', { name: 'Show full output (46 lines)', exact: true }).click();
      await expect(card.locator('.fold-body-code')).toHaveText(output);
      await (await projectContents(app, page)).evaluate((target, channel) => {
        target.send(channel, (globalThis as any).__commandReadingTab, {
          type: 'fold_code', msgId: 'empty-reading', label: 'Read', body: { content: '' },
        });
      }, IPC.AGENT_MESSAGE);
      const emptyCard = page.locator('.agent-msg-fold').filter({ has: page.locator('.fold-label', { hasText: /^Read$/ }) });
      await emptyCard.locator('.fold-header').click();
      await expect(emptyCard.locator('.fold-body-code')).toHaveCount(0);
      await expect(emptyCard.getByRole('button', { name: 'Copy output', exact: true })).toHaveCount(0);
    });
  });
  test('restores saved input sources and attachments after reconnect', async ({ shelfApp: { page: shell } }) => {
    let page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'text:ordinary human input');
    const ordinary = () => storedAgentMessages(page).then(rows => rows.find(row => row.content === 'text:ordinary human input'));
    await expect.poll(ordinary, { timeout: 15000 }).toBeDefined();
    const { sessionId, timestamp } = await ordinary();
    const attachment = { kind: 'file', name: 'notes.txt', path: '/fixture/notes.txt', displayPath: 'notes.txt', size: 42 };
    await page.evaluate(async ({ sessionId, timestamp, attachment }) => {
      const fixtures = [
        [1, 'legacy-source', 'Legacy from Telegram without metadata', null],
        [2, 'telegram-source', 'saved Telegram input', { kind: 'telegram' }],
        [3, 'agent-source', 'saved collaborator input', { kind: 'agent', agentViewId: 'historical-view', displayName: 'Research at send time' }],
      ] as const;
      await window.shelfApi.agentHistory.saveDelta(sessionId, fixtures.map(([offset, id, content, source]) => ({
        timestamp: timestamp + offset, id, type: 'user', content,
        ...(id === 'legacy-source' ? { images: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='] } : {}),
        ...(source ? { inputMessage: {
          msgId: id, source, content, attachments: id === 'telegram-source' ? [attachment] : [],
          replyRequirement: id === 'telegram-source' ? 'brief-plain-text' : 'none',
        } } : {}),
      })), []);
    }, { sessionId, timestamp, attachment });
    const assertSources = async () => {
      const users = page.locator('.agent-msg-user:visible');
      await expect(users.filter({ hasText: 'ordinary human input' }).locator('.agent-msg-source')).toHaveCount(0);
      await expect(users.filter({ hasText: 'Legacy from Telegram without metadata' }).locator('.agent-msg-source')).toHaveCount(0);
      await expect(users.filter({ hasText: 'saved Telegram input' }).locator('.agent-msg-source')).toHaveText('Telegram');
      await expect(users.filter({ hasText: 'saved collaborator input' }).locator('.agent-msg-source')).toHaveText('From Research at send time');
    };
    await page.locator('.tab-bar .tab.active').click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Save to Default', exact: true }).click();
    await expect.poll(async () => (await page.evaluate(() => window.shelfApi.project.getAll()))[0].defaultTabs.some(t => t.kind === 'agent')).toBe(true);
    await shell.locator('.sidebar-item').first().click({ button: 'right' });
    await shell.locator('.context-menu-item', { hasText: 'Disconnect', exact: true }).click();
    await expect(shell.locator('.connect-prompt')).toBeVisible();
    page = await connectToProject(shell);
    await page.locator('.tab-bar .tab').last().click();
    await assertSources();
    await page.getByRole('button', { name: 'Preview Image 1', exact: true }).click();
    const legacyPreview = page.getByRole('dialog', { name: 'Image 1', exact: true });
    await expect(legacyPreview.getByRole('img', { name: 'Image 1' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(legacyPreview).toHaveCount(0);
    expect((await storedAgentMessages(page)).find(row => row.id === 'telegram-source').inputMessage.attachments).toEqual([attachment]);
  });

  // The actual IPC must settle on queue receipt while the model is still working.
  // A background runner, not the invoking renderer, owns execution afterwards.
  test('acknowledges running and queued submissions before execution finishes', async ({ shelfApp: { app, page: shell } }) => {
    const page = await setupProject(shell);
    await app.evaluate(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      (globalThis as any).__submissionResults = [];
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, payload) => {
        const result = await original(event, payload);
        (globalThis as any).__submissionResults.push(result);
        return result;
      });
    }, IPC.AGENT_SEND);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'delay:10000|text:first completed');
    await expect.poll(() => app.evaluate(() => (globalThis as any).__submissionResults), { timeout: 3000 }).toEqual([{ ok: true }]);
    await sendAgentPrompt(page, 'text:second completed');
    await expect.poll(() => app.evaluate(() => (globalThis as any).__submissionResults), { timeout: 3000 }).toEqual([{ ok: true }, { ok: true }]);
    await expect(page.locator('.agent-msg-queued')).toHaveCount(1);
    await expect(page.locator('.agent-msg-reply:visible', { hasText: 'first completed' })).toHaveCount(0);
    await expect(page.locator('.agent-msg-reply:visible', { hasText: 'second completed' })).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.agent-msg-queued')).toHaveCount(0);
  });

  test('shows typed submission rejection in the originating View and removes its unsent chip', async ({ shelfApp: { app, page: shell } }) => {
    const page = await setupProject(shell); await openAgentTab(page);
    await app.evaluate(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      // Exercise real main validation/target lookup; only the target disappears.
      ipcMain.handle(channel, (event, payload) => original(event, { ...payload, tabId: 'closed-view' }));
    }, IPC.AGENT_SEND);
    await sendAgentPrompt(page, 'text:cannot reach target');
    await expect(page.locator('.agent-messages:visible')).toContainText('Input submission failed (target_missing)');
    await expect(page.locator('.agent-msg-queued')).toHaveCount(0);
    await expect(page.locator('.agent-msg-reply:visible')).toHaveCount(0);
  });

  test('preserves original input and canonical message metadata through queue and history', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const original = '  text:canonical input  ';
    await sendAgentPrompt(page, original);
    await expect(page.locator('.agent-messages:visible')).toContainText('canonical input');
    // Check the persisted result, not only the optimistic renderer bubble.
    // Production batches history writes for 5s; polling must outlive that timer.
    await expect.poll(async () => {
      const row = (await storedAgentMessages(page)).find(row => row.type === 'user' && row.content === original);
      return row ? { idMatches: row.id === `user-${row.inputMessage?.msgId}`, message: row.inputMessage } : null;
    }, { timeout: 15_000 }).toEqual({
      idMatches: true,
      message: { msgId: expect.any(String), source: { kind: 'agent-view' }, content: original, attachments: [], replyRequirement: 'none' },
    });
    await expect(page.locator('.agent-msg-queued')).toHaveCount(0);
    await sendAgentPrompt(page, '  /mcp  ');
    await expect(page.locator('.agent-messages:visible')).toContainText('2 MCP servers');
  });

  test.describe('narrow status bar', () => {
    test.use({ nativePermissions: true });

    test('retains the status observer as fields and window bounds change', async ({ shelfApp: { app, page: shell } }) => {
      const page = await setupProject(shell);
      await page.evaluate(() => {
        const NativeObserver = window.ResizeObserver;
        const statusObservers = new Set<ResizeObserver>();
        Object.assign(window, { statusObservers });
        window.ResizeObserver = class extends NativeObserver {
          observe(target: Element, options?: ResizeObserverOptions) {
            if (target.matches('.agent-status-fields')) statusObservers.add(this);
            super.observe(target, options);
          }
        };
      });
      await app.evaluate(({ ipcMain }, channel) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, payload) => {
          Object.assign(globalThis, { statusObserverTab: payload.tabId });
          return original(event, payload);
        });
      }, IPC.AGENT_INIT);
      await openAgentTab(page);
      const contents = await projectContents(app, page);
      const updateContext = (text: string | null) => contents.evaluate((target, { channel, text }) => {
        const { statusObserverTab } = globalThis as typeof globalThis & { statusObserverTab: string };
        target.send(channel, statusObserverTab, { contextUsage: text ? { text } : null });
      }, { channel: IPC.AGENT_STATUS, text });
      const bar = page.locator('.agent-status-bar:visible');
      await expect(bar.getByRole('button', { name: 'effort: medium' })).toBeEnabled();
      const observerCount = () => page.evaluate(() =>
        (window as Window & { statusObservers?: Set<ResizeObserver> }).statusObservers?.size);
      await expect.poll(observerCount).toBeGreaterThan(0);
      const initialCount = await observerCount();

      await updateContext('ctx: 42%');
      await expect(bar).toContainText('ctx: 42%');
      const win = await app.browserWindow(shell);
      for (const width of [430, 1100]) {
        await win.evaluate((window, width) => window.setContentSize(width, 700), width);
        await expect.poll(() => bar.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      }
      await updateContext(null);
      await expect(bar).not.toContainText('ctx: 42%');
      expect(await observerCount()).toBe(initialCount);
    });

    test('separates fields on each visual row and keeps controls reachable', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      const bar = page.locator('.agent-status-bar:visible');
      const pane = page.locator('.agent-view:visible');
      const resizePane = (width: number) => pane.evaluate((element, width) => {
        element.style.width = `${width}px`;
      }, width);
      const clear = bar.getByRole('button', { name: 'Clear History', exact: true });
      const statusFields = bar.locator('.agent-status-fields');
      const clearTrigger = bar.locator('.agent-clear-history-trigger');
      const expectClearColumn = async () => {
        await expect.poll(() => bar.evaluate(element => {
          const trigger = element.querySelector('.agent-clear-history-trigger')!;
          const action = trigger.getBoundingClientRect();
          const barBounds = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          const contentRight = barBounds.right - parseFloat(style.paddingRight);
          const contentTop = barBounds.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
          const contentBottom = barBounds.bottom - parseFloat(style.paddingBottom);
          return {
            atRight: Math.abs(action.right - contentRight) < 1,
            centered: Math.abs(action.top + action.bottom - contentTop - contentBottom) < 2,
            statusStaysLeft: Array.from(element.querySelectorAll('.agent-status-state, .agent-status-seg'))
              .every(field => field.getBoundingClientRect().right <= action.left),
          };
        })).toEqual({ atRight: true, centered: true, statusStaysLeft: true });
      };
      const expectSeparators = async (wrapped: boolean) => {
        await expect.poll(() => bar.evaluate(element => {
          const fields = Array.from(element.querySelectorAll(
            '.agent-status-fields > *, .agent-clear-history-trigger',
          )).filter(field => field.getBoundingClientRect().height > 0);
          const bounds = fields.map(field => field.getBoundingClientRect());
          const statusBounds = bounds.filter((_, index) => !fields[index].matches('.agent-clear-history-trigger'));
          const rowBreaks = statusBounds.slice(1).filter((rect, index) => rect.top >= statusBounds[index].bottom);
          return {
            wrapped: rowBreaks.length > 0,
            statusGrouped: fields[0]?.querySelector('.agent-status-label')?.textContent === 'idle',
            misplaced: fields.flatMap((field, index) => {
              const rect = bounds[index];
              const next = bounds[index + 1];
              const sameRow = next && next.top < rect.bottom && rect.top < next.bottom;
              const markerOrigin = field.querySelector('.agent-quota-seg > span:first-child') ?? field;
              const marker = getComputedStyle(markerOrigin, '::after');
              const hasSeparator = marker.content.startsWith('"|"');
              const centerX = rect.left + parseFloat(marker.left);
              const centerY = rect.top + parseFloat(marker.top);
              const inGap = next && centerX > rect.right && centerX < next.left &&
                centerY > Math.max(rect.top, next.top) && centerY < Math.min(rect.bottom, next.bottom);
              const correct = sameRow
                ? hasSeparator && inGap && Number(marker.opacity) > 0 && Number(marker.opacity) < 1
                : !hasSeparator;
              return correct ? [] : [field.textContent];
            }),
          };
        })).toEqual({ wrapped, statusGrouped: true, misplaced: [] });
      };
      await expect(bar.getByRole('button', { name: 'effort: medium', exact: true })).toBeEnabled();
      await resizePane(1000);
      await expectSeparators(false);
      await expectClearColumn();
      await resizePane(280);
      await expectClearColumn();
      await expectSeparators(true);
      await sendAgentPrompt(page, 'usage|text:narrow pane');
      await expect(bar).toContainText('quota: 7%');
      await expectSeparators(true);
      await expectClearColumn();
      await resizePane(1000);
      await expectSeparators(false);
      await resizePane(280);
      await expectSeparators(true);
      expect(await bar.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(280);
      const withClear = (await statusFields.boundingBox())!.width;
      await clearTrigger.evaluate(element => { element.toggleAttribute('hidden', true); });
      await expect(clear).toBeHidden();
      await expect.poll(() => statusFields.evaluate(element => {
        const bar = element.parentElement!;
        const contentRight = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight);
        return Math.abs(element.getBoundingClientRect().right - contentRight);
      })).toBeLessThan(1);
      expect((await statusFields.boundingBox())!.width).toBeGreaterThan(withClear);
      await clearTrigger.evaluate(element => { element.removeAttribute('hidden'); });
      await expectClearColumn();
      await expectSeparators(true);
      const pickerHeading = page.locator('.agent-permission-header:visible');
      await expect(bar.getByRole('button', { name: 'fake-model', exact: true })).toHaveAccessibleDescription('Change model');
      const controls = [
        ['fake-model', 'Select model'],
        ['Mode: Agent', 'Select Mode'],
        ['Allow all: Off', 'Select Allow all'],
        ['effort: medium', 'Select effort'],
      ];
      const composer = page.locator('.agent-textarea:visible');
      for (const [name, heading] of controls) {
        const button = bar.getByRole('button', { name, exact: true });
        await expect(button).toBeEnabled();
        await composer.focus();
        await button.click();
        await expect(button).not.toBeFocused();
        await expect(pickerHeading).toHaveText(heading);
        const picker = page.getByRole('group', { name: heading });
        await expect(composer).toBeFocused();
        await expect(picker.getByRole('button').first()).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(pickerHeading).toHaveCount(0);
        await expect(composer).toBeFocused();
      }
      await clear.click();
      const clearDialog = page.getByRole('dialog', { name: 'Clear history?' });
      await expect(clearDialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(clearDialog).toBeHidden();
      await expect(composer).toBeFocused();
    });
  });

  test('audit unavailable model options are described without opening a picker', async ({ shelfApp: { app, page: shell } }) => {
    const page = await setupProject(shell);
    await app.evaluate(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, payload) => {
        (globalThis as any).__auditModelTabId = payload.tabId;
        return original(event, payload);
      });
    }, IPC.AGENT_INIT);
    await openAgentTab(page);
    await expect(page.locator('.agent-status-bar:visible').getByText('ask', { exact: true })).toBeVisible();
    await (await projectContents(app, page)).evaluate((target, channel) => {
      const tabId = (globalThis as any).__auditModelTabId;
      target.send(channel, tabId, {
        currentModel: 'provider-default', models: [], effortLevels: [], permissionModes: [],
      });
    }, IPC.AGENT_CAPABILITIES);
    const model = page.getByRole('button', { name: 'provider-default', exact: true });
    await expect(model).toBeDisabled();
    await expect(model).toContainText('No selectable models');
    await expect(model).toHaveAccessibleDescription('No selectable models');
    await model.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.agent-permission-header:visible')).toHaveCount(0);
  });

  test('audit attachments can be previewed and removed with a long filename', async ({ shelfApp: { page: shell, userDataDir } }) => {
    const page = await setupAttachmentProject(shell, userDataDir);
    await openAgentTab(page);
    const filename = `${'long'.repeat(45)}.txt`;
    await page.locator('.agent-textarea:visible').evaluate((target, filename) => {
      const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
      transfer.items.add(new File(['content'], filename, { type: 'text/plain' }));
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    }, filename);
    const preview = page.locator('.agent-attachment-chip img');
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const removeFile = page.getByRole('button', { name: /^Remove .*long\.txt$/ });
    await expect(removeFile).toHaveAccessibleName(new RegExp(filename.replace('.', '\\.')));
    await removeFile.click();
    const removeImage = page.getByRole('button', { name: 'Remove image 1', exact: true });
    await removeImage.focus();
    await page.keyboard.press('Space');
    await expect(page.locator('.agent-attachment-chip')).toHaveCount(0);
  });

  test('audit staging shows Notes image uploads in the Agent composer until Send is ready', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
    const page = await setupAttachmentProject(shell, userDataDir);
    await openAgentTab(page);
    await shell.locator('.right-tab-btn', { hasText: 'Notes' }).click();
    await shell.locator('.notes-new-btn').click();
    await shell.getByRole('dialog', { name: 'New note' }).getByRole('button', { name: 'Blank note' }).click();
    const note = shell.locator('.notes-textarea');
    await expect(note).toBeFocused();
    await note.fill('text:pasted note');
    await shell.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    // Seed a detached image on the saved note. The editor now inserts inline
    // Markdown for pasted images, while this case checks image-only staging
    // alongside the unchanged plain-text note body.
    await shell.evaluate(async () => {
      const [project] = await window.shelfApi.project.getAll();
      const [summary] = await window.shelfApi.notes.listRoot(project.id);
      const saved = await window.shelfApi.notes.getRoot(project.id, summary.id);
      if (!saved) throw new Error('Expected the saved note');
      const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
      const filename = await window.shelfApi.notes.saveImage(project.id, saved.id, bytes.buffer, 'png');
      await window.shelfApi.notes.update(project.id, saved.id, { expectedRevision: saved.revision, images: [filename] });
    });
    await shell.getByRole('button', { name: /text:pasted note/ }).click();
    await expect(shell.locator('.notes-images .notes-image-wrap')).toHaveCount(1);
    await app.evaluate(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, payload) => {
        await new Promise<void>(resolve => { (globalThis as any).__releaseStagedImage = resolve; });
        return original(event, payload);
      });
    }, IPC.FILE_UPLOAD);
    await shell.getByRole('button', { name: 'Send to Agent', exact: true }).click();
    await expect.poll(() => app.evaluate(() => typeof (globalThis as any).__releaseStagedImage)).toBe('function');
    const pane = page.locator('.agent-view:visible');
    const staging = pane.getByRole('status').filter({ hasText: 'Adding images from Notes…' });
    const input = pane.locator('.agent-textarea');
    const send = pane.getByRole('button', { name: 'Send', exact: true });
    try {
      await expect(staging).toBeVisible();
      await expect(input).toHaveValue('text:pasted note');
      await expect(send).toBeDisabled();
      await input.press('Enter');
      await expect(input).toHaveValue('text:pasted note');
    } finally {
      await app.evaluate(() => (globalThis as any).__releaseStagedImage());
    }
    await expect(staging).toHaveCount(0);
    await expect(pane.locator('.agent-attachment-preview')).toBeVisible();
    await send.click();
    await expect(pane.locator('.agent-msg-reply')).toContainText('pasted note');
    await expect.poll(async () => (await storedAgentMessages(page)).find(row => row.content === 'text:pasted note')?.inputMessage?.attachments, { timeout: 15_000 }).toEqual([
      expect.objectContaining({ kind: 'image', name: 'note-image-1.png' }),
    ]);
  });

  test('sends attachment-only input and previews its screenshot from Agent history', async ({ shelfApp: { page: shell, userDataDir } }, info) => {
    const page = await setupAttachmentProject(shell, userDataDir);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'text:Workspace review complete. The changes are ready to inspect.');
    await expect(page.locator('.agent-msg-reply')).toContainText('Workspace review complete.');
    const screenshot = (await page.screenshot({ scale: 'css' })).toString('base64');
    const details = Array.from({ length: 28 }, (_, index) => `Reviewed file ${index + 1}.`).join('\n');
    await sendAgentPrompt(page, `text:${details}`);
    await expect(page.locator('.agent-msg-reply').last()).toContainText('Reviewed file 28.');
    await page.locator('.agent-textarea:visible').evaluate((target, screenshot) => {
      const bytes = Uint8Array.from(atob(screenshot), c => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
      transfer.items.add(new File(['hello-file'], 'note.txt', { type: 'text/plain' }));
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    }, screenshot);
    await expect(page.locator('.agent-attachment-chip')).toHaveCount(2);
    // Use the normal driver (click/fill/Enter), including for an empty body.
    await sendAgentPrompt(page, '');
    await expect(page.locator('.agent-attachment-chip')).toHaveCount(0);
    await expect.poll(async () => {
      const row = (await storedAgentMessages(page)).find(row => row.type === 'user' && row.content === '');
      return row?.inputMessage?.attachments;
    }, { timeout: 15_000 }).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'file', name: 'note.txt', path: expect.any(String), size: 10 }),
      expect.objectContaining({ kind: 'image', name: 'shot.png', path: expect.any(String), mimeType: 'image/png', size: expect.any(Number) }),
    ]));
    const row = (await storedAgentMessages(page)).find(row => row.type === 'user' && row.content === '');
    expect(row.images).toEqual([expect.stringMatching(/^data:image\/png;base64,/)]);
    expect(fs.readFileSync(row.inputMessage.attachments.find((a: any) => a.kind === 'file').path, 'utf8')).toBe('hello-file');
    await expect(page.locator('.agent-msg-queued')).toHaveCount(0);

    const history = page.getByRole('region', { name: 'Agent messages' });
    const thumbnail = history.getByRole('button', { name: 'Preview shot.png', exact: true });
    const dialog = page.getByRole('dialog', { name: 'shot.png', exact: true });
    const image = dialog.getByRole('img', { name: 'shot.png', exact: true });
    const viewport = dialog.locator('.agent-history-image-body');
    await thumbnail.focus();
    await history.evaluate(element => { element.scrollTop -= 30; });
    const scrollTop = await history.evaluate(element => element.scrollTop);
    expect(scrollTop).toBeGreaterThan(0);
    expect(scrollTop).toBeLessThan(await history.evaluate(element => element.scrollHeight - element.clientHeight));
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
    const dimensions = () => image.evaluate((element: HTMLImageElement) => ({
      width: element.width, height: element.height, originalWidth: element.naturalWidth, originalHeight: element.naturalHeight,
    }));
    const fitted = await dimensions();
    expect(fitted.width).toBeLessThan(fitted.originalWidth);
    expect(fitted.height).toBeLessThan(fitted.originalHeight);
    expect(fitted.width / fitted.height).toBeCloseTo(fitted.originalWidth / fitted.originalHeight, 2);
    expect(await viewport.evaluate(element =>
      element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight)).toBe(true);
    await page.screenshot({ path: info.outputPath('agent-history-image-fit.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Show original size' }).click();
    expect(await dimensions()).toEqual({
      ...fitted, width: fitted.originalWidth, height: fitted.originalHeight,
    });
    await viewport.evaluate(element => element.scrollTo(120, 120));
    await expect.poll(() => viewport.evaluate(element => [element.scrollLeft, element.scrollTop])).toEqual([120, 120]);
    await page.screenshot({ path: info.outputPath('agent-history-image-original.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Fit image' }).click();
    expect(await dimensions()).toEqual(fitted);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(thumbnail).toBeFocused();
    expect(await history.evaluate(element => element.scrollTop)).toBe(scrollTop);
    const thumbnailBounds = (await thumbnail.boundingBox())!;
    await page.mouse.click(thumbnailBounds.x + thumbnailBounds.width / 2, thumbnailBounds.y + thumbnailBounds.height / 2);
    await dialog.locator('.link-preview-overlay').click({ position: { x: 4, y: 4 } });
    await expect(dialog).toHaveCount(0);
    expect(await history.evaluate(element => element.scrollTop)).toBe(scrollTop);

    await sendAgentPrompt(page, 'text:usable after attachments');
    await expect(page.locator('.agent-messages:visible')).toContainText('usable after attachments');
  });

  test('shows image-only and file-only inputs while waiting in the queue', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'delay:15000|text:finished');
    await expect(page.locator('.agent-loading')).toBeVisible();
    for (const image of [true, false]) {
      await page.locator('.agent-textarea:visible').evaluate((target, image) => {
        const transfer = new DataTransfer();
        if (image) {
          const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
          transfer.items.add(new File([bytes], 'queued.png', { type: 'image/png' }));
        } else {
          transfer.items.add(new File(['hello'], 'queued.txt', { type: 'text/plain' }));
        }
        target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
      }, image);
      await expect(page.locator('.agent-attachment-chip')).toHaveCount(1);
      await sendAgentPrompt(page, '');
    }
    const queue = page.locator('.agent-msg-queued');
    await expect(queue).toHaveCount(2);
    await expect.soft(queue.nth(0).getByRole('img', { name: 'attachment 1' })).toBeVisible({ timeout: 2000 });
    await expect.soft(queue.nth(1)).toContainText('queued.txt', { timeout: 2000 });
  });

  test('keeps message history readable with tall bottom panels', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const view = page.locator('.agent-view:visible');
    await view.evaluate(el => { (el as HTMLElement).style.height = '350px'; });
    const plan = Array.from({ length: 30 }, (_, i) => `Step ${i}`).join('\n');
    const tasks = Array.from({ length: 20 }, (_, i) => `task:${i}`).join('|');
    await sendAgentPrompt(page, `text:History remains readable|plan:${plan}|${tasks}`);
    const tasksPanel = view.locator('.agent-tasks-panel');
    const planPanel = view.locator('.agent-plan-panel');
    await expect(tasksPanel).toContainText('bg 19');
    await expect(planPanel).toContainText('Step 29');
    expect(await view.locator('.agent-messages').evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(100);
    await expect(planPanel.locator('.agent-plan-header')).toBeInViewport();
    await tasksPanel.getByText('bg 19', { exact: true }).scrollIntoViewIfNeeded();
    await expect(tasksPanel.getByText('bg 19', { exact: true })).toBeInViewport();
    await expect(view.locator('.agent-textarea')).toBeInViewport();
  });

  test.describe('provider-native permission controls', () => {
    test.use({ nativePermissions: true });
    test.afterEach(async ({ shelfApp: { userDataDir } }, info) => {
      const root = path.join(userDataDir, 'logs');
      if (info.status !== info.expectedStatus && fs.existsSync(root)) {
        const logs = fs.readdirSync(root, { recursive: true }).filter(name => String(name).endsWith('.log'));
        for (const name of logs) await info.attach('main-log', { body: fs.readFileSync(path.join(root, String(name))), contentType: 'text/plain' });
      }
    });

    test('Agent composer accepts typing and Escape focus returns without an outline', async ({ shelfApp: { page: shell } }, testInfo) => {
      await selectTheme(shell, 'catppuccin-mocha');
      const page = await setupProject(shell);
      await openAgentTab(page);
      const pane = page.locator('.agent-view:visible');
      const composer = pane.locator('.agent-textarea');
      const history = pane.getByRole('region', { name: 'Agent messages' });
      await sendAgentPrompt(page, 'text:History for the composer focus test');
      const reply = pane.locator('.agent-msg-reply').last();
      await expect(reply).toHaveText('History for the composer focus test');

      await composer.click();
      await expect(composer).toBeFocused();
      await expect(composer, 'outline after clicking composer').toHaveCSS('outline-style', 'none');
      await page.keyboard.type('text:composer draft');
      await expect(composer).toHaveValue('text:composer draft');

      await pane.getByRole('button', { name: 'fake-model', exact: true }).click();
      const modelPicker = pane.getByRole('group', { name: 'Select model' });
      await expect(modelPicker).toBeVisible();
      await history.focus();
      await expect(history).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(modelPicker).toBeHidden();
      await expect(composer).toBeFocused();
      await expect(composer, 'outline after Escape from history').toHaveCSS('outline-style', 'none');
      await page.keyboard.press('Tab');
      await expect(composer).toBeFocused();
      await page.keyboard.press('End');
      await page.keyboard.type(' continued');
      await expect(composer).toHaveValue('text:composer draft continued');
      const screenshot = testInfo.outputPath('composer-focus-dark.png');
      await pane.screenshot({ path: screenshot, caret: 'initial' });
      await testInfo.attach('Dark theme composer after Escape', { path: screenshot, contentType: 'image/png' });
      await page.keyboard.press('Enter');
      await expect(reply).toHaveText('composer draft continued');
    });

    test('status bar settings dismiss from the owning pane without an outline, config or stop', async ({ shelfApp: { app, page: shell } }, testInfo) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'text:History for status menu focus. [Preview](mailto:agent@example.invalid)');
      const agent = page.locator('.agent-view:visible');
      const composer = agent.locator('.agent-textarea');
      const reply = agent.locator('.agent-msg-reply').first();
      await expect(reply).toContainText('History for status menu focus');
      await sendAgentPrompt(page, 'delay:25000|text:keep running');
      await expect(agent.locator('.agent-status-label')).toHaveText('running');
      await composer.fill('keep the draft');
      const userMessages = agent.locator('.agent-msg-user');
      await expect(userMessages).toHaveCount(2);
      const calls = await app.evaluateHandle(({ ipcMain }, channels) => {
        const seen: string[] = [];
        for (const channel of channels) {
          const original = (ipcMain as any)._invokeHandlers.get(channel);
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, (event, ...args) => {
            seen.push(channel);
            return original(event, ...args);
          });
        }
        return seen;
      }, [IPC.AGENT_CONFIGURE, IPC.AGENT_SEND, IPC.AGENT_STOP]);

      const settings = [
        { name: 'Mode: Agent', heading: 'Select Mode', destination: 'history' },
        { name: 'Allow all: Off', heading: 'Select Allow all', destination: 'composer' },
        { name: 'effort: medium', heading: 'Select effort', destination: 'blank' },
        { name: 'fake-model', heading: 'Select model', destination: 'composer' },
      ];
      for (const { name, heading, destination } of settings) {
        const action = agent.getByRole('button', { name, exact: true });
        const menu = agent.getByRole('group', { name: heading });
        await composer.focus();
        await action.click();
        await expect(menu).toBeVisible();
        const cursor = menu.locator('.agent-perm-option.selected');
        const initial = await cursor.innerText();
        await page.keyboard.press('ArrowDown');
        await expect(cursor).not.toHaveText(initial);
        await expect(cursor.locator('.agent-perm-indicator')).toHaveText('▶');
        await expect(cursor).toHaveAttribute('aria-current', 'true');
        await expect(menu.getByRole('status')).toHaveText(await cursor.locator('.agent-perm-option-label').evaluate(label => label.firstChild!.textContent!));
        if (destination === 'history') {
          await agent.screenshot({ path: testInfo.outputPath('mode-selection.png') });
        }
        await expect(composer).toBeFocused();
        for (const option of await menu.getByRole('button').all()) {
          await expect(option).not.toBeFocused();
          await expect(option).toHaveCSS('outline-style', 'none');
        }
        await expect(menu).not.toBeFocused();
        await expect(menu).toHaveCSS('outline-style', 'none');
        if (destination === 'history') {
          await reply.locator('p').click({ position: { x: 8, y: 6 } });
          await expect(composer).toBeFocused();
          await agent.getByRole('region', { name: 'Agent messages' }).focus();
        } else if (destination === 'composer') {
          await composer.click();
          await expect(composer).toBeFocused();
        } else {
          await agent.locator('.agent-status-bar').click({ position: { x: 3, y: 3 } });
          await expect(page.locator(':focus')).toHaveCount(0);
        }
        await expect(menu.locator(':focus')).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden({ timeout: 1500 });
        await expect(composer).toHaveValue('keep the draft');
        await expect(action).toBeVisible();
        await expect(userMessages).toHaveCount(2);
        await expect(agent.locator('.agent-msg-queued, .agent-esc-hint')).toHaveCount(0);
        await expect(agent.locator('.agent-status-label')).toHaveText('running');
      }

      const mode = agent.getByRole('button', { name: 'Mode: Agent', exact: true });
      const menu = agent.getByRole('group', { name: 'Select Mode' });
      await mode.click();
      await reply.getByRole('link', { name: 'Preview' }).click();
      const preview = page.getByRole('dialog', { name: 'Link preview' });
      await expect(preview.getByRole('button', { name: 'Close' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(preview).toBeHidden();
      await expect(menu).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
      expect(await calls.jsonValue()).toEqual([]);
    });

    test('composer Escape dismisses the status-bar model picker before arming stop', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'delay:15000|text:should be stopped');

      const agent = page.locator('.agent-view:visible');
      const composer = agent.locator('.agent-textarea');
      const status = agent.locator('.agent-status-label');
      const hint = agent.locator('.agent-esc-hint');
      const model = agent.getByRole('button', { name: 'fake-model', exact: true });
      const picker = agent.getByRole('group', { name: 'Select model' });
      await expect(status).toHaveText('running');
      await composer.fill('keep this draft');
      await model.click();
      await expect(composer).toBeFocused();
      await composer.click();
      await expect(picker).toBeVisible();
      await page.keyboard.press('ArrowDown');
      await expect(composer).toBeFocused();
      const highlighted = picker.locator('button.selected');
      await expect(highlighted).toHaveCount(1);
      await expect(highlighted).toHaveCSS('outline-style', 'none');

      await composer.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true });
      await expect(picker).toBeVisible();
      await expect(hint).toHaveCount(0);
      await composer.dispatchEvent('compositionstart');
      await page.keyboard.press('Escape');
      await expect(picker).toBeVisible();
      await composer.dispatchEvent('compositionend');
      const history = agent.getByRole('region', { name: 'Agent messages' });
      await history.focus();
      await expect(history).toBeFocused();
      await expect(picker).toBeVisible();

      await page.keyboard.press('Escape');
      await expect.soft(hint).toHaveCount(0, { timeout: 500 });
      await expect(picker).toBeHidden({ timeout: 1000 });
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue('keep this draft');
      await expect(model).toBeVisible();
      await expect(status).toHaveText('running');

      await page.keyboard.press('Escape');
      await expect(hint).toBeVisible();
      await expect(status).toHaveText('running');
      await page.keyboard.press('Escape');
      await expect(status).toHaveText('idle');
    });

    test('status picker Escape stays separate from split terminal and tool permission', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      const agentTab = page.locator('.tab-bar .tab', { hasText: 'Claude' });
      await page.keyboard.press(`${modifier}+Shift+\\`);
      await expect(page.locator('.agent-view')).toBeHidden();
      await agentTab.click();
      const agent = page.locator('.agent-view:visible');
      const terminal = page.locator('.split-pane .xterm-helper-textarea');
      await sendAgentPrompt(page, 'delay:4500|permission:restricted');
      const mode = agent.getByRole('button', { name: 'Mode: Agent', exact: true });
      const menu = agent.getByRole('group', { name: 'Select Mode' });
      await mode.click();
      await expect(menu).toBeVisible();
      await terminal.focus();
      await page.keyboard.press('Escape');
      await expect(terminal).toBeFocused();
      await expect(menu).toBeVisible();
      const permission = agent.getByRole('group', { name: /Allow Write/ });
      await expect(permission).toBeVisible();
      await expect(menu).toBeHidden();
      await permission.locator('.agent-permission-header').click();
      await expect(permission).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(permission).toBeVisible();
      await permission.getByRole('button', { name: 'Deny', exact: true }).click();
      await expect(agent.getByRole('region', { name: 'Agent messages' })).toContainText('permission denied: Write');
    });

    test('records a live model setting in the timeline without interrupting work', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell); await openAgentTab(page);
      await shell.evaluate(async () => { const settings = await window.shelfApi.settings.load(); await window.shelfApi.settings.save({ ...settings, logLevel: 'debug' }); });
      await sendAgentPrompt(page, 'delay:4000|text:original work completed');
      await expect(page.locator('.agent-status-label:visible')).toHaveText('running');
      const users = page.locator('.agent-messages:visible .agent-msg-user');
      const composer = page.locator('.agent-textarea:visible');
      await expect(users).toHaveCount(1);
      await composer.fill('keep this draft while changing model');
      await page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'fake-model' }).click();
      await expect(composer).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.down('Enter');
      await expect(page.getByRole('group', { name: 'Select model' })).toBeHidden();
      await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue('keep this draft while changing model');
      await expect(page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'fake-model-pro' })).toHaveText('fake-model-pro', { timeout: 2000 });
      await expect(page.locator('.agent-config-feedback')).toHaveCount(0);
      await expect(page.locator('.agent-status-label:visible')).toHaveText('running');
      await expect(users).toHaveCount(1);
      await expect(page.locator('.agent-messages:visible .agent-msg-system').filter({ hasText: 'Model set to fake-model-pro' })).toHaveCount(1);
      await expect(page.locator('.agent-msg-queued')).toHaveCount(0);
      await expect.poll(async () => {
        const project = (await page.evaluate(() => window.shelfApi.project.getAll()))[0];
        return Object.values(project.agentViews).some(view => view.prefs.model === 'fake-model-pro');
      }).toBe(true);
      await expect(page.locator('.agent-messages:visible')).toContainText('original work completed');
      await expect.poll(async () => (await storedAgentMessages(page)).filter(row =>
        row.type === 'system' && row.content === 'Model set to fake-model-pro (applies on next query)').length,
      { timeout: 15000 }).toBe(1);
    });

    test('defers effort ahead of queued messages while slash picker remains ordinary input', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell); await openAgentTab(page);
      await sendAgentPrompt(page, 'delay:3500|text:first work completed');
      const composer = page.locator('.agent-textarea:visible');
      await page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'effort:' }).click();
      const high = page.getByRole('group', { name: 'Select effort' }).getByRole('button', { name: 'high', exact: true });
      await high.hover();
      await page.mouse.down();
      try {
        await expect(composer).toBeFocused();
        await expect(high).toHaveCSS('outline-style', 'none');
      } finally {
        await page.mouse.up();
      }
      await expect(page.locator('.agent-config-feedback')).toHaveAttribute('data-state', 'deferred');
      await expect(page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'fake-model' })).toHaveAttribute('aria-disabled', 'true');
      await expect(page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'effort:' })).toHaveText('effort: medium');
      await sendAgentPrompt(page, '/model');
      await expect(page.getByRole('group', { name: 'Select model' }).locator('.agent-perm-option.selected')).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await expect(page.locator('.agent-textarea:visible')).toBeFocused();
      await expect(page.locator('.agent-msg-queued')).toContainText('/model fake-model-pro');
      await expect(page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'effort:' })).toHaveText('effort: high');
      await expect(page.locator('.agent-config-feedback')).toHaveCount(0);
      await expect(page.locator('.agent-messages:visible .agent-msg-user').filter({ hasText: '/model fake-model-pro' })).toHaveCount(1);
      await expect(page.locator('.agent-messages:visible')).toContainText('Model set to fake-model-pro');
      await expect(page.locator('.agent-msg-queued')).toHaveCount(0);
    });

    test('stop rejects a deferred setting without blocking the next message', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell); await openAgentTab(page);
      await sendAgentPrompt(page, 'delay:10000|text:work before stop');
      await expect(page.locator('.agent-status-label:visible')).toHaveText('running');
      await page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'effort:' }).click();
      await page.getByRole('group', { name: 'Select effort' }).getByRole('button', { name: 'high', exact: true }).click();
      await expect(page.locator('.agent-config-feedback')).toHaveAttribute('data-state', 'deferred');
      await page.locator('.agent-textarea:visible').focus();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
      await expect(page.locator('.agent-config-feedback')).toHaveAttribute('data-state', 'rejected');
      await expect(page.locator('.agent-config-feedback')).toContainText('not applied');
      await expect(page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'effort:' })).toHaveText('effort: medium');
      await sendAgentPrompt(page, 'text:usable after stopping pending configuration');
      await expect(page.locator('.agent-messages:visible')).toContainText('usable after stopping pending configuration');
      await expect(page.locator('.agent-messages:visible')).not.toContainText('Session configuration is uncertain');
    });

    test('shows uncertain config outside the timeline and retries settings in the same View', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell); await openAgentTab(page);
      await page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'fake-model' }).click();
      await page.locator('.agent-perm-option:visible', { hasText: 'Unconfirmed model (test)' }).click();
      await expect(page.locator('.agent-config-feedback')).toHaveAttribute('data-state', 'uncertain');
      await expect(page.locator('.agent-config-feedback')).toContainText('Fake configuration was not confirmed');
      await expect(page.locator('.agent-messages:visible')).not.toContainText('Fake configuration was not confirmed');
      await expect(page.locator('.agent-msg-system').filter({ hasText: 'Model set to' })).toHaveCount(0);
      await page.locator('.agent-config-feedback button', { hasText: 'Retry settings' }).click();
      await expect(page.locator('.agent-config-feedback')).toHaveCount(0);
      await expect(page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'fake-model' })).toBeVisible();
      await sendAgentPrompt(page, 'text:usable after readback');
      await expect(page.locator('.agent-messages:visible')).toContainText('usable after readback');
    });

    test('rejects a config control without changing confirmed settings or blocking messages', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell); await openAgentTab(page);
      const model = page.locator('.agent-status-seg.agent-status-interactive:visible', { hasText: 'fake-model' });
      await model.click();
      await page.locator('.agent-perm-option:visible', { hasText: 'Rejected model (test)' }).click();
      await expect(page.locator('.agent-config-feedback')).toHaveAttribute('data-state', 'rejected');
      await expect(model).toHaveText('fake-model');
      await expect(page.locator('.agent-messages:visible')).not.toContainText('Fake configuration rejected');
      await sendAgentPrompt(page, 'text:usable after rejection');
      await expect(page.locator('.agent-messages:visible')).toContainText('usable after rejection');
    });

    test('changes Copilot permission from the status bar immediately after double-Esc', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await page.locator('.tab-add').click({ button: 'right' });
      await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Copilot', exact: true }).click();
      const permission = page.locator('[data-config-key="nativePermission"]:visible');
      await expect(permission).toHaveText('Allow all: Off');
      await sendAgentPrompt(page, 'delay:10000|text:cancelled work');
      await expect(page.locator('.agent-status-label:visible')).toHaveText('running');
      await page.locator('.agent-textarea:visible').focus();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
      await permission.click();
      await page.locator('.agent-perm-option:visible', { hasText: 'On' }).click();
      await expect(permission).toHaveText('Allow all: On');
      await expect(page.locator('.agent-config-feedback')).toHaveCount(0);
      await expect(page.locator('.agent-msg-user:visible')).toHaveCount(1);
    });

    test('shows and mutates mode and permission independently', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);

      const mode = page.locator('[data-config-key="nativeMode"]:visible');
      const permission = page.locator('[data-config-key="nativePermission"]:visible');
      await expect(mode).toHaveText('Mode: Agent');
      await expect(permission).toHaveText('Allow all: Off');

      await mode.click();
      await expect(page.locator('.agent-permission-header:visible')).toHaveText('Select Mode');
      await page.locator('.agent-perm-option:visible', { hasText: 'Plan' }).click();
      await expect(mode).toHaveText('Mode: Plan', { timeout: 5_000 });
      await expect(permission).toHaveText('Allow all: Off');

      await mode.click();
      await page.locator('.agent-perm-option:visible', { hasText: 'Autopilot' }).click();
      await expect(mode).toHaveText('Mode: Autopilot', { timeout: 5_000 });

      await permission.click();
      await expect(page.locator('.agent-permission-header:visible')).toHaveText('Select Allow all');
      await page.locator('.agent-perm-option:visible', { hasText: 'On' }).click();
      await expect(permission).toHaveText('Allow all: On', { timeout: 5_000 });
      await expect(mode).toHaveText('Mode: Autopilot');
    });

    test('retains confirmed model, effort, mode, and permission after disconnect and reconnect', async ({ shelfApp: { page: shell, userDataDir } }) => {
      let page = await setupProject(shell);
      await openAgentTab(page);

      const model = page.locator('.agent-status-seg.agent-status-interactive', { hasText: 'fake-model' });
      const effort = page.locator('.agent-status-seg.agent-status-interactive', { hasText: 'effort:' });
      const mode = page.locator('[data-config-key="nativeMode"]:visible');
      const permission = page.locator('[data-config-key="nativePermission"]:visible');

      await model.click();
      await page.locator('.agent-perm-option:visible', { hasText: 'fake-model-pro' }).click();
      await effort.click();
      await page.getByRole('group', { name: 'Select effort' }).getByRole('button', { name: 'high', exact: true }).click();
      await mode.click();
      await page.locator('.agent-perm-option:visible', { hasText: 'Plan' }).click();
      await permission.click();
      await page.locator('.agent-perm-option:visible', { hasText: 'On' }).click();

      await expect(model).toHaveText('fake-model-pro');
      await expect(effort).toHaveText('effort: high');
      await expect(mode).toHaveText('Mode: Plan');
      await expect(permission).toHaveText('Allow all: On');
      await expect.poll(() => {
        const document = JSON.parse(fs.readFileSync(path.join(userDataDir, 'projects.json'), 'utf8'));
        return Object.values(document.projects[0].agentViews)[0].prefs;
      }).toEqual({
        model: 'fake-model-pro',
        effort: 'high',
        nativeMode: 'plan',
        nativePermission: 'on',
      });

      // Ordinary input must preserve live settings without carrying/replaying prefs.
      await sendAgentPrompt(page, 'text:settings remain active');
      await expect(page.locator('.agent-msg:visible').last()).toContainText('settings remain active');
      await expect(effort).toHaveText('effort: high');
      await expect(mode).toHaveText('Mode: Plan');

      // The post-auth probe must read the latest persisted intent as well.
      await sendAgentPrompt(page, 'auth_required');
      const auth = page.locator('.agent-auth-pane:visible');
      await expect(auth).toBeVisible();
      await auth.locator('.agent-reset-btn', { hasText: 'Retry' }).click();
      await expect(auth).toHaveCount(0);
      await expect(model).toHaveText('fake-model-pro');
      await expect(effort).toHaveText('effort: high');
      await expect(mode).toHaveText('Mode: Plan');
      await expect(permission).toHaveText('Allow all: On');

      await page.locator('.tab-bar .tab').last().click({ button: 'right' });
      await page.locator('.context-menu-item', { hasText: 'Save to Default', exact: true }).click();
      const item = shell.locator('.sidebar-item').first();
      await item.click({ button: 'right' });
      await shell.locator('.context-menu-item', { hasText: 'Disconnect' }).click();
      const prompt = shell.locator('.connect-prompt');
      await expect(prompt).toBeVisible({ timeout: 5_000 });
      page = await connectToProject(shell);
      await expect(page.locator('.tab-bar .tab')).toHaveCount(2, { timeout: 5_000 });
      await page.locator('.tab-bar .tab').nth(1).click();

      await expect(page.locator('.agent-status-seg.agent-status-interactive', { hasText: 'fake-model-pro' })).toBeVisible();
      await expect(page.locator('.agent-status-seg.agent-status-interactive', { hasText: 'effort: high' })).toBeVisible();
      await expect(page.locator('[data-config-key="nativeMode"]:visible')).toHaveText('Mode: Plan');
      await expect(page.locator('[data-config-key="nativePermission"]:visible')).toHaveText('Allow all: On');
    });
  });

  test.describe('native approval and explicit prefs', () => {
    test.use({ nativePermissions: true, nativeApproval: true });
    test('keeps defaults unpinned and custom approval independent of mode and effort', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      const approval = page.locator('[data-config-key="nativeApproval"]:visible');
      await expect(approval).toHaveText('Approval: Custom');
      expect(await page.evaluate(async () => Object.values((await window.shelfApi.project.getAll())[0].agentViews)[0].prefs ?? {})).toEqual({});
      await page.locator('[data-config-key="nativeMode"]:visible').click();
      await page.locator('.agent-perm-option:visible', { hasText: 'Plan' }).click();
      await expect(page.locator('[data-config-key="nativeMode"]:visible')).toHaveText('Mode: Plan');
      await expect(approval).toHaveText('Approval: Custom');
      await expect(page.locator('.agent-status-seg.agent-status-interactive', { hasText: 'effort:' })).toHaveText('effort: medium');
      await approval.click();
      await expect(page.locator('.agent-perm-option:visible')).toHaveCount(3);
      await page.locator('.agent-perm-option:visible', { hasText: 'never' }).click();
      await expect(approval).toHaveText('Approval: never');
      await expect.poll(() => page.evaluate(async () => Object.values((await window.shelfApi.project.getAll())[0].agentViews)[0].prefs)).toEqual({ nativeMode: 'plan', nativeApproval: 'never' });
    });
  });

  test.describe('add-tab menu', () => {
    test('lists every provider from the single-source registry', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await page.locator('.tab-add').click({ button: 'right' });
      const menu = page.locator('.context-menu');
      await expect(menu).toBeVisible({ timeout: 5_000 });
      // One button per registry entry. Post-cutover: `copilot` IS the ACP backend
      // (no separate "Copilot ACP · dev" entry).
      for (const label of ['Claude', 'Copilot', 'Codex', 'Antigravity', 'Test Agent']) {
        await expect(menu.getByRole('button', { name: label, exact: true })).toBeVisible();
      }
      await expect(menu.locator('.context-menu-item', { hasText: 'Copilot ACP' })).toHaveCount(0);
    });

    test('opens the explicitly selected provider and keeps open providers available until the tab limit', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      const providers = ['Claude', 'Copilot', 'Codex', 'Test Agent'];
      const menu = page.getByRole('group', { name: 'New tab types' });

      for (const [index, name] of providers.entries()) {
        const provider = menu.getByRole('button', { name, exact: true });
        await page.locator('.tab-add').click({ button: 'right' });
        await provider.click();
        const openedTab = page.locator('.tab-bar .tab', { hasText: name });
        await expect(openedTab).toHaveCount(1, { timeout: 5_000 });

        if (index < providers.length - 1) {
          await page.locator('.tab-add').click({ button: 'right' });
          // A provider is not a singleton: another View may use it. The total
          // tab limit, not the provider identity, controls whether tabs can open.
          await expect(provider).toBeEnabled();
          await openedTab.click();
        }
      }

      await expect(page.locator('.tab-bar .tab')).toHaveCount(5);
      await expect(page.locator('.tab-add')).toBeDisabled();
    });

    test('opens independent Views of the same provider from the add-tab menu', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'text:first-view-only');
      await expect(page.locator('.agent-msg-reply:visible').last()).toContainText('first-view-only');

      await page.locator('.tab-add').click({ button: 'right' });
      const sameProvider = page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Claude', exact: true });
      await expect(sameProvider).toBeEnabled();
      await sameProvider.click();
      const views = page.locator('.tab-bar .tab', { hasText: 'Claude' });
      await expect(views).toHaveCount(2);
      await expect(page.locator('.agent-msg:visible')).toHaveCount(0);
      await sendAgentPrompt(page, 'text:second-view-only');
      await expect(page.locator('.agent-msg-reply:visible').last()).toContainText('second-view-only');
      await expect(page.locator('.agent-messages:visible')).not.toContainText('first-view-only');

      await views.first().click();
      await expect(page.locator('.agent-msg-reply:visible').last()).toContainText('first-view-only');
      await expect(page.locator('.agent-messages:visible')).not.toContainText('second-view-only');
    });

    test('renders an internal provider name outside assistant replies', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await page.locator('.tab-add').click({ button: 'right' });
      await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Test Agent', exact: true }).click();

      await expect(page.locator('.tab-bar .tab', { hasText: 'Test Agent' })).toBeVisible();
      await expect(page.locator('.agent-status-bar:visible')).toContainText('Test Agent');

      await sendAgentPrompt(page, 'text:label-source');
      await expect(page.locator('.agent-msg-reply:visible').last().locator('.agent-msg-label'))
        .toHaveCount(0);
    });
  });

  test.describe('session persistence', () => {
    test('shows a late save failure while retaining the completed response and idle state', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, FAKE_SESSION_WRITES_LOST);
      const messages = page.locator('.agent-messages:visible');
      await expect(messages).toContainText('Resuming may miss part of the conversation');
      await expect(messages).toContainText('Completed response before save failure.');
      await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
    });
  });

  test.describe('permission', () => {
    test('restricted permission defaults to deny and allows only explicit once approval', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'permission:restricted');
      const panel = page.locator('.agent-permission:visible');
      await expect(panel.locator('.agent-perm-option.selected')).toContainText('Deny');
      await expect(panel.getByText('Allow for session', { exact: true })).toHaveCount(0);
      await panel.focus();
      await page.keyboard.press('Shift+Tab');
      await expect(panel).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.locator('.agent-messages:visible')).toContainText('permission denied: Write');
      await sendAgentPrompt(page, 'permission:restricted');
      await panel.getByText('Allow once', { exact: true }).click();
      await expect(page.locator('.agent-messages:visible')).toContainText('permission allowed: Write');
    });
    test('Allow once → tool runs, success system message', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'permission:Bash');

      const panel = page.locator('.agent-permission:visible');
      await expect(panel).toBeVisible({ timeout: 5_000 });
      await expect(panel).toContainText('Bash');

      await panel.locator('.agent-perm-option', { hasText: 'Allow once' }).click();
      await expect(page.locator('.agent-messages:visible')).toContainText('permission allowed: Bash', { timeout: 5_000 });
    });

    test('Deny → deny system message', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'permission:Write');

      const panel = page.locator('.agent-permission:visible');
      await expect(panel).toBeVisible({ timeout: 5_000 });
      await panel.locator('.agent-perm-option', { hasText: 'Deny' }).click();

      await expect(page.locator('.agent-messages:visible')).toContainText('permission denied: Write', { timeout: 5_000 });
    });
  });

  test.describe('streaming', () => {
    for (const gesture of ['scrollbar drag', 'scrollbar track', 'keyboard', 'wheel'] as const) {
      test(`keeps reading position during streaming after ${gesture}`, async ({ shelfApp: { app, page: shell } }) => {
        const page = await setupProject(shell);
        await app.evaluate(({ ipcMain }, channel) => {
          const original = (ipcMain as any)._invokeHandlers.get(channel);
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, (event, payload) => {
            (globalThis as any).__scrollTestTab = payload.tabId;
            return original(event, payload);
          });
        }, IPC.AGENT_INIT);
        await openAgentTab(page);
        const input = page.locator('.agent-textarea:visible');
        await expect(input).toBeEnabled();
        await input.click();
        await (await projectContents(app, page)).evaluate((target, channel) => {
            for (let index = 0; index < 80; index++) {
            target.send(channel, (globalThis as any).__scrollTestTab, {
              type: 'reply', msgId: `history-${index}`, content: `Reading history ${index}`,
            });
          }
        }, IPC.AGENT_MESSAGE);

        const messages = page.locator('.agent-messages');
        const jump = messages.getByRole('button', { name: 'Jump to latest' });
        const scrollTop = () => messages.evaluate(el => el.scrollTop);
        const distanceFromBottom = () => messages.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
        const stream = async (batch: number) => {
          const content = Array.from({ length: 18 }, (_, i) => `\n\nStream batch ${batch} line ${i}`).join('');
          await (await projectContents(app, page)).evaluate((target, { channel, content }) => {
            target.send(channel, (globalThis as any).__scrollTestTab, {
              type: 'text', msgId: 'reading-stream', content,
            });
          }, { channel: IPC.AGENT_STREAM, content });
          await expect(messages.getByText(`Stream batch ${batch} line 17`, { exact: true })).toHaveCount(1);
        };

        await expect(messages).toContainText('Reading history 79');
        await expect.poll(distanceFromBottom).toBeLessThan(1);
        await expect(input).toBeFocused();
        const box = (await messages.boundingBox())!;
        const scrollbarX = box.x + box.width - 5;
        if (gesture === 'scrollbar drag') {
          await page.mouse.move(scrollbarX, box.y + box.height - 8);
          await page.mouse.down();
          await page.mouse.move(scrollbarX, box.y + box.height / 2, { steps: 8 });
          await page.mouse.up();
        } else if (gesture === 'scrollbar track') {
          await page.mouse.click(scrollbarX, box.y + box.height / 2);
        } else if (gesture === 'keyboard') {
          await expect(messages).toHaveAccessibleName('Agent messages');
          await messages.focus();
          await expect(messages).toBeFocused();
          await page.keyboard.press('PageUp');
        } else {
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.wheel(0, -400);
          await expect(input).toBeFocused();
        }
        await expect.poll(distanceFromBottom).toBeGreaterThan(100);

        // Wait for Chromium's native wheel/key/track animation to settle.
        const waitForScrollToSettle = () => expect(async () => {
          const position = await scrollTop();
          await page.waitForTimeout(100);
          expect(await scrollTop()).toBe(position);
        }).toPass({ timeout: 1500 });
        await waitForScrollToSettle();
        const readingPosition = await scrollTop();
        let selection = '';
        if (gesture === 'keyboard') {
          const point = await messages.evaluate(el => {
            const viewport = el.getBoundingClientRect();
            const paragraph = [...el.querySelectorAll('.agent-msg-reply p')].find(node => {
              const rect = node.getBoundingClientRect();
              return rect.top > viewport.top && rect.bottom < viewport.bottom;
            })!;
            const rect = paragraph.getBoundingClientRect();
            return { x: rect.left + 12, y: rect.top + rect.height / 2 };
          });
          await page.mouse.dblclick(point.x, point.y);
          selection = await page.evaluate(() => window.getSelection()?.toString() ?? '');
          expect(selection).toBe('Reading');
        }
        await stream(1);
        await expect(jump).toBeVisible();
        expect(await scrollTop()).toBeCloseTo(readingPosition, 0);
        if (selection) expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(selection);

        const tabs = page.locator('.tab-bar .tab');
        await tabs.first().click();
        await stream(2);
        await tabs.last().click();
        await expect(jump).toBeVisible();
        expect(await scrollTop()).toBeCloseTo(readingPosition, 0);
        await expect(input).toBeFocused();

        if (gesture === 'keyboard') {
          await messages.focus();
          await page.keyboard.press('End');
          await expect(jump).toHaveCount(0);
          await expect.poll(distanceFromBottom).toBeLessThan(1);
          await page.keyboard.press('PageUp');
          await expect.poll(distanceFromBottom).toBeGreaterThan(100);
          await waitForScrollToSettle();
        }
        await jump.click();
        await expect(jump).toHaveCount(0);
        await expect.poll(distanceFromBottom).toBeLessThan(8);
        if (gesture === 'keyboard') {
          // Chromium can deliver a small final PageUp movement after Jump.
          // Replay that residual movement so the follow regression is deterministic.
          await messages.evaluate(async el => {
            el.scrollTop = el.scrollHeight - el.clientHeight - 3;
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
          });
          await expect(jump).toHaveCount(0);
        }
        await messages.evaluate(el => {
          const scrollTo = el.scrollTo.bind(el);
          el.scrollTo = (options?: ScrollToOptions | number, y?: number) => {
            if (typeof options === 'object' && options.behavior === 'smooth') {
              el.setAttribute('data-smooth-follow', 'true');
            }
            if (typeof options === 'number') scrollTo(options, y ?? 0);
            else scrollTo(options);
          };
        });
        for (const batch of [3, 4]) {
          await stream(batch);
          await expect.poll(distanceFromBottom).toBeLessThan(1);
          await expect(jump).toHaveCount(0);
        }
        await expect(messages).not.toHaveAttribute('data-smooth-follow', 'true');
        await expect.poll(() => page.locator('.terminal-view').evaluate(el => el.scrollTop)).toBe(0);
      });
    }

    test('text stream chunks finalize into a single message', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      // Two stream chunks → one finalize. After settling we expect the
      // finalized message present with the full content (upsert behavior:
      // chunks share msgId with finalize, no duplication).
      await sendAgentPrompt(page, 'text:hello world');

      const messages = page.locator('.agent-messages:visible');
      await expect(messages).toContainText('hello world', { timeout: 5_000 });

      // Status should drop to idle after the execution completes.
      await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });
    });

    test('auto-follow scrolls only the message history', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await page.evaluate(() => {
        const trackedWindow = window as typeof window & { __agentScrollIntoViewCalls?: number };
        trackedWindow.__agentScrollIntoViewCalls = 0;
        const original = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (arg?: boolean | ScrollIntoViewOptions) {
          if (this.parentElement?.classList.contains('agent-messages')) {
            trackedWindow.__agentScrollIntoViewCalls = (trackedWindow.__agentScrollIntoViewCalls ?? 0) + 1;
          }
          original.call(this, arg);
        };
      });
      await openAgentTab(page);

      const longReply = Array.from({ length: 100 }, (_, index) => `history-line-${index}`).join('\n');
      await sendAgentPrompt(page, `text:${longReply}`);

      const messages = page.locator('.agent-messages:visible');
      await expect(messages).toContainText('history-line-99', { timeout: 5_000 });
      await expect.poll(() => messages.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      expect(await page.evaluate(() => (
        window as typeof window & { __agentScrollIntoViewCalls?: number }
      ).__agentScrollIntoViewCalls)).toBe(0);
      await expect.poll(() => page.locator('.terminal-view').evaluate((el) => el.scrollTop)).toBe(0);
    });

    test('completion summary renders as a normal assistant reply, not a task note', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await page.locator('.tab-add').click({ button: 'right' });
      await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Copilot', exact: true }).click();
      await expect(page.locator('.agent-view:visible')).toBeVisible({ timeout: 5_000 });
      await sendAgentPrompt(page, 'completion:final completion summary');

      const reply = page.locator('.agent-msg-reply:visible', { hasText: 'final completion summary' });
      await expect(reply).toBeVisible({ timeout: 5_000 });
      await expect(reply.locator('.agent-msg-label')).toHaveCount(0);
      await expect(page.locator('.agent-msg-note:visible', { hasText: 'final completion summary' })).toHaveCount(0);
    });

    test('Copilot stays streaming until its delayed completion reply is visible', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await page.locator('.tab-add').click({ button: 'right' });
      await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Copilot', exact: true }).click();
      await expect(page.locator('.agent-view:visible')).toBeVisible({ timeout: 5_000 });

      const scenario = 'delay:1500|completion:autopilot completion boundary';
      await sendAgentPrompt(page, scenario);

      await expect(page.locator('.agent-status-label:visible')).toHaveText('running', { timeout: 1_000 });
      await page.waitForTimeout(500);
      await expect(page.locator('.agent-status-label:visible')).toHaveText('running');
      await expect(page.locator('.agent-msg-reply:visible', { hasText: 'autopilot completion boundary' })).toHaveCount(0);

      const reply = page.locator('.agent-msg-reply:visible', { hasText: 'autopilot completion boundary' });
      await expect(reply).toBeVisible({ timeout: 5_000 });
      await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });

      const rows = await page.locator('.agent-messages:visible > .agent-msg').allTextContents();
      expect(rows.findIndex((text) => text.includes(scenario)))
        .toBeLessThan(rows.findIndex((text) => text.includes('autopilot completion boundary') && !text.includes(scenario)));
    });

    test('late chunks upsert one persisted history row', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);

      // Default save throttle is 5s: the base snapshot persists first, then the
      // same msgId receives a late append and must update that row on its next save.
      await sendAgentPrompt(page, 'late_append:6000:early-content:late-content');
      await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });
      await expect(page.locator('.agent-msg-reply:visible', { hasText: 'early-content' })).toHaveCount(1);
      await page.waitForTimeout(12_000);
      await expect(page.locator('.agent-msg-reply:visible', { hasText: 'early-contentlate-content' })).toHaveCount(1);

      const persisted = (await storedAgentMessages(page))
        .filter(row => row.type === 'reply' && row.content.includes('early-content'));
      expect(persisted).toHaveLength(1);
      expect(persisted[0].content).toBe('early-contentlate-content');
    });

    // Regression: providers piggyback mid-execution usage/quota on `state:'streaming'`
    // status events (copilot: rateLimits / contextUsage). The queued-cancel fix
    // (agent-core#10) must strip `state` only on the TERMINAL idle — dropping
    // streaming-status metrics wholesale blanks the status-bar quota.
    test('mid-execution streaming usage/quota reaches the status bar', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      // `usage` emits a streaming status with contextUsage + rateLimits, then the
      // execution produces its reply. Segments are sticky, so they persist post-execution.
      await sendAgentPrompt(page, 'usage|text:done');

      const messages = page.locator('.agent-messages:visible');
      await expect(messages).toContainText('done', { timeout: 5_000 });

      const statusBar = page.locator('.agent-status-bar:visible');
      await expect(statusBar).toContainText('ctx: 42%', { timeout: 5_000 });
      await expect(statusBar).toContainText('quota: 7%', { timeout: 5_000 });
    });

    test('running indicator replaces and clears provider detail', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'chunk:Partial reply|running-detail:Preparing workspace|delay:1500|running-detail:Reading files|delay:1500|running-detail:|delay:1500|text:back');
      await expect(page.locator('.agent-msg-reply:visible')).toContainText('Partial reply');
      const running = page.locator('.agent-loading-text:visible');
      await expect(running).toContainText('Preparing workspace');
      await expect(running).toHaveText('Agent is running... Reading files · (Esc twice to stop)');
      await expect(running).toHaveText('Agent is running... (Esc twice to stop)');
      await expect(running).toHaveCount(0);
    });

    test('output wait measures each View and yields to explicit provider retry', async ({ shelfApp: { app, page: shell } }) => {
      const page = await setupProject(shell);
      await app.evaluate(({ ipcMain }, channel) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        const tabIds: string[] = [];
        (globalThis as any).__outputWaitTabs = tabIds;
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, payload) => {
          if (!tabIds.includes(payload.tabId)) tabIds.push(payload.tabId);
          return original(event, payload);
        });
      }, IPC.AGENT_INIT);
      await openAgentTab(page);
      await openAgentTab(page);
      const first = page.locator('.tab-bar .tab').nth(1);
      const second = page.locator('.tab-bar .tab').nth(2);
      const publish = async (index: number, channel: string, payload: object) =>
        (await projectContents(app, page)).evaluate((target, { index, channel, payload }) => {
          const tabId = (globalThis as any).__outputWaitTabs[index];
          if (!tabId) throw new Error('Missing Agent View');
          target.send(channel, tabId, payload);
        }, { index, channel, payload });
      const now = new Date();
      await page.clock.install({ time: now });
      await page.clock.pauseAt(new Date(now.getTime() + 1_000));
      await first.click();
      await sendAgentPrompt(page, 'delay:120000');

      const running = page.locator('.agent-loading-text:visible');
      const normal = 'Agent is running... (Esc twice to stop)';
      const waiting = (elapsed: string) => `Waiting for output · ${elapsed} · (Esc twice to stop)`;
      const messages = page.locator('.agent-messages:visible');
      await expect(messages.locator('.agent-msg-user')).toContainText('delay:120000');
      await expect(running).toHaveText(normal);
      await page.clock.fastForward(29_999);
      await expect(running).toHaveText(normal);
      await page.clock.fastForward(1);
      await expect(running).toHaveText(waiting('0:30'));
      await messages.focus();
      await page.clock.fastForward(1_000);
      await expect(running).toHaveText(waiting('0:31'));
      await expect(messages).toBeFocused();

      await second.click();
      await sendAgentPrompt(page, 'delay:120000');
      await expect(messages.locator('.agent-msg-user')).toContainText('delay:120000');
      await expect(running).toHaveText(normal);
      await expect(page.locator('.agent-loading-spinner')).toHaveCount(1);
      await publish(1, IPC.AGENT_MESSAGE, { type: 'reply', content: 'Second View output' });
      await expect(page.locator('.agent-msg-reply:visible')).toContainText('Second View output');
      await page.clock.fastForward(30_000);
      await expect(running).toHaveText(waiting('0:30'));

      await first.click();
      await expect(running).toHaveText(waiting('1:01'));
      await publish(0, IPC.AGENT_STATUS, { state: 'streaming', contextUsage: { text: 'ctx: 42%' } });
      await expect(page.locator('.agent-status-bar:visible')).toContainText('ctx: 42%');
      await expect(running).toHaveText(waiting('1:01'));
      await publish(0, IPC.AGENT_STATUS, { runningDetail: 'Rate limited · retrying (1/5)' });
      await expect(running).toHaveText('Agent is running... Rate limited · retrying (1/5) · (Esc twice to stop)');
      await page.clock.fastForward(1_000);
      await publish(0, IPC.AGENT_STATUS, { runningDetail: null });
      await expect(running).toHaveText(waiting('1:02'));

      await publish(0, IPC.AGENT_STREAM, { type: 'text', msgId: 'wait-stream', content: 'First View partial' });
      await page.clock.runFor(100);
      await expect(page.locator('.agent-msg-reply:visible')).toContainText('First View partial');
      await expect(running).toHaveText(normal);
      await page.clock.fastForward(30_000);
      await expect(running).toHaveText(waiting('0:30'));

      // The renderer clock is paused. The tool event must publish earlier deltas
      // in timeline order without waiting for the batch timer.
      await publish(0, IPC.AGENT_STREAM, { type: 'text', msgId: 'before-tool', content: 'Before the ' });
      await publish(0, IPC.AGENT_STREAM, { type: 'text', msgId: 'before-tool', content: 'tool card' });
      await publish(0, IPC.AGENT_MESSAGE, { type: 'fold_code', msgId: 'wait-tool', label: 'Reading files' });
      await expect(messages.locator('.agent-msg-reply, .agent-msg-fold')).toHaveText([
        /First View partial/, /Before the tool card/, /Reading files/,
      ]);
      await expect(page.locator('.agent-msg-fold:visible')).toContainText('Reading files');
      await expect(running).toHaveText(normal);
      await page.clock.fastForward(30_000);
      await expect(running).toHaveText(waiting('0:30'));
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect(running).toHaveCount(0);
      await sendAgentPrompt(page, 'delay:120000');
      await expect(running).toHaveText(normal);
      await second.click();
      await expect(running).toHaveText(waiting('1:31'));
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect(running).toHaveCount(0);
    });

    test('/clear removes session context usage without clearing account quota', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'usage|text:done');

      const statusBar = page.locator('.agent-status-bar:visible');
      await expect(statusBar).toContainText('ctx: 42%', { timeout: 5_000 });
      await expect(statusBar).toContainText('quota: 7%', { timeout: 5_000 });

      await sendAgentPrompt(page, '/clear');
      await expect(page.locator('.agent-messages:visible')).toContainText('Fake context cleared.', { timeout: 5_000 });
      await expect(statusBar).not.toContainText('ctx: 42%');
      await expect(statusBar).toContainText('quota: 7%');
    });

    // Account-level credit (copilot premium requests) is fetched AFTER the execution
    // via backend.refreshAccountStatus and delivered executionId-less through the
    // session sink — not on the execution's status. Proves the full post-execution path
    // (fire-and-forget refresh → session-scoped status → status bar). agent-providers#26.
    test('post-execution account credit reaches the status bar', async ({ shelfApp: { page: shell } }, testInfo) => {
      const page = await setupProject(shell);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Taipei' });
      await page.clock.setFixedTime(new Date('2099-12-31T15:00:00Z'));
      await openAgentTab(page);
      await sendAgentPrompt(page, 'usage|credit');

      const messages = page.locator('.agent-messages:visible');
      await expect(messages).toContainText('credit armed', { timeout: 5_000 });

      const statusBar = page.locator('.agent-status-bar:visible');
      const credit = statusBar.locator('.agent-status-seg').filter({ hasText: 'premium: 3/10 (30%)' });
      const rate = statusBar.locator('.agent-status-seg').filter({ hasText: 'quota: 7%' });
      const tooltip = credit.locator('[role="tooltip"]');
      await expect(tooltip).toBeHidden();
      await credit.hover();
      await expect(tooltip).toBeVisible();
      const expectTooltipBounds = async (tip: typeof tooltip, screenshot: string) => {
        const bounds = await tip.evaluate(element => {
          const bar = element.closest('.agent-status-bar')!.getBoundingClientRect();
          const rect = element.getBoundingClientRect();
          const anchor = element.parentElement!.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(element);
          return {
            gap: bar.top - rect.bottom,
            left: rect.left - bar.left,
            right: bar.right - rect.right,
            anchorLeft: anchor.left - bar.left,
            anchorRight: bar.right - anchor.right,
            textFits: Array.from(text.getClientRects()).every(line => line.left >= rect.left && line.right <= rect.right),
            lines: text.getClientRects().length,
          };
        });
        expect(bounds.gap).toBeGreaterThanOrEqual(4);
        expect(bounds.left).toBeGreaterThanOrEqual(0);
        expect(bounds.right).toBeGreaterThanOrEqual(0);
        expect(bounds.textFits).toBe(true);
        await testInfo.attach(screenshot + '-bounds', { body: JSON.stringify(bounds), contentType: 'application/json' });
        await page.screenshot({ path: testInfo.outputPath(screenshot + '.png') });
        return bounds;
      };
      await expect(tooltip).toHaveText('Used / limit (percent used) · Resets 12-31 23:30');
      const pane = page.locator('.agent-view:visible');
      await expectTooltipBounds(tooltip, 'quota-tooltip-wide-hover');
      await pane.evaluate(element => { element.style.width = '280px'; });
      const state = statusBar.locator('.agent-status-state');
      expect((await credit.boundingBox())!.y).toBeGreaterThan((await state.boundingBox())!.y);
      await credit.hover();
      expect((await expectTooltipBounds(tooltip, 'quota-tooltip-narrow-credit')).anchorLeft).toBeLessThanOrEqual(12);
      const clear = statusBar.locator('.agent-clear-history-trigger');
      await clear.evaluate(element => { element.setAttribute('hidden', ''); });
      await rate.evaluate(element => { element.style.marginInlineStart = 'auto'; });
      await rate.hover();
      const rateTooltip = rate.locator('[role="tooltip"]');
      await expect(rateTooltip).toHaveText('Percent remaining · Resets 2100-01-01 00:05');
      expect((await expectTooltipBounds(rateTooltip, 'quota-tooltip-narrow-rate-limit')).anchorRight).toBeLessThanOrEqual(12);
      await rate.evaluate(element => { element.style.removeProperty('margin-inline-start'); });
      await clear.evaluate(element => { element.removeAttribute('hidden'); });
      await page.locator('.agent-textarea:visible').hover();
      await expect(tooltip).toBeHidden();
      await expect(credit).toHaveAccessibleDescription('Used / limit (percent used) · Resets 12-31 23:30');
      const composer = page.locator('.agent-textarea:visible');
      await composer.fill('draft');
      await page.keyboard.press('Tab');
      await expect(statusBar.locator(':focus')).toHaveCount(0);
      await page.keyboard.press('Shift+Tab');
      await expect(composer).toBeFocused();
      await page.keyboard.press(`${modifier}+Shift+F6`);
      await expect(page.getByRole('separator', { name: 'Resize Projects' })).toBeFocused();
      await page.keyboard.press(`${modifier}+Shift+F6`);
      await expect(credit).toBeFocused();
      await expect(tooltip).toBeVisible();
      await expectTooltipBounds(tooltip, 'quota-tooltip-narrow-keyboard');
      await pane.evaluate(element => { element.style.width = '180px'; });
      expect((await expectTooltipBounds(tooltip, 'quota-tooltip-wrapped-text')).lines).toBeGreaterThan(1);
      await page.keyboard.press('Escape');
      await expect(composer).toBeFocused();
      await expect(tooltip).toBeHidden();
      await page.clock.setFixedTime(new Date('2099-12-31T16:06:00Z'));
      await credit.hover();
      await expect(tooltip).toHaveText('Used / limit (percent used)');
      expect(await statusBar.locator('button, [tabindex]').evaluateAll(elements =>
        elements.filter(element => (element as HTMLElement).tabIndex >= 0 && !element.closest('dialog')).length,
      )).toBe(0);
    });

    // Regression: copilot ACP boundary-split makes one reply per tool boundary,
    // each a chunk-only segment that settles only at execution-end idle. The streaming
    // caret (`.agent-cursor`) must live on ONLY the live segment — earlier ones
    // must settle when the next starts, not blink until idle. See agent-providers#27.
    test('boundary-split: only the live segment shows a streaming caret', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      // Two chunk-only segments split by a tool, then a trailing delay so the execution
      // is STILL streaming when we assert (the bug is a mid-execution state).
      await sendAgentPrompt(page, 'chunk:first-answer|tool:Read|chunk:second-answer|delay:2000');

      const messages = page.locator('.agent-messages:visible');
      await expect(messages).toContainText('second-answer', { timeout: 5_000 });
      // Both segments are on screen and the execution is mid-stream → exactly ONE caret.
      await expect(page.locator('.agent-cursor:visible')).toHaveCount(1, { timeout: 2_000 });

      // After idle, no caret remains anywhere.
      await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });
      await expect(page.locator('.agent-cursor:visible')).toHaveCount(0, { timeout: 5_000 });
    });

    test('content arriving after idle stays settled and visible', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'late_chunk:300:late tail');

      // The query settles before the scheduled provider notification.
      await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });
      await expect(page.locator('.agent-messages:visible')).toContainText('late tail', { timeout: 5_000 });
      await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');
      await expect(page.locator('.agent-cursor:visible')).toHaveCount(0);
    });
  });

  test.describe('fold (tool_use)', () => {
    test('message spacing settings save decimals without a maximum and cancel drafts', async ({ shelfApp: { page: shell, userDataDir } }) => {
      await stubLocalFontEnumeration(shell);
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'subagent:spacing settings');
      const list = page.locator('.agent-messages');
      const outer = list.locator(':scope > .agent-msg-fold').first();
      await expect(outer).toBeVisible();
      await outer.locator('.fold-header').first().click();
      const nested = list.locator('.agent-subagent-nested');
      await expect(nested).toBeVisible();
      await expect(list).toHaveCSS('row-gap', '2px');
      const openSettings = async () => {
        await shell.getByRole('button', { name: 'Settings', exact: true }).click();
        const settings = await shelfModalPanel(shell, '.settings-panel');
        await settings.getByRole('tab', { name: 'Appearance', exact: true }).click();
        return {
          settings, input: settings.getByLabel('Message spacing (px)'),
          save: settings.getByRole('button', { name: 'Save', exact: true }),
        };
      };
      let { settings, input, save } = await openSettings();
      await expect(input).toHaveValue('2');
      await input.fill('3.5');
      await expect(list).toHaveCSS('row-gap', '2px');
      await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
      await modalDismissed(settings);
      ({ settings, input, save } = await openSettings());
      await expect(input).toHaveValue('2');
      await input.fill('-1');
      await save.click();
      await expect(input).toHaveAttribute('aria-invalid', 'true');
      await input.fill('');
      await save.click();
      await expect(input).toBeFocused();
      await input.fill('32.5');
      await expect(save).toBeEnabled();
      await save.click();
      await modalDismissed(settings);
      await expect(list).toHaveCSS('row-gap', '32.5px');
      await expect(nested).toHaveCSS('row-gap', '32.5px');
      const persistedGap = () => JSON.parse(fs.readFileSync(path.join(userDataDir, 'settings.json'), 'utf8')).settings.agentMessageGap;
      await expect.poll(persistedGap).toBe(32.5);
      ({ settings, input, save } = await openSettings());
      await expect(input).toHaveValue('32.5');
      await input.fill('0');
      await save.click();
      await modalDismissed(settings);
      await expect.poll(persistedGap).toBe(0);
      await expect(page.locator('.agent-messages:visible')).toHaveCSS('row-gap', '0px');
      await shell.reload();
      await expect(shell.locator('.app')).toBeVisible();
      ({ input } = await openSettings());
      await expect(input).toHaveValue('0');
    });

    test('message spacing comes only from the list gap with compact clickable headers', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'tool:Read|tool:Bash|text:spacing reply');
      const list = page.locator('.agent-messages:visible');
      const cards = list.locator(':scope > .agent-msg-fold');
      await expect(cards).toHaveCount(2);
      await expect(list).toContainText('spacing reply');
      const measure = () => list.evaluate((el) => {
        const rows = [...el.querySelectorAll(':scope > .agent-msg')];
        return rows.slice(1).map((row, index) => (
          row.getBoundingClientRect().top - rows[index].getBoundingClientRect().bottom
        ));
      });
      for (const gap of await measure()) expect(gap).toBeCloseTo(2, 1);
      // Changing just the container gap must fully control inter-message space.
      await list.evaluate((el) => { el.style.gap = '7px'; });
      for (const gap of await measure()) expect(gap).toBeCloseTo(7, 1);
      const header = cards.first().locator('.fold-header');
      const bounds = await header.boundingBox();
      expect(bounds!.height).toBeGreaterThanOrEqual(20);
      expect(bounds!.height).toBeLessThanOrEqual(24);
      await header.click();
      await expect(cards.first().getByLabel('Output', { exact: true })).toBeVisible();
      await header.click();
      await expect(cards.first().locator('.fold-body')).toHaveCount(0);
    });

    test('tool: renders a fold card with the tool name and ok result', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'tool:Read');

      // Tool results render as fold cards. Body is hidden when collapsed
      // (fold_code defaults to collapsed), so match by header label instead.
      const toolCard = page.locator('.agent-msg-fold:has(.fold-label:has-text("Read")):visible').last();
      await expect(toolCard).toBeVisible({ timeout: 5_000 });
      await expect(toolCard.locator('.fold-label')).toHaveText('Read');
    });

    test('tool_err: shows error banner on failed fold card', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'tool_err:Bash');

      const toolCard = page.locator('.agent-msg-fold:has(.fold-error-banner):visible').last();
      await expect(toolCard).toBeVisible({ timeout: 5_000 });
      await expect(toolCard.locator('.fold-label')).toHaveText('Bash');
      // First failure opens the code card; its banner stays visible independently.
      await expect(toolCard.locator('.fold-error-banner')).toBeVisible();
    });
  });

  test('Clear History requires confirmation and preserves the draft', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const clear = page.locator('.agent-view:visible').getByRole('button', { name: 'Clear History', exact: true });
    await expect(clear).toBeDisabled();
    await expect(clear).toHaveAccessibleDescription('There is no history to clear.');
    await sendAgentPrompt(page, 'text:before clear|tool:Read');

    const messages = page.locator('.agent-messages:visible');
    await expect(messages).toContainText('before clear', { timeout: 5_000 });
    await expect(messages.locator('.fold-label', { hasText: 'Read' })).toBeVisible();
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });

    const input = page.locator('.agent-textarea:visible');
    await input.fill('keep this draft');
    const dialog = page.getByRole('dialog', { name: 'Clear history?' });
    await clear.click();
    await expect(dialog).toContainText('Provider conversation context and your draft will be kept.');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(input).toBeFocused();
    await expect(messages).toContainText('before clear');
    await expect(input).toHaveValue('keep this draft');

    await clear.click();
    await expect(dialog).toBeVisible();
    const tabs = page.locator('.tab-bar .tab');
    await page.keyboard.press('ControlOrMeta+1');
    await expect(dialog).toBeHidden();
    await expect(page.locator('.xterm-helper-textarea:visible')).toBeFocused();
    await tabs.last().click();
    await expect(input).toBeFocused();
    await expect(messages).toContainText('before clear');

    await clear.click();
    await page.keyboard.press('ArrowDown');
    await expect(dialog.getByRole('button', { name: 'Clear history', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(messages.locator('.agent-msg')).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(messages.locator('.agent-empty')).toHaveText('Send a message to start');
    await expect(input).toHaveValue('keep this draft');
    await expect(clear).toBeDisabled();

    await sendAgentPrompt(page, 'text:after clear');
    await expect(messages).toContainText('after clear', { timeout: 5_000 });
    await expect(messages).not.toContainText('before clear');
  });

  test('the native Clear History dialog takes Escape before the Agent stop gesture', async ({ shelfApp: { app, page: shell } }) => {
    const page = await setupProject(shell);
    await page.locator('.tab-add').click({ button: 'right' });
    await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Codex', exact: true }).click();
    const pane = page.locator('.agent-view:visible');
    const input = pane.locator('.agent-textarea');
    await expect(input).toBeEnabled();
    await sendAgentPrompt(page, 'late_chunk:10000:cancelled late reply');
    await expect(pane.locator('.agent-status-label')).toHaveText('idle');
    const stopCalls = await app.evaluateHandle(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      const calls = { count: 0 };
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, payload) => {
        calls.count += 1;
        return original(event, payload);
      });
      return calls;
    }, IPC.AGENT_STOP);

    const clear = pane.getByRole('button', { name: 'Clear History', exact: true });
    await expect(clear).toBeEnabled();
    await input.fill('draft kept across Escape');
    const messages = pane.getByRole('region', { name: 'Agent messages' });
    const hint = pane.locator('.agent-esc-hint');
    const stopped = pane.locator('.agent-msg-system', { hasText: 'Stopped by user' });
    await messages.focus();
    await page.keyboard.press('Escape');
    await expect(hint).toHaveCount(0);

    // Activate the real control without a pointerdown, which would otherwise
    // clear the first Escape before the modal has a chance to handle it.
    await clear.evaluate(button => button.click());
    const dialog = pane.getByRole('dialog', { name: 'Clear history?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(hint).toHaveCount(0);
    expect(await stopCalls.evaluate(calls => calls.count)).toBe(0);
    await expect(messages).toContainText('late_chunk:10000:cancelled late reply');

    await messages.focus();
    await page.keyboard.press('Escape');
    await expect(hint).toHaveCount(0);
    expect(await stopCalls.evaluate(calls => calls.count)).toBe(0);
    await page.keyboard.press('Escape');
    await expect.poll(() => stopCalls.evaluate(calls => calls.count)).toBe(1);
    await expect(stopped).toHaveCount(0);
    await expect(input).toHaveValue('draft kept across Escape');
  });

  test('Clear History is disabled for pending sends and running replies', async ({ shelfApp: { app, page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'text:keep while busy');
    await expect(page.locator('.agent-msg-reply:visible')).toContainText('keep while busy');
    const status = page.locator('.agent-status-label:visible');
    await expect(status).toHaveText('idle');

    await app.evaluate(({ ipcMain }, channel) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, payload) => {
        await new Promise<void>(resolve => { (globalThis as any).__releaseClearHistorySend = resolve; });
        return original(event, payload);
      });
    }, IPC.AGENT_SEND);

    await sendAgentPrompt(page, 'delay:2000|text:reply finished');
    const clear = page.getByRole('button', { name: 'Clear History', exact: true });
    await expect(page.locator('.agent-msg-queued:visible')).toHaveCount(1);
    await expect(status).toHaveText('idle');
    await expect(clear).toBeDisabled();
    await expect(clear).toHaveAccessibleDescription('Wait for queued messages to finish or cancel them.');
    await expect.poll(() => app.evaluate(() => typeof (globalThis as any).__releaseClearHistorySend)).toBe('function');
    await app.evaluate(() => (globalThis as any).__releaseClearHistorySend());
    await expect(status).toHaveText('running');
    await expect(clear).toBeDisabled();
    await expect(clear).toHaveAccessibleDescription('Wait for the agent to finish replying.');
    await expect(page.locator('.agent-msg-reply:visible').last()).toContainText('reply finished');
    await expect(clear).toBeEnabled();
  });

  test('Clear History confirmation expires when new work starts in its View', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'text:original reply');
    const messages = page.locator('.agent-messages:visible');
    await expect(messages).toContainText('original reply');
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle');

    await page.getByRole('button', { name: 'Clear History', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Clear history?' });
    const confirm = dialog.getByRole('button', { name: 'Clear history', exact: true });
    await expect(confirm).toBeEnabled();
    const tabId = await page.locator('.agent-view:visible').getAttribute(LINK_OPEN.viewAttribute);
    const input = createAgentInputMessage({
      source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW },
      content: 'delay:2000|text:new reply',
    });
    if (!tabId || !input.ok) throw new Error('Missing View or valid Agent input');
    expect(await page.evaluate(({ tabId, inputMessage }) =>
      window.shelfApi.agent.send(tabId, { inputMessage }), { tabId, inputMessage: input.message })).toEqual({ ok: true });
    await expect(dialog.getByRole('status')).toHaveText('Wait for the agent to finish replying.');
    await expect(confirm).toBeDisabled();
    await expect(dialog.getByRole('status')).toContainText('The history changed.');
    await expect(confirm).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(messages).toContainText('original reply');
    await expect(messages).toContainText('new reply');
  });

  test('auth_required swaps the view for the auth pane', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'auth_required');

    // The entire agent view flips to the auth pane on auth_required.
    await expect(page.locator('.agent-auth-pane:visible')).toBeVisible({ timeout: 5_000 });
    await expect(page.locator('.agent-auth-title:visible')).toHaveText('Fake Harness not authenticated');
    // OAuth pane renders the method's fallback hints under the login button
    // (Copilot uses this to point headless remotes at a token env var).
    await expect(page.locator('.agent-auth-hints:visible')).toBeVisible();
  });

  test('interactive login: URL gate → device code → cancel → back to button', async ({ shelfApp: { app, page: shell } }) => {
    await app.evaluate(({ shell, clipboard }) => {
      const testGlobal = globalThis as typeof globalThis & { __copilotOpenedUrls?: string[] };
      testGlobal.__copilotOpenedUrls = [];
      clipboard.clear();
      shell.openExternal = async (url: string) => {
        testGlobal.__copilotOpenedUrls!.push(url);
      };
    });
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'auth_required');

    const pane = page.locator('.agent-auth-pane:visible');
    await expect(pane).toBeVisible({ timeout: 5_000 });

    // oauth method → interactive Login button (start_login round-trip). Copy is
    // provider-agnostic ("Log in") — GitHub is Copilot-specific and wrong for codex.
    const loginBtn = pane.locator('.agent-reset-btn', { hasText: 'Log in' });
    await expect(loginBtn).toBeVisible({ timeout: 5_000 });
    await loginBtn.click();

    const loginUrl = 'https://github.com/login/device?user_code=FAKE-CODE';
    let urlPopup = await globalRequestPanel(shell, '.external-url-intent-overlay');
    await expect(urlPopup).toBeVisible({ timeout: 5_000 });
    await expect(urlPopup.locator('.external-url-intent-url')).toHaveText(loginUrl);
    await expect(urlPopup.locator('.external-url-intent-source')).toContainText(' / Claude');

    // The automatic provider prompt defaults to Copy URL; it does not launch a
    // browser before the user chooses.
    await urlPopup.page().keyboard.press('Enter').catch(error => { if (!urlPopup.page().isClosed()) throw error; });
    await modalDismissed(urlPopup);
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(loginUrl);
    expect(await app.evaluate(() => (
      (globalThis as typeof globalThis & { __copilotOpenedUrls?: string[] }).__copilotOpenedUrls
    ))).toEqual([]);

    // auth_login_prompt also flowed back → device code + manual link remain shown.
    await expect(pane.locator('.agent-auth-code')).toHaveText('FAKE-CODE', { timeout: 5_000 });
    await expect(pane.locator('.agent-auth-waiting')).toBeVisible();
    const authLink = pane.locator('a.agent-auth-link');
    await expect(authLink).toHaveAttribute('href', loginUrl);

    // Reopening the visible fallback link uses the same gate. Cancel performs no
    // action; a later explicit Open hands the exact URL to the default-app seam.
    await authLink.click();
    urlPopup = await globalRequestPanel(shell, '.external-url-intent-overlay');
    await expect(urlPopup).toBeVisible();
    await urlPopup.locator('.agent-perm-option', { hasText: 'Cancel' }).click();
    await modalDismissed(urlPopup);

    await authLink.click();
    urlPopup = await globalRequestPanel(shell, '.external-url-intent-overlay');
    await expect(urlPopup).toBeVisible();
    await urlPopup.locator('.agent-perm-option', { hasText: 'Open with default app' }).click();
    await modalDismissed(urlPopup);
    expect(await app.evaluate(() => (
      (globalThis as typeof globalThis & { __copilotOpenedUrls?: string[] }).__copilotOpenedUrls
    ))).toEqual([loginUrl]);

    // Cancel → cancel_login → auth_login_done{cancelled} → back to the button.
    await pane.locator('.agent-reset-btn', { hasText: 'Cancel' }).click();
    await expect(pane.locator('.agent-auth-code')).toHaveCount(0, { timeout: 5_000 });
    await expect(pane.locator('.agent-reset-btn', { hasText: 'Log in' })).toBeVisible();
  });

  for (const action of [
    { name: 'start', channel: IPC.AGENT_START_LOGIN, reason: 'Unable to start device login.' },
    { name: 'cancel', channel: IPC.AGENT_CANCEL_LOGIN, reason: 'Unable to cancel device login.' },
  ]) {
    test(`interactive login recovers from rejected ${action.name} IPC`, async ({ shelfApp: { app, page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'auth_required');
      const pane = page.locator('.agent-auth-pane:visible');
      const login = pane.getByRole('button', { name: 'Log in', exact: true });
      const cancel = pane.getByRole('button', { name: 'Cancel', exact: true });
      const alert = pane.getByRole('alert');

      await app.evaluate(({ ipcMain }, { channel, reason }) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () => {
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, original);
          throw new Error(reason);
        });
      }, action);

      if (action.name === 'start') {
        await login.click();
        await expect(alert).toContainText(action.reason);
        await expect(login).toBeEnabled();
        await expect(pane.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
      }
      await login.click();
      const gate = await globalRequestPanel(shell, '.external-url-intent-overlay');
      await expect(gate).toBeVisible();
      await gate.page().keyboard.press('Escape').catch(error => { if (!gate.page().isClosed()) throw error; });
      await modalDismissed(gate);
      await expect(pane.locator('.agent-auth-code')).toHaveText('FAKE-CODE');

      if (action.name === 'cancel') {
        await cancel.click();
        await expect(alert).toContainText(action.reason);
        await expect(pane.locator('.agent-auth-code')).toHaveText('FAKE-CODE');
        await expect(cancel).toBeEnabled();
      }
      await cancel.click();
      await expect(login).toBeEnabled();
      await expect(alert).toHaveCount(0);
    });
  }

  test('API key setup URL uses the explicit external login gate', async ({ shelfApp: { app, page: shell } }) => {
    const setupUrl = 'https://example.com/settings/api-keys';
    await app.evaluate(({ shell }) => {
      const openedUrls: string[] = [];
      Object.assign(globalThis, { openedUrls });
      shell.openExternal = async (url: string) => { openedUrls.push(url); };
    });
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, `auth_required_api_key:${setupUrl}`);

    const pane = page.locator('.agent-auth-pane:visible');
    await expect(pane).toContainText('Fake Harness API key missing');
    const link = pane.getByRole('link', { name: setupUrl });
    const openedUrls = () => app.evaluate(() => (globalThis as typeof globalThis & { openedUrls: string[] }).openedUrls);
    await expect(link).toBeVisible();
    await link.click();
    let gate = await globalRequestPanel(shell, '.external-url-intent-overlay');
    await expect(gate.locator('.external-url-intent-url')).toHaveText(setupUrl);
    await expect(gate.locator('.external-url-intent-source')).toContainText(' / Claude');
    expect(await openedUrls()).toEqual([]);
    await gate.locator('.agent-perm-option', { hasText: 'Cancel' }).click();
    await modalDismissed(gate);
    expect(await openedUrls()).toEqual([]);
    await link.click();
    gate = await globalRequestPanel(shell, '.external-url-intent-overlay');
    await gate.locator('.agent-perm-option', { hasText: 'Open with default app' }).click();
    await modalDismissed(gate);
    expect(await openedUrls()).toEqual([setupUrl]);
  });

  test.describe('interactive login succeeds', () => {
    test.use({ loginSuccess: true });

    test('clears auth and init overlays and leaves the originating pane usable', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'auth_required');

      const pane = page.locator('.agent-auth-pane:visible');
      await expect(pane).toBeVisible({ timeout: 5_000 });
      await pane.locator('.agent-reset-btn', { hasText: 'Log in' }).click();

      // The fixture completes device login independently of the external URL
      // decision. Dismiss that overlay before sending another composer input.
      const urlPrompt = await globalRequestPanel(shell, '.external-url-intent-overlay');
      await expect(urlPrompt).toBeVisible();
      await urlPrompt.page().keyboard.press('Escape').catch(error => { if (!urlPrompt.page().isClosed()) throw error; });
      await modalDismissed(urlPrompt);

      await expect(page.locator('.agent-auth-pane:visible')).toHaveCount(0, { timeout: 5_000 });
      await expect(page.locator('.agent-conn-overlay')).toHaveCount(0, { timeout: 5_000 });
      const ta = page.locator('.agent-textarea:visible');
      await expect(ta).toBeEnabled();
      await ta.fill('/model');
      // An editable composer may still be waiting on the connection.
      await expect(page.locator('.agent-view:visible').getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
      await ta.press('Enter');
      await expect(ta).toHaveValue('/model');
      await ta.press('Enter');
      await expect(page.locator('.agent-permission:visible')).toContainText('fake-model-after-auth');
    });
  });

  test('manual auth Retry stays phase-silent and publishes fresh capabilities', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'auth_required');

    const pane = page.locator('.agent-auth-pane:visible');
    await expect(pane).toBeVisible({ timeout: 5_000 });
    await pane.locator('.agent-reset-btn', { hasText: 'Retry' }).click();

    await expect(page.locator('.agent-auth-pane:visible')).toHaveCount(0, { timeout: 5_000 });
    await expect(page.locator('.agent-conn-overlay')).toHaveCount(0, { timeout: 5_000 });
    const ta = page.locator('.agent-textarea:visible');
    await expect(ta).toBeEnabled();
    await ta.fill('/model');
    await ta.press('Enter');
    await expect(ta).toHaveValue('/model');
    await ta.press('Enter');
    await expect(page.locator('.agent-permission:visible')).toContainText('fake-model-after-auth');
  });

  test('manual auth Retry recovers from a rejected IPC call', async ({ shelfApp: { app, page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'auth_required');

    const pane = page.locator('.agent-auth-pane:visible');
    const retry = pane.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeEnabled();

    const reason = 'Authentication check is temporarily unavailable.';
    await app.evaluate(({ ipcMain }, { channel, reason }) => {
      const original = (ipcMain as any)._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => new Promise((_resolve, reject) => {
        Object.assign(globalThis, {
          rejectAuthCheck: () => {
            ipcMain.removeHandler(channel);
            ipcMain.handle(channel, original);
            reject(new Error(reason));
          },
        });
      }));
    }, { channel: IPC.AGENT_CHECK_AUTH, reason });

    await retry.click();
    const checking = pane.getByRole('button', { name: 'Checking…', exact: true });
    await expect(checking).toBeDisabled();
    await expect.poll(() => app.evaluate(() => 'rejectAuthCheck' in globalThis)).toBe(true);
    await app.evaluate(() => (globalThis as typeof globalThis & { rejectAuthCheck: () => void }).rejectAuthCheck());

    await expect(pane.getByRole('alert')).toContainText(reason);
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect(pane).toBeHidden();
    await expect(page.locator('.agent-conn-overlay')).toHaveCount(0);
    await sendAgentPrompt(page, 'text:auth retry recovered');
    await expect(page.locator('.agent-messages:visible .agent-msg-reply')).toHaveText('auth retry recovered');
  });

  test('sdk-managed auth Check again stays on the pane while credentials remain invalid', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'auth_required_sdk');

    const pane = page.locator('.agent-auth-pane:visible');
    await expect(pane).toBeVisible({ timeout: 5_000 });
    await expect(pane.locator('.agent-auth-title')).toHaveText('Fake Harness SDK not signed in');
    const checkAgain = pane.locator('.agent-reset-btn', { hasText: 'Check again' });
    await expect(checkAgain).toBeVisible();
    await checkAgain.click();

    await expect(pane).toBeVisible();
    await expect(pane.locator('.agent-auth-error')).toHaveText('Still no valid credentials found.');
  });

  test('sdk-managed auth Log in opens an interactive terminal on the same project', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'auth_required_sdk');

    const pane = page.locator('.agent-auth-pane:visible');
    await expect(pane).toBeVisible({ timeout: 5_000 });
    await expect(pane.locator('.agent-auth-instructions')).toContainText('Open a terminal');
    await pane.locator('.agent-reset-btn', { hasText: 'Log in' }).click();

    await expect(page.locator('.tab-bar .tab')).toHaveCount(3, { timeout: 5_000 });
    await expect(page.locator('.tab-bar .tab.active')).toContainText('Fake Harness Login');
    await expect.poll(() => readActiveTerminalText(page), { timeout: 12_000 })
      .toContain('fake auth login launched');
  });

  test('thinking: renders as a fold_text card', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'thinking:considering options');

    // Thinking maps to fold_text with label "Thinking". Body is collapsed by
    // default. Expand the disclosure by keyboard.
    const card = page.locator('.agent-msg-fold:has(.fold-label:has-text("Thinking")):visible').last();
    await expect(card).toBeVisible({ timeout: 5_000 });
    const header = card.getByRole('button', { name: 'Thinking' });
    await expect(header).toHaveAttribute('aria-expanded', 'false');
    await header.focus();
    await page.keyboard.press('Space');
    await expect(header).toHaveAttribute('aria-expanded', 'true');
    await expect(card.locator('.fold-body-text')).toContainText('considering options');
  });

  test('picker_number: integer-only input flow', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'picker_number');

    const panel = page.locator('.picker-panel:visible');
    await expect(panel).toBeVisible({ timeout: 5_000 });
    // No option list — only the numeric input.
    await expect(panel.locator('.picker-option')).toHaveCount(0);
    // input[type=number] is the rendered control for integer inputType.
    const input = panel.locator('.picker-other-input');
    await expect(input).toHaveAttribute('type', 'number');

    await input.fill('42');
    await panel.locator('.picker-btn-primary').click();

    await expect(page.locator('.agent-messages:visible')).toContainText('picker_answers:["42"]', { timeout: 5_000 });
  });

  test('chain: scenarios run in order and produce all messages', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    // Two text + one tool, separated by a tiny delay. All three should
    // appear and the execution should settle to idle.
    await sendAgentPrompt(page, 'text:hello|delay:30|tool:Read|text:bye');

    const messages = page.locator('.agent-messages:visible');
    await expect(messages).toContainText('hello', { timeout: 5_000 });
    await expect(messages).toContainText('bye');
    await expect(messages.locator('.fold-label', { hasText: 'Read' })).toBeVisible();
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });
  });

  test('unknown prompt: fake-echo fallback renders as text', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    // Anything that doesn't prefix-match a known scenario falls back to
    // an echo so dev-mode pokes still produce visible output.
    await sendAgentPrompt(page, 'totally unknown scenario');

    await expect(page.locator('.agent-messages:visible'))
      .toContainText('fake-echo: totally unknown scenario', { timeout: 5_000 });
  });

  test('error event renders as an error message', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'error:something broke');

    const err = page.locator('.agent-msg-error:visible').last();
    await expect(err).toBeVisible({ timeout: 5_000 });
    await expect(err).toContainText('something broke');
  });

  test('composer grows within its scroll cap without writing an inline height', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const input = page.locator('.agent-textarea:visible');
    await expect(input).toBeEnabled();
    await expect(input).toHaveAttribute('placeholder', 'Ask something...');
    await expect(input).toHaveCSS('height', '24px');

    await input.pressSequentially('draft');
    await expect(input).toHaveCSS('height', '24px');
    await input.press('Shift+Enter');
    await expect(input).toHaveValue('draft\n');
    await expect(input).toHaveCSS('height', '48px');

    await input.fill(Array.from({ length: 12 }, (_, index) => `Draft line ${index + 1}`).join('\n'));
    await expect(input).toHaveCSS('height', '200px');
    expect(await input.evaluate(textarea => textarea.scrollHeight)).toBeGreaterThan(200);
    await input.press('End');
    await expect.poll(() => input.evaluate(textarea => textarea.scrollTop)).toBeGreaterThan(0);

    await input.fill('');
    await expect(input).toHaveCSS('height', '24px');
    expect(await input.evaluate(textarea => textarea.style.height)).toBe('');
  });

  test('composer sends by mouse, queues with Enter and stops by mouse without clearing the draft', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const pane = page.locator('.agent-view:visible');
    const input = pane.locator('textarea.agent-textarea');
    const send = pane.getByRole('button', { name: 'Send', exact: true });
    const stop = pane.getByRole('button', { name: 'Stop', exact: true });
    const measureComposer = () => input.evaluate(textarea => {
      const row = textarea.closest('.agent-input-row')!;
      const area = row.closest('.agent-input-area')!.getBoundingClientRect();
      const action = row.querySelector('.agent-input-action')!.getBoundingClientRect();
      const prompt = row.querySelector('.agent-prompt')!.getBoundingClientRect();
      const input = textarea.getBoundingClientRect();
      return {
        actionTop: action.top - input.top,
        actionBottom: area.bottom - action.bottom,
        actionRight: area.right - action.right,
        inputHeight: input.height,
        promptTop: prompt.top - input.top,
      };
    });
    await expect(input).toBeEnabled();
    await expect(send).toBeDisabled();
    await input.fill('   ');
    await expect(send).toBeDisabled();

    await input.fill('delay:15000|text:must be interrupted');
    const singleLineSend = await measureComposer();
    expect(singleLineSend.actionTop).toBeCloseTo(0);
    expect(singleLineSend.promptTop).toBeCloseTo(0);
    expect(singleLineSend.actionBottom).toBeGreaterThan(0);
    expect(singleLineSend.actionRight).toBeGreaterThan(0);
    await send.click();
    await expect(pane.locator('.agent-loading-text')).toContainText('Esc twice to stop');
    await expect(stop).toBeEnabled();
    expect(await measureComposer()).toEqual(singleLineSend);

    await input.fill('text:queued from Enter');
    await input.press('Enter');
    await expect(pane.locator('.agent-msg-queued')).toContainText('queued from Enter');

    await input.fill('text:keep this draft');
    await input.press('End');
    await input.press('Shift+Enter');
    await input.pressSequentially('second line');
    await expect(input).toHaveValue('text:keep this draft\nsecond line');
    const multiLineStop = await measureComposer();
    await stop.click();
    await expect(pane.locator('.agent-msg-system', { hasText: 'Stopped by user' })).toHaveCount(1);
    await expect(pane.locator('.agent-msg-queued')).toHaveCount(0);
    await expect(input).toHaveValue('text:keep this draft\nsecond line');

    await expect(send).toBeEnabled();
    const multiLineSend = await measureComposer();
    expect(multiLineSend).toEqual(multiLineStop);
    expect(multiLineSend.inputHeight).toBeGreaterThan(singleLineSend.inputHeight);
    expect(multiLineSend.promptTop).toBeCloseTo(0);
    expect(multiLineSend.actionRight).toBeCloseTo(singleLineSend.actionRight);
    expect(multiLineSend.actionBottom).toBeCloseTo(singleLineSend.actionBottom);
    await input.press('Tab');
    await expect(send).not.toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(input).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(pane.locator('.agent-msg-reply').last()).toContainText('keep this draft');
    await expect(input).toHaveValue('');
  });

  test('Escape hint floats above the draft without moving the composer or messages', async ({ shelfApp: { app, page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const pane = page.locator('.agent-view:visible');
    const input = pane.locator('.agent-textarea');
    const hint = pane.locator('.agent-esc-hint');
    const measureLayout = () => pane.evaluate(pane => {
      const box = (selector: string) => pane.querySelector(selector)!.getBoundingClientRect().toJSON();
      return {
        composer: box('.agent-input-area'),
        draft: box('.agent-textarea'),
        messages: box('.agent-messages'),
        status: box('.agent-status-bar'),
      };
    });
    await expect(input).toBeEnabled();
    await input.press('Escape');
    await expect(hint).toHaveCount(0);
    await sendAgentPrompt(page, 'delay:20000|text:waiting for Escape');
    await expect(pane.getByRole('button', { name: 'Stop', exact: true })).toBeEnabled();

    const window = await app.browserWindow(shell);
    for (const { width, draft, lines } of [
      { width: 1000, draft: 'First line', lines: 1 },
      { width: 1000, draft: 'First line\nSecond line', lines: 2 },
      { width: 370, draft: 'One', lines: 1 },
      { width: 370, draft: 'One\nTwo', lines: 2 },
    ]) {
      const actualWidth = await window.evaluate((window, width) => {
        window.setContentSize(width, 700);
        return window.getContentSize()[0];
      }, width);
      await expect.poll(() => shell.evaluate(() => innerWidth)).toBe(actualWidth);
      await input.fill(draft);
      await expect(input).toHaveCSS('height', `${lines * 24}px`);
      const before = await measureLayout();
      await input.press('Escape');
      await expect(hint).toBeVisible();
      const box = (await hint.boundingBox())!;
      expect(await measureLayout()).toEqual(before);
      expect(box.x).toBeCloseTo(before.draft.left);
      expect(box.y + box.height).toBeLessThan(before.composer.top);
      expect(box.x + box.width).toBeLessThanOrEqual(before.composer.right);
      await expect(hint).toBeInViewport({ ratio: 1 });
      await expect(hint.locator('kbd')).toHaveText('Esc');
      await expect(input).toBeFocused();
      expect(await hint.evaluate(hint => {
        const { x, y, width, height } = hint.getBoundingClientRect();
        const underneath = document.elementFromPoint(x + width / 2, y + height / 2);
        return Boolean(underneath?.closest('.agent-messages'));
      })).toBe(true);

      if (width === 370) {
        await input.press('ArrowLeft');
        await expect(hint).toHaveCount(0, { timeout: 500 });
      } else {
        await expect(hint).toHaveCount(0);
      }
      expect(await measureLayout()).toEqual(before);
      await expect(input).toHaveValue(draft);
    }
  });

  test('double-Esc is isolated to the focused Agent pane and rejects repeated keydown', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'delay:20000|text:original execution');
    const agent = page.locator('.agent-view').first();
    const input = agent.locator('.agent-textarea');
    await input.fill('draft in original pane');

    await page.keyboard.press(`${modifier}+Shift+\\`);
    // Creating the split activates its new terminal. Select the Agent as the
    // primary pane so both it and the split terminal are on screen.
    await expect(agent).toBeHidden();
    await page.locator('.tab-bar .tab', { hasText: 'Claude' }).click();
    await expect(agent).toBeVisible();
    // Let the composer finish its deferred autofocus before moving focus.
    await expect(input).toBeFocused();
    const terminalPane = page.locator('.split-pane').filter({ has: page.locator('.xterm') });
    await expect(terminalPane).toBeVisible();
    const terminal = terminalPane.locator('.xterm-helper-textarea');
    await terminal.focus();
    await expect(terminal).toBeFocused();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(agent.locator('.agent-esc-hint')).toHaveCount(0);
    await expect(agent.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

    await page.locator('.tab-bar .tab').first().click();
    await expect(agent).toBeHidden();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.locator('.tab-bar .tab', { hasText: 'Claude' }).click();
    await expect(agent.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

    await expect(input).toBeFocused();
    await agent.locator('.agent-messages').focus();
    await page.keyboard.down('Escape');
    await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');
    await expect(agent.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await expect(agent.locator('.agent-esc-hint')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(agent.locator('.agent-msg-system', { hasText: 'Stopped by user' })).toHaveCount(1);
    await expect(input).toHaveValue('draft in original pane');
  });

  test('Agent reply bounds a local Markdown image and reopens its preview', async ({ shelfApp: { app, page: shell, userDataDir } }, info) => {
    let page = await setupAttachmentProject(shell, userDataDir);
    await app.evaluate(({ ipcMain }, channel) => {
      const handlers: Map<string, (...args: any[]) => unknown> = (ipcMain as any)._invokeHandlers;
      const handler = handlers.get(channel)!;
      (globalThis as any).__replyImageReads = [];
      handlers.set(channel, (...args) => {
        (globalThis as any).__replyImageReads.push(args[2]);
        return handler(...args);
      });
    }, IPC.AGENT_READ_REPLY_IMAGE);
    await openAgentTab(page);
    const directory = path.join(userDataDir, 'attachment-workspace', '.tmp', 'shelf');
    fs.mkdirSync(directory, { recursive: true });
    const imagePath = path.join(directory, 'reply-fixture.png');
    await writeReplyImageFixture(page, imagePath, 1200, 600, 'image/png');
    await writeReplyImageFixture(page, path.join(directory, 'small.jpg'), 42, 30, 'image/jpeg');
    await writeReplyImageFixture(page, path.join(directory, 'tall.jpeg'), 320, 800, 'image/jpeg');
    await page.setViewportSize({ width: 550, height: 680 });
    await sendAgentPrompt(page, [
      `chunk:Product screenshot\n\n![Reply fixture](<${imagePath.replaceAll('\\', '/')}>)`,
      '![Small fixture](.tmp/shelf/small.jpg) ![Tall fixture](.tmp/shelf/tall.jpeg)',
      '```text\nVerification output\n```',
    ].join('\n\n') + '|delay:4500');
    const markdown = () => page.locator('.agent-msg-reply .agent-markdown:visible');
    const image = () => markdown().getByRole('img', { name: 'Reply fixture' });
    const thumbnail = () => markdown().getByRole('button', { name: 'Preview Reply fixture' });
    const dialog = () => page.getByRole('dialog', { name: 'Reply fixture', exact: true });
    const history = () => page.getByRole('region', { name: 'Agent messages' });
    const measure = () => image().evaluate((element: HTMLImageElement) => {
      const history = element.closest('.agent-messages')!;
      const style = getComputedStyle(history);
      const available = history.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const { width, height } = element.getBoundingClientRect();
      return { available, width, height, clientWidth: history.clientWidth, scrollWidth: history.scrollWidth };
    });
    await expect(markdown()).toContainText('Product screenshot');
    await expect(markdown().getByText('Reply fixture', { exact: true })).toBeVisible();
    await expect(image()).toHaveCount(0);
    const reads = () => app.evaluate(() => (globalThis as any).__replyImageReads as string[]);
    expect(await reads()).toEqual([]);
    await expect(image()).toBeVisible({ timeout: 10_000 });
    await expect(image()).toHaveAttribute('src', /^blob:/);
    await expect(thumbnail()).toHaveCSS('cursor', 'zoom-in');
    const wide = await measure();
    expect(wide).toMatchObject({ width: 240 });
    expect(Math.abs(wide.width / 2 - wide.height)).toBeLessThanOrEqual(2);
    expect(wide.scrollWidth).toBe(wide.clientWidth);
    const small = await markdown().getByRole('img', { name: 'Small fixture' }).boundingBox();
    const tall = await markdown().getByRole('img', { name: 'Tall fixture' }).boundingBox();
    expect(small).toMatchObject({ width: 44, height: 32 });
    expect(tall?.height).toBeCloseTo(160, 1);
    expect(Math.abs(tall!.width - 64)).toBeLessThanOrEqual(2);
    await history().evaluate(element => { element.scrollTop = element.scrollHeight; });
    await page.screenshot({ path: info.outputPath('reply-thumbnail.png'), animations: 'disabled' });

    await page.setViewportSize({ width: 430, height: 680 });
    const narrow = await measure();
    expect(narrow.available).toBeLessThan(240);
    expect(narrow.width).toBeLessThanOrEqual(narrow.available);
    expect(narrow.scrollWidth).toBe(narrow.clientWidth);
    expect(Math.abs(narrow.width / 2 - narrow.height)).toBeLessThanOrEqual(2);
    console.log('Reply image dimensions', { wide, narrow });
    await thumbnail().scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('reply-narrow.png'), animations: 'disabled' });

    await page.setViewportSize({ width: 800, height: 680 });
    await thumbnail().click();
    await expect(dialog().getByRole('button', { name: 'Close', exact: true })).toBeFocused();
    const previewImage = dialog().getByRole('img', { name: 'Reply fixture' });
    const fit = (await previewImage.boundingBox())!;
    expect(fit.width).toBeLessThan(1200);
    expect(fit.width / fit.height).toBeCloseTo(2, 1);
    await page.screenshot({ path: info.outputPath('reply-preview-fit.png'), animations: 'disabled' });
    await dialog().getByRole('button', { name: 'Show original size' }).click();
    expect(await previewImage.boundingBox()).toMatchObject({ width: 1200, height: 600 });
    await page.screenshot({ path: info.outputPath('reply-preview-original.png'), animations: 'disabled' });
    await dialog().getByRole('button', { name: 'Fit image' }).click();
    expect(await previewImage.boundingBox()).toMatchObject({ width: fit.width, height: fit.height });
    await page.keyboard.press('Escape');
    await expect(dialog()).toHaveCount(0);
    await expect(thumbnail()).toBeFocused();
    await thumbnail().click();
    await dialog().locator('.link-preview-overlay').click({ position: { x: 4, y: 4 } });
    await expect(dialog()).toHaveCount(0);
    await thumbnail().click();
    await dialog().getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog()).toHaveCount(0);

    const source = await image().getAttribute('src');
    await page.locator('.tab-bar .tab').first().click();
    await page.locator('.tab-bar .tab').last().click();
    await expect(image()).toHaveAttribute('src', source!);
    expect(await reads()).toHaveLength(3);
    await page.locator('.tab-bar .tab.active').click({ button: 'right' });
    await page.locator('.context-menu-item', { hasText: 'Save to Default', exact: true }).click();
    await expect.poll(async () => (await page.evaluate(() => window.shelfApi.project.getAll()))[0].defaultTabs.some(t => t.kind === 'agent')).toBe(true);
    await shell.locator('.sidebar-item').first().click({ button: 'right' });
    await shell.locator('.context-menu-item', { hasText: 'Disconnect', exact: true }).click();
    await expect(shell.locator('.connect-prompt')).toBeVisible();
    page = await connectToProject(shell);
    await page.locator('.tab-bar .tab').last().click();
    await expect(markdown()).toContainText('Product screenshot');
    expect(fs.existsSync(imagePath)).toBe(true);
    await expect(image()).toHaveAttribute('src', /^blob:/);
    await expect(image()).not.toHaveAttribute('src', source!);
    await expect(markdown().getByRole('button', { name: 'Copy code block', exact: true })).toBeAttached();
    await thumbnail().click();
    await expect(dialog()).toBeVisible();
  });

  test('Agent Reply images keep project and Markdown link boundaries', async ({ shelfApp: { app, page: shell, userDataDir } }) => {
    const page = await setupAttachmentProject(shell, userDataDir);
    await app.evaluate(({ ipcMain }, channels) => {
      const handlers: Map<string, (...args: any[]) => unknown> = (ipcMain as any)._invokeHandlers;
      const init = handlers.get(channels.init)!;
      const image = handlers.get(channels.image)!;
      const state = { tabId: '', reads: 0 };
      (globalThis as any).__replyImageFixture = state;
      handlers.set(channels.init, (event, payload) => {
        state.tabId = payload.tabId;
        return init(event, payload);
      });
      handlers.set(channels.image, async (...args) => {
        const result = await image(...args);
        state.reads++;
        return result;
      });
    }, { init: IPC.AGENT_INIT, image: IPC.AGENT_READ_REPLY_IMAGE });
    await openAgentTab(page);
    const project = path.join(userDataDir, 'attachment-workspace');
    const outside = path.join(userDataDir, 'outside.png');
    await writeReplyImageFixture(page, path.join(project, 'valid.png'), 80, 40, 'image/png');
    fs.copyFileSync(path.join(project, 'valid.png'), outside);
    fs.copyFileSync(outside, path.join(project, 'unsupported.webp'));
    fs.writeFileSync(path.join(project, 'forged.png'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    fs.writeFileSync(path.join(project, 'preview.md'), '# Linked document');
    if (process.platform !== 'win32') fs.symlinkSync(outside, path.join(project, 'alias.png'));
    const blocked = [
      ['Outside absolute', `<${outside.replaceAll('\\', '/')}>`],
      ['Outside encoded', '%2e%2e%2foutside.png'],
      ['Double encoded', '%252e%252e/outside.png'],
      ['Remote pixel', 'https://example.invalid/pixel.png'],
      ['Unsupported', 'unsupported.webp'],
      ['Missing', 'missing.png'],
      ['Forged', 'forged.png'],
      ...(process.platform !== 'win32' ? [['Alias', 'alias.png']] : []),
    ];
    const network: string[] = [];
    page.on('request', request => { if (request.url().includes('example.invalid')) network.push(request.url()); });
    await sendAgentPrompt(page, [
      ...blocked.map(([alt, url]) => `![${alt}](${url})`),
      '<img src="https://example.invalid/raw.png">',
      '[![Linked image](valid.png)](preview.md)',
      '![Standalone image](valid.png)',
    ].join('\n\n').replace(/^/, 'text:'));
    const markdown = page.locator('.agent-msg-reply .agent-markdown');
    const link = markdown.getByRole('link', { name: 'Linked image' });
    await expect(link.getByRole('img')).toHaveAttribute('src', /^blob:/);
    await expect(markdown.getByRole('button', { name: 'Preview Standalone image' })).toBeVisible();
    for (const [alt] of blocked) await expect(markdown.getByText(alt, { exact: true })).toBeVisible();
    await expect.poll(() => app.evaluate(() => (globalThis as any).__replyImageFixture.reads)).toBeGreaterThanOrEqual(blocked.length + 1);
    await expect(markdown.getByRole('img')).toHaveCount(2);
    expect(network).toEqual([]);
    expect(await page.evaluate(() => window.shelfApi.agent.readReplyImage('unregistered-view', 'valid.png'))).toBeNull();
    await link.click();
    const preview = page.getByRole('dialog', { name: 'Link preview' });
    await expect(preview).toContainText('Linked document');
    await page.keyboard.press('Escape');
    await expect(link).toBeFocused();

    await (await projectContents(app, page)).evaluate((target, channel) => {
      target.send(channel, (globalThis as any).__replyImageFixture.tabId, {
        type: 'fold_markdown', msgId: 'reply-image-tool-fixture', label: 'Details',
        body: { content: '![Tool alt](valid.png)' },
      });
    }, IPC.AGENT_MESSAGE);
    const tool = page.locator('.agent-msg-fold').filter({ hasText: 'Details' });
    await expect(tool.getByText('Tool alt')).toBeVisible();
    await expect(tool.getByRole('img')).toHaveCount(0);
  });

  test('Agent Markdown file preview restores link focus with the opening input modality', async ({ shelfApp: { page: shell, userDataDir } }) => {
    const page = await setupAttachmentProject(shell, userDataDir);
    fs.writeFileSync(path.join(userDataDir, 'attachment-workspace', 'preview.md'), '# Preview fixture');
    await openAgentTab(page);
    await sendAgentPrompt(page, `text:${markdownPreview}`);
    const markdown = page.locator('.agent-msg-reply .agent-markdown');
    await expectSafeMarkdown(markdown);
    const link = markdown.getByRole('link', { name: 'Preview file' });
    const preview = page.getByRole('dialog', { name: 'Link preview' });
    const close = preview.getByRole('button', { name: 'Close' });

    await link.click();
    await expect(preview).toContainText('Preview fixture');
    await close.click();
    await expect(preview).toHaveCount(0);
    await expect(link).toBeFocused();
    await expect(link).toHaveCSS('outline-style', 'none');

    await link.click();
    await expect(preview).toContainText('Preview fixture');
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    await expect(link).toBeFocused();
    await expect(link).toHaveCSS('outline-style', 'none');

    // Ordinary Tab keeps focus in the workspace while switching to keyboard input.
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();
    await expect(link).toHaveCSS('outline-style', 'solid');
    await expect(link).toHaveCSS('outline-width', '2px');
    await page.keyboard.press('Enter');
    await expect(preview).toContainText('Preview fixture');
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    await expect(link).toBeFocused();
    await expect(link).toHaveCSS('outline-style', 'solid');
    await expect(link).toHaveCSS('outline-width', '2px');
  });

  test('closing menus, a dialog, or a link preview does not arm or complete Stop', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'text:[preview link](mailto:agent@example.invalid)');
    const pane = page.locator('.agent-view:visible');
    const link = pane.locator('.agent-msg-reply').getByText('preview link');
    await expect(link).toBeVisible();
    await sendAgentPrompt(page, 'delay:20000|text:must be interrupted');
    const input = pane.locator('.agent-textarea');
    const hint = pane.locator('.agent-esc-hint');
    await input.fill('/alpha');
    const slashMenu = pane.locator('.agent-slash-menu');
    await expect(slashMenu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(slashMenu).toBeHidden();
    await expect(input).toHaveValue('/alpha');
    await expect(hint).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(hint).toBeVisible();

    await page.locator('.tab-add').click({ button: 'right' });
    await expect(page.locator('.context-menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.context-menu')).toBeHidden();
    await expect(hint).toHaveCount(0);

    await shell.locator('.sidebar-btn', { hasText: '+' }).click();
    const picker = shell.locator('.folder-picker-overlay');
    await expect(picker).toBeVisible();
    await shell.keyboard.press('Escape');
    await modalDismissed(picker);
    await expect(hint).toHaveCount(0);

    await link.click();
    const preview = page.getByRole('dialog', { name: 'Link preview' });
    await expect(preview).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(preview).toBeHidden();
    await expect(hint).toHaveCount(0);
    await pane.locator('.agent-messages').focus();
    await page.keyboard.press('Escape');
    await expect(hint).toBeVisible();
    await expect(pane.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(pane.locator('.agent-msg-system', { hasText: 'Stopped by user' })).toHaveCount(1);
    await expect(input).toHaveValue('/alpha');
  });

  for (const kind of ['permission', 'picker'] as const) {
    test(`Agent decision focus isolates ${kind} from hidden tabs, split panes and its composer`, async ({ shelfApp: { app, page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'text:[decision preview](mailto:agent@example.invalid)');
      const agent = page.locator('.agent-view');
      const previewLink = agent.getByText('decision preview', { exact: true });
      await expect(previewLink).toBeVisible();
      const composer = agent.locator('.agent-textarea');
      const agentTab = page.locator('.tab-bar .tab', { hasText: 'Claude' });
      const panel = agent.locator(kind === 'picker' ? '.picker-panel' : '.agent-permission');
      const channel = kind === 'picker' ? IPC.AGENT_RESOLVE_PICKER : IPC.AGENT_RESOLVE_PERMISSION;
      await app.evaluate(({ ipcMain }, { channel, ptyInput }) => {
        const handlers = (ipcMain as any)._invokeHandlers;
        const original = handlers.get(channel);
        const state = globalThis as typeof globalThis & { decisionProbe: { submissions: number; enterTabs: string[] } };
        state.decisionProbe = { submissions: 0, enterTabs: [] };
        ipcMain.on(ptyInput, (_event, { tabId, data }: { tabId: string; data: string }) => {
          if (data === '\r') state.decisionProbe.enterTabs.push(tabId);
        });
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, ...args) => {
          state.decisionProbe.submissions++;
          return original(event, ...args);
        });
      }, { channel, ptyInput: IPC.PTY_INPUT });
      const probe = () => app.evaluate(() =>
        (globalThis as typeof globalThis & { decisionProbe: { submissions: number; enterTabs: string[] } }).decisionProbe);

      await expect(composer).toBeEnabled();
      await page.keyboard.press(`${modifier}+Shift+\\`);
      await expect(agent).toBeHidden();
      await agentTab.click();
      await expect(composer).toBeFocused();
      const terminal = page.locator('.split-pane .xterm-helper-textarea');
      const request = kind === 'picker' ? 'picker_combo' : 'permission:FocusCheck';
      await composer.fill(`delay:2000|${request}`);
      await composer.press('Enter');
      await terminal.focus();
      await expect(panel).toBeVisible();
      await expect(terminal).toBeFocused();

      if (kind === 'picker') {
        // Prime a complete answer so an out-of-scope Enter could submit it.
        await panel.getByText('A', { exact: true }).click();
        await expect(panel.getByRole('button', { name: 'Submit' })).toBeEnabled();
        await terminal.focus();
      }
      await page.keyboard.press('Enter');
      await expect.poll(async () => new Set((await probe()).enterTabs).size).toBe(1);
      await expect(panel).toBeVisible();
      expect((await probe()).submissions).toBe(0);

      await page.locator('.tab-bar .tab').first().click();
      await expect(panel).toBeHidden();
      const foregroundTerminal = page.locator('.xterm:visible .xterm-helper-textarea').first();
      await foregroundTerminal.focus();
      await expect(foregroundTerminal).toBeFocused();
      await page.keyboard.press('Enter');
      await expect.poll(async () => new Set((await probe()).enterTabs).size).toBe(2);
      expect((await probe()).submissions).toBe(0);

      await agentTab.click();
      await expect(panel).toBeVisible();
      await expect(composer).toBeFocused();
      await composer.fill('text:queued while decision pending');
      await page.keyboard.press('Enter');
      expect(await probe()).toMatchObject({ submissions: 0 });
      await expect(agent.locator('.agent-msg-queued')).toContainText('queued while decision pending');
      await expect(panel).toBeVisible();

      if (kind === 'picker') {
        await panel.locator('.picker-question').click();
        await expect(panel).toBeFocused();
      } else {
        await panel.focus();
        await expect(panel).toBeFocused();
      }
      for (const key of ['ArrowDown', 'Enter', 'Escape']) {
        await panel.dispatchEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true });
      }
      await expect(panel).toBeVisible();
      expect((await probe()).submissions).toBe(0);
      const cursor = panel.locator(kind === 'picker' ? '.picker-option.focused' : '.agent-perm-option.selected');
      await expect(cursor).toContainText(kind === 'picker' ? 'A' : 'Allow once');
      if (kind === 'picker') await panel.locator('.picker-other-input').focus();
      await page.keyboard.press('ArrowDown');
      await expect(panel).toBeFocused();
      await expect(cursor).toContainText(kind === 'picker' ? 'B' : 'Allow for session');
      await previewLink.click();
      const preview = page.getByRole('dialog', { name: 'Link preview' });
      await expect(preview.getByRole('button', { name: 'Close' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(preview).toBeHidden();
      await expect(panel).toBeVisible();
      await expect(cursor).toContainText(kind === 'picker' ? 'B' : 'Allow for session');
      if (kind === 'picker') await expect(panel.getByRole('button', { name: 'Submit' })).toBeEnabled();
      expect((await probe()).submissions).toBe(0);
      const hint = agent.locator('.agent-esc-hint');
      await expect(hint).toHaveCount(0);
      await agent.locator('.agent-messages').focus();
      await page.keyboard.press('Escape');
      await expect(hint).toBeVisible();
      await expect(agent.locator('.agent-msg-system', { hasText: 'Stopped by user' })).toHaveCount(0);
      await panel.focus();
      if (kind === 'picker') await page.keyboard.press('Space');
      await page.keyboard.press('Enter');
      await expect(panel).toHaveCount(0);
      await expect(agent.locator('.agent-messages')).toContainText(
        kind === 'picker' ? 'picker_answers:["B"]' : 'permission allowed: FocusCheck',
      );
      expect((await probe()).submissions).toBe(1);

      // A second request arrives with the Agent tab already hidden.
      await expect(agent.locator('.agent-messages')).toContainText('queued while decision pending');
      await composer.fill(`delay:2000|${request}`);
      await composer.press('Enter');
      await page.locator('.tab-bar .tab').first().click();
      await expect(foregroundTerminal).toBeFocused();
      await expect(panel).toBeAttached();
      await expect(panel).toBeHidden();
      await expect(foregroundTerminal).toBeFocused();
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await probe()).enterTabs).toHaveLength(3);
      expect((await probe()).submissions).toBe(1);
      await agentTab.click();
      await expect(panel).toBeVisible();
    });
  }

  test('stop via double-Esc cancels mid-execution picker', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    // delay:5000 keeps the execution open in case picker resolves fast on its own;
    // we hit Esc to abort once the panel is visible.
    await sendAgentPrompt(page, 'picker_single|delay:5000');

    const panel = page.locator('.picker-panel:visible');
    await expect(panel).toBeVisible({ timeout: 5_000 });

    // Esc dismisses the focused picker (cancelled payload echoed back).
    await panel.locator('.picker-question').click();
    await page.keyboard.press('Escape');
    await expect(panel).not.toBeVisible({ timeout: 3_000 });
    await expect(page.locator('.agent-esc-hint:visible')).toHaveCount(0);

    // Then the execution is still running due to `delay:5000` — second Esc twice
    // hits the stop affordance ("Press Esc again to stop").
    await page.locator('.agent-textarea:visible').focus();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // Status returns to idle after stop().
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });
  });

  test('Copilot can send another message after stopping a live prompt', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await page.locator('.tab-add').click({ button: 'right' });
    await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Copilot', exact: true }).click();
    await expect(page.locator('.agent-view:visible')).toBeVisible({ timeout: 5_000 });
    await sendAgentPrompt(page, 'delay:10000|text:cancelled-copilot-response');
    await expect(page.locator('.agent-loading')).toBeVisible({ timeout: 5_000 });
    await page.locator('.agent-textarea:visible').focus();
    const stopMessage = 'Stopped by user';
    const notice = page.locator('.agent-msg-system:visible').filter({ hasText: stopMessage });
    await page.keyboard.press('Escape');
    await expect(notice).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });
    await expect(notice).toHaveCount(1);
    await expect.poll(async () => (await storedAgentMessages(page)).filter(
      row => row.type === 'system' && row.content === stopMessage,
    ).length, { timeout: 15000 }).toBe(1);
    await sendAgentPrompt(page, 'text:copilot-continued-after-stop');
    await expect(page.locator('.agent-messages:visible')).toContainText('copilot-continued-after-stop');
    await expect(page.locator('.agent-msg-reply:visible', { hasText: 'cancelled-copilot-response' })).toHaveCount(0);
  });

  test('Copilot double-Esc stops late work even after the prompt reports idle', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await page.locator('.tab-add').click({ button: 'right' });
    await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Copilot', exact: true }).click();
    await expect(page.locator('.agent-view:visible')).toBeVisible({ timeout: 5_000 });

    await sendAgentPrompt(page, 'late_chunk:1500:must-not-arrive');
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });
    await page.locator('.agent-textarea:visible').focus();
    await page.keyboard.press('Escape');
    await expect(page.locator('.agent-esc-hint:visible')).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page.waitForTimeout(2_000);
    await expect(page.locator('.agent-msg-reply:visible', { hasText: 'must-not-arrive' })).toHaveCount(0);
    await expect(page.locator('.agent-msg-system:visible', { hasText: 'Stopped by user' })).toHaveCount(0);
  });

  test('typing between Escape presses does not stop idle Copilot work', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await page.locator('.tab-add').click({ button: 'right' });
    await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Copilot', exact: true }).click();
    await expect(page.locator('.agent-view:visible')).toBeVisible({ timeout: 5_000 });

    await sendAgentPrompt(page, 'late_chunk:1500:copilot-still-running');
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });
    const input = page.locator('.agent-textarea:visible');
    await input.focus();
    await page.keyboard.press('Escape');
    await input.pressSequentially('draft text');
    await page.keyboard.press('Escape');

    await expect(page.locator('.agent-msg-reply:visible', { hasText: 'copilot-still-running' })).toBeVisible({ timeout: 3_000 });
    await expect(input).toHaveValue('draft text');
  });

  test('Codex double-Esc stops late work even after the turn reports idle', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await page.locator('.tab-add').click({ button: 'right' });
    await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Codex', exact: true }).click();
    await expect(page.locator('.agent-view:visible')).toBeVisible({ timeout: 5_000 });

    await sendAgentPrompt(page, 'late_chunk:1500:codex-must-not-arrive');
    await expect(page.locator('.agent-status-label:visible')).toHaveText('idle', { timeout: 5_000 });
    await page.locator('.agent-textarea:visible').focus();
    await page.keyboard.press('Escape');
    await expect(page.locator('.agent-esc-hint:visible')).toHaveCount(0);
    await page.keyboard.press('Escape');

    await page.waitForTimeout(2_000);
    await expect(page.locator('.agent-msg-reply:visible', { hasText: 'codex-must-not-arrive' })).toHaveCount(0);
    await expect(page.locator('.agent-msg-system:visible', { hasText: 'Stopped by user' })).toHaveCount(0);
  });

  test.describe('queued messages', () => {
    // Remote queue removal is authoritative. Holding the real cancel IPC lets
    // us verify the renderer never discards the only copy while it is pending.
    test('retains the queued chip until remote cancellation is confirmed', async ({ shelfApp: { app, page: shell } }) => {
      const page = await setupProject(shell); await openAgentTab(page);
      await app.evaluate(({ ipcMain }, channel) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, payload) => new Promise(resolve => {
          (globalThis as any).__releaseQueueCancel = async () => resolve(await original(event, payload));
        }));
      }, IPC.AGENT_CANCEL_QUEUED);
      await sendAgentPrompt(page, 'delay:10000|text:holding work');
      await sendAgentPrompt(page, 'text:cancel only after confirmation');
      const queued = page.locator('.agent-msg-queued');
      await expect(queued).toHaveCount(1);
      await queued.locator('.agent-queued-cancel').click();
      await expect(queued).toContainText('cancelling');
      await expect(queued.locator('.agent-queued-cancel')).toBeDisabled();
      await expect(queued).toContainText('cancel only after confirmation');
      await app.evaluate(async () => (globalThis as any).__releaseQueueCancel());
      await expect(queued).toHaveCount(0);
      await expect(page.locator('.agent-msg-user:not(.agent-msg-queued)', { hasText: 'cancel only after confirmation' })).toHaveCount(0);
    });

    test('keeps consecutive queued messages compact', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, 'delay:25000|text:holding work');
      await sendAgentPrompt(page, 'text:first queued message');
      await sendAgentPrompt(page, 'text:second queued message');

      const queued = page.locator('.agent-msg-queued');
      await expect(queued).toHaveCount(2);
      await expect(queued.last()).toHaveCSS('margin-top', '0px');
    });

    test('keeps one persisted user row when queued work starts before cancellation reaches the queue', async ({ shelfApp: { app, page: shell } }) => {
      const page = await setupProject(shell); await openAgentTab(page);
      await app.evaluate(({ ipcMain }, channel) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, payload) => new Promise(resolve => {
          (globalThis as any).__releaseQueueCancel = async () => {
            const result = await original(event, payload);
            (globalThis as any).__queueCancelResult = result;
            resolve(result);
          };
        }));
      }, IPC.AGENT_CANCEL_QUEUED);
      await sendAgentPrompt(page, 'delay:3000|text:first work finished');
      const content = 'text:race work started|delay:8000';
      await sendAgentPrompt(page, content);
      const queued = page.locator('.agent-msg-queued');
      await expect(queued).toHaveCount(1);
      await queued.locator('.agent-queued-cancel').click();
      await expect(queued).toContainText('cancelling');
      const row = page.locator('.agent-msg-user:not(.agent-msg-queued)', { hasText: content });
      await expect(row).toHaveCount(1, { timeout: 10000 });
      await app.evaluate(async () => (globalThis as any).__releaseQueueCancel());
      expect(await app.evaluate(() => (globalThis as any).__queueCancelResult)).toEqual({ status: 'running' });
      await expect(row).toHaveCount(1);
      await expect.poll(async () => (await storedAgentMessages(page)).filter(m => m.type === 'user' && m.content === content).length, { timeout: 15000 }).toBe(1);
    });

    test('shows cancellation failure without deleting the queued input and allows explicit retry', async ({ shelfApp: { app, page: shell } }) => {
      const page = await setupProject(shell); await openAgentTab(page);
      await app.evaluate(({ ipcMain }, channel) => {
        const original = (ipcMain as any)._invokeHandlers.get(channel);
        let first = true;
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, payload) => {
          if (first) { first = false; throw new Error('test cancellation connection failure'); }
          return original(event, payload);
        });
      }, IPC.AGENT_CANCEL_QUEUED);
      await sendAgentPrompt(page, 'delay:10000|text:holding work');
      await sendAgentPrompt(page, 'text:retain on cancellation error');
      const queued = page.locator('.agent-msg-queued');
      await expect(queued).toHaveCount(1);
      await queued.locator('.agent-queued-cancel').click();
      await expect(page.locator('.agent-messages:visible')).toContainText('Queue cancellation was not confirmed');
      await expect(queued).toContainText('retain on cancellation error');
      await expect(queued.locator('.agent-queued-cancel')).toBeEnabled();
      await queued.locator('.agent-queued-cancel').click();
      await expect(queued).toHaveCount(0);
    });

    // Messages submitted while a execution streams are EAGER-sent (each with a
    // clientMsgId) and queued by agent-server, which serializes them one execution at
    // a time and emits a queue snapshot the renderer mirrors as chips. This e2e
    // covers the WIRING a unit test can't: every queued send actually drains
    // through IPC → agent-server → provider and runs in order.
    // The reconcile + queue logic itself is unit-tested deterministically
    // (queue-reconcile.test.ts, send-queue.test.ts).
    //
    // We deliberately DON'T assert the transient `.agent-msg-queued` count
    // (2→1→0): that intermediate state is timing-sensitive and was flaky on slow
    // e2e hosts (e.g. WSL2) for no added coverage. Asserting the final outcome
    // (all three ran, queue drained) is robust.
    test('queued messages all flush through and run', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);

      // T1 holds the execution open so T2/T3 are submitted while streaming → enqueued.
      await sendAgentPrompt(page, 'delay:1500|text:T1');
      await expect(page.locator('.agent-loading')).toBeVisible({ timeout: 5_000 });
      await sendAgentPrompt(page, 'delay:300|text:T2');
      await sendAgentPrompt(page, 'delay:300|text:T3');

      // All three executions flush through the queue and produce their output, and the
      // queue ends empty.
      const messages = page.locator('.agent-messages:visible');
      await expect(messages).toContainText('T1', { timeout: 10_000 });
      await expect(messages).toContainText('T2', { timeout: 10_000 });
      await expect(messages).toContainText('T3', { timeout: 10_000 });
      await expect(page.locator('.agent-msg-queued')).toHaveCount(0, { timeout: 10_000 });
    });

    // Regression: cancelling a QUEUED send must not disturb the RUNNING execution's
    // status. agent-server emits a bare `idle` on the cancelled send's executionId
    // (to release its per-execution generator); that per-execution idle must NOT flip the
    // tab-wide streaming flag to idle while a foreground execution is still running
    // (session idle is owned by main's activeExecutions, emitted only when the LAST
    // execution ends). Before the fix, cancelling the chip cleared the spinner mid-run.
    test('cancelling a queued send leaves the running execution streaming', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);

      // T1 holds the execution open (long delay, no text yet → spinner stays up).
      await sendAgentPrompt(page, 'delay:4000|text:T1');
      await expect(page.locator('.agent-loading')).toBeVisible({ timeout: 5_000 });

      // T2 is submitted while T1 streams → enqueued as a chip.
      await sendAgentPrompt(page, 'text:T2');
      const queued = page.locator('.agent-msg-queued');
      await expect(queued).toHaveCount(1, { timeout: 5_000 });

      // Cancel the queued chip. Its terminateExecution idle must not clear the spinner.
      await queued.locator('.agent-queued-cancel').click();
      await expect(queued).toHaveCount(0, { timeout: 5_000 });

      // The running execution (T1) is still going: spinner stays visible. Wait past the
      // cancel's IPC round-trip so the (previously bug-inducing) idle has arrived.
      await expect(page.locator('.agent-loading')).toBeVisible();
      await page.waitForTimeout(1000);
      await expect(page.locator('.agent-loading')).toBeVisible();

      // T1 still completes normally; T2 was cancelled and never runs.
      const messages = page.locator('.agent-messages:visible');
      await expect(messages).toContainText('T1', { timeout: 10_000 });
      await expect(page.locator('.agent-loading')).toHaveCount(0, { timeout: 5_000 });
      await expect(messages).not.toContainText('T2');
    });
  });

  // Agent tabs are plain DOM (no xterm SearchAddon), so the SearchBar routes
  // through Chromium's native findInPage via IPC and shows a match counter.
  // Covers the wiring a unit test can't reach: SearchBar → window:find →
  // main forwarder → window:find-result → counter render.
  //
  // The search input binds the main forwarder. Repeat the same find on the
  // main window WebContents to get Chromium's result with the native window hidden.
  test.describe('in-page search', () => {
    const emit = async (app: import('@playwright/test').ElectronApplication, page: Page, text: string) => {
      await (await projectContents(app, page)).evaluate((contents, query) => contents.findInPage(query), text);
    };

    test('finds conversation text and shows a match count', async ({ shelfApp: { app, page: shell } }, testInfo) => {
      await selectTheme(shell, 'catppuccin-mocha');
      const page = await setupProject(shell);
      await openAgentTab(page);
      // 'zumwaltberry' renders in the DOM (user echo bubble + agent reply).
      await sendAgentPrompt(page, 'text:zumwaltberry');
      await expect(page.locator('.agent-messages:visible')).toContainText('zumwaltberry', { timeout: 5_000 });

      // mod+f opens the find bar (default 'search' keybinding).
      await page.keyboard.press(`${modifier}+f`);
      const bar = page.locator('.search-bar');
      await expect(bar).toBeVisible({ timeout: 3_000 });
      const input = bar.getByPlaceholder('Search...');
      await expect(input).toBeFocused();
      await expect(input).toHaveValue('');
      await expect(input).toHaveCSS('outline-style', 'none');
      await page.screenshot({ path: testInfo.outputPath('agent-search-empty-focused.png') });

      // Type → routes through findInPage IPC (agent tab, no xterm addon) and
      // binds the main forwarder. Then nudge the emission.
      await input.fill('zumwaltberry');
      await emit(app, page, 'zumwaltberry');
      // Counter shows "<active>/<total>" with a non-zero total — proves the full
      // relay: SearchBar → window:find → main forwarder → window:find-result →
      // counter render.
      await expect(page.locator('.search-count')).toHaveText(/^\d+\/[1-9]\d*$/, { timeout: 5_000 });

      // Close button hides the bar (× avoids depending on input focus, which
      // the find-nudge above moves).
      await bar.locator('.search-btn', { hasText: '×' }).click();
      await expect(bar).not.toBeVisible({ timeout: 3_000 });
    });
  });

  // /mcp and /skills are interactive-TUI-only in the real CLIs (not SDK-
  // dispatchable), so the provider intercepts them and prints a read-only
  // fold_markdown card from normalized data. The fake provider mirrors this with
  // canned data. Covers the slash → intercept → card wiring (the format itself
  // is unit-tested in loaded-context.test.ts).
  test.describe('loaded MCP / skills listings', () => {
    // Rendered as a plain agent reply (full-width markdown table), NOT a fold
    // card — so the result is a `<table>` directly in the timeline.
    test('/mcp prints a full-width table of MCP servers + status', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, '/mcp');
      const table = page.locator('.agent-messages:visible table').last();
      await expect(table).toBeVisible({ timeout: 5_000 });
      await expect(table).toContainText('fake-fs');
      await expect(table).toContainText('connected');
      await expect(table).toContainText('fake-db');
      await expect(table).toContainText('down'); // failed server's error
      // Not wrapped in a fold/tool card.
      await expect(page.locator('.agent-msg-fold:has(.fold-label:has-text("/mcp"))')).toHaveCount(0);
    });

    test('/skills prints a full-width table of skills + source', async ({ shelfApp: { page: shell } }) => {
      const page = await setupProject(shell);
      await openAgentTab(page);
      await sendAgentPrompt(page, '/skills');
      const table = page.locator('.agent-messages:visible table').last();
      await expect(table).toBeVisible({ timeout: 5_000 });
      await expect(table).toContainText('fake-skill');
      await expect(table).toContainText('app'); // normalized source tag
    });
  });

  // Long slash lists (e.g. ACP's 32 commands) overflow the menu's max-height
  // scroll. The dropdown must render ALL matches (not a hard cap) and keep the
  // keyboard-selected row scrolled into view. See SlashMenu.
  test('slash menu renders all commands and scrolls the selection into view', async ({ shelfApp: { page: shell } }) => {
    const page = await setupProject(shell);
    await openAgentTab(page);
    const ta = page.locator('.agent-textarea:visible');
    await ta.click();
    await ta.type('/');

    const menu = page.locator('.agent-slash-menu:visible');
    await expect(menu).toBeVisible();
    const items = menu.locator('.agent-slash-item');
    const count = await items.count();
    // Regression: the old `.slice(0, 10)` capped rendering — a long list must
    // render every entry so the tail is reachable at all.
    expect(count).toBeGreaterThan(10);

    // Arrow to the LAST entry — past the visible fold. (Order is provider list +
    // renderer-local commands, so don't assume which name is last — assert by
    // position instead.)
    for (let i = 0; i < count - 1; i++) await ta.press('ArrowDown');
    await expect(items.last()).toHaveClass(/agent-slash-item-selected/);
    // Regression: without scroll-into-view the menu stays at scrollTop 0 and the
    // selected tail row is clipped out of the scroll viewport.
    const scrollTop = await menu.evaluate((el) => el.scrollTop);
    expect(scrollTop).toBeGreaterThan(0);
  });
});

for (const kind of ['slash', 'mention'] as const) {
  test(`Agent ${kind} completion floats over history without moving it`, async ({ shelfApp: { app, page: shell, userDataDir } }, testInfo) => {
    const page = await setupAttachmentProject(shell, userDataDir);
    if (kind === 'mention') {
      const workspace = path.join(userDataDir, 'attachment-workspace');
      for (let i = 0; i < 16; i++) {
        const area = path.join(workspace, `area-${String(i).padStart(2, '0')}`);
        const directory = i === 0 ? area : path.join(area, 'long-nested-directory-for-the-completion-fixture');
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, 'completion.txt'), '');
      }
    }
    await openAgentTab(page);
    const pane = page.locator('.agent-view:visible');
    const input = pane.locator('.agent-textarea');
    const history = pane.locator('.agent-messages');
    const menu = pane.locator('.agent-slash-menu');
    const items = menu.locator('.agent-slash-item');
    const trigger = kind === 'mention' ? '@' : '/';
    const filter = kind === 'mention' ? '@area-00/' : '/review';
    const measure = () => pane.evaluate(element => {
      const box = (selector: string) => element.querySelector(selector)!.getBoundingClientRect().toJSON();
      return {
        area: box('.agent-input-area'),
        row: box('.agent-input-row'),
        history: box('.agent-messages'),
        status: box('.agent-status-bar'),
        scrollTop: element.querySelector('.agent-messages')!.scrollTop,
      };
    });

    const reply = Array.from({ length: 45 }, (_, i) => `History line ${i + 1}`).join('\n\n');
    await sendAgentPrompt(page, `text:${reply}`);
    await expect(history.locator('.agent-msg-reply')).toContainText('History line 45');
    const window = await app.browserWindow(shell);
    for (const [width, height] of [[1000, 700], [480, 255]]) {
      const size = await window.evaluate((win, [w, h]) => {
        win.setContentSize(w, h);
        return win.getContentSize();
      }, [width, height]);
      await expect.poll(() => shell.evaluate(() => [innerWidth, innerHeight])).toEqual(size);
      await input.fill('draft');
      await history.evaluate(element => { element.scrollTop = 55; });
      const before = await measure();
      expect(before.scrollTop).toBe(55);
      await input.fill(trigger);
      await expect(menu).toBeVisible();
      expect(await measure()).toEqual(before);

      const listBox = (await menu.boundingBox())!;
      expect(listBox.x).toBeCloseTo(before.row.left);
      expect(listBox.y).toBeGreaterThanOrEqual(before.history.top);
      expect(listBox.y + listBox.height).toBeLessThanOrEqual(before.history.bottom);
      expect(listBox.x + listBox.width).toBeLessThanOrEqual(before.row.right);
      const rowHeight = (await items.first().boundingBox())!.height;
      expect(listBox.height).toBeLessThanOrEqual(rowHeight * 5 + 10);
      if (height === 255) expect(listBox.height).toBeLessThan(rowHeight * 5);
      expect(await menu.evaluate(el => el.scrollWidth)).toBe(await menu.evaluate(el => el.clientWidth));
      if (kind === 'mention') {
        expect(await items.nth(1).locator('.agent-slash-name').evaluate(el => el.scrollWidth)).toBe(
          await items.nth(1).locator('.agent-slash-name').evaluate(el => el.clientWidth),
        );
      }
      await expect(items.first()).toBeInViewport({ ratio: 1 });
      await pane.screenshot({ path: testInfo.outputPath(`${kind}-${width}.png`) });

      const count = await items.count();
      expect(count).toBeGreaterThan(10);
      for (let i = 1; i < count; i++) await input.press('ArrowDown');
      await expect(items.last()).toHaveClass(/agent-slash-item-selected/);
      await expect(items.last()).toBeInViewport({ ratio: 1 });
      expect(await menu.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      expect(await measure()).toEqual(before);

      await input.fill(filter);
      await expect(items).toHaveCount(kind === 'mention' ? 1 : 2);
      await expect(items.first()).toBeInViewport({ ratio: 1 });
      expect(await measure()).toEqual(before);
      await input.press('Escape');
      await expect(menu).toBeHidden();
      await expect(input).toHaveValue(filter);
      await expect(input).toBeFocused();
      expect(await measure()).toEqual(before);

      await input.fill(trigger);
      await expect(items).toHaveCount(count);
      await items.first().click();
      await expect(menu).toBeHidden();
      await expect(input).toBeFocused();
      await expect(input).toHaveValue(kind === 'mention'
        ? '@area-00/completion.txt '
        : /^\/\S+ $/);
      expect(await measure()).toEqual(before);
    }
  });
}

test('exact native slash completion waits for a fresh Enter to send', async ({ shelfApp: { app, page: shell } }) => {
  const page = await setupProject(shell);
  await openAgentTab(page);
  const input = page.locator('.agent-textarea:visible');
  const menu = page.locator('.agent-slash-menu:visible');
  const selected = menu.locator('.agent-slash-item-selected .agent-slash-name');
  await app.evaluate(({ ipcMain }, channel) => {
    const original = Reflect.get(ipcMain, '_invokeHandlers').get(channel);
    const sends: string[] = [];
    Object.assign(globalThis, { composerSends: sends });
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (event, payload) => {
      sends.push(payload.inputMessage.content);
      return original(event, payload);
    });
  }, IPC.AGENT_SEND);
  const sends = () => app.evaluate(() => Reflect.get(globalThis, 'composerSends'));

  await input.fill('/review');
  await expect(menu.locator('.agent-slash-name')).toHaveText(['/review-pr', '/review']);
  await expect(selected).toHaveText('/review');
  await input.press('ArrowUp');
  await expect(selected).toHaveText('/review-pr');
  await input.press('Tab');
  await expect(input).toHaveValue('/review-pr ');
  await expect(input).toBeFocused();
  await expect(menu).toBeHidden();
  expect(await sends()).toEqual([]);
  await input.pressSequentially('123');
  await input.press('Enter');
  await expect.poll(sends).toEqual(['/review-pr 123']);

  await input.fill('/review');
  await input.evaluate(element => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
  });
  await expect(selected).toHaveText('/review');
  await input.press('Shift+Enter');
  await expect(input).toHaveValue('/review\n');
  await expect(menu).toBeHidden();
  expect(await sends()).toEqual(['/review-pr 123']);

  await input.fill('/review');
  await page.keyboard.down('Enter');
  await expect(input).toHaveValue('/review');
  await expect(menu).toBeHidden();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(input).toHaveValue('/review');
  await expect(input).toBeFocused();
  expect(await sends()).toEqual(['/review-pr 123']);
  await input.press('Enter');
  await expect(page.locator('.agent-msg-user:visible')).toHaveText(['/review-pr 123', '/review']);
  expect(await sends()).toEqual(['/review-pr 123', '/review']);

  await input.fill('/review');
  await input.press('ArrowLeft');
  await input.press('Tab');
  await expect(input).toHaveValue('/review');
  await expect(menu).toBeHidden();
  await expect(input).toBeFocused();
  await input.pressSequentially(' changes');
  await expect(input).toHaveValue('/review changes');
  await expect(menu).toBeHidden();
  expect(await sends()).toEqual(['/review-pr 123', '/review']);
  await input.press('Enter');
  await expect.poll(sends).toEqual(['/review-pr 123', '/review', '/review changes']);
});

test.describe('skill-name slash commands', () => {
  test('slash menu keeps full prefix matches and adopts the keyboard selection', async ({ shelfApp: { page: shell } }) => {
    // Use App skills here to verify selection survives a catalog refresh.
    for (const name of ['review-notes', 'review-notes-pr']) {
      await createSkill(shell);
      const renamed = await shell.evaluate(name => window.shelfApi.skills.update(
        'my-skill', `---\nname: ${name}\ndescription: Review fixture\n---\nReview changes`,
      ), name);
      expect(renamed.ok).toBe(true);
    }
    const page = await setupProject(shell);
    await openAgentTab(page);
    const pane = page.locator('.agent-view:visible');
    const input = pane.locator('.agent-textarea');
    const menu = pane.locator('.agent-slash-menu');
    const names = menu.locator('.agent-slash-name');
    const selected = menu.locator('.agent-slash-item-selected .agent-slash-name');
    const messages = pane.locator('.agent-messages');

    await input.fill('/review-notes');
    await expect(names).toHaveText(['/review-notes', '/review-notes-pr']);
    await expect(selected).toHaveText('/review-notes');
    await input.press('ArrowDown');
    await expect(selected).toHaveText('/review-notes-pr');
    const refreshed = await shell.evaluate(() => window.shelfApi.skills.update(
      'review-notes', '---\nname: review-notes\ndescription: Updated review fixture\n---\nReview changes',
    ));
    expect(refreshed.ok).toBe(true);
    await expect(menu).toContainText('Updated review fixture');
    await expect(selected).toHaveText('/review-notes-pr');
    await input.press('ArrowUp');
    await expect(selected).toHaveText('/review-notes');
    await input.press('ArrowDown');
    await input.press('Enter');
    await expect(input).toHaveValue('/review-notes-pr ');
    await expect(menu).toBeHidden();
    await input.pressSequentially('changes');
    await input.press('Enter');
    await expect(messages).toContainText('App skill review-notes-pr: changes');

    await input.fill('/review-notes');
    await expect(selected).toHaveText('/review-notes');
    await input.pressSequentially('-');
    await expect(names).toHaveText(['/review-notes-pr']);
    await expect(selected).toHaveText('/review-notes-pr');
    await input.pressSequentially('pr');
    await expect(names).toHaveText(['/review-notes-pr']);
    await input.press('Enter');
    await expect(input).toHaveValue('/review-notes-pr');
    await expect(menu).toBeHidden();
    await expect(input).toBeFocused();
    await expect(messages.locator('.agent-msg-user')).toHaveCount(1);
    await input.press('Enter');
    await expect(input).toHaveValue('');
    await expect(messages.getByText('App skill review-notes-pr:', { exact: true })).toHaveCount(1);

    await input.fill('/review-notes');
    await input.press('Enter');
    await expect(input).toHaveValue('/review-notes');
    await expect(menu).toBeHidden();
    await input.press('Enter');
    await expect(messages.getByText('App skill review-notes:', { exact: true })).toHaveCount(1);
    await expect(messages.locator('.agent-msg-user')).toHaveText(
      ['/review-notes-pr changes', '/review-notes-pr', '/review-notes'],
    );
    await input.fill('/review-notes ');
    await expect(menu).toBeHidden();
    await expect(input).toHaveValue('/review-notes ');
  });

  test('app skill command: a new skill executes by name with the original message', async ({ shelfApp: { page: shell, userDataDir } }) => {
    await createSkill(shell);
    const page = await setupProject(shell);
    await openAgentTab(page);
    const input = page.locator('.agent-textarea:visible');
    await expect(input).toBeEnabled();
    await input.fill('/my-');
    const command = page.locator('.agent-slash-item', { hasText: '/my-skill' });
    await expect(command).toBeVisible();
    await expect(command).toHaveAttribute('aria-disabled', 'false');
    await command.click();
    await input.fill('/my-skill task');
    await input.press('Enter');
    await expect(page.locator('.agent-view')).toContainText('App skill my-skill: task');
    await expect(page.locator('.agent-view')).toContainText('/my-skill task');
    await input.evaluate(target => {
      const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'command-shot.png', { type: 'image/png' }));
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    });
    await expect(page.locator('.agent-attachment-chip')).toHaveCount(1);
    await input.fill('/my-skill');
    await input.press('Tab');
    await expect(input).toHaveValue('/my-skill');
    await input.press('Enter');
    await expect(page.locator('.agent-messages:visible')).toContainText('Attachments: 1');
    await expect.poll(async () => (await storedAgentMessages(page)).find(row => row.type === 'user' && row.content === '/my-skill')?.inputMessage?.attachments, { timeout: 15_000 }).toEqual([
      expect.objectContaining({ kind: 'image', name: 'command-shot.png' }),
    ]);
    expect(fs.existsSync(path.join(userDataDir, 'skills', 'skills', 'my-skill', '.shelf-command.json'))).toBe(false);
  });

  test('app skill command: a stale menu choice is rejected and the original input is retained', async ({ shelfApp: { page: shell } }) => {
    await createSkill(shell);
    const page = await setupProject(shell);
    await openAgentTab(page);
    const input = page.locator('.agent-textarea:visible');
    await expect(input).toBeEnabled(); await input.fill('/my-');
    await page.locator('.agent-slash-item', { hasText: '/my-skill' }).click();
    await input.fill('/my-skill retained task');
    await shell.locator('.right-tab-btn', { hasText: 'Skills' }).click();
    await shell.locator('.skills-list-item').click();
    await shell.getByRole('complementary', { name: 'Skills' }).getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = shell.locator('.skills-view .notes-textarea');
    await editor.fill('---\nname: renamed-skill\ndescription: Renamed skill\n---\nNew content');
    await shell.locator('.skills-view .notes-back').click();
    await expect(shell.locator('.skills-list-name')).toHaveText('renamed-skill');
    await shell.locator('.skills-view .notes-close').click();
    await input.press('Enter');
    await expect(page.locator('.agent-view')).toContainText('stale_selection');
    await expect(page.locator('.agent-view')).toContainText('/my-skill retained task');
    await expect(page.locator('.agent-view')).not.toContainText('App skill my-skill: retained task');
  });

  async function createSkill(page: Page, legacyAlias?: string) {
    await page.locator('.right-tab-btn', { hasText: 'Skills' }).click();
    await page.locator('.skills-view .notes-new-btn').click();
    await expect(page.locator('.skills-view .notes-textarea')).toHaveValue(/name: my-skill/);
    if (legacyAlias) {
      const result = await page.evaluate(async alias => {
        const editor = await window.shelfApi.skills.readEditor('my-skill');
        if (!editor.ok) throw Error(editor.error);
        return window.shelfApi.skills.saveEditor({ name: 'my-skill', activeFile: 'SKILL.md', content: editor.value.content,
          commandDraft: { alias, description: 'Run fixture flow' } });
      }, legacyAlias);
      expect(result.ok).toBe(true);
    }
    await page.locator('.skills-view .notes-back').click();
    await page.locator('.skills-view .notes-close').click();
  }

  test('app skill command: disabled entries cannot be selected and become ready after enabling', async ({ shelfApp: { page: shell } }) => {
    await createSkill(shell);
    const page = await setupProject(shell);
    await openAgentTab(page);
    await shell.locator('.right-tab-btn', { hasText: 'Skills' }).click();
    await shell.locator('.skills-enable-toggle').click();
    await expect(shell.locator('.skills-list-item.disabled')).toBeVisible();
    await shell.locator('.skills-view .notes-close').click();
    const input = page.locator('.agent-textarea:visible');
    await input.fill('/my-');
    const command = page.locator('.agent-slash-item', { hasText: '/my-skill' });
    await expect(command).toHaveAttribute('aria-disabled', 'true');
    await expect(command).toContainText('Skill is disabled');
    await command.click();
    await input.press('ArrowDown');
    await expect(command).not.toHaveClass(/agent-slash-item-selected/);
    await input.press('Enter');
    await input.press('Tab');
    await expect(input).toHaveValue('/my-');
    await expect(input).toBeFocused();
    await expect(page.locator('.agent-msg-user:visible')).toHaveCount(0);
    await input.fill('');
    await shell.locator('.right-tab-btn', { hasText: 'Skills' }).click();
    await shell.locator('.skills-enable-toggle').click();
    await expect(shell.locator('.skills-list-item.disabled')).toHaveCount(0);
    await shell.locator('.skills-view .notes-close').click();
    await input.fill('/my-');
    await expect(command).toHaveAttribute('aria-disabled', 'false');
    await command.click(); await input.fill('/my-skill enabled'); await input.press('Enter');
    await expect(page.locator('.agent-messages:visible')).toContainText('App skill my-skill: enabled');
  });

  test('app skill command: a legacy alias and the canonical name both execute', async ({ shelfApp: { page: shell } }) => {
    await createSkill(shell, 'dev-flow');
    const page = await setupProject(shell);
    await page.locator('.tab-add').click({ button: 'right' });
    await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Codex', exact: true }).click();
    await expect(page.locator('.agent-textarea:visible')).toBeEnabled();
    await sendAgentPrompt(page, '/dev-flow legacy');
    await expect(page.locator('.agent-messages:visible')).toContainText('App skill my-skill: legacy');
    await sendAgentPrompt(page, '/my-skill canonical');
    await expect(page.locator('.agent-messages:visible')).toContainText('App skill my-skill: canonical');
    const renamed = await shell.evaluate(() => window.shelfApi.skills.update('my-skill', '---\nname: constructor\ndescription: Fixture\n---\nSkill content'));
    expect(renamed.ok).toBe(true);
    await sendAgentPrompt(page, '/constructor');
    await expect(page.locator('.agent-messages:visible')).toContainText('App skill constructor:');
  });

  test('app skill command: native collisions show one selectable row and dispatch the native command', async ({ shelfApp: { page: shell } }) => {
    await createSkill(shell);
    const renamed = await shell.evaluate(() => window.shelfApi.skills.update('my-skill', '---\nname: alpha\ndescription: Fixture\n---\nSkill content'));
    expect(renamed.ok).toBe(true);
    const page = await setupProject(shell);
    await openAgentTab(page);
    const input = page.locator('.agent-textarea:visible');
    await input.fill('/alpha');
    const commands = page.locator('.agent-slash-item', { hasText: '/alpha' });
    await expect(commands).toHaveCount(1);
    await expect(commands).toHaveClass(/agent-slash-item-selected/);
    await commands.click();
    await expect(input).toHaveValue('/alpha ');
    await input.pressSequentially('native');
    await input.press('Enter');
    await expect(page.locator('.agent-messages:visible')).toContainText('fake-echo: /alpha native');
    await expect(page.locator('.agent-messages:visible')).not.toContainText('App skill alpha:');
  });

  test('app skill command: queued skill disabled before execution fails and the following input still runs', async ({ shelfApp: { page: shell } }) => {
    await createSkill(shell);
    const page = await setupProject(shell);
    await openAgentTab(page);
    await sendAgentPrompt(page, 'delay:5000|text:blocker-finished');
    await expect(page.locator('.agent-loading')).toBeVisible();
    await sendAgentPrompt(page, '/my-skill queued');
    await expect(page.locator('.agent-msg-queued')).toHaveCount(1);
    await shell.locator('.right-tab-btn', { hasText: 'Skills' }).click();
    await shell.locator('.skills-enable-toggle').click();
    await expect(shell.locator('.skills-list-item.disabled')).toBeVisible();
    await shell.locator('.skills-view .notes-close').click();
    await sendAgentPrompt(page, 'text:after-rejection');
    const messages = page.locator('.agent-messages:visible');
    await expect(messages).toContainText('target_disabled', { timeout: 15000 });
    await expect(messages).toContainText('after-rejection', { timeout: 15000 });
    await expect(messages).not.toContainText('App skill my-skill: queued');
    await expect(page.locator('.agent-msg-queued')).toHaveCount(0);
  });


  test('app skill command: Copilot accepts text commands and rejects command attachments without blocking image chat', async ({ shelfApp: { page: shell } }) => {
    await createSkill(shell);
    const page = await setupProject(shell);
    await page.locator('.tab-add').click({ button: 'right' });
    await page.getByRole('group', { name: 'New tab types' }).getByRole('button', { name: 'Copilot', exact: true }).click();
    const input = page.locator('.agent-textarea:visible');
    await expect(input).toBeEnabled();
    await input.fill('/my-');
    const command = page.locator('.agent-slash-item', { hasText: '/my-skill' });
    await expect(command).toHaveCount(1);
    await expect(command).toHaveAttribute('aria-disabled', 'false');
    await command.click(); await input.fill('/my-skill text'); await input.press('Enter');
    await expect(page.locator('.agent-messages:visible')).toContainText('App skill my-skill: text');
    const pasteImage = async () => {
      await input.evaluate(target => {
        const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([bytes], 'command-shot.png', { type: 'image/png' }));
        target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
      });
      await expect(page.locator('.agent-attachment-chip')).toHaveCount(1);
    };
    await pasteImage(); await input.fill('/my-skill image'); await input.press('Enter');
    const messages = page.locator('.agent-messages:visible');
    await expect(messages).toContainText('unsupported_attachments');
    await expect(messages).not.toContainText('App skill my-skill: image');
    // History writes are batched for 5s; allow the same window as other persistence cases.
    await expect.poll(async () => (await storedAgentMessages(page)).find(row => row.type === 'user' && row.content === '/my-skill image')?.inputMessage?.attachments, { timeout: 15_000 }).toEqual([expect.objectContaining({ kind: 'image', name: 'command-shot.png' })]);
    await pasteImage(); await input.fill('text:ordinary-image-still-works'); await input.press('Enter');
    await expect(messages).toContainText('ordinary-image-still-works');
    await expect.poll(async () => (await storedAgentMessages(page)).find(row => row.type === 'user' && row.content === 'text:ordinary-image-still-works')?.inputMessage?.attachments, { timeout: 15_000 }).toEqual([expect.objectContaining({ kind: 'image', name: 'command-shot.png' })]);
    await expect(page.locator('.agent-msg-queued')).toHaveCount(0);
  });

});
