import { test, expect } from './helpers';
import { agentProviderEntries } from '../src/shared/agent-providers';

test.use({ homeProjectDirectories: false, capsDelayMs: 1500 });

test('Agent tab identity survives startup, rename, reorder and reconnect in both themes', async ({ shelfApp: { page, userDataDir } }, info) => {
  const providers = agentProviderEntries();
  await page.evaluate(async ({ cwd, providers }) => {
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
  await page.locator('.connect-prompt').click();
  const tabs = page.locator('.tab-bar .tab');
  await expect(tabs).toHaveCount(providers.length + 2);
  for (const [i, [, meta]] of providers.entries()) {
    const tab = tabs.nth(i + 1);
    await expect(tab.locator('.tab-agent-icon')).toHaveAttribute('title', `Agent provider: ${meta.label}`);
    await expect(tab.locator('.tab-agent-icon')).toHaveAttribute('aria-hidden', 'true');
    await expect(tab).toHaveAttribute('aria-description', `Agent provider: ${meta.label}`);
    await expect(tab.locator('svg')).toHaveCSS('width', '14px');
  }
  await expect(tabs.first().locator('svg')).toHaveCount(0);
  await expect(tabs.last().locator('svg')).toHaveCount(0);

  const firstAgent = tabs.nth(1);
  await firstAgent.dblclick();
  await expect(firstAgent.locator('.tab-agent-icon')).toBeVisible();
  await firstAgent.locator('input').fill('Renamed agent with a very long descriptive title');
  await firstAgent.locator('input').press('Enter');
  await expect(firstAgent.locator('.tab-label')).toHaveText('Renamed agent with a very long descriptive title');
  await firstAgent.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Mute', exact: true }).click();
  await expect(firstAgent.locator('.tab-muted')).toBeVisible();

  for (const theme of ['catppuccin-mocha', 'catppuccin-latte']) {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const panel = page.locator('.settings-panel');
    await panel.locator('.settings-select').first().selectOption(theme);
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    for (const width of [1400, 800]) {
      await page.setViewportSize({ width, height: 900 });
      await firstAgent.hover();
      const bounds = await firstAgent.evaluate(el => {
        const icon = el.querySelector('svg')!.getBoundingClientRect();
        const label = el.querySelector('.tab-label')!;
        const close = el.querySelector('.tab-close')!.getBoundingClientRect();
        const tab = el.getBoundingClientRect();
        return { iconWidth: icon.width, fits: icon.left >= tab.left && close.right <= tab.right,
          truncated: label.scrollWidth > label.clientWidth,
          stroke: getComputedStyle(el.querySelector('svg')!).stroke, color: getComputedStyle(el).color };
      });
      expect(bounds.iconWidth).toBe(14);
      expect(bounds.fits).toBe(true);
      expect(bounds.truncated).toBe(true);
      expect(bounds.stroke).toBe(bounds.color);
      await page.locator('.tab-bar').screenshot({ path: info.outputPath(`${theme}-${width}.png`) });
    }
  }
  await page.setViewportSize({ width: 1400, height: 900 });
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
  await expect(tabs).toHaveCount(0);
  await page.locator('.connect-prompt').click();
  await expect(tabs).toHaveCount(providers.length + 2);
  for (const [i, [, meta]] of providers.entries()) {
    await expect(tabs.nth(i + 1).locator('.tab-agent-icon')).toHaveAttribute('title', `Agent provider: ${meta.label}`);
  }
  // The tab projection precedes backend/history initialization. Complete the
  // reconnect before fixture quit, which must flush those histories.
  await tabs.nth(1).click();
  await expect(page.locator('.agent-textarea:visible')).toBeEnabled();
  await page.locator('.sidebar-item').first().click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Disconnect', exact: true }).click();
  await expect(page.locator('.connect-prompt')).toBeVisible();
});
