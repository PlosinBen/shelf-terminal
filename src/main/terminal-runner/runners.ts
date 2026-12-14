import path from 'node:path';
import type { TerminalInitTokens } from '@shared/terminal-init-osc';
import { log } from '@shared/logger';
import type { ConnectorRuntime } from '../connector/runtime';
import type { TerminalLaunchPlan } from '../connector/launch-plan';
import { bashShimPath, ensureTargetHistory, type TargetHistorySelection } from './history-path';
import { installBashShim } from './bash-shim';
import { installZshShim } from './zsh-shim';
import powerShellIntegration from './powershell-integration.ps1?raw';
import { RUNNER_KIND, type TerminalRunnerSelection } from './selector';
import { BASH_SHIM_VERSION, ZSH_SHIM_VERSION } from './shim-versions';

const RUNNER_ENV = {
  nonce: 'SHELF_INIT_NONCE',
  runnerReady: 'SHELF_INIT_RUNNER_READY',
  runnerUnconfirmed: 'SHELF_INIT_RUNNER_UNCONFIRMED',
  initScript: 'SHELF_INIT_SCRIPT',
  initSuccess: 'SHELF_INIT_SCRIPT_SUCCESS',
  initFailure: 'SHELF_INIT_SCRIPT_FAILURE',
  initCancelled: 'SHELF_INIT_SCRIPT_CANCELLED',
  historyFile: 'SHELF_HISTORY_FILE',
} as const;

export interface RunnerLaunchContext {
  readonly runtime: ConnectorRuntime;
  readonly selection: TerminalRunnerSelection;
  readonly cwd: string;
  readonly appId: string;
  readonly projectId: string;
  readonly nonce: string;
  readonly tokens: TerminalInitTokens;
  readonly initScript?: string;
  readonly env?: Record<string, string>;
  readonly requiredEnv?: Record<string, string>;
  readonly terminalHost?: string;
  readonly shellIntegrationId?: string;
}

export interface PreparedRunnerLaunch {
  readonly plan: TerminalLaunchPlan;
  readonly mode: 'explicit' | 'native';
  readonly directiveMode: 'shell' | 'none';
  readonly historyIsolation: 'attempted' | 'native' | 'unconfirmed';
}

export interface RunnerDependencies {
  ensureHistory: typeof ensureTargetHistory;
  installZshShim: typeof installZshShim;
  installBashShim: typeof installBashShim;
}

const DEFAULT_DEPENDENCIES: RunnerDependencies = {
  ensureHistory: ensureTargetHistory,
  installZshShim,
  installBashShim,
};

export async function prepareRunnerLaunch(
  context: RunnerLaunchContext,
  dependencies: RunnerDependencies = DEFAULT_DEPENDENCIES,
): Promise<PreparedRunnerLaunch> {
  switch (context.selection.kind) {
    case RUNNER_KIND.zsh:
      return prepareZsh(context, context.selection.interpreter, dependencies);
    case RUNNER_KIND.bash:
      return prepareBash(context, context.selection.interpreter, dependencies);
    case RUNNER_KIND.powerShell:
      return preparePowerShell(context, context.selection.interpreter);
    case RUNNER_KIND.native:
      return prepareNative(context, context.selection);
  }
}

async function prepareZsh(
  context: RunnerLaunchContext,
  interpreter: string,
  dependencies: RunnerDependencies,
): Promise<PreparedRunnerLaunch> {
  let stage = 'prepare-history';
  try {
    const history = await dependencies.ensureHistory(
      context.runtime, 'zsh', context.appId, context.projectId,
    );
    stage = 'install-shim';
    await dependencies.installZshShim(
      context.runtime,
      targetHome(history),
      history.zshShim,
    );
    stage = 'prepare-launch';
    const plan = context.runtime.createInterpreterLaunchPlan(
      context.cwd,
      interpreter,
      ['-l'],
      context.env,
      {
        ...context.requiredEnv,
        ZDOTDIR: history.zshShimDir,
        ...runnerEnvironment(context, history.historyFile),
      },
      [{ source: 'ZDOTDIR', target: 'SHELF_ORIGINAL_ZDOTDIR' }],
    );
    return Object.freeze({
      plan, mode: 'explicit', directiveMode: 'shell', historyIsolation: 'attempted',
    });
  } catch {
    log.error('terminal-history', 'shell-isolation-fallback', {
      projectId: context.projectId, runner: RUNNER_KIND.zsh, shimVersion: ZSH_SHIM_VERSION, stage,
    });
    return plainUnixRunner(context, interpreter);
  }
}

async function prepareBash(
  context: RunnerLaunchContext,
  interpreter: string,
  dependencies: RunnerDependencies,
): Promise<PreparedRunnerLaunch> {
  let stage = 'prepare-history';
  try {
    const history = await dependencies.ensureHistory(
      context.runtime, 'bash', context.appId, context.projectId,
    );
    stage = 'install-shim';
    const home = targetHome(history);
    const shim = bashShimPath(home, context.appId);
    await dependencies.installBashShim(context.runtime, home, shim);
    stage = 'prepare-launch';
    const plan = context.runtime.createInterpreterLaunchPlan(
      context.cwd,
      interpreter,
      ['--noprofile', '--rcfile', shim, '-i'],
      context.env,
      {
        ...context.requiredEnv,
        HISTFILE: history.historyFile,
        ...runnerEnvironment(context, history.historyFile),
      },
      [],
    );
    return Object.freeze({
      plan, mode: 'explicit', directiveMode: 'shell', historyIsolation: 'attempted',
    });
  } catch {
    log.error('terminal-history', 'shell-isolation-fallback', {
      projectId: context.projectId, runner: RUNNER_KIND.bash, shimVersion: BASH_SHIM_VERSION, stage,
    });
    return plainUnixRunner(context, interpreter);
  }
}

function preparePowerShell(context: RunnerLaunchContext, interpreter: string): PreparedRunnerLaunch {
  const plan = context.runtime.createInterpreterLaunchPlan(
    context.cwd,
    interpreter,
    ['-NoExit', '-EncodedCommand', Buffer.from(buildPowerShellBootstrap(), 'utf16le').toString('base64')],
    context.env,
    { ...context.requiredEnv, ...runnerEnvironment(context) },
    [],
  );
  return Object.freeze({
    plan, mode: 'explicit', directiveMode: 'none', historyIsolation: 'native',
  });
}

function prepareNative(
  context: RunnerLaunchContext,
  selection: Extract<TerminalRunnerSelection, { kind: typeof RUNNER_KIND.native }>,
): PreparedRunnerLaunch {
  const plan = 'compatibilityPlan' in selection
    ? selection.compatibilityPlan
    : context.runtime.createInterpreterLaunchPlan(
      context.cwd,
      selection.interpreter,
      !selection.windows || /^bash(?:\.exe)?$/i.test(path.win32.basename(selection.interpreter)) ? ['-l'] : [],
      context.env,
      context.requiredEnv,
      [],
    );
  return Object.freeze({ plan, mode: 'native', directiveMode: 'none', historyIsolation: 'native' });
}

function plainUnixRunner(context: RunnerLaunchContext, interpreter: string): PreparedRunnerLaunch {
  const plan = context.runtime.createInterpreterLaunchPlan(
    context.cwd, interpreter, ['-l'], context.env, context.requiredEnv, [],
  );
  return Object.freeze({
    plan, mode: 'native', directiveMode: 'none', historyIsolation: 'unconfirmed',
  });
}

function runnerEnvironment(
  context: RunnerLaunchContext,
  historyFile?: string,
): Record<string, string> {
  return {
    SHELF_TERMINAL_HOST: context.terminalHost ?? '',
    SHELF_TERMINAL_ID: context.shellIntegrationId ?? '',
    [RUNNER_ENV.nonce]: context.nonce,
    [RUNNER_ENV.runnerReady]: context.tokens.runnerReady,
    [RUNNER_ENV.runnerUnconfirmed]: context.tokens.runnerIsolationUnconfirmed,
    [RUNNER_ENV.initScript]: context.initScript ?? '',
    [RUNNER_ENV.initSuccess]: context.tokens.initScriptSuccess,
    [RUNNER_ENV.initFailure]: context.tokens.initScriptFailure,
    [RUNNER_ENV.initCancelled]: context.tokens.initScriptCancelled,
    ...(historyFile ? { [RUNNER_ENV.historyFile]: historyFile } : {}),
  };
}

function targetHome(history: TargetHistorySelection): string {
  const marker = '/.shelf/';
  const index = history.projectRoot.indexOf(marker);
  if (index <= 0) throw new Error('Cannot derive target home from history namespace');
  return history.projectRoot.slice(0, index);
}

function buildPowerShellBootstrap(): string {
  return [
    "$__shelfEsc=[char]27",
    "$__shelfBel=[char]7",
    '[Console]::Out.Write("$__shelfEsc]6973;terminal-init;1;$env:SHELF_INIT_RUNNER_READY$__shelfBel")',
    'if ($env:SHELF_INIT_SCRIPT) {',
    '  $__shelfToken=$env:SHELF_INIT_SCRIPT_CANCELLED',
    '  try { . ([ScriptBlock]::Create($env:SHELF_INIT_SCRIPT)); $__shelfToken = if ($?) { $env:SHELF_INIT_SCRIPT_SUCCESS } else { $env:SHELF_INIT_SCRIPT_FAILURE } }',
    '  catch [System.Management.Automation.PipelineStoppedException] { $__shelfToken=$env:SHELF_INIT_SCRIPT_CANCELLED }',
    '  catch { $__shelfToken=$env:SHELF_INIT_SCRIPT_FAILURE }',
    '  finally { [Console]::Out.Write("$__shelfEsc]6973;terminal-init;1;$__shelfToken$__shelfBel") }',
    '}',
    "Remove-Item Env:SHELF_INIT_NONCE,Env:SHELF_INIT_RUNNER_READY,Env:SHELF_INIT_RUNNER_UNCONFIRMED,Env:SHELF_INIT_SCRIPT,Env:SHELF_INIT_SCRIPT_SUCCESS,Env:SHELF_INIT_SCRIPT_FAILURE,Env:SHELF_INIT_SCRIPT_CANCELLED -ErrorAction SilentlyContinue",
    'Remove-Variable __shelfEsc,__shelfBel,__shelfToken -ErrorAction SilentlyContinue',
    powerShellIntegration,
  ].join('\n');
}
