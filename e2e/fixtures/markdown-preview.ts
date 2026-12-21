import { expect, type Locator } from '@playwright/test';

const rawImage = '<img src=x onerror=alert(1)>';

export const markdownPreview = [
  'Technical example <dialog>',
  'Second line',
  '',
  rawImage,
  '',
  '[bad](javascript:alert(1))',
  '',
  '![external image](https://127.0.0.1:1/x.png)',
  '',
  '[Preview file](./preview.md)',
].join('\n');

export const markdownTable = [
  '| [展區](https://example.invalid/exhibits) | 目前準備 | 開幕前安排 |',
  '|---|---|---|',
  '| [Moon Garden 夜間花園](https://example.invalid/moon-garden) | 已完成植物標示與照明配置。導覽志工正在測試雨天動線與低照度場景。 | 邀請四組訪客依序走完展區，記錄入口等待時間以及雙語指標的閱讀情形，再調整傍晚場次安排。 |',
  '| [Paper Harbor 紙上港口](https://example.invalid/paper-harbor) | 工作坊已備妥紙張和摺疊範本。每張桌子會有示範作品與雙語說明，方便訪客自行操作。 | 使用 `harbor-kit@2.4.0` 清點材料，排練 Walk-in 與預約訪客同時到場時的分流方式，再確認各桌座位數。 |',
].join('\n');

export const wideMarkdownTable = [
  Array.from({ length: 16 }, (_, index) => `欄位 ${index + 1}`).join(' | '),
  Array(16).fill('---').join(' | '),
  Array(16).fill('內容').join(' | '),
].join('\n');

export async function expectMarkdownTableStyle(table: Locator) {
  await expect(table.getByRole('columnheader')).toHaveCount(3);
  await expect(table.getByRole('cell')).toHaveCount(6);
  for (const cell of [table.getByRole('columnheader').first(), table.getByRole('cell').first()]) {
    await expect(cell).toHaveCSS('border-top-style', 'solid');
    await expect(cell).toHaveCSS('border-top-width', '1px');
    await expect(cell).toHaveCSS('padding', '4px 8px');
  }
  await expect(table).toHaveCSS('border-collapse', 'collapse');
  const header = table.getByRole('columnheader').first();
  const themedColors = await header.evaluate(element => {
    const style = getComputedStyle(element);
    const probe = document.createElement('span');
    probe.style.color = 'var(--border)';
    probe.style.backgroundColor = 'var(--surface)';
    element.append(probe);
    const expected = getComputedStyle(probe);
    const colors = [style.borderTopColor === expected.color, style.backgroundColor === expected.backgroundColor];
    probe.remove();
    return colors;
  });
  expect(themedColors).toEqual([true, true]);
}

export async function expectTableScroll(table: Locator, panel: Locator) {
  await expect(table.getByRole('columnheader')).toHaveCount(16);
  expect(await table.evaluate(element => {
    element.scrollLeft = element.scrollWidth;
    return element.scrollLeft;
  })).toBeGreaterThan(0);
  expect(await panel.evaluate(element => element.scrollWidth)).toBe(await panel.evaluate(element => element.clientWidth));
}

export async function expectSafeMarkdown(preview: Locator) {
  await expect(preview).toContainText('Technical example <dialog>');
  await expect(preview).toContainText(rawImage);
  await expect(preview).toContainText('bad');
  await expect(preview).toContainText('external image');
  await expect(preview.locator('img, dialog')).toHaveCount(0);
  await expect(preview.getByRole('link')).toHaveCount(1);
  await expect(preview.getByRole('link', { name: 'Preview file' })).toHaveAttribute('href', './preview.md');
}
