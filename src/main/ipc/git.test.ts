import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { CODEX_PROVIDER, FAKE_PROVIDER } from '@shared/agent-providers';
import type { Connection } from '@shared/types';

// Capture the handlers registered via ipcMain.handle so we can invoke them.
const handlers = new Map<string, (...a: any[]) => any>();
vi.mock('../projects/repository-provider', () => ({
  getProjectsRepository: () => ({ getAll: () => [], get: () => ({ id: 'p', cwd: '/repo', connection, allowedAgentProviders }) }),
}));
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

beforeEach(() => {
  delete process.env.SHELF_TEST_MODE;
  delete process.env.SHELF_TEST_GIT_MIGRATE_NOTE_ERROR;
  delete process.env.SHELF_TEST_GIT_WORKTREE_REMOVE_ERROR;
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
  it('removes the worktree without --force so git can refuse dirty leftovers', async () => {
    const res = await handlers.get(IPC.GIT_WORKTREE_REMOVE)!({}, {
      connection,
      cwd: '/repo',
      worktreePath: '/repo-feature',
    });

    expect(res).toEqual({ ok: true });
    expect(execCalls).toEqual([
      { cwd: '/repo', cmd: 'git worktree remove "/repo-feature"' },
    ]);
  });

  it('can inject a test-mode failure for create rollback E2E coverage', async () => {
    process.env.SHELF_TEST_MODE = '1';
    process.env.SHELF_TEST_GIT_WORKTREE_REMOVE_ERROR = 'forced remove failure';

    const res = await handlers.get(IPC.GIT_WORKTREE_REMOVE)!({}, {
      connection,
      cwd: '/repo',
      worktreePath: '/repo-feature',
    });

    expect(res).toEqual({ ok: false, error: 'forced remove failure' });
    expect(execCalls).toHaveLength(0);
  });
});

describe('GIT_MIGRATE_NOTE', () => {
  it('passes multiple note paths to the batch migrator', async () => {
    execImpl = async (_cwd, cmd) => {
      if (cmd.startsWith('test -f')) return { stdout: '__SHELF_NOTE_OK__\n', stderr: '' };
      return { stdout: '', stderr: '' };
    };

    const res = await handlers.get(IPC.GIT_MIGRATE_NOTE)!({}, {
      connection,
      baseCwd: '/repo',
      worktreeCwd: '/repo-feature',
      notePaths: ['.agent/features/a.md', '.agent/features/b.md'],
    });

    expect(res).toEqual({ ok: true, migrated: true });
    expect(execCalls.some((c) => c.cmd.includes('/repo/.agent/features/a.md'))).toBe(true);
    expect(execCalls.some((c) => c.cmd.includes('/repo/.agent/features/b.md'))).toBe(true);
  });

  it('can inject a test-mode migration failure for create recovery E2E coverage', async () => {
    process.env.SHELF_TEST_MODE = '1';
    process.env.SHELF_TEST_GIT_MIGRATE_NOTE_ERROR = 'forced migrate failure';

    const res = await handlers.get(IPC.GIT_MIGRATE_NOTE)!({}, {
      connection,
      baseCwd: '/repo',
      worktreeCwd: '/repo-feature',
      notePaths: ['.agent/features/a.md'],
    });

    expect(res).toEqual({ ok: false, error: 'forced migrate failure' });
    expect(execCalls).toHaveLength(0);
  });
});

describe('GIT_RESTORE_NOTES', () => {
  it('returns migrated=false when the worktree has no feature notes', async () => {
    execImpl = async (_cwd, cmd) => {
      if (cmd.includes('for f in "$dir"/*.md')) return { stdout: '', stderr: '' };
      return { stdout: '', stderr: '' };
    };

    const res = await handlers.get(IPC.GIT_RESTORE_NOTES)!({}, {
      connection,
      baseCwd: '/repo',
      worktreeCwd: '/repo-feature',
      featureNoteDir: '.agent/features',
    });

    expect(res).toEqual({ ok: true, migrated: false });
  });

  it('fails loud when restore would overwrite a base note', async () => {
    execImpl = async (_cwd, cmd) => {
      if (cmd.includes('for f in "$dir"/*.md')) {
        return { stdout: '===SHELF_NOTE:.agent/features/x.md===\n---\ntitle: X\n---\n', stderr: '' };
      }
      if (cmd.startsWith('test ! -e')) return { stdout: '__SHELF_NOTE_MISSING__\n', stderr: '' };
      return { stdout: '', stderr: '' };
    };

    const res = await handlers.get(IPC.GIT_RESTORE_NOTES)!({}, {
      connection,
      baseCwd: '/repo',
      worktreeCwd: '/repo-feature',
      featureNoteDir: '.agent/features',
    });

    expect(res.ok).toBe(false);
    expect(res.error).toContain('already exists');
  });
});

describe('GIT_LIST_FEATURE_NOTES', () => {
  it('returns an explicit successful empty result for a missing directory', async () => {
    const res = await handlers.get(IPC.GIT_LIST_FEATURE_NOTES)!({}, {
      connection,
      cwd: '/repo',
      featureNoteDir: 'notes/features',
    });

    expect(res).toEqual({ ok: true, notes: [] });
    expect(execCalls[0]?.cmd).toContain("rel_dir='notes/features'");
  });

  it('preserves connector failures as explicit listing errors', async () => {
    execImpl = async () => { throw new Error('remote permission denied'); };
    const res = await handlers.get(IPC.GIT_LIST_FEATURE_NOTES)!({}, {
      connection,
      cwd: '/repo',
      featureNoteDir: 'notes/features',
    });

    expect(res).toEqual({ ok: false, error: 'remote permission denied' });
  });
});
