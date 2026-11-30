import { expect, test, type Locator } from '@playwright/test';

export const contrastThemes = ['catppuccin-latte', 'saffron', 'catppuccin-mocha'];

export async function expectContrast(locator: Locator, theme: string) {
  await expect(locator).toBeVisible();
  await expect(locator).toHaveCSS('opacity', '1');
  const sample = await locator.evaluate(element => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    const styles: CSSStyleDeclaration[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      styles.unshift(getComputedStyle(node));
    }
    for (const style of styles) {
      context.fillStyle = style.backgroundColor;
      context.fillRect(0, 0, 1, 1);
    }
    const pixel = () => [...context.getImageData(0, 0, 1, 1).data];
    const background = pixel();
    const color = getComputedStyle(element).color;
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const foreground = pixel();
    const luminance = (rgb: number[]) => rgb.slice(0, 3).reduce((sum, channel, index) => {
      const value = channel / 255;
      const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      return sum + linear * [0.2126, 0.7152, 0.0722][index];
    }, 0);
    const [dark, light] = [luminance(foreground), luminance(background)].sort((a, b) => a - b);
    return { background, color, ratio: (light + 0.05) / (dark + 0.05) };
  });
  expect(sample.background[3], 'The measured background must be opaque').toBe(255);
  const description = `${theme} ${locator}: ${sample.color} on rgb(${sample.background.slice(0, 3).join(', ')})`;
  await test.info().attach('contrast', {
    body: `${description} = ${sample.ratio.toFixed(2)}:1`,
    contentType: 'text/plain',
  });
  expect.soft(sample.ratio, description).toBeGreaterThanOrEqual(4.5);
}
