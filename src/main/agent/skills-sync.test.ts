import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { removeSkillProjection, SKILL_PROJECTION_BACKUP_SUFFIX, SKILL_PROJECTION_STAGING_SUFFIX } from '@shared/skill-projection-fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Regression for the SSH tilde bug: deployment previously used
 * `base:'~'`, but syncSkillsToRemote's exec-built control commands embed the base
 * inside DOUBLE quotes (`mkdir -p "<base>/.shelf/..."`), where POSIX sh does NOT
 * expand `~` — so they targeted a literal `$HOME/~/...` junk dir while the files
 * (now via the transport) went to the real absolute home. The fix resolves an
 * absolute `$HOME` through the connector before syncing. This test drives syncSkillsForConnection
 * over ssh and asserts the control commands use the ABSOLUTE home, never `~`.
 */

const HOME = '/home/testuser';

// Capture target commands after the connector's authoritative home lookup.
const execCalls: string[] = [];
const connectorExec = vi.fn(async (_cwd: string, cmd: string) => {
  execCalls.push(cmd);
  return { stdout: '', stderr: '' };
});
const resolveHomePath = vi.fn(async () => HOME);
vi.mock('../connector', () => ({
  createConnector: () => ({
    resolveHomePath: () => resolveHomePath(),
    exec: (cwd: string, cmd: string) => connectorExec(cwd, cmd),
  }),
}));
vi.mock('electron', () => ({ app: { getPath: () => '/userdata', getAppPath: () => '/app', isPackaged: false } }));
vi.mock('@shared/logger', () => ({
  log: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), trace: vi.fn(), flushTrace: vi.fn() },
}));
vi.mock('../app-instance-id', () => ({ getAppInstanceId: () => 'app-xyz' }));
vi.mock('../skills-projection', () => ({
  skillsSourceRoot: () => os.tmpdir(),
  listSkillFilesRel: () => ['SKILL.md', 'scripts/run.sh'],
  hashSkillsTree: () => 'hash-1',
  isExecutableSkillFile: () => false,
}));

// Decouple the byte plane: capture transportPutDir, reimplement composeRemotePath.
const transportPutDir = vi.fn(async (..._args: unknown[]) => {});
vi.mock('../connector/transport', () => ({
  transportPutDir: (...args: unknown[]) => transportPutDir(...args),
  composeRemotePath: (base: string, rel: string) => `${base.replace(/\/+$/, '')}/${rel}`,
}));

describe('syncSkillsForConnection (ssh) — absolute home, no tilde', () => {
  beforeEach(() => {
    execCalls.length = 0;
    connectorExec.mockClear();
    resolveHomePath.mockClear();
    transportPutDir.mockClear();
  });

  it('resolves $HOME and targets the absolute skills dir in every control command', async () => {
    const { syncSkillsForConnection } = await import('./remote');
    await syncSkillsForConnection({ type: 'ssh', host: 'h', port: 22, user: 'testuser' } as any);

    expect(resolveHomePath).toHaveBeenCalledTimes(1);
    expect(resolveHomePath.mock.invocationCallOrder[0]).toBeLessThan(connectorExec.mock.invocationCallOrder[0]);

    const target = `${HOME}/.shelf/apps/app-xyz/skills`;
    const mkdir = execCalls.find((c) => c.includes('mkdir -p') && c.includes('.shelf/apps'));
    const synced = execCalls.find((c) => c.includes('.synced') && c.includes('printf'));
    expect(mkdir).toBeDefined();
    expect(synced).toBeDefined();
    // Absolute path, NOT a quoted literal `~` (the bug).
    expect(mkdir!).toContain(target);
    expect(synced!).toContain(target);
    for (const c of execCalls) {
      expect(c).not.toContain('"~/'); // no double-quoted tilde anywhere
    }
  });

  it('places skill bytes via the transport (type skill, appId, mapped files)', async () => {
    const { syncSkillsForConnection } = await import('./remote');
    await syncSkillsForConnection({ type: 'ssh', host: 'h', port: 22, user: 'testuser' } as any);

    expect(transportPutDir).toHaveBeenCalledTimes(1);
    const [, args] = transportPutDir.mock.calls[0] as unknown as [unknown, any];
    expect(args.type).toBe('skill');
    expect(args.context).toEqual({ appId: 'app-xyz' });
    expect(args.files).toEqual([
      { rel: 'SKILL.md', localPath: path.join(os.tmpdir(), 'SKILL.md') },
      { rel: 'scripts/run.sh', localPath: path.join(os.tmpdir(), 'scripts/run.sh') },
    ]);
  });
  it('propagates a transfer failure and retries without publishing an incomplete tree', async () => {
    const { syncSkillsForConnection } = await import('./remote');
    const connection = { type: 'ssh', host: 'h', port: 22, user: 'testuser' } as const;
    transportPutDir.mockRejectedValueOnce(new Error('transfer interrupted'));

    const interrupted = syncSkillsForConnection(connection);
    const retry = syncSkillsForConnection(connection);
    await expect(interrupted).rejects.toThrow('transfer interrupted');
    await retry;

    expect(transportPutDir).toHaveBeenCalledTimes(2);
    expect(execCalls.filter((cmd) => cmd.includes('printf') && cmd.includes('.synced'))).toHaveLength(1);
    expect(execCalls.filter((cmd) => cmd.includes(' && mv '))).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32').each(['mv', 'chmod', 'interrupted'] as const)(
    'restores the remote read-only tree and marker after a publish %s failure',
    async (operation) => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-skills-remote-'));
      const target = path.join(home, '.shelf', 'apps', 'app-xyz', 'skills');
      const staging = target + SKILL_PROJECTION_STAGING_SUFFIX;
      const failureMarker = path.join(home, 'failed');
      if (operation !== 'interrupted') {
        const predicate = operation === 'mv'
          ? '[ "$1" = "$STAGING" ] && [ "$2" = "$TARGET" ]'
          : '[ "$1" = a-w ] && [ "$2" = "$TARGET" ]';
        fs.writeFileSync(path.join(home, operation), `#!/bin/sh
if ${predicate} && [ ! -e "$FAILURE_MARKER" ]; then
  touch "$FAILURE_MARKER"
  exit 1
fi
exec /bin/${operation} "$@"
`, { mode: 0o755 });
      }
      const env = { ...process.env, PATH: `${home}:${process.env.PATH}`,
        STAGING: staging, TARGET: target, FAILURE_MARKER: failureMarker };
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'SKILL.md'), 'previous', { mode: 0o444 });
      fs.writeFileSync(path.join(target, '.synced'), 'older-hash', { mode: 0o444 });
      fs.chmodSync(target, 0o555);
      if (operation === 'interrupted') {
        fs.chmodSync(target, 0o755);
        fs.renameSync(target, target + SKILL_PROJECTION_BACKUP_SUFFIX);
        fs.mkdirSync(target);
        fs.writeFileSync(path.join(target, 'SKILL.md'), 'incomplete');
        fs.writeFileSync(path.join(target, '.synced'), 'hash-1');
        transportPutDir.mockRejectedValueOnce(new Error('next transfer interrupted'));
      }
      resolveHomePath.mockResolvedValue(home);
      connectorExec.mockImplementation(async (cwd, command) => ({
        stdout: execFileSync('/bin/sh', ['-c', command], { cwd, env, encoding: 'utf8' }),
        stderr: '',
      }));
      transportPutDir.mockImplementation(async () => {
        fs.writeFileSync(path.join(staging, 'SKILL.md'), 'next');
      });
      const { syncSkillsForConnection } = await import('./remote');
      const connection = { type: 'ssh', host: 'h', port: 22, user: 'testuser' } as const;
      try {
        await expect(syncSkillsForConnection(connection)).rejects.toThrow();
        if (operation !== 'interrupted') expect(fs.existsSync(failureMarker)).toBe(true);
        expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe('previous');
        expect(fs.readFileSync(path.join(target, '.synced'), 'utf8')).toBe('older-hash');
        expect(fs.statSync(target).mode & 0o222).toBe(0);
        expect(fs.statSync(path.join(target, 'SKILL.md')).mode & 0o222).toBe(0);
        await syncSkillsForConnection(connection);
        expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe('next');
        expect(fs.readFileSync(path.join(target, '.synced'), 'utf8')).toBe('hash-1');
        expect(fs.statSync(target).mode & 0o222).toBe(0);
        expect(fs.existsSync(target + SKILL_PROJECTION_BACKUP_SUFFIX)).toBe(false);
      } finally {
        resolveHomePath.mockResolvedValue(HOME);
        connectorExec.mockImplementation(async (_cwd, cmd) => {
          execCalls.push(cmd);
          return { stdout: '', stderr: '' };
        });
        transportPutDir.mockImplementation(async () => {});
        removeSkillProjection(home);
      }
    },
  );

});
