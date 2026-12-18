import type { Locator, TestInfo } from '@playwright/test';
import { expect } from '../helpers';

export async function captureRightPanelDetail(panel: Locator, name: string, testInfo: TestInfo) {
  const page = panel.page();
  const separator = panel.getByRole('separator');
  for (const width of [400, 340, 280]) {
    const current = Number(await separator.getAttribute('aria-valuenow'));
    if (width !== 280 && current !== width) {
      const handle = (await separator.boundingBox())!;
      const x = handle.x + handle.width / 2;
      const y = handle.y + 35;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + current - width, y);
      await page.mouse.up();
    }
    if (width === 280) await separator.press('Home');
    await expect(panel).toHaveCSS('width', `${width}px`);
    const scroll = panel.locator('.right-detail-scroll');
    await expect.poll(() => scroll.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
    await page.mouse.move(1, 1);
    await panel.screenshot({ path: testInfo.outputPath(`${name}-${width}.png`), scale: 'css' });
  }
}
