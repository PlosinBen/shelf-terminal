import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/defaults';
import { firstSettingsIssue } from './validation';

afterEach(() => vi.unstubAllGlobals());

describe('Settings Appearance validation', () => {
  it.each([
    ['fontSize', 'terminal-font-size'],
    ['scrollback', 'scrollback-lines'],
    ['commandPreviewLines', 'command-preview-lines'],
    ['agentMessageGap', 'agent-message-gap'],
  ] as const)('routes invalid %s to Appearance', (field, id) => {
    const draft = { ...DEFAULT_SETTINGS, [field]: NaN };
    expect(firstSettingsIssue(draft, DEFAULT_SETTINGS)).toMatchObject({ tab: 'appearance', id });
  });

  it.each([
    ['interfaceFontFamily', 'interface-font-stack'],
    ['fontFamily', 'monospace-font-stack'],
  ] as const)('routes invalid %s to Appearance', (field, id) => {
    vi.stubGlobal('CSS', { supports: () => false });
    const draft = { ...DEFAULT_SETTINGS, [field]: '' };
    expect(firstSettingsIssue(draft, DEFAULT_SETTINGS)).toMatchObject({ tab: 'appearance', id });
  });
});
