import { describe, it, expect } from 'vitest';
import * as os from 'node:os';
import * as path from 'node:path';
import { resolveCopilotCommand, copilotConfigHome, copilotEnv } from './helpers';

describe('resolveCopilotCommand', () => {
  it('launches the resolved binary in --acp mode', () => {
    expect(resolveCopilotCommand(() => '/opt/copilot')).toEqual({
      command: '/opt/copilot',
      args: ['--acp'],
    });
  });

  it('fails loud when the binary is missing (no silent fallback)', () => {
    expect(() => resolveCopilotCommand(() => undefined)).toThrow(/copilot CLI not found/);
  });
});

describe('copilotConfigHome', () => {
  it('names the per-app COPILOT_HOME when an appId is present', () => {
    expect(copilotConfigHome('app-42')).toBe(
      path.join(os.homedir(), '.shelf', 'apps', 'app-42', 'copilot'),
    );
  });

  it('returns undefined without app context', () => {
    expect(copilotConfigHome(undefined)).toBeUndefined();
  });
});

describe('copilotEnv', () => {
  it('sets COPILOT_HOME to the per-app config-home, preserving the base env', () => {
    const env = copilotEnv('app-42', { PATH: '/usr/bin' });
    expect(env.COPILOT_HOME).toBe(path.join(os.homedir(), '.shelf', 'apps', 'app-42', 'copilot'));
    expect(env.COPILOT_AUTO_UPDATE).toBe('false');
    expect(env.PATH).toBe('/usr/bin');
  });

  it('overrides inherited auto-update settings without mutating the base env', () => {
    const base = { COPILOT_AUTO_UPDATE: 'true' };
    const env = copilotEnv(undefined, base);
    expect(env.COPILOT_AUTO_UPDATE).toBe('false');
    expect(base.COPILOT_AUTO_UPDATE).toBe('true');
    expect(env.COPILOT_HOME).toBeUndefined();
  });
});
