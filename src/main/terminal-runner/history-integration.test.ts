import { afterEach, describe, expect, it } from 'vitest';
import * as pty from 'node-pty';
import { execFileSync } from 'node:child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BASH_SHIM_CONTENT } from './bash-shim';
import { ZSH_SHIM_CONTENT } from './zsh-shim';

const tempDirs: string[] = [];
const modernBash = selectModernBash();

function selectModernBash(): string | undefined {
  if (process.env.SHELF_TEST_MODERN_BASH) return process.env.SHELF_TEST_MODERN_BASH;
  if (process.platform !== 'linux') return undefined;
  try {
    execFileSync('/bin/bash', ['-c', '(( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) ))'],
      { env: { ...process.env, BASH_ENV: '' }, stdio: 'ignore' });
    return '/bin/bash';
  } catch {
    return undefined;
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('effective local shell history isolation', () => {
  it('persists and reuses zsh history per project without crossing namespaces', async () => {
    if (!fs.existsSync('/bin/zsh')) return;
    const root = makeTempDir();
    const shimDir = path.join(root, 'shim');
    const originalZdotdir = path.join(root, 'original-zdotdir');
    fs.mkdirSync(shimDir, { recursive: true });
    fs.mkdirSync(originalZdotdir, { recursive: true });
    fs.writeFileSync(path.join(shimDir, '.zshenv'), ZSH_SHIM_CONTENT);
    const globalHistory = path.join(root, 'global-zsh-history');
    fs.writeFileSync(globalHistory, 'GLOBAL_BEFORE\n');
    fs.writeFileSync(
      path.join(originalZdotdir, '.zshenv'),
      `HISTFILE=${JSON.stringify(globalHistory)}\nHISTSIZE=10000\nSAVEHIST=10000\n`,
    );
    const projectA = path.join(root, 'project-a-history');
    const projectB = path.join(root, 'project-b-history');
    fs.writeFileSync(projectA, '');
    fs.writeFileSync(projectB, '');

    await runShell('/bin/zsh', ['-l'], zshEnv(root, shimDir, projectA, originalZdotdir), 'echo ZSH_PROJECT_A');
    await runShell('/bin/zsh', ['-l'], zshEnv(root, shimDir, projectB, originalZdotdir), 'echo ZSH_PROJECT_B');
    await runShell('/bin/zsh', ['-l'], zshEnv(root, shimDir, projectA, originalZdotdir), 'echo ZSH_PROJECT_A_REUSED');

    const a = fs.readFileSync(projectA, 'utf8');
    const b = fs.readFileSync(projectB, 'utf8');
    expect(a).toContain('echo ZSH_PROJECT_A');
    expect(a).toContain('echo ZSH_PROJECT_A_REUSED');
    expect(a).not.toContain('ZSH_PROJECT_B');
    expect(b).toContain('echo ZSH_PROJECT_B');
    expect(b).not.toContain('ZSH_PROJECT_A');
    expect(fs.readFileSync(globalHistory, 'utf8')).toBe('GLOBAL_BEFORE\n');
  }, 20_000);

  it('persists and reuses bash history per project without crossing namespaces', async () => {
    if (!fs.existsSync('/bin/bash')) return;
    const root = makeTempDir();
    const projectA = path.join(root, 'project-a-history');
    const projectB = path.join(root, 'project-b-history');
    fs.writeFileSync(projectA, '');
    fs.writeFileSync(projectB, '');

    const firstEnv = bashEnv(root, projectA);
    firstEnv.SHELF_INIT_SCRIPT = 'export BASH_INIT_VALUE=ready; echo BASH_INIT_OUTPUT';
    const args = bashArgs(root);
    const firstOutput = await runShell(
      '/bin/bash', args, firstEnv,
      'echo BASH_PROJECT_A:$BASH_INIT_VALUE',
    );
    await runShell('/bin/bash', args, bashEnv(root, projectB), 'echo BASH_PROJECT_B');
    await runShell('/bin/bash', args, bashEnv(root, projectA), 'echo BASH_PROJECT_A_REUSED');

    const a = fs.readFileSync(projectA, 'utf8');
    const b = fs.readFileSync(projectB, 'utf8');
    expect(firstOutput).toContain('BASH_INIT_OUTPUT');
    expect(firstOutput).toContain('init_success_token');
    expect(firstOutput).toContain('BASH_PROJECT_A:ready');
    expect(a).toContain('echo BASH_PROJECT_A:$BASH_INIT_VALUE');
    expect(a).toContain('echo BASH_PROJECT_A_REUSED');
    expect(a).not.toContain('BASH_PROJECT_B');
    expect(a).not.toContain('BASH_INIT_OUTPUT');
    expect(b).toContain('echo BASH_PROJECT_B');
    expect(b).not.toContain('BASH_PROJECT_A');
  }, 20_000);

  it.skipIf(!fs.existsSync('/bin/zsh'))('brackets the actual zsh prompt, encodes cwd and pairs command completion without recording init', async () => {
    const root = makeTempDir();
    const shim = path.join(root, 'shim');
    const cwd = path.join(root, '日本 #100%');
    fs.mkdirSync(shim);
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(shim, '.zshenv'), ZSH_SHIM_CONTENT);
    fs.writeFileSync(path.join(root, '.zshrc'), "PROMPT='ZSH_LIVE_PROMPT>'\n");
    const history = path.join(root, 'history');
    fs.writeFileSync(history, '');
    const env = zshEnv(root, shim, history, root);
    env.SHELF_INIT_SCRIPT = 'printf "INIT-HIDDEN-COMMAND\\n"';
    const output = await runShell('/bin/zsh', ['-l'], env, `cd ${JSON.stringify(cwd)}; false`);
    expect(output).toMatch(/\x1b\]133;A;aid=fixture\x07\x1b\]7;[^\x07]+\x07ZSH_LIVE_PROMPT>\x1b\]133;B;aid=fixture\x07/);
    expect(output).toContain('\x1b]133;D;1;aid=fixture\x07');
    expect(output).toContain('/%E6%97%A5%E6%9C%AC%20%23100%25\x07');
    expect(output.indexOf('INIT-HIDDEN-COMMAND')).toBeLessThan(output.indexOf('\x1b]133;C;aid=fixture\x07'));
    expect(output.match(/\x1b\]133;C;aid=fixture\x07/g)).toHaveLength(2);
    expect(fs.readFileSync(history, 'utf8')).not.toContain('INIT-HIDDEN-COMMAND');
  });

  it.skipIf(!fs.existsSync('/bin/bash'))('keeps the string prompt hook and preserves the previous status', async () => {
    const root = makeTempDir();
    const history = path.join(root, 'history');
    fs.writeFileSync(history, '');
    fs.writeFileSync(path.join(root, '.bash_profile'), '. ~/.bashrc\n');
    fs.writeFileSync(path.join(root, '.bashrc'), 'PS1="BASH_PROMPT>"\nPROMPT_COMMAND=\'printf "USER_STATUS=%s\\n" "$?"\'\n');
    const output = await runShell('/bin/bash', bashArgs(root), bashEnv(root, history), 'false');
    expect(output).toMatch(/\x1b\]133;A;aid=fixture\x07\x1b\]7;[^\x07]+\x07BASH_PROMPT>\x1b\]133;B;aid=fixture\x07/);
    expect(output).toContain('USER_STATUS=1');
    if (process.platform === 'darwin') expect(output).not.toContain('\x1b]133;C;aid=fixture\x07');
  });

  it.skipIf(!modernBash)('preserves Bash 5.1+ array hooks and PS0/PS1 while emitting precise boundaries', async () => {
    const root = makeTempDir();
    const history = path.join(root, 'history');
    fs.writeFileSync(history, '');
    fs.writeFileSync(path.join(root, '.bashrc'), [
      'PS1="BASH_PROMPT>"', 'PS0="USER_PS0>"',
      'PROMPT_COMMAND=(\'printf "FIRST=%s\\n" "$?"\' \'printf "SECOND\\n"\')',
    ].join('\n'));
    const env = bashEnv(root, history);
    env.SHELF_INIT_SCRIPT = 'printf "INIT-ONLY\\n"';
    const output = await runShell(modernBash!, bashArgs(root), env, 'false');
    expect(output).toContain('USER_PS0>\x1b]133;C;aid=fixture\x07');
    expect(output).toContain('\x1b]133;D;1;aid=fixture\x07');
    expect(output).toMatch(/FIRST=1\r?\nSECOND\r?\n/);
    expect(output).toMatch(/\x1b\]133;A;aid=fixture\x07\x1b\]7;[^\x07]+\x07BASH_PROMPT>\x1b\]133;B;aid=fixture\x07/);
    expect(output.match(/\x1b\]133;C;aid=fixture\x07/g)).toHaveLength(2);
    expect(fs.readFileSync(history, 'utf8')).not.toContain('INIT-ONLY');
  });
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-history-test-'));
  tempDirs.push(dir);
  return dir;
}

function baseEnv(home: string): Record<string, string> {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
    HOME: home,
    TERM: 'xterm-256color',
    LC_ALL: 'en_US.UTF-8',
    SHELF_INIT_NONCE: 'fixed_nonce',
    SHELF_TERMINAL_HOST: 'fixture.test',
    SHELF_TERMINAL_ID: 'fixture',
    SHELF_INIT_RUNNER_READY: 'runner_ready_token',
    SHELF_INIT_RUNNER_UNCONFIRMED: 'runner_unconfirmed_token',
    SHELF_INIT_SCRIPT: '',
    SHELF_INIT_SCRIPT_SUCCESS: 'init_success_token',
    SHELF_INIT_SCRIPT_FAILURE: 'init_failure_token',
    SHELF_INIT_SCRIPT_CANCELLED: 'init_cancelled_token',
  };
}

function zshEnv(
  home: string,
  shimDir: string,
  historyFile: string,
  originalZdotdir: string,
): Record<string, string> {
  return {
    ...baseEnv(home),
    ZDOTDIR: shimDir,
    SHELF_ORIGINAL_ZDOTDIR: originalZdotdir,
    SHELF_HISTORY_FILE: historyFile,
  };
}

function bashEnv(home: string, historyFile: string): Record<string, string> {
  return {
    ...baseEnv(home),
    HISTFILE: historyFile,
    SHELF_HISTORY_FILE: historyFile,
    PROMPT_COMMAND: '',
  };
}

function bashArgs(root: string): string[] {
  const rcfile = path.join(root, 'shelf-bashrc');
  fs.writeFileSync(rcfile, BASH_SHIM_CONTENT);
  return ['--noprofile', '--rcfile', rcfile, '-i'];
}

function runShell(
  executable: string,
  args: string[],
  env: Record<string, string>,
  command: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const shell = pty.spawn(executable, args, {
      name: 'xterm-256color', cols: 80, rows: 24, cwd: env.HOME, env,
    });
    let output = '';
    let stage = 'runner';
    const timeout = setTimeout(() => {
      shell.kill();
      reject(new Error(`shell history test timed out: ${output.slice(-1000)}`));
    }, 8_000);
    shell.onData((data) => {
      output += data;
      if (stage === 'runner' && output.includes('runner_ready_token')) {
        stage = 'prompt';
        shell.write(': __SHELF_INIT_DIRECTIVE__ fixed_nonce normal\n');
      }
      const prompts = output.match(/\x1b\]133;B;aid=fixture\x07/g)?.length ?? 0;
      if (stage === 'prompt' && prompts >= 1) {
        stage = 'command';
        shell.write(`${command}\n`);
      } else if (stage === 'command' && prompts >= 2) {
        stage = 'exit';
        shell.write('exit 0\n');
      }
    });
    shell.onExit(({ exitCode }) => {
      clearTimeout(timeout);
      if (exitCode === 0) resolve(output);
      else reject(new Error(`shell exited ${exitCode}: ${output.slice(-1000)}`));
    });
  });
}
