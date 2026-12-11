import { shelfModalPanel, modalDismissed, stubLocalFonts, connectToProject, test, expect } from './helpers';
import { agentProviderEntries, CLAUDE_PROVIDER, FAKE_PROVIDER } from '../src/shared/agent-providers';
import fs from 'node:fs';
import path from 'node:path';

test.use({ homeProjectDirectories: false, capsDelayMs: 1500 });

test('Agent tab identity survives startup, rename, reorder and reconnect in both themes', async ({ shelfApp: { page, userDataDir } }, info) => {
  const providers = agentProviderEntries();
  await page.evaluate(async ({ cwd, providers }) => {
    const settings = await window.shelfApi.settings.load();
    await window.shelfApi.settings.save({ ...settings, defaultMaxTabs: 10 });
    await window.shelfApi.project.add({
      name: 'Provider icons', cwd, connection: { type: 'local' }, maxTabs: 10,
      defaultTabs: [
        { name: 'Terminal' },
        ...providers.map(([provider]) => ({ kind: 'agent' as const, provider, name: 'Same custom name with a long title for truncation' })),
        { kind: 'web', name: 'Web', url: 'about:blank' },
      ],
    });
  }, { cwd: userDataDir, providers });
  await page.reload();
  await page.locator('.sidebar-item').first().click();
  let runtime = await connectToProject(page);
  let tabs = runtime.locator('.tab-bar .tab');
  await expect(tabs).toHaveCount(providers.length + 2);
  const renderedAssets: string[] = [];
  for (const [i, [provider, meta]] of providers.entries()) {
    const tab = tabs.nth(i + 1);
    await expect(tab.locator('.tab-agent-icon')).toHaveAttribute('title', `Agent provider: ${meta.label}`);
    await expect(tab.locator('.tab-agent-icon')).toHaveAttribute('aria-hidden', 'true');
    await expect(tab.locator('.tab-activate')).toHaveAttribute('aria-description', `Agent provider: ${meta.label}`);
    if (provider === FAKE_PROVIDER) {
      await expect(tab.locator('svg')).toHaveCSS('width', '14px');
      await expect(tab.locator('.agent-provider-mark')).toHaveCount(0);
    } else if (provider === CLAUDE_PROVIDER) {
      await expect(tab.locator('.agent-provider-letter')).toHaveText('C');
      await expect(tab.locator('.agent-provider-letter')).toHaveCSS('width', '14px');
      await expect(tab.locator('svg, .agent-provider-mark')).toHaveCount(0);
    } else {
      await expect(tab.locator('svg')).toHaveCount(0);
      const mark = tab.locator('.agent-provider-mark');
      await expect(mark).toHaveCSS('width', '14px');
      const asset = await mark.evaluate(async el => {
        const mask = getComputedStyle(el).maskImage;
        const url = mask.slice(5, -2);
        // A different tooltip or data attribute is not proof of different art.
        // Exercise the actual local mask resource and require it to decode.
        const image = new Image();
        image.src = url;
        await image.decode();
        const svg = new DOMParser().parseFromString(await (await fetch(url)).text(), 'image/svg+xml');
        return { mask, width: image.naturalWidth, protocol: new URL(url).protocol,
          paths: Array.from(svg.querySelectorAll('path'), node => node.getAttribute('d')) };
      });
      expect(asset.width).toBeGreaterThan(0);
      expect(['file:', 'data:']).toContain(asset.protocol);
      const source = fs.readFileSync(path.join(__dirname, '../src/renderer/assets/agent-providers', `${provider}.svg`), 'utf8');
      expect(asset.paths).toEqual(Array.from(source.matchAll(/\bd="([^"]+)"/g), match => match[1]));
      renderedAssets.push(asset.mask);
    }
  }
  expect(renderedAssets).toHaveLength(3);
  expect(new Set(renderedAssets).size).toBe(3);
  await expect(tabs.first().locator('svg')).toHaveCount(0);
  await expect(tabs.last().locator('svg')).toHaveCount(0);

  const firstAgent = tabs.nth(1);
  await firstAgent.dblclick();
  await expect(firstAgent.locator('.tab-agent-icon')).toBeVisible();
  await firstAgent.locator('input').fill('Renamed agent with a very long descriptive title');
  await firstAgent.locator('input').press('Enter');
  await expect(firstAgent.locator('.tab-label')).toHaveText('Renamed agent with a very long descriptive title');
  await firstAgent.click({ button: 'right' });
  await runtime.locator('.context-menu-item', { hasText: 'Mute', exact: true }).click();
  await expect(firstAgent.locator('.tab-muted')).toBeVisible();
  await firstAgent.click({ button: 'right' });
  await runtime.getByTitle('Yellow', { exact: true }).click();

  // Theme/layout verification does not need native font enumeration, which can
  // keep macOS CoreText work running through Electron teardown.
  await stubLocalFonts(page);
  for (const theme of ['catppuccin-mocha', 'catppuccin-latte']) {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const panel = await shelfModalPanel(page, '.settings-panel');
    await panel.getByRole('tab', { name: 'Appearance', exact: true }).click();
    await panel.getByRole('combobox', { name: 'Theme' }).selectOption(theme);
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await modalDismissed(panel);
    for (const width of [1400, 800]) {
      await runtime.setViewportSize({ width, height: 900 });
      await firstAgent.hover();
      const bounds = await firstAgent.evaluate(el => {
        const mark = el.querySelector('.tab-agent-icon > *')!;
        const icon = mark.getBoundingClientRect();
        const label = el.querySelector('.tab-label')!;
        const close = el.querySelector('.tab-close')!.getBoundingClientRect();
        const tab = el.getBoundingClientRect();
        const ctx = document.createElement('canvas').getContext('2d')!;
        const style = getComputedStyle(el);
        const luminance = (color: string, underlay = '#fff') => {
          ctx.fillStyle = underlay;
          ctx.fillRect(0, 0, 1, 1);
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3), byte => {
            const channel = byte / 255;
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ink = luminance(style.color);
        const tint = luminance(style.backgroundColor, getComputedStyle(el.closest('.tab-bar')!).backgroundColor);
        return { iconWidth: icon.width, fits: icon.left >= tab.left && close.right <= tab.right,
          truncated: label.scrollWidth > label.clientWidth,
          ink: getComputedStyle(mark).color, color: style.color,
          contrast: (Math.max(ink, tint) + 0.05) / (Math.min(ink, tint) + 0.05) };
      });
      expect(bounds.iconWidth).toBe(14);
      expect(bounds.fits).toBe(true);
      expect(bounds.truncated).toBe(true);
      expect(bounds.ink).toBe(bounds.color);
      expect(bounds.contrast).toBeGreaterThanOrEqual(4.5);
      await runtime.locator('.tab-bar').screenshot({ path: info.outputPath(`${theme}-${width}.png`) });
    }
  }
  await runtime.setViewportSize({ width: 1400, height: 900 });
  await firstAgent.evaluate(el => el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() })));
  await tabs.nth(2).evaluate(el => {
    el.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer: new DataTransfer() }));
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: new DataTransfer() }));
    el.dispatchEvent(new DragEvent('dragend', { bubbles: true }));
  });
  await expect(tabs.nth(2).locator('.tab-label')).toContainText('Renamed agent');
  await expect(tabs.nth(2).locator('.tab-agent-icon')).toHaveAttribute('title', `Agent provider: ${providers[0][1].label}`);
  await tabs.nth(2).locator('.tab-close').click();
  await expect(tabs).toHaveCount(providers.length + 1);
  await page.locator('.sidebar-item').first().click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Disconnect', exact: true }).click();
  await expect(page.locator('.connect-prompt')).toBeVisible();
  runtime = await connectToProject(page);
  tabs = runtime.locator('.tab-bar .tab');
  await expect(tabs).toHaveCount(providers.length + 2);
  for (const [i, [, meta]] of providers.entries()) {
    await expect(tabs.nth(i + 1).locator('.tab-agent-icon')).toHaveAttribute('title', `Agent provider: ${meta.label}`);
  }
  // The tab projection precedes backend/history initialization. Complete the
  // reconnect before fixture quit, which must flush those histories.
  await tabs.nth(1).click();
  await expect(runtime.locator('.agent-textarea:visible')).toBeEnabled();
  await page.locator('.sidebar-item').first().click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Disconnect', exact: true }).click();
  await expect(page.locator('.connect-prompt')).toBeVisible();
});
