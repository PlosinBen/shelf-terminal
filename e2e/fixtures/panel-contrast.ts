import { expect, type Locator, type Page } from '@playwright/test';
import { buildThemeVars, themes } from '../../src/renderer/themes';

export async function withPanelThemes(page: Page, verify: (label: string) => Promise<void>) {
  const palettes = themes.map(theme => ({ label: theme.label, vars: buildThemeVars(theme) }));
  const original = await page.evaluate(keys => keys.map(key => [
    key, document.documentElement.style.getPropertyValue(key),
  ] as const), Object.keys(palettes[0].vars));
  try {
    for (const { label, vars } of palettes) {
      await page.evaluate(values => {
        for (const [key, value] of Object.entries(values)) document.documentElement.style.setProperty(key, value);
      }, vars);
      await verify(label);
    }
  } finally {
    await page.evaluate(values => {
      for (const [key, value] of values) document.documentElement.style.setProperty(key, value);
    }, original);
  }
}

export async function expectPanelContrast(target: Locator, label: string, kind: 'text' | 'glyph' | 'dot' | 'selection' | 'focus' | 'left-border' | 'bottom-border' = 'text') {
  const measurement = await target.evaluate((element, kind) => {
    const style = getComputedStyle(element);
    const foreground = {
      text: style.color,
      glyph: style.color,
      dot: getComputedStyle(element, '::before').backgroundColor,
      selection: /^(?:rgba?|color)\([^)]+\)/.exec(style.boxShadow)?.[0],
      focus: style.outlineStyle === 'solid' ? style.outlineColor : undefined,
      'left-border': style.borderLeftColor,
      'bottom-border': style.borderBottomColor,
    }[kind];
    if (!foreground) return { ratio: 0 };
    const layers: string[] = [];
    const outside = kind === 'focus' && parseFloat(style.outlineOffset) >= 0;
    for (let node = outside ? element.parentElement : element; node; node = node.parentElement) {
      layers.unshift(getComputedStyle(node).backgroundColor);
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const paint = (color: string) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    };
    const rgb = () => Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
    const luminance = (channels: number[]) => {
      const [r, g, b] = channels.map(channel => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return r * 0.2126 + g * 0.7152 + b * 0.0722;
    };
    layers.forEach(paint);
    const background = rgb();
    context.globalAlpha = Number(style.opacity);
    paint(foreground);
    const effectiveForeground = rgb();
    const [light, dark] = [luminance(effectiveForeground), luminance(background)].sort((a, b) => b - a);
    return { foreground, effectiveForeground, background, opacity: style.opacity, ratio: (light + 0.05) / (dark + 0.05) };
  }, kind);
  expect.soft(measurement.ratio, `${label} · ${kind}`).toBeGreaterThanOrEqual(kind === 'text' ? 4.5 : 3);
  return { label, kind, ...measurement };
}
