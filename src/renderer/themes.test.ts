import { describe, it, expect } from 'vitest';
import { themes, getTheme, buildThemeVars, SEMANTIC_TOKENS } from './themes';

/**
 * R3 — themes.ts is the single serializable source for ALL theme tokens.
 * buildThemeVars is the one token→CSS-var derivation renderer settings feed to
 * documentElement (and a future native/webview host reuses verbatim), so it
 * must (a) emit the full, stable key set for every theme, (b) map per-theme
 * `ui` + shared SEMANTIC_TOKENS correctly, and (c) stay plain-serializable.
 */

const EXPECTED_KEYS = [
  '--bg', '--bg-secondary', '--border', '--text', '--text-muted', '--accent', '--on-accent', '--surface',
  '--project-disconnected-text',
  '--danger', '--on-danger', '--danger-hover', '--diff-add-fg', '--diff-add-bg',
  '--diff-del-fg', '--diff-del-bg', '--delegation-accent', '--surface-hover',
  '--surface-active', '--focus-ring', '--scrim',
  '--agent-error', '--agent-success', '--agent-warning', '--agent-info', '--agent-permission-critical',
  '--agent-fold-label', '--agent-user-bubble',
  '--status-healthy', '--status-slow', '--status-unstable', '--status-dead',
].sort();

it.each(themes)('$label supplies a transparent xterm overview ruler border', theme => {
  expect(getTheme(theme.name).terminal.overviewRulerBorder).toBe('#00000000');
});

describe('buildThemeVars', () => {
  const rgb = (hex: string) => [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16));

  function contrast(first: string, second: string) {
    const luminance = (hex: string) => {
      const channels = rgb(hex).map(channel => {
        const c = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    const [dark, light] = [luminance(first), luminance(second)].sort((a, b) => a - b);
    return (light + 0.05) / (dark + 0.05);
  }

  it.each(themes)('$label keeps permission risks readable on the status bar and its hover background', theme => {
    const vars = buildThemeVars(theme);
    const error = vars['--agent-error'];
    const criticalToken = vars['--agent-permission-critical'];
    const criticalMix = /^color-mix\(in srgb, var\(--agent-error\) (\d+)%, var\(--text\)\)$/.exec(criticalToken);
    const weight = Number(criticalMix?.[1] ?? 100) / 100;
    if (!criticalMix) expect(criticalToken).toBe('var(--agent-error)');
    const text = rgb(vars['--text']);
    const critical = '#' + rgb(error).map((channel, index) =>
      Math.round(channel * weight + text[index] * (1 - weight)).toString(16).padStart(2, '0'),
    ).join('');
    for (const background of [vars['--surface'], vars['--bg']]) {
      expect(contrast(critical, background), 'critical').toBeGreaterThanOrEqual(4.5);
      expect(contrast(vars['--agent-warning'], background), 'warning').toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(themes)('$label keeps user message text and source labels readable on the cyan tint', theme => {
    const token = buildThemeVars(theme)['--agent-user-bubble'];
    const mix = /^color-mix\(in srgb, (#[0-9a-f]{6}) (\d+)%, transparent\)$/.exec(token);
    expect(mix).not.toBeNull();
    const [, tint, percentage] = mix!;
    expect(tint).toBe(theme.terminal.cyan);

    const opacity = Number(percentage) / 100;
    const cyan = rgb(tint);
    const composite = '#' + rgb(theme.ui.bg).map((channel, i) =>
      Math.round(channel * (1 - opacity) + cyan[i] * opacity).toString(16).padStart(2, '0'),
    ).join('');
    expect(contrast(theme.ui.text, composite), 'message text').toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.ui.textMuted, composite), 'source label').toBeGreaterThanOrEqual(4.5);
  });

  it('provides a teal tint when terminal cyan is missing', () => {
    const theme = getTheme('catppuccin-mocha');
    const vars = buildThemeVars({ ...theme, terminal: { ...theme.terminal, cyan: undefined } });
    expect(vars['--agent-user-bubble']).toBe('color-mix(in srgb, #94e2d5 14%, transparent)');
  });

  it.each(themes)('$label has readable secondary text and primary button labels', theme => {
    expect(contrast(theme.ui.accent, theme.ui.onAccent)).toBeGreaterThanOrEqual(4.5);
    const disconnectedText = buildThemeVars(theme)['--project-disconnected-text'];
    expect(contrast(disconnectedText, theme.ui.bgSecondary)).toBeGreaterThanOrEqual(4.5);
    for (const background of [theme.ui.bg, theme.ui.bgSecondary, theme.ui.surface]) {
      expect(contrast(theme.ui.textMuted, background)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(themes)('$label keeps folder picker text, focus and SSH status readable', theme => {
    const vars = buildThemeVars(theme);
    expect(contrast(vars['--accent'], vars['--bg'])).toBeGreaterThanOrEqual(3);
    expect(contrast(vars['--agent-success'], vars['--surface'])).toBeGreaterThanOrEqual(3);
    expect(contrast(vars['--agent-error'], vars['--bg-secondary'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(vars['--text'], vars['--surface'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(vars['--text'], vars['--bg-secondary'])).toBeGreaterThanOrEqual(4.5);
  });

  it.each(themes.filter(theme => theme.semantic))('$label keeps custom agent labels readable on panels and cards', theme => {
    const vars = buildThemeVars(theme);
    const labelTokens = {
      error: '--agent-error',
      warning: '--agent-warning',
      success: '--agent-success',
      info: '--agent-info',
      foldLabel: '--agent-fold-label',
    } as const;
    for (const [role, token] of Object.entries(labelTokens)) {
      if (!Object.hasOwn(theme.semantic ?? {}, role)) continue;
      for (const background of ['--bg', '--bg-secondary', '--surface']) {
        expect(contrast(vars[token], vars[background]), `${role} on ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it.each(themes)('$label keeps destructive actions, diffs, delegation and focus distinguishable', theme => {
    const vars = buildThemeVars(theme);
    const pairs = [
      ['--on-danger', '--danger'],
      ['--on-danger', '--danger-hover'],
      ['--diff-add-fg', '--diff-add-bg'],
      ['--diff-del-fg', '--diff-del-bg'],
    ];
    for (const background of ['--bg', '--bg-secondary', '--surface']) {
      pairs.push(['--danger', background], ['--delegation-accent', background]);
      expect(contrast(vars['--focus-ring'], vars[background]), `focus on ${background}`).toBeGreaterThanOrEqual(3);
    }
    for (const [foreground, background] of pairs) {
      expect(contrast(vars[foreground], vars[background]), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('emits the full, stable key set for every theme', () => {
    for (const theme of themes) {
      const vars = buildThemeVars(theme);
      expect(Object.keys(vars).sort()).toEqual(EXPECTED_KEYS);
    }
  });

  it('maps per-theme ui colors', () => {
    const t = getTheme('catppuccin-mocha');
    const vars = buildThemeVars(t);
    expect(vars['--bg']).toBe(t.ui.bg);
    expect(vars['--text']).toBe(t.ui.text);
    expect(vars['--accent']).toBe(t.ui.accent);
  });

  it('uses shared semantic defaults in dark themes', () => {
    // Both tested themes use the dark defaults.
    const a = buildThemeVars(getTheme('catppuccin-mocha'));
    const b = buildThemeVars(getTheme('tokyo-night'));
    for (const key of ['--agent-error', '--agent-success', '--agent-warning', '--agent-info', '--agent-fold-label', '--status-healthy', '--status-slow', '--status-unstable', '--status-dead']) {
      expect(a[key]).toBe(b[key]);
    }
    expect(a['--agent-error']).toBe(SEMANTIC_TOKENS.error);
    expect(a['--status-dead']).toBe(SEMANTIC_TOKENS.statusDead);
  });

  it('is plain-serializable (structuredClone round-trips identically)', () => {
    const vars = buildThemeVars(getTheme('nord'));
    expect(structuredClone(vars)).toEqual(vars);
    // Every value is a string — safe to ship over postMessage / to a native host.
    expect(Object.values(vars).every((v) => typeof v === 'string')).toBe(true);
  });
});
