import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { CODEX_PROVIDER, FAKE_PROVIDER } from '@shared/agent-providers';
import type { Connection } from '@shared/types';

// Capture the handlers registered via ipcMain.handle so we can invoke them.
const handlers = new Map<string, (...a: any[]) => any>();
vi.mock('../projects/repository-provider', () => ({
  getProjectsRepository: () => ({ getAll: () => [], get: (id: string) => id === 'child' ? child : ({ id: 'p', cwd: '/repo', connection, allowedAgentProviders }) }),
}));
vi.mock('../worktree/reconcile', () => ({ inspectWorktreeTarget: () => ({
  source: confirmedSource,
  probe: { git: (cwd: string, ...args: string[]) => args[0] === 'rev-parse' ? '' :
    createConnector(connection).exec(cwd, args.map(arg => "'" + arg + "'").join(' ')) },
}) }));
vi.mock('./main-frame', () => ({ canAccessProjectFrame: () => true }));
vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...a: any[]) => any) => handlers.set(ch, fn) },
}));

// A scriptable connector: exec(cwd, cmd) resolves whatever `execImpl` returns.
let execImpl: (cwd: string, cmd: string) => Promise<{ stdout: string; stderr: string }>;
const execCalls: Array<{ cwd: string; cmd: string }> = [];
vi.mock('../connector', () => ({
  createConnector: vi.fn(() => ({
    exec: (cwd: string, cmd: string) => {
      execCalls.push({ cwd, cmd });
      return execImpl(cwd, cmd);
    },
  })),
}));

const { createConnector } = await import('../connector');
const { registerGitHandlers } = await import('./git');
const { IPC } = await import('@shared/ipc-channels');

let allowedAgentProviders: readonly import('@shared/agent-providers').AgentProvider[] | undefined;
const connection = { type: 'local' } as unknown as Connection;

const confirmedSource = { commit: 'a'.repeat(40), branch: 'feature', identity: {
  checkoutPath: '/repo-feature', gitDir: '/repo/.git/worktrees/feature', commonDir: '/repo/.git',
} };
const child = { id: 'child', cwd: '/repo-feature', connection, parentProjectId: 'p' };
beforeEach(() => {
  delete process.env.SHELF_TEST_MODE;
  allowedAgentProviders = undefined;
  handlers.clear();
  execCalls.length = 0;
  vi.mocked(createConnector).mockClear();
  execImpl = async () => ({ stdout: '', stderr: '' });
  registerGitHandlers();
});

describe('GIT_WORKTREE_ADD captures the parent baseBranch', () => {
  it('returns the parent checked-out branch as baseBranch', async () => {
    execImpl = async (_cwd, cmd) => {
      if (cmd.includes('rev-parse --abbrev-ref HEAD')) return { stdout: 'main\n', stderr: '' };
      return { stdout: '', stderr: '' };
    };

    const res = await handlers.get(IPC.GIT_WORKTREE_ADD)!({}, {
      connection,
      cwd: '/repo',
      branch: 'feature/x',
      newBranch: true,
    });

    expect(res.ok).toBe(true);
    expect(res.baseBranch).toBe('main');
    // HEAD must be read BEFORE the worktree is created (parent state at cut time).
    const revParseIdx = execCalls.findIndex((c) => c.cmd.includes('rev-parse'));
    const addIdx = execCalls.findIndex((c) => c.cmd.includes('worktree add'));
    expect(revParseIdx).toBeGreaterThanOrEqual(0);
    expect(revParseIdx).toBeLessThan(addIdx);
  });

  it('leaves baseBranch undefined on detached HEAD (no guessing)', async () => {
    execImpl = async (_cwd, cmd) => {
      if (cmd.includes('rev-parse --abbrev-ref HEAD')) return { stdout: 'HEAD\n', stderr: '' };
      return { stdout: '', stderr: '' };
    };

    const res = await handlers.get(IPC.GIT_WORKTREE_ADD)!({}, {
      connection,
      cwd: '/repo',
      branch: 'feature/x',
      newBranch: true,
    });

    expect(res.ok).toBe(true);
    expect(res.baseBranch).toBeUndefined();
  });

  it('does not fail creation when HEAD detection errors', async () => {
    execImpl = async (_cwd, cmd) => {
      if (cmd.includes('rev-parse --abbrev-ref HEAD')) throw new Error('git blew up');
      return { stdout: '', stderr: '' };
    };

    const res = await handlers.get(IPC.GIT_WORKTREE_ADD)!({}, {
      connection,
      cwd: '/repo',
      branch: 'feature/x',
      newBranch: true,
    });

    expect(res.ok).toBe(true);
    expect(res.baseBranch).toBeUndefined();
  });
});

describe('GIT_WORKTREE_ADD startup selection', () => {
  beforeEach(() => { vi.stubEnv('DEV', false); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each([
    { startupTerminal: false },
    { startupTerminal: 'false' },
    { startupAgentProvider: 'unknown' },
    { startupAgentProvider: '' },
    { startupAgentProvider: null },
    { startupAgentProvider: FAKE_PROVIDER },
    null,
  ])('rejects invalid startup %j before invoking Git', async (startup) => {
    const result = await handlers.get(IPC.GIT_WORKTREE_ADD)!({}, {
      connection, cwd: '/repo', projectId: 'p', branch: 'feature/startup', newBranch: true, startup,
    });
    expect(result).toMatchObject({ ok: false, error: expect.any(String) });
    expect(execCalls).toEqual([]);
    expect(createConnector).not.toHaveBeenCalled();
  });

  it.each([
    undefined, {}, { startupTerminal: true },
    { startupAgentProvider: CODEX_PROVIDER },
    { startupAgentProvider: CODEX_PROVIDER, startupTerminal: false },
  ])('accepts compatible startup %j', async (startup) => {
    const result = await handlers.get(IPC.GIT_WORKTREE_ADD)!({}, {
      connection, cwd: '/repo', projectId: 'p', branch: 'feature/startup', newBranch: true, startup,
    });
    expect(result.ok).toBe(true);
    expect(execCalls.some(({ cmd }) => cmd.includes('git worktree add'))).toBe(true);
  });

  it('rechecks the registered project policy before the Git mutation', async () => {
    execImpl = async () => {
      allowedAgentProviders = [];
      return { stdout: 'main', stderr: '' };
    };
    const result = await handlers.get(IPC.GIT_WORKTREE_ADD)!({}, {
      connection, cwd: '/repo', projectId: 'p', branch: 'feature/revoked', newBranch: true,
      startup: { startupAgentProvider: CODEX_PROVIDER },
    });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('Allowed Agent Providers') });
    expect(execCalls).toHaveLength(1);
    expect(execCalls[0].cmd).toContain('rev-parse');
  });

  it('allows internal providers only in a development build', async () => {
    vi.stubEnv('DEV', true);
    const result = await handlers.get(IPC.GIT_WORKTREE_ADD)!({}, {
      connection, cwd: '/repo', projectId: 'p', branch: 'feature/dev', newBranch: true,
      startup: { startupAgentProvider: FAKE_PROVIDER, startupTerminal: false },
    });
    expect(result.ok).toBe(true);
  });
});

describe('GIT_WORKTREE_REMOVE', () => {
  it('refuses a missing, changed, or mismatched confirmation without running Git removal', async () => {
    for (const expected of [undefined, { ...confirmedSource, commit: 'b'.repeat(40) },
      { ...confirmedSource, identity: { ...confirmedSource.identity, checkoutPath: '/other' } }]) {
      await expect(handlers.get(IPC.GIT_WORKTREE_REMOVE)!({}, 'child', expected))
        .resolves.toMatchObject({ ok: false, error: expect.stringContaining('Worktree source changed') });
    }
    expect(execCalls).toEqual([]);
  });

  it('removes the worktree without --force so git can refuse dirty leftovers', async () => {
    const res = await handlers.get(IPC.GIT_WORKTREE_REMOVE)!({}, 'child', confirmedSource);

    expect(res).toEqual({ ok: true });
    expect(execCalls).toEqual([
      { cwd: '/repo', cmd: "'worktree' 'remove' '--' '/repo-feature'" },
    ]);
  });

  it('returns a real Git refusal without forcing removal', async () => {
    execImpl = async () => { throw new Error('contains untracked files'); };
    const result = await handlers.get(IPC.GIT_WORKTREE_REMOVE)!({}, 'child', confirmedSource);
    expect(result).toEqual({ ok: false, error: 'contains untracked files' });
    expect(execCalls).toHaveLength(1);
    expect(execCalls[0].cmd).not.toContain('--force');
  });
});
