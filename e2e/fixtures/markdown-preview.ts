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

export async function expectSafeMarkdown(preview: Locator) {
  await expect(preview).toContainText('Technical example <dialog>');
  await expect(preview).toContainText(rawImage);
  await expect(preview).toContainText('bad');
  await expect(preview).toContainText('external image');
  await expect(preview.locator('img, dialog')).toHaveCount(0);
  await expect(preview.getByRole('link')).toHaveCount(1);
  await expect(preview.getByRole('link', { name: 'Preview file' })).toHaveAttribute('href', './preview.md');
}
