import { describe, expect, it, vi } from 'vitest';
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { log } from '@shared/logger';
import { installBashShim } from './bash-shim';
import { BASH_SHIM_VERSION, ZSH_SHIM_VERSION } from './shim-versions';
import { installZshShim, ZSH_SHIM_CONTENT, ZSH_SHIM_VERSION_MARKER } from './zsh-shim';

describe('zsh shim', () => {
  it('restores and sources the original ZDOTDIR before installing one-shot history bootstrap', () => {
    expect(ZSH_SHIM_CONTENT).toContain('export ZDOTDIR="$SHELF_ORIGINAL_ZDOTDIR"');
    expect(ZSH_SHIM_CONTENT).toContain('source "$ZDOTDIR/.zshenv"');
    expect(ZSH_SHIM_CONTENT).toContain('fc -p "$SHELF_HISTORY_FILE"');
    expect(ZSH_SHIM_CONTENT).toContain('add-zsh-hook -d precmd __shelf_terminal_init');
    expect(ZSH_SHIM_CONTENT).toContain(': __SHELF_INIT_DIRECTIVE__ ${SHELF_INIT_NONCE} normal');
    expect(ZSH_SHIM_CONTENT).toContain('unset SHELF_INIT_NONCE');
  });

  it('does not rewrite an already valid immutable version', async () => {
    using debug = vi.spyOn(log, 'debug').mockImplementation(() => {});
    const runtime = {
      exec: vi.fn((_cwd: string, _cmd: string) => Promise.resolve({ stdout: '', stderr: '' })),
      putFile: vi.fn((_path: string, _buffer: Buffer) => Promise.resolve()),
    };

    await installZshShim(runtime, '/home/ben', '/home/ben/.shelf/apps/app-1/shell-init/zsh/v2/.zshenv');
    await installZshShim(runtime, '/home/ben', '/home/ben/.shelf/apps/app-1/shell-init/zsh/v2/.zshenv');

    expect(runtime.exec).toHaveBeenCalledOnce();
    expect(runtime.exec.mock.calls[0][1]).toContain(ZSH_SHIM_VERSION_MARKER);
    expect(runtime.putFile).not.toHaveBeenCalled();
    expect(debug.mock.calls).toEqual([
      ['terminal-history', 'shell-shim-hash-verified', { runner: 'zsh', shimVersion: ZSH_SHIM_VERSION, stage: 'existing-shim' }],
      ['terminal-history', 'shell-shim-cache-reused', { runner: 'zsh', shimVersion: ZSH_SHIM_VERSION }],
    ]);
  });

  it('places through a temporary path and verifies when the version is absent', async () => {
    const runtime = {
      exec: vi.fn()
        .mockRejectedValueOnce(new Error('missing'))
        .mockResolvedValue({ stdout: '', stderr: '' }),
      putFile: vi.fn((_path: string, _buffer: Buffer) => Promise.resolve()),
    };
    const shim = '/home/ben/.shelf/apps/app-1/shell-init/zsh/v2/.zshenv';

    await installZshShim(runtime, '/home/ben', shim);

    expect(runtime.putFile).toHaveBeenCalledOnce();
    expect(runtime.putFile.mock.calls[0][0]).toMatch(/\.zshenv\.tmp-[A-Za-z0-9-]+$/);
    expect(runtime.putFile.mock.calls[0][1].toString('utf8')).toBe(ZSH_SHIM_CONTENT);
    expect(runtime.exec.mock.calls[1][1]).toContain(`mv`);
    expect(runtime.exec.mock.calls[2][1]).toContain(ZSH_SHIM_VERSION_MARKER);
  });

  it('verifies a newly installed shim with the target POSIX hash utility', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-zsh-shim-'));
    const shim = path.join(home, '.shelf/apps/app-1/shell-init/zsh/v2/.zshenv');
    const runtime = {
      exec: (cwd: string, cmd: string) => new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        execFile('sh', ['-c', cmd], { cwd }, (error, stdout, stderr) => {
          if (error) reject(error);
          else resolve({ stdout, stderr });
        });
      }),
      putFile: async (target: string, buffer: Buffer) => {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, buffer);
      },
    };

    try {
      await installZshShim(runtime, home, shim);
      expect(fs.readFileSync(shim, 'utf8')).toBe(ZSH_SHIM_CONTENT);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

it.each([
  ['write', 'permission-denied'],
  ['place', 'exec-error'],
  ['verify-hash', 'exec-error'],
] as const)('logs Bash shim %s failures without private details', async (stage, reason) => {
  using warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
  const runtime = {
    exec: vi.fn(async (_cwd: string, command: string): Promise<{ stdout: string; stderr: string }> => {
      throw new Error(`private-env-value ${command}`);
    }).mockRejectedValueOnce(new Error('initial hash check failed')),
    putFile: vi.fn(async (_file: string, content: Buffer) => {
      if (stage === 'write') throw Object.assign(new Error(content.toString('utf8')), { code: 'EACCES' });
    }),
  };
  if (stage === 'verify-hash') runtime.exec.mockResolvedValueOnce({ stdout: 'private-output', stderr: '' });
  await expect(installBashShim(runtime, '/private-home', '/private-home/bashrc')).rejects.toThrow();
  expect(warn).toHaveBeenCalledExactlyOnceWith('terminal-history', 'shell-shim-install-failed', {
    runner: 'bash', shimVersion: BASH_SHIM_VERSION, stage, reason,
  });
});
