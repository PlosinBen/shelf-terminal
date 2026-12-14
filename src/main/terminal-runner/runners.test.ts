import { describe, expect, it, vi } from 'vitest';
import { createTerminalInitTokens } from '@shared/terminal-init-osc';
import { log } from '@shared/logger';
import { freezeTerminalLaunchPlan, type TerminalLaunchPlan } from '../connector/launch-plan';
import { classifyTerminalShell, RUNNER_KIND, type TerminalRunnerSelection } from './selector';
import { prepareRunnerLaunch } from './runners';
import { BASH_SHIM_VERSION, ZSH_SHIM_VERSION } from './shim-versions';

function compatibilityPlan(): TerminalLaunchPlan {
  return freezeTerminalLaunchPlan({
    kind: 'compatibility', executable: 'ssh', args: ['opaque'], cwd: '/home/test', env: {}, logContext: 'test',
  });
}

function runtime() {
  return {
    createInterpreterLaunchPlan: vi.fn((
      cwd: string,
      interpreter: string,
      interpreterArgs: readonly string[],
      env: Record<string, string>,
      requiredEnv: Record<string, string>,
      preserveEnv: readonly { source: string; target: string }[],
    ) => freezeTerminalLaunchPlan({
      kind: 'interpreter', executable: interpreter, args: interpreterArgs, cwd,
      env: { ...env, ...requiredEnv }, logContext: JSON.stringify(preserveEnv),
    })),
  };
}

const tokens = createTerminalInitTokens('fixed_nonce');
const history = {
  projectRoot: '/home/ben/.shelf/apps/app-1/projects/project-1',
  historyRoot: '/home/ben/.shelf/apps/app-1/projects/project-1/shell-history',
  zsh: '/home/ben/.shelf/apps/app-1/projects/project-1/shell-history/zsh',
  bash: '/home/ben/.shelf/apps/app-1/projects/project-1/shell-history/bash',
  zshShimDir: '/home/ben/.shelf/apps/app-1/shell-init/zsh/v2',
  zshShim: '/home/ben/.shelf/apps/app-1/shell-init/zsh/v2/.zshenv',
};

function context(selection: TerminalRunnerSelection) {
  return {
    runtime: runtime() as any,
    selection,
    cwd: '/work',
    appId: 'app-1',
    projectId: 'project-1',
    nonce: 'fixed_nonce',
    tokens,
    initScript: 'export READY=1',
    env: { PROJECT_ENV: 'value' },
    requiredEnv: { BROWSER: '/shelf-browser' },
  };
}

describe('prepareRunnerLaunch', () => {
  it.each([
    [RUNNER_KIND.zsh, ZSH_SHIM_VERSION],
    [RUNNER_KIND.bash, BASH_SHIM_VERSION],
  ] as const)('records %s isolation fallback without the exception message', async (kind, shimVersion) => {
    using error = vi.spyOn(log, 'error').mockImplementation(() => {});
    const interpreter = `/bin/${kind}`;
    const ctx = context({ kind, interpreter });
    const install = vi.fn().mockRejectedValue(new Error(
      `private error: ${ctx.initScript} ${JSON.stringify(ctx.env)}`,
    ));
    const prepared = await prepareRunnerLaunch(ctx, {
      ensureHistory: vi.fn().mockResolvedValue({ ...history, historyFile: history[kind] }),
      installBashShim: install,
      installZshShim: install,
    });
    expect(prepared).toMatchObject({ mode: 'native', historyIsolation: 'unconfirmed', plan: { executable: interpreter } });
    expect(error).toHaveBeenCalledExactlyOnceWith('terminal-history', 'shell-isolation-fallback', {
      projectId: ctx.projectId, runner: kind, shimVersion, stage: 'install-shim',
    });
  });

  it('passes an opaque compatibility plan through NativeRunner unchanged', async () => {
    const plan = compatibilityPlan();
    const prepared = await prepareRunnerLaunch(context({ kind: RUNNER_KIND.native, compatibilityPlan: plan }));

    expect(prepared.plan).toBe(plan);
    expect(prepared.mode).toBe('native');
  });

  it('launches a resolved unsupported shell once with Native policy', async () => {
    const ctx = context({ kind: RUNNER_KIND.native, interpreter: '/usr/bin/fish' });
    const prepared = await prepareRunnerLaunch(ctx);

    expect(ctx.runtime.createInterpreterLaunchPlan).toHaveBeenCalledWith(
      '/work', '/usr/bin/fish', ['-l'], { PROJECT_ENV: 'value' }, { BROWSER: '/shelf-browser' }, [],
    );
    expect(prepared.mode).toBe('native');
  });

  it.each([
    ['CMD.EXE', []],
    ['C:\\Program Files\\Git\\bin\\BASH.EXE', ['-l']],
    ['C:\\Custom\\shell.exe', []],
  ])('uses the native Windows arguments for %s', async (interpreter, args) => {
    const prepared = await prepareRunnerLaunch(context(classifyTerminalShell(interpreter, true)));
    expect(prepared.plan).toMatchObject({ executable: interpreter, args });
  });

  it('prepares zsh with app-level ZDOTDIR shim and project history', async () => {
    const ctx = context({ kind: RUNNER_KIND.zsh, interpreter: '/bin/zsh' });
    const ensureHistory = vi.fn(() => Promise.resolve({ ...history, historyFile: history.zsh }));
    const installShim = vi.fn(() => Promise.resolve());

    const prepared = await prepareRunnerLaunch(ctx, { ensureHistory, installZshShim: installShim, installBashShim: vi.fn() });

    expect(ensureHistory).toHaveBeenCalledWith(ctx.runtime, 'zsh', 'app-1', 'project-1');
    expect(installShim).toHaveBeenCalledWith(ctx.runtime, '/home/ben', history.zshShim);
    const requiredEnv = ctx.runtime.createInterpreterLaunchPlan.mock.calls[0][4];
    expect(requiredEnv).toMatchObject({
      ZDOTDIR: history.zshShimDir,
      SHELF_HISTORY_FILE: history.zsh,
      SHELF_INIT_NONCE: 'fixed_nonce',
    });
    expect(ctx.runtime.createInterpreterLaunchPlan.mock.calls[0][5]).toEqual([
      { source: 'ZDOTDIR', target: 'SHELF_ORIGINAL_ZDOTDIR' },
    ]);
    expect(prepared).toMatchObject({ mode: 'explicit', directiveMode: 'shell', historyIsolation: 'attempted' });
  });

  it('loads the Bash rc shim before wrapping user prompt hooks', async () => {
    const ctx = context({ kind: RUNNER_KIND.bash, interpreter: '/bin/bash' });
    const ensureHistory = vi.fn(() => Promise.resolve({ ...history, historyFile: history.bash }));

    const installBashShim = vi.fn();
    const prepared = await prepareRunnerLaunch(ctx, { ensureHistory, installZshShim: vi.fn(), installBashShim });

    const requiredEnv = ctx.runtime.createInterpreterLaunchPlan.mock.calls[0][4];
    expect(requiredEnv.HISTFILE).toBe(history.bash);
    const rc = '/home/ben/.shelf/apps/app-1/shell-init/bash/v1/bashrc';
    expect(installBashShim).toHaveBeenCalledWith(ctx.runtime, '/home/ben', rc);
    expect(prepared.plan.args).toEqual(['--noprofile', '--rcfile', rc, '-i']);
    expect(requiredEnv).not.toHaveProperty('PROMPT_COMMAND');
    expect(prepared).toMatchObject({ mode: 'explicit', directiveMode: 'shell', historyIsolation: 'attempted' });
  });

  it('preserves the selected PowerShell path and separates bootstrap statements', async () => {
    const interpreter = 'C:\\Program Files\\PowerShell\\7\\PWSH.EXE';
    const ctx = context({ kind: RUNNER_KIND.powerShell, interpreter });
    const prepared = await prepareRunnerLaunch(ctx);
    const call = ctx.runtime.createInterpreterLaunchPlan.mock.calls[0];

    expect(call[1]).toBe(interpreter);
    expect(call[2].slice(0, 2)).toEqual(['-NoExit', '-EncodedCommand']);
    const bootstrap = Buffer.from(call[2][2], 'base64').toString('utf16le');
    expect(bootstrap).toContain('$__shelfEsc=[char]27\n$__shelfBel=[char]7\n');
    expect(bootstrap).toContain('finally {');
    expect(bootstrap).toContain('terminal-init');
    expect(bootstrap).toContain('$succeeded = $?');
    expect(bootstrap).toContain('$global:LASTEXITCODE = $nativeStatus');
    expect(bootstrap).toContain("$location.Provider.Name -eq 'FileSystem'");
    expect(bootstrap).toContain('[Uri]::EscapeDataString');
    expect(bootstrap).not.toContain(']133;C');
    expect(call[4]).not.toHaveProperty('HISTFILE');
    expect(prepared).toMatchObject({ mode: 'explicit', directiveMode: 'none', historyIsolation: 'native' });
  });
});
