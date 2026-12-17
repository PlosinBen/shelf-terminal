import { NOTES_TRASH_MCP } from '@shared/notes-trash';
import { NOTES_OP } from '@shared/markdown-note';
import { CONSULTANT_ROLE } from '@shared/agent-consultation';
import { CONFIG_CONTROL as CC } from '@shared/agent-config-control';
import { WORKTREE_MERGE as M } from '@shared/worktree-merge';
import { ANTIGRAVITY } from '@shared/antigravity';
import { AGENT_PROVIDERS, ANTIGRAVITY_PROVIDER } from '@shared/agent-providers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AGENT_INPUT_SOURCE, createAgentInputMessage } from '@shared/agent-input';
import { ACCOUNT_QUOTA_WIRE } from '@shared/account-quota';

function agentInput(content: string) {
  const result = createAgentInputMessage({ source: { kind: AGENT_INPUT_SOURCE.AGENT_VIEW }, content });
  if (!result.ok) throw new Error(result.error);
  return { inputMessage: result.message };
}
import { spawn } from 'child_process';
import * as fs from 'fs';
import { EventEmitter } from 'events';
import { MEMORY_PROCESS_ROLE, MEMORY_REPORT_STATUS, MEMORY_WIRE_TYPE } from '@shared/process-memory';
import { SHELF_MCP, SHELF_MCP_STATE, SHELF_MCP_FAILURE } from '@shared/shelf-mcp';
const { handleAppToolMock } = vi.hoisted(() => ({ handleAppToolMock: vi.fn() }));
vi.mock('./app-tool', () => ({ handleAppTool: handleAppToolMock }));

// Exercise createRemoteBackend's per-session process path with an injectable
// child process. Dispatcher behavior has its own focused test suite.
process.env.SHELF_USE_DISPATCHER = '0';

// Mock electron
vi.mock('electron', () => ({
  app: {
    getAppPath: () => '/mock/app',
    getPath: () => '/mock/user-data',
    isPackaged: false,
  },
}));

// Mock fs
vi.mock('fs', () => ({
  readFileSync: vi.fn().mockReturnValue('{"version":"1.0.0"}'),
  existsSync: vi.fn().mockReturnValue(true),
  mkdirSync: vi.fn(),
}));

// Mock child_process
vi.mock('child_process', () => ({
  spawn: vi.fn(),
  execSync: vi.fn(),
  ChildProcess: class {},
}));

// Mock logger
const logError = vi.hoisted(() => vi.fn());
vi.mock('@shared/logger', () => ({
  log: { info: vi.fn(), error: logError, warn: vi.fn(), debug: vi.fn(), trace: vi.fn(), flushTrace: vi.fn() },
}));

// Mock shell-env so spawnLocalNode's env is deterministic (no real login-shell
// resolution) and we can assert the merge keeps our flag on top.
vi.mock('../connector/shell-env', () => ({
  getShellEnv: () => ({ PATH: '/usr/bin', SHELL_ENV_MARKER: 'yes' }),
}));

function capabilitiesChild(
  payload: Record<string, unknown>,
  stopResult?: { ok: boolean; error?: string },
  autoCapabilities = true,
) {
  const child = new EventEmitter() as any;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const writes: any[] = [];
  child.stdin = {
    writableEnded: false,
    destroyed: false,
    write: vi.fn((line: string) => {
      const message = JSON.parse(line);
      writes.push(message);
      if (message.type === 'get_capabilities' && autoCapabilities) {
        queueMicrotask(() => {
          child.stdout.emit('data', Buffer.from(`${JSON.stringify({
            type: 'capabilities',
            requestId: message.requestId,
            ...payload,
          })}\n`));
        });
      }
      if (message.type === 'stop' && stopResult) {
        queueMicrotask(() => {
          child.stdout.emit('data', Buffer.from(`${JSON.stringify({
            type: 'stop_result',
            requestId: message.requestId,
            ...stopResult,
          })}\n`));
        });
      }
      return true;
    }),
    end: vi.fn(),
  };
  child.kill = vi.fn();
  return { child, writes };
}

function dispatcherChild() {
  const fixture = capabilitiesChild({}, undefined, false);
  const write = fixture.child.stdin.write.getMockImplementation();
  fixture.child.stdin.write.mockImplementation((line: string) => {
    const result = write(line);
    const { type, sid, requestId, executionId } = JSON.parse(line);
    const reply = type === 'open_session' ? { type: 'ready', sid }
      : type === 'get_capabilities' ? { type: 'capabilities', sid, requestId }
      : type === 'send' ? { type: 'status', sid, executionId, state: 'idle' }
      : undefined;
    if (reply) queueMicrotask(() => fixture.child.stdout.emit('data', Buffer.from(JSON.stringify(reply) + '\n')));
    return result;
  });
  return fixture;
}

describe('localNodeExec — local runs on Electron embedded Node (regression)', () => {
  it('uses process.execPath, not a system "node"', async () => {
    const { localNodeExec } = await import('./remote');
    const { nodeBin } = localNodeExec();
    // Regression: local must not fall back to a bare `node` from PATH — that
    // reintroduced a system-node dependency (Windows users without node).
    expect(nodeBin).not.toBe('node');
    expect(nodeBin).toBe(process.execPath);
  });

  it('sets ELECTRON_RUN_AS_NODE so the app binary behaves as plain Node', async () => {
    const { localNodeExec } = await import('./remote');
    expect(localNodeExec().env.ELECTRON_RUN_AS_NODE).toBe('1');
  });
});

describe('missing agent-server bundle → clear, surfaced error (regression)', () => {
  // Regression: a stale packaged app (version bumped, app not repackaged) resolves
  // agent-server/<newVersion>/index.mjs which doesn't exist. Before this, the local
  // path had no pre-flight check → node threw MODULE_NOT_FOUND at spawn and the UI
  // showed only the generic "Failed to start agent-server", forcing a logger dive.
  it('agentBundleMissingMessage names the version, the resolved path, and the fix step', async () => {
    const { agentBundleMissingMessage } = await import('./remote');
    const msg = agentBundleMissingMessage('/x/agent-server/9.9.9/index.mjs');
    expect(msg).toContain('/x/agent-server/9.9.9/index.mjs');
    expect(msg).toContain('1.0.0'); // version from the mocked package.json
    expect(msg).toContain('node src/agent-server/build.mjs'); // isPackaged:false in the mock
  });

  it('local getCapabilities surfaces the bundle-missing cause, not the generic error', async () => {
    // First existsSync call in the local deploy path is the bundle pre-flight → false.
    vi.mocked(fs.existsSync).mockReturnValueOnce(false);
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' } as any);
    await expect(backend.getCapabilities!('/tmp')).rejects.toThrow(/bundle not found/);
  });

  it.each(['ssh', 'docker', 'wsl'] as const)('rejects Antigravity on %s despite its null runtime binding', async (type) => {
    expect(AGENT_PROVIDERS[ANTIGRAVITY_PROVIDER].bin).toBeNull();
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type } as any, undefined, ANTIGRAVITY_PROVIDER);
    await expect(backend.getCapabilities!('/tmp')).rejects.toThrow(ANTIGRAVITY.platformError);
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('local process.execPath spawns carry ELECTRON_RUN_AS_NODE (regression: no 2nd window)', () => {
  // A local spawn of process.execPath WITHOUT ELECTRON_RUN_AS_NODE=1 boots a full
  // second Electron app window instead of a plain-Node child. The dispatcher path
  // once forgot the flag; these guard both local spawn sites via the shared
  // spawnLocalNode choke point.
  beforeEach(() => {
    vi.mocked(spawn).mockReset();
    vi.mocked(spawn).mockReturnValue({ pid: 123 } as any);
  });

  it('spawnLocalNode always sets the flag and keeps the login-shell env', async () => {
    const { spawnLocalNode } = await import('./remote');
    spawnLocalNode(process.execPath, ['/bundle/index.mjs'], '/work');
    expect(spawn).toHaveBeenCalledTimes(1);
    const [bin, args, opts] = vi.mocked(spawn).mock.calls[0] as any;
    expect(bin).toBe(process.execPath);
    expect(args).toEqual(['/bundle/index.mjs']);
    expect(opts.env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(opts.env[ANTIGRAVITY.manualLoginEnvKey]).toBe('1');
    // the flag is merged ON TOP of the login-shell env, not instead of it
    expect(opts.env.SHELL_ENV_MARKER).toBe('yes');
    expect(opts.cwd).toBe('/work');
  });

  it('stages Antigravity project env separately from the direct local executor environment', async () => {
    const { spawnLocalNode } = await import('./remote');
    const projectEnv = { PATH: '/project/bin', HOME: '/project/home', PROJECT_MARKER: 'fixture' };
    spawnLocalNode(process.execPath, ['/bundle/index.mjs'], '/work', projectEnv, ANTIGRAVITY_PROVIDER);
    expect(vi.mocked(spawn).mock.calls[0]?.[2]?.env).toEqual(expect.objectContaining({
      PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1', [ANTIGRAVITY.projectEnvKey]: JSON.stringify(projectEnv),
    }));
    expect(vi.mocked(spawn).mock.calls[0]?.[2]?.env).not.toHaveProperty('PROJECT_MARKER');
    expect(vi.mocked(spawn).mock.calls[0]?.[2]?.env).not.toHaveProperty('HOME');
  });

  it('spawnDispatcherProc local routes through the flagged spawn (THE regression)', async () => {
    const { spawnDispatcherProc } = await import('./remote');
    spawnDispatcherProc(
      { type: 'local' } as any,
      '/work',
      { nodeBin: process.execPath, indexPath: '/bundle/index.mjs' } as any,
    );
    expect(spawn).toHaveBeenCalledTimes(1);
    const [bin, args, opts] = vi.mocked(spawn).mock.calls[0] as any;
    expect(bin).toBe(process.execPath);
    expect(args).toEqual(['/bundle/index.mjs', '--role=dispatcher']);
    expect(opts.env.ELECTRON_RUN_AS_NODE).toBe('1');
  });
});

describe('remote backend', () => {
  it('identifies the capabilities deadline and discards its late successful response', async () => {
    const { createRemoteBackend } = await import('./remote');
    const { child, writes } = capabilitiesChild({}, undefined, false);
    vi.useFakeTimers();
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const backend = createRemoteBackend({ type: 'local' });
    const probe = backend.getCapabilities!('/tmp');
    const result = probe.catch((error: unknown) => error);
    const reply = (requestId: string, model: string) => child.stdout.emit('data', Buffer.from(JSON.stringify({
      type: 'capabilities', requestId, currentModel: model,
    }) + '\n'));
    try {
      await vi.advanceTimersByTimeAsync(10);
      const first = writes.find(message => message.type === 'get_capabilities');
      expect(first).toBeDefined();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await result).toMatchObject({ name: 'CapabilitiesTimeoutError' });

      const next = backend.getCapabilities!('/tmp');
      await vi.advanceTimersByTimeAsync(0);
      const second = writes.filter(message => message.type === 'get_capabilities')[1];
      reply(first.requestId, 'stale');
      reply(second.requestId, 'current');
      await expect(next).resolves.toMatchObject({ currentModel: 'current' });
    } finally {
      backend.dispose();
      vi.useRealTimers();
    }
  });

  it('does not deliver an input whose process startup was invalidated by disposal', async () => {
    const { child, writes } = capabilitiesChild({});
    vi.mocked(spawn).mockReturnValueOnce(child);
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' });
    const iterator = backend.query(agentInput('must not be delivered'), '/tmp');
    const next = iterator.next();
    try {
      await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
      backend.dispose();
      child.stdout.emit('data', Buffer.from('{"type":"ready"}\n'));
      // Flush startup/probe microtasks before inspecting any attempted send.
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(writes.filter(m => m.type === 'send')).toHaveLength(0);
      expect((await next).value).toMatchObject({ type: 'error' });
    } finally { backend.dispose(); }
  });

  it('shares the pending initialization barrier across probes and concurrent sends', async () => {
    const { child, writes } = capabilitiesChild({}, undefined, false);
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const read = vi.fn(() => ({ intent: { model: 'latest' } }));
    const backend = createRemoteBackend({ type: 'local' }, undefined, 'claude', 'session',
      undefined, undefined, undefined, undefined, undefined, undefined, vi.fn(), undefined, undefined,
      { read, onFailure: vi.fn() });
    const probe = backend.getCapabilities!('/tmp');
    const drain = async (prompt: string) => { for await (const _event of backend.query(agentInput(prompt), '/tmp')) { /* drain */ } };
    const first = drain('first');
    const second = drain('second');
    try {
      await vi.waitFor(() => expect(writes.filter(m => m.type === 'get_capabilities')).toHaveLength(1));
      expect(writes.some(m => m.type === 'send')).toBe(false);
      const reply = { type: 'capabilities', requestId: writes.find(m => m.type === 'get_capabilities').requestId };
      child.stdout.emit('data', Buffer.from(JSON.stringify(reply) + '\n'));
      await vi.waitFor(() => expect(writes.filter(m => m.type === 'send')).toHaveLength(2));
      expect(writes.filter(m => m.type === 'send').map(m => m.inputMessage.content)).toEqual(['first', 'second']);
      for (const input of writes.filter(m => m.type === 'send')) {
        child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'status', state: 'idle', executionId: input.executionId }) + '\n'));
      }
      await Promise.all([probe, first, second]);
      expect(read).toHaveBeenCalledTimes(1);
    } finally { backend.dispose(); }
  });

  it('re-reads saved intent after an auth reconnect rather than retaining initial values', async () => {
    const { child, writes } = capabilitiesChild({});
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    let intent = { model: 'first', nativeApproval: 'never' };
    const backend = createRemoteBackend({ type: 'local' }, undefined, 'codex', 'session',
      undefined, undefined, undefined, undefined, undefined, undefined, vi.fn(), undefined, undefined,
      { read: () => ({ intent }), onFailure: vi.fn() });
    try {
      await backend.getCapabilities!('/tmp');
      intent = { model: 'latest', nativeApproval: 'on-request' };
      await backend.checkAuth('/tmp');
      expect(writes.filter(m => m.type === 'get_capabilities').map(m => m.intent)).toEqual([
        { model: 'first', nativeApproval: 'never' }, intent,
      ]);
      expect(writes.map(m => m.type)).toEqual(['get_capabilities', 'reconnect', 'get_capabilities']);
    } finally { backend.dispose(); }
  });

  it('requests quota from the existing direct executor only after explicit View readiness', async () => {
    const { child, writes } = capabilitiesChild({});
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' }, undefined, 'codex', 'session');
    try {
      backend.refreshAccountQuota?.();
      expect(writes).toEqual([]);
      await backend.getCapabilities!('/tmp');
      expect(writes.map(m => m.type)).toEqual(['get_capabilities']);
      backend.refreshAccountQuota?.();
      expect(writes.map(m => m.type)).toEqual(['get_capabilities', ACCOUNT_QUOTA_WIRE.REFRESH]);
      expect(writes[1]).toMatchObject({ provider: 'codex', appId: expect.any(String) });
    } finally { backend.dispose(); }
  });

  it('initializes each new exec with current intent before input, without replaying prefs in send', async () => {
    const { createRemoteBackend } = await import('./remote');
    const first = capabilitiesChild({});
    const second = capabilitiesChild({});
    for (const fixture of [first, second]) vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => fixture.child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return fixture.child;
    });
    let intent = { model: 'first', nativeApproval: 'never' };
    const read = vi.fn(() => ({ intent }));
    const events = vi.fn();
    const backend = createRemoteBackend({ type: 'local' }, undefined, 'claude', 'session',
      undefined, undefined, undefined, undefined, undefined, undefined, events, undefined, undefined,
      { read, onFailure: vi.fn() });
    async function sendAndFinish(fixture: ReturnType<typeof capabilitiesChild>) {
      const done = (async () => { for await (const _event of backend.query(agentInput('hello'), '/tmp')) { /* drain */ } })();
      await vi.waitFor(() => expect(fixture.writes.some(m => m.type === 'send')).toBe(true));
      const input = fixture.writes.find(m => m.type === 'send');
      expect(fixture.writes.filter(m => ['get_capabilities', 'send'].includes(m.type)).map(m => m.type)).toEqual(['get_capabilities', 'send']);
      expect(fixture.writes.find(m => m.type === 'get_capabilities').intent).toEqual(intent);
      expect(input).not.toHaveProperty('model');
      expect(input).not.toHaveProperty('effort');
      expect(input).not.toHaveProperty('permissionMode');
      fixture.child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'status', state: 'idle', executionId: input.executionId }) + '\n'));
      await done;
    }
    try {
      await sendAndFinish(first);
      backend.dispose();
      intent = { model: 'latest', nativeApproval: 'on-request' };
      await sendAndFinish(second);
      expect(read).toHaveBeenCalledTimes(2);
    } finally { backend.dispose(); }
  });

  it('does not send input when initialization fails and preserves recovery metadata', async () => {
    const { child, writes } = capabilitiesChild({ error: 'saved model unavailable', recovery: { kind: 'clear_saved_model', model: 'retired' } });
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const failure = vi.fn();
    const backend = createRemoteBackend({ type: 'local' }, undefined, 'codex', 'session',
      undefined, undefined, undefined, undefined, undefined, undefined, vi.fn(), undefined, undefined,
      { read: () => ({ intent: { model: 'retired' } }), onFailure: failure });
    const iterator = backend.query(agentInput('hello'), '/tmp');
    try {
      const next = iterator.next();
      await vi.waitFor(() => expect(failure).toHaveBeenCalledTimes(1));
      expect((await next).value).toMatchObject({ type: 'error' });
      expect(writes.some(m => m.type === 'send')).toBe(false);
      expect(failure.mock.calls[0][0]).toMatchObject({ recovery: { kind: 'clear_saved_model', model: 'retired' } });
    } finally { backend.dispose(); }
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('can be imported without errors', async () => {
    const mod = await import('./remote');
    expect(mod.createRemoteBackend).toBeDefined();
  });

  it('createRemoteBackend returns an AgentBackend interface', async () => {
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' } as any);
    expect(backend).toHaveProperty('query');
    expect(backend).toHaveProperty('stop');
    expect(backend).toHaveProperty('dispose');
    expect(backend).toHaveProperty('checkAuth');
    // Configuration enters through initialization or explicit configEdit,
    // never through silent per-message preference setters.
  });

  it('reinitializes a retired executor before applying a configuration request', async () => {
    const first = capabilitiesChild({});
    const second = capabilitiesChild({});
    for (const { child } of [first, second]) {
      vi.mocked(spawn).mockImplementationOnce(() => {
        setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
        return child;
      });
    }
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' });
    try {
      await backend.getCapabilities!('/tmp');
      backend.dispose();
      const request = { requestId: 'wake-config', key: 'model' as const, value: 'next' };
      const configured = backend.wake('/tmp').then(() => backend.configure!(request, vi.fn()));
      const sent = (async () => {
        for await (const event of backend.query(agentInput('while waking'), '/tmp')) expect(event.type).not.toBe('error');
      })();
      await Promise.all([
        expect(configured).resolves.toMatchObject({ state: 'confirmed' }),
        sent,
        vi.waitFor(() => {
          expect(second.writes.map(message => message.type).sort()).toEqual(['configure_session', 'get_capabilities', 'send']);
          expect(second.writes[0]).toMatchObject({ type: 'get_capabilities', restoreConversation: true });
          second.child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'configure_session_result', ...request, state: 'confirmed' }) + '\n'));
          const executionId = second.writes.find(message => message.type === 'send').executionId;
          second.child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'status', executionId, state: 'idle' }) + '\n'));
        }),
      ]);
    } finally {
      backend.dispose();
      vi.mocked(spawn).mockReset();
    }
  });

  it('waits for a request-correlated stop confirmation', async () => {
    const { child, writes } = capabilitiesChild({}, { ok: true });
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' } as any);
    await backend.checkAuth('/tmp');

    await expect(backend.stop()).resolves.toBeUndefined();
    expect(writes.find((message) => message.type === 'stop')).toEqual({
      type: 'stop',
      requestId: expect.any(String),
    });
    backend.dispose();
  });

  it('releases the uncertain configuration gate only on matching readback', async () => {
    const { child, writes } = capabilitiesChild({});
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' });
    await backend.getCapabilities!('/tmp');
    const reply = (payload: object) => child.stdout.emit('data', Buffer.from(JSON.stringify(payload) + '\n'));
    const request = { requestId: 'config-1', key: 'model' as const, value: 'new' };
    const configure = backend.configure!(request, vi.fn());
    reply({ type: 'configure_session_result', ...request, state: 'uncertain' });
    await expect(configure).resolves.toMatchObject({ state: 'uncertain' });
    try {
      const stop = backend.stop();
      const requestId = writes.at(-1).requestId;
      reply({ type: 'stop_result', requestId, ok: true });
      await stop;
      reply({ type: CC.RECONCILED, request: { ...request, requestId: 'different' } });
      await expect(backend.configure!({ ...request, requestId: 'config-2' }, vi.fn())).rejects.toThrow('uncertain');
      reply({ type: CC.RECONCILED, request });
      const next = { ...request, requestId: 'config-3' };
      const nextConfigure = backend.configure!(next, vi.fn());
      reply({ type: 'configure_session_result', ...next, state: 'confirmed' });
      await expect(nextConfigure).resolves.toMatchObject({ state: 'confirmed' });
    } finally { backend.dispose(); }
  });

  it('routes deferred/applying config responses outside executions and invalidates on close', async () => {
    const { child, writes } = capabilitiesChild({});
    vi.mocked(spawn).mockImplementationOnce(() => { setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0); return child; });
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' } as any);
    await backend.getCapabilities!('/tmp');
    const progress = vi.fn();
    const request = { requestId: 'config-a', key: 'model' as const, value: 'new' };
    const pending = backend.configure!(request, progress);
    expect(writes.at(-1)).toEqual({ type: 'configure_session', ...request });
    const reply = (state: string) => child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'configure_session_result', ...request, state }) + '\n'));
    reply('deferred'); reply('applying'); reply('confirmed');
    await expect(pending).resolves.toMatchObject({ state: 'confirmed' });
    expect(progress.mock.calls.map(c => c[0].state)).toEqual(['deferred', 'applying']);
    const closed = backend.configure!({ ...request, requestId: 'config-b' }, progress);
    backend.dispose();
    await expect(closed).resolves.toMatchObject({ state: 'uncertain' });
  });

  it('settles deferred configuration when its direct transport exits', async () => {
    const { child } = capabilitiesChild({});
    vi.mocked(spawn).mockImplementationOnce(() => { setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0); return child; });
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' } as any);
    try {
      await backend.getCapabilities!('/tmp');
      let state: string | undefined;
      const request = { requestId: 'config-exit', key: 'effort' as const, value: 'high' };
      const pending = backend.configure!(request, () => {}).then(result => { state = result.state; });
      child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'configure_session_result', ...request, state: 'deferred' }) + '\n'));
      child.emit('exit', 1, null);
      await vi.waitFor(() => expect(state).toBe('uncertain'), { timeout: 200 });
      await pending;
    } finally { backend.dispose(); }
  });

  it.each(['cancelled', 'running', 'not_found'])('waits for a correlated remote queue cancellation: %s', async status => {
    const { child, writes } = capabilitiesChild({});
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' } as any);
    await backend.checkAuth('/tmp');
    let settled = false;
    const pending = backend.cancelQueued!('message').then(result => { settled = true; return result; });
    await Promise.resolve(); expect(settled).toBe(false);
    const request = writes.at(-1);
    expect(request).toMatchObject({ type: 'cancel_queued', clientMsgId: 'message', requestId: expect.any(String) });
    child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'cancel_queued_result', requestId: request.requestId, clientMsgId: 'message', status }) + '\n'));
    await expect(pending).resolves.toEqual({ status }); backend.dispose();
  });

  it('correlates work interrupts by message ID and surfaces native refusal', async () => {
    const { child, writes } = capabilitiesChild({});
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' } as any);
    try {
      await backend.checkAuth('/tmp');
      const work = backend.interruptWork!('assigned-message');
      const request = writes.at(-1);
      expect(request).toMatchObject({ type: 'interrupt_work', clientMsgId: 'assigned-message' });
      child.stdout.emit('data', Buffer.from(JSON.stringify({ ...request, type: 'interrupt_work_result', error: 'native interrupt refused' }) + '\n'));
      await expect(work).rejects.toThrow('native interrupt refused');
      const late = backend.interruptWork!('old-message');
      child.stdout.emit('data', Buffer.from(JSON.stringify({ ...writes.at(-1), type: 'interrupt_work_result', clientMsgId: 'another-message', status: 'not_running' }) + '\n'));
      await expect(late).rejects.toThrow('Invalid work interrupt result');
    } finally { backend.dispose(); }
  });

  it('rejects malformed cancellation confirmation instead of claiming removal', async () => {
    const { child, writes } = capabilitiesChild({});
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' } as any);
    await backend.checkAuth('/tmp');
    const pending = backend.cancelQueued!('message');
    const request = writes.at(-1);
    child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'cancel_queued_result', requestId: request.requestId, clientMsgId: 'wrong-message', status: 'cancelled' }) + '\n'));
    await expect(pending).rejects.toThrow('Invalid queue cancellation'); backend.dispose();
  });

  it('times out cancellation without claiming removal or resending it', async () => {
    const { child, writes } = capabilitiesChild({});
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' } as any);
    await backend.checkAuth('/tmp');
    vi.useFakeTimers();
    try {
      const pending = backend.cancelQueued!('message');
      const assertion = expect(pending).rejects.toThrow('confirmation timed out');
      await vi.advanceTimersByTimeAsync(10001);
      await assertion;
      expect(writes.filter(m => m.type === 'cancel_queued')).toHaveLength(1);
    } finally { backend.dispose(); vi.useRealTimers(); }
  });

  it('rejects a failed stop confirmation', async () => {
    const { child } = capabilitiesChild({}, { ok: false, error: 'expected cancelled, received end_turn' });
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' } as any);
    await backend.checkAuth('/tmp');

    await expect(backend.stop()).rejects.toThrow('expected cancelled, received end_turn');
    backend.dispose();
  });

  it('checkAuth emits no init phase when process setup fails', async () => {
    vi.mocked(fs.existsSync).mockReturnValueOnce(false);
    const { createRemoteBackend } = await import('./remote');
    const onPhase = vi.fn();
    const backend = createRemoteBackend(
      { type: 'local' } as any,
      undefined,
      undefined,
      'auth-probe-failure',
      onPhase,
    );
    const result = await backend.checkAuth('/tmp');
    expect(result).toBeNull();
    expect(onPhase).not.toHaveBeenCalled();
  });

  it('checkAuth keeps fresh capabilities and stays phase-silent during process setup', async () => {
    const freshCaps = {
      models: [{ value: 'fresh-model', displayName: 'Fresh model' }],
      permissionModes: [{ value: 'default', displayName: 'ask' }],
      effortLevels: [],
      slashCommands: [],
      currentModel: 'fresh-model',
      authRequired: false,
    };
    const { child, writes } = capabilitiesChild(freshCaps);
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const onPhase = vi.fn();
    const backend = createRemoteBackend(
      { type: 'local' } as any,
      undefined,
      undefined,
      'auth-probe-success',
      onPhase,
    );

    const result = await backend.checkAuth('/tmp');

    expect(result).toMatchObject(freshCaps);
    expect(onPhase).not.toHaveBeenCalled();
    expect(writes.find((message) => message.type === 'get_capabilities')).toMatchObject({
      cwd: '/tmp',
    });
    backend.dispose();
  });

  it('checkAuth reconnects an existing provider before requesting fresh capabilities', async () => {
    const { child, writes } = capabilitiesChild({ authRequired: false });
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' } as any);

    await backend.checkAuth('/tmp');
    const beforeRetry = writes.length;
    await backend.checkAuth('/tmp');

    expect(writes.slice(beforeRetry).map((message) => message.type)).toEqual([
      'reconnect',
      'get_capabilities',
    ]);
    backend.dispose();
  });

  it('forwards provider-native saved preferences in capabilities intent', async () => {
    const { child, writes } = capabilitiesChild({});
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' } as any);

    await backend.getCapabilities!('/tmp', {
      model: 'gpt-5.4',
      effort: 'high',
      nativeMode: 'autopilot',
      nativePermission: 'on',
    });

    expect(writes.find((message) => message.type === 'get_capabilities')?.intent).toEqual({
      model: 'gpt-5.4',
      effort: 'high',
      nativeMode: 'autopilot',
      nativePermission: 'on',
    });
    backend.dispose();
  });

  it('sends consultant role and preferences, then cancels a pending startup probe when disposed', async () => {
    const { child, writes } = capabilitiesChild({}, undefined, false);
    vi.mocked(spawn).mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const prefs = { model: 'requested', effort: 'high' };
    const backend = createRemoteBackend({ type: 'local' }, undefined, 'fake', 'consult-1', undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      { read: () => ({ role: CONSULTANT_ROLE, intent: prefs, worktreePrefs: prefs }), onFailure: vi.fn() },
      { consultationId: 'consult-1', provider: 'fake' });
    const pending = backend.getCapabilities!('/project');
    void pending.catch(() => {});
    await vi.waitFor(() => expect(writes).toContainEqual(expect.objectContaining({
      type: 'get_capabilities', role: CONSULTANT_ROLE, provider: 'fake', sessionId: 'consult-1', cwd: '/project',
      intent: prefs, worktreePrefs: prefs,
    })));
    backend.dispose();
    await expect(pending).rejects.toThrow('superseded');
    expect(child.stdin.end).toHaveBeenCalledOnce();
  });

  it('dispose does not throw when no process exists', async () => {
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' } as any);
    expect(() => backend.dispose()).not.toThrow();
  });

});

describe('direct exec internal authorization routing', () => {
  it('routes only public startup state to the session and rejects late state', async () => {
    const { child } = capabilitiesChild({});
    const events = vi.fn();
    const { wrapProcess } = await import('./remote');
    const remote = wrapProcess(child, undefined, undefined, undefined, undefined, undefined, events, 'p');
    const status = { state: SHELF_MCP_STATE.UNAVAILABLE, reason: SHELF_MCP_FAILURE.AUTHORIZATION };
    const emit = (data: unknown) => child.stdout.emit('data', Buffer.from(JSON.stringify(data) + '\n'));
    try {
      emit({ type: SHELF_MCP.STATUS, status: { ...status, token: 'secret' } });
      expect(events).toHaveBeenCalledExactlyOnceWith({ type: SHELF_MCP.STATUS, status });
      expect(JSON.stringify(events.mock.calls)).not.toContain('secret');
      emit({ type: SHELF_MCP.STATUS, status: { state: 'invalid' } });
      expect(events).toHaveBeenCalledTimes(1);
      remote.kill();
      emit({ type: SHELF_MCP.STATUS, status: { state: SHELF_MCP_STATE.AVAILABLE } });
      expect(events).toHaveBeenCalledTimes(1);
    } finally { remote.kill(); }
  });
  it.each([NOTES_OP.GET, NOTES_TRASH_MCP.move.operation, NOTES_TRASH_MCP.restore.operation])('binds %s to the trusted transport lifecycle', async op => {
    const { child } = capabilitiesChild({});
    const { wrapProcess } = await import('./remote');
    handleAppToolMock.mockResolvedValue({ ok: true, data: {} });
    const remote = wrapProcess(child, undefined, undefined, undefined, undefined, undefined, undefined, 'p', undefined,
      { consultationId: 'consult-1', provider: 'claude' });
    try {
      const args = { id: 'note', projectId: 'forged' };
      child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'app_tool', requestId: 'note', op, args }) + '\n'));
      expect(handleAppToolMock).toHaveBeenCalledWith(op, args, expect.objectContaining({
        projectId: 'p', consultationId: 'consult-1', provider: 'claude', isActive: expect.any(Function),
      }));
      const context = handleAppToolMock.mock.calls.at(-1)![2];
      expect(context.isActive()).toBe(true);
      remote.kill();
      expect(context.isActive()).toBe(false);
    } finally { remote.kill(); }
  });

  it('adds trusted Project/session context and never projects bootstrap data to renderer', async () => {
    const { child, writes } = capabilitiesChild({});
    const onSessionEvent = vi.fn();
    const { wrapProcess } = await import('./remote');
    const result = { ok: true, data: { token: 'sensitive-test-token', publicKey: 'test-public-key' } };
    handleAppToolMock.mockResolvedValue(result);
    const remote = wrapProcess(child, undefined, undefined, undefined, undefined, undefined, onSessionEvent, 'p');
    try {
      child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'app_tool', requestId: 'auth', op: SHELF_MCP.AUTHORIZE, args: { endpointId: 'nonce' } }) + '\n'));
      await Promise.resolve(); await Promise.resolve();
      expect(handleAppToolMock).toHaveBeenCalledWith(SHELF_MCP.AUTHORIZE, { endpointId: 'nonce' }, { projectId: 'p', agentSessionId: expect.any(String) });
      expect(writes).toContainEqual({ type: 'app_tool_result', requestId: 'auth', ...result });
      expect(onSessionEvent).not.toHaveBeenCalled();
      const { log } = await import('@shared/logger');
      expect(JSON.stringify([vi.mocked(log.debug).mock.calls, vi.mocked(log.info).mock.calls, logError.mock.calls])).not.toContain('sensitive-test-token');
      remote.kill();
      handleAppToolMock.mockClear();
      child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'app_tool', requestId: 'late', op: SHELF_MCP.AUTHORIZE, args: { endpointId: 'nonce' } }) + '\n'));
      expect(handleAppToolMock).not.toHaveBeenCalled();
    } finally { remote.kill(); }
  });
});

describe('direct exec memory routing', () => {
  it('rejects merge requests from an inactive direct transport', async () => {
    const { child } = capabilitiesChild({});
    const { wrapProcess } = await import('./remote');
    handleAppToolMock.mockResolvedValue({ ok: true, data: {} });
    const remote = wrapProcess(child, undefined, undefined, undefined, undefined, undefined, undefined, 'child');
    const emit = () => child.stdout.emit('data', Buffer.from(JSON.stringify({
      type: 'app_tool', requestId: 'merge', op: M.OP, args: { targetBranch: 'main' },
    }) + '\n'));
    try {
      emit(); await Promise.resolve();
      const context = handleAppToolMock.mock.calls.at(-1)![2];
      expect(context.isActive()).toBe(true);
      remote.kill();
      expect(context.isActive()).toBe(false);
      handleAppToolMock.mockClear(); emit(); await Promise.resolve();
      expect(handleAppToolMock).not.toHaveBeenCalled();
    } finally { remote.kill(); }
  });

  it('binds delegation calls to the logical View rather than the transport nonce and rejects inactive calls', async () => {
    const { child } = capabilitiesChild({});
    const { wrapProcess } = await import('./remote');
    const { DELEGATION: D } = await import('@shared/agent-delegation');
    handleAppToolMock.mockResolvedValue({ ok: true, data: [] });
    const remote = wrapProcess(child, undefined, undefined, undefined, undefined, undefined, undefined, 'p', undefined,
      { agentViewId: 'logical-view', agentTabId: 'runtime-tab' });
    const emit = () => child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'app_tool', requestId: 'd1', op: D.OP.STATUS, args: {} }) + '\n'));
    try {
      emit(); await Promise.resolve();
      expect(handleAppToolMock).toHaveBeenCalledWith(D.OP.STATUS, {}, {
        projectId: 'p', agentSessionId: expect.any(String), agentViewId: 'logical-view', agentTabId: 'runtime-tab',
      });
      expect(handleAppToolMock.mock.calls.at(-1)![2].agentSessionId).not.toBe('logical-view');
      remote.kill(); handleAppToolMock.mockClear(); emit(); await Promise.resolve();
      expect(handleAppToolMock).not.toHaveBeenCalled();
    } finally { remote.kill(); }
  });
  it('delivers a validated report while active and rejects late output after kill', async () => {
    const { child } = capabilitiesChild({});
    const onMemoryUsage = vi.fn();
    const { wrapProcess } = await import('./remote');
    const remote = wrapProcess(
      child,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      onMemoryUsage,
    );
    const report = {
      type: MEMORY_WIRE_TYPE.USAGE,
      status: MEMORY_REPORT_STATUS.OK,
      sampledAt: '2026-08-05T00:00:00.000Z',
      rows: [{ pid: 10, ppid: 1, memoryKiB: 100, role: MEMORY_PROCESS_ROLE.EXEC }],
    };

    child.stdout.emit('data', Buffer.from(`${JSON.stringify(report)}\n`));
    expect(onMemoryUsage).toHaveBeenCalledWith(report);

    remote.kill();
    child.stdout.emit('data', Buffer.from(`${JSON.stringify(report)}\n`));
    expect(onMemoryUsage).toHaveBeenCalledTimes(1);
  });

  it('logs an error instead of silently dropping a report without a sink', async () => {
    logError.mockClear();
    const { child } = capabilitiesChild({});
    const { wrapProcess } = await import('./remote');
    const remote = wrapProcess(child);
    child.stdout.emit('data', Buffer.from(`${JSON.stringify({
      type: MEMORY_WIRE_TYPE.USAGE,
      status: MEMORY_REPORT_STATUS.OK,
      sampledAt: '2026-08-05T00:00:00.000Z',
      rows: [{ pid: 10, ppid: 1, memoryKiB: 100, role: MEMORY_PROCESS_ROLE.EXEC }],
    })}\n`));

    expect(logError).toHaveBeenCalledWith(
      'agent-remote',
      'direct memory report has no registered sink — dropped',
    );
    remote.kill();
  });

  it('fans one main round request to every live direct exec', async () => {
    const first = capabilitiesChild({});
    const second = capabilitiesChild({});
    const { requestAllAgentMemoryUsage, wrapProcess } = await import('./remote');
    const firstRemote = wrapProcess(first.child);
    const secondRemote = wrapProcess(second.child);

    requestAllAgentMemoryUsage();

    expect(first.writes).toContainEqual({ type: MEMORY_WIRE_TYPE.GET_USAGE });
    expect(second.writes).toContainEqual({ type: MEMORY_WIRE_TYPE.GET_USAGE });
    firstRemote.kill();
    secondRemote.kill();
  });

  it('continues the round after one direct request write fails', async () => {
    logError.mockClear();
    const first = capabilitiesChild({});
    const second = capabilitiesChild({});
    first.child.stdin.write.mockImplementation((line: string) => {
      const message = JSON.parse(line);
      if (message.type === MEMORY_WIRE_TYPE.GET_USAGE) throw new Error('closed pipe');
      return true;
    });
    const { requestAllAgentMemoryUsage, wrapProcess } = await import('./remote');
    const firstRemote = wrapProcess(first.child);
    const secondRemote = wrapProcess(second.child);

    expect(() => requestAllAgentMemoryUsage()).not.toThrow();
    expect(second.writes).toContainEqual({ type: MEMORY_WIRE_TYPE.GET_USAGE });
    expect(logError).toHaveBeenCalledWith(
      'agent-remote',
      expect.stringContaining('memory request failed for direct exec: closed pipe'),
    );
    firstRemote.kill();
    secondRemote.kill();
  });
});

describe('parseRemoteMessage quota segments', () => {
  const legacy = { text: 'quota: 7%', severity: 'critical', quotaDescription: 'Percent remaining' };

  it.each([undefined, null, 0, -1, 1.5, Infinity, NaN, 8.64e15 + 1, '1820000000000', 1820000000000])(
    'validates resetAt %s for both credits and rateLimits',
    async resetAt => {
      const { parseRemoteMessage } = await import('./remote');
      const segment = { ...legacy, resetAt };
      const expected = resetAt === 1820000000000 ? segment : legacy;
      const parsed = parseRemoteMessage({ type: 'status', credits: segment, rateLimits: [segment] });
      if (parsed?.type !== 'status') throw new Error('Expected status');
      expect(parsed.payload.credits).toStrictEqual(expected);
      expect(parsed.payload.rateLimits).toStrictEqual([expected]);
    },
  );

  it('preserves legacy segments and explicit quota clears', async () => {
    const { parseRemoteMessage } = await import('./remote');
    expect(parseRemoteMessage({ type: 'status', credits: legacy, rateLimits: [{ text: '5h: 90%' }] }))
      .toMatchObject({ payload: { credits: legacy, rateLimits: [{ text: '5h: 90%' }] } });
    expect(parseRemoteMessage({ type: 'status', credits: null, rateLimits: [] }))
      .toMatchObject({ payload: { credits: null, rateLimits: [] } });
  });
});

describe('parseRemoteMessage — mid-execution capabilities', () => {
  // Regression: mid-execution capabilities (from /model slash or provider model
  // promotion) were dropped because parseRemoteMessage had no 'capabilities'
  // case, so the status bar never reflected a mid-session model change.
  it('maps a capabilities wire message to a capabilities AgentEvent', async () => {
    const { parseRemoteMessage } = await import('./remote');
    const event = parseRemoteMessage({
      type: 'capabilities',
      executionId: 'e-1',
      models: [{ value: 'default', displayName: 'Default' }],
      permissionModes: [],
      effortLevels: [],
      slashCommands: [],
      currentModel: 'claude-opus-4-8',
      currentEffort: 'high',
      currentPermissionMode: 'plan',
    });
    expect(event).toEqual({
      type: 'capabilities',
      caps: {
        models: [{ value: 'default', displayName: 'Default' }],
        permissionModes: [],
        permissionControl: { strategy: 'shelf' },
        effortLevels: [],
        slashCommands: [],
        authMethod: undefined,
        currentModel: 'claude-opus-4-8',
        currentEffort: 'high',
        currentPermissionMode: 'plan',
        authRequired: undefined,
      },
    });
  });

  it('defaults missing capability arrays to empty', async () => {
    const { parseRemoteMessage } = await import('./remote');
    const event = parseRemoteMessage({ type: 'capabilities', currentModel: 'sonnet' });
    expect(event).toMatchObject({
      type: 'capabilities',
      caps: {
        models: [],
        permissionModes: [],
        effortLevels: [],
        slashCommands: [],
        permissionControl: { strategy: 'shelf' },
        currentModel: 'sonnet',
      },
    });
  });

  it('preserves provider-native mode and permission descriptors as independent controls', async () => {
    const { parseRemoteMessage } = await import('./remote');
    const permissionControl = {
      strategy: 'native',
      mode: {
        label: 'Mode',
        currentValue: 'agent',
        options: [
          { value: 'agent', displayName: 'Agent' },
          { value: 'plan', displayName: 'Plan' },
        ],
      },
      permission: {
        label: 'Allow all',
        currentValue: 'off',
        options: [
          { value: 'off', displayName: 'Off' },
          { value: 'on', displayName: 'On' },
        ],
      },
    };

    expect(parseRemoteMessage({
      type: 'capabilities',
      models: [],
      permissionModes: [],
      effortLevels: [],
      slashCommands: [],
      permissionControl,
    })).toMatchObject({
      type: 'capabilities',
      caps: { permissionControl },
    });
  });
});

describe('File Diff wire projection', () => {
  it.each(['mkdir "a b"', ''])('preserves separate details %j through main', async details => {
    const { parseRemoteMessage } = await import('./remote');
    expect(parseRemoteMessage({ type: 'message', msgType: 'fold_code', msgId: 'cmd', label: 'Command',
      subtitle: '建立目錄', details, body: { content: '' } })).toMatchObject({ payload: { subtitle: '建立目錄', details } });
  });
  it('preserves structured command outcomes through the main wire boundary', async () => {
    const { parseRemoteMessage } = await import('./remote');
    expect(parseRemoteMessage({ type: 'message', msgType: 'fold_code', msgId: 'command', label: 'Command',
      execution: { state: 'failed', exitCode: 130 }, body: { content: 'partial' } }))
      .toMatchObject({ payload: { execution: { state: 'failed', exitCode: 130 } } });
  });
  it('preserves every hunk through main and keeps the legacy body readable', async () => {
    const { parseRemoteMessage } = await import('./remote');
    const bodies = [
      { diff: { hunks: [
        { oldStart: 1, newStart: 1, oldLines: ['a'], newLines: ['b', 'c'] },
        { oldStart: 10, newStart: 11, oldLines: ['x'], newLines: ['y'] },
      ] } },
      { diff: { oldString: 'old', newString: 'new' } },
    ];
    for (const body of bodies) {
      expect(parseRemoteMessage({ type: 'message', msgType: 'fold_diff', msgId: 'edit', label: 'Edit', body }))
        .toMatchObject({ type: 'message', payload: { type: 'fold_diff', body } });
    }
  });
  it('surfaces malformed hunks instead of manufacturing a pending card', async () => {
    const { parseRemoteMessage } = await import('./remote');
    expect(parseRemoteMessage({ type: 'message', msgType: 'fold_diff', msgId: 'bad', label: 'Edit', body: { diff: { hunks: [{}] } } }))
      .toMatchObject({ payload: { errorMessage: 'Invalid file diff data' } });
  });
});

describe('skill invocation control transport', () => {
  it('propagates the binding and returns a correlated validation reply on the same execution', async () => {
    const { SKILL_INVOCATION: I } = await import('@shared/skill-invocation');
    const { child, writes } = capabilitiesChild({ appSkillCommands: { available: true } });
    vi.mocked(spawn).mockReset().mockImplementationOnce(() => {
      setTimeout(() => child.stdout.emit('data', Buffer.from('{"type":"ready"}\n')), 0);
      return child;
    });
    const { createRemoteBackend } = await import('./remote');
    const backend = createRemoteBackend({ type: 'local' });
    const invocation = { kind: I.KIND, bindingId: 'ad1b0c23-6789-4123-8123-123456789abc', registrationId: 'ad1b0c23-6789-4123-8123-123456789abd', skillName: 'flow', alias: 'dev-flow', args: 'task', payloadDigest: 'a'.repeat(64) };
    const input = { ...agentInput('/dev-flow task'), invocation };
    const validate = vi.fn(async () => ({ ok: true as const })); const attach = vi.fn();
    const done = (async () => { for await (const _event of backend.query(input, '/tmp', { onExecution: attach, validateSkillInvocation: validate })) { /* drain */ } })();
    try {
      await vi.waitFor(() => expect(writes.some(message => message.type === 'send')).toBe(true));
      const execution = writes.find(message => message.type === 'send');
      expect(execution).toMatchObject({ invocation, inputMessage: input.inputMessage });
      expect(attach).toHaveBeenCalledWith(execution.executionId);
      child.stdout.emit('data', Buffer.from(JSON.stringify({ type: I.VALIDATE, requestId: 'validate-request', executionId: execution.executionId, msgId: input.inputMessage.msgId, invocation }) + '\n'));
      await vi.waitFor(() => expect(writes.some(message => message.type === I.RESULT)).toBe(true));
      expect(writes.find(message => message.type === I.RESULT)).toMatchObject({ requestId: 'validate-request', executionId: execution.executionId, msgId: input.inputMessage.msgId, bindingId: invocation.bindingId, ok: true });
      child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'status', state: 'idle', executionId: execution.executionId }) + '\n'));
      await done;
    } finally { backend.dispose(); }
  });
});

describe('idle wake through dispatcher', () => {
  it('spawns a new dispatcher for the same session after the last-session grace expires', async () => {
    const first = dispatcherChild();
    const cold = dispatcherChild();
    vi.stubEnv('SHELF_USE_DISPATCHER', '1');
    vi.stubEnv('SHELF_DISPATCHER_GRACE_MS', '10');
    vi.resetModules();
    vi.mocked(spawn).mockReturnValueOnce(first.child).mockReturnValueOnce(cold.child);
    const { createRemoteBackend } = await import('./remote');
    const ready = vi.fn();
    const fail = vi.fn();
    const backend = createRemoteBackend({ type: 'local' }, undefined, 'claude', 'same-session',
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      { read: () => ({}), onReady: ready, onFailure: fail });
    try {
      await backend.getCapabilities!('/tmp');
      backend.dispose();
      await vi.waitFor(() => expect(first.child.kill).toHaveBeenCalled());
      for await (const event of backend.query(agentInput('after grace'), '/tmp')) {
        expect(event.type).not.toBe('error');
      }
      expect(cold.writes.filter(message => message.type !== 'ping').map(({ type, sid }) => [type, sid])).toEqual([
        ['open_session', 'same-session'],
        ['get_capabilities', 'same-session'],
        ['send', 'same-session'],
      ]);
      expect(ready).toHaveBeenCalledTimes(1);
      expect(fail).not.toHaveBeenCalled();
    } finally {
      backend.dispose();
      vi.mocked(spawn).mockReset();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
