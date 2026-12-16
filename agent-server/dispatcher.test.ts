import { describe, it, expect, vi } from 'vitest';
import { createDispatcher, type ExecProc } from './dispatcher';
import { createModelCache } from './model-cache';
import { ANTIGRAVITY_PROVIDER, CODEX_PROVIDER, COPILOT_PROVIDER } from '@shared/agent-providers';
import { ACCOUNT_QUOTA_TTL_MS, ACCOUNT_QUOTA_WIRE } from '@shared/account-quota';
import { MEMORY_PROCESS_ROLE, MEMORY_REPORT_STATUS, MEMORY_WIRE_TYPE } from '@shared/process-memory';

// A fake exec proc that records forwarded lines / kills and exposes the hooks the
// dispatcher wired, so tests can drive exec→main (onLine) and exit (onExit).
function harness(opts: { now?: () => number; cache?: any; onMainPing?: () => void; sampleMemory?: () => Promise<any>; sendToMain?: (line: string) => void } = {}) {
  const toMain: string[] = [];
  const logs: Array<[string, string]> = [];
  const spawned: Array<{
    sid: string;
    cwd: string | undefined;
    hooks: { onLine: (l: string) => void; onExit: (c: number | null) => void };
    env: Record<string, string> | undefined;
    written: string[];
    killed: number;
    forceKilled: number;
    writeError?: Error;
    onWrite?: (line: string) => void;
  }> = [];

  const spawnExec = vi.fn((sid: string, cwd: string | undefined, hooks: any, env?: Record<string, string>, _antigravity?: boolean): ExecProc => {
    const rec: (typeof spawned)[number] = {
      sid,
      cwd,
      hooks,
      env,
      written: [],
      killed: 0,
      forceKilled: 0,
    };
    spawned.push(rec);
    return {
      writeLine: (l: string) => {
        if (rec.writeError) throw rec.writeError;
        rec.written.push(l);
        rec.onWrite?.(l);
      },
      kill: () => { rec.killed++; },
      forceKill: () => { rec.forceKilled++; },
    };
  });

  const d = createDispatcher({
    spawnExec,
    sendToMain: opts.sendToMain ?? ((l) => toMain.push(l)),
    log: (lvl, m) => logs.push([lvl, m]),
    now: opts.now,
    cache: opts.cache,
    onMainPing: opts.onMainPing,
    sampleMemory: opts.sampleMemory,
  });
  const parsedToMain = () => toMain.map((l) => JSON.parse(l));
  return { d, toMain, parsedToMain, logs, spawned, spawnExec };
}

describe('dispatcher core', () => {
  it('shares a cold refresh, replays a valid snapshot, and permits retry after failure or expiry', () => {
    let time = 1000;
    const h = harness({ now: () => time });
    const provider = ANTIGRAVITY_PROVIDER;
    const input = (type: string, sid: string) => h.d.onMainLine(JSON.stringify({ type, sid, provider }));
    const refreshes = (index: number) => h.spawned[index].written.map(line => JSON.parse(line))
      .filter(msg => msg.type === ACCOUNT_QUOTA_WIRE.REFRESH);
    const output = (index: number, msg: object) => h.spawned[index].hooks.onLine(JSON.stringify(msg));
    for (const sid of ['first', 'second', 'later']) {
      input('open_session', sid);
      input('get_capabilities', sid);
    }
    expect(h.spawned.map((_, index) => refreshes(index).length)).toEqual([0, 0, 0]);
    input(ACCOUNT_QUOTA_WIRE.REFRESH, 'first');
    input(ACCOUNT_QUOTA_WIRE.REFRESH, 'second');
    expect(refreshes(0)).toHaveLength(1);
    expect(refreshes(1)).toHaveLength(0);
    const complete = { type: ACCOUNT_QUOTA_WIRE.COMPLETE, requestId: refreshes(0)[0].requestId };
    output(0, { type: 'status', accountGeneration: 0, rateLimits: [] });
    output(0, complete);
    expect(h.parsedToMain()).not.toContainEqual(expect.objectContaining(complete));
    input(ACCOUNT_QUOTA_WIRE.REFRESH, 'second');
    expect(refreshes(1)).toHaveLength(1);
    const rateLimits = [{ text: '5h: 73%' }];
    output(1, { type: 'status', accountGeneration: 0, rateLimits });
    output(1, { ...complete, requestId: refreshes(1)[0].requestId });
    input(ACCOUNT_QUOTA_WIRE.REFRESH, 'later');
    expect(refreshes(2)).toHaveLength(0);
    expect(h.parsedToMain().at(-1)).toEqual({ type: 'status', sid: 'later', credits: null, rateLimits });
    time += ACCOUNT_QUOTA_TTL_MS;
    input(ACCOUNT_QUOTA_WIRE.REFRESH, 'later');
    expect(refreshes(2)).toHaveLength(1);
  });

  it('allows a new account refresh while protecting it from the old completion and replaced executors', () => {
    const h = harness();
    const provider = ANTIGRAVITY_PROVIDER;
    const input = (type: string, sid: string) => h.d.onMainLine(JSON.stringify({ type, sid, provider }));
    const lastRequest = (index: number) => JSON.parse(h.spawned[index].written.at(-1)!);
    const output = (index: number, msg: object) => h.spawned[index].hooks.onLine(JSON.stringify(msg));
    for (const sid of ['first', 'second']) {
      input('open_session', sid);
      input('get_capabilities', sid);
    }
    input(ACCOUNT_QUOTA_WIRE.REFRESH, 'first');
    const old = lastRequest(0);
    output(0, { type: 'status', accountChanged: true });
    input(ACCOUNT_QUOTA_WIRE.REFRESH, 'second');
    expect(lastRequest(1).type).toBe('get_capabilities');
    input('get_capabilities', 'first');
    input(ACCOUNT_QUOTA_WIRE.REFRESH, 'first');
    expect(lastRequest(0)).toMatchObject({ type: ACCOUNT_QUOTA_WIRE.REFRESH, accountGeneration: 1 });
    output(0, { type: ACCOUNT_QUOTA_WIRE.COMPLETE, requestId: old.requestId });
    input('get_capabilities', 'second');
    input(ACCOUNT_QUOTA_WIRE.REFRESH, 'second');
    expect(lastRequest(1).type).toBe('get_capabilities');
    h.spawned[0].hooks.onExit(1);
    input(ACCOUNT_QUOTA_WIRE.REFRESH, 'second');
    expect(lastRequest(1)).toMatchObject({ type: ACCOUNT_QUOTA_WIRE.REFRESH, accountGeneration: 1 });
  });

  it('fans out quota to the same provider on this dispatcher and replays only fresh fields', () => {
    let time = 1000;
    const h = harness({ now: () => time });
    const other = harness();
    function open(sid: string, provider?: string, host = h) {
      host.d.onMainLine(JSON.stringify({ type: 'open_session', sid, provider, cwd: `/project/${sid}` }));
      host.d.onMainLine(JSON.stringify({ type: 'get_capabilities', sid, provider }));
    }
    open('a', COPILOT_PROVIDER);
    open('b', COPILOT_PROVIDER);
    open('codex', CODEX_PROVIDER);
    open('unknown', 'unsupported-provider');
    open('another-server', COPILOT_PROVIDER, other);
    h.toMain.length = 0;
    other.toMain.length = 0;
    const credits = { text: 'premium: 1/2 (50%)', severity: 'warning', quotaDescription: 'Used / limit (percent used)' };
    const rateLimits = [{ text: 'quota: 7%', severity: 'critical', quotaDescription: 'Percent remaining' }];
    function send(index: number, status: object) {
      h.spawned[index].hooks.onLine(JSON.stringify({ type: 'status', sid: h.spawned[index].sid, ...status }));
    }
    send(0, { credits, accountGeneration: 0 });
    time += 100;
    send(0, { rateLimits, accountGeneration: 0 });
    const local = { state: 'streaming', contextUsage: { text: 'ctx: 42%' }, executionId: 'turn' };
    send(0, local);
    send(3, { credits });
    expect(h.parsedToMain()).toEqual([
      { type: 'status', sid: 'a', credits },
      { type: 'status', sid: 'b', credits },
      { type: 'status', sid: 'a', rateLimits },
      { type: 'status', sid: 'b', rateLimits },
      { type: 'status', sid: 'a', ...local },
      { type: 'status', sid: 'unknown', credits },
    ]);
    expect(other.toMain).toEqual([]);
    open('new', COPILOT_PROVIDER);
    expect(h.parsedToMain().at(-1)).toEqual({ type: 'status', sid: 'new', credits, rateLimits });
    time = 1000 + ACCOUNT_QUOTA_TTL_MS;
    open('after-ttl', COPILOT_PROVIDER);
    expect(h.parsedToMain().at(-1)).toEqual({ type: 'status', sid: 'after-ttl', credits: null, rateLimits });
  });

  it('clears shared quota and rejects results and cache writes from before an account change', () => {
    const h = harness({ cache: createModelCache({ ttlMs: ACCOUNT_QUOTA_TTL_MS }) });
    const provider = COPILOT_PROVIDER;
    for (const sid of ['a', 'b']) h.d.onMainLine(JSON.stringify({ type: 'open_session', sid, provider }));
    const [a, b] = h.spawned;
    function emit(exec: typeof a, event: object) {
      exec.hooks.onLine(JSON.stringify({ sid: exec.sid, ...event }));
    }
    const cache = { key: 'account-credit', provider };
    emit(b, { type: 'cache_put', ...cache, accountGeneration: 0, value: 'old account' });
    emit(a, { type: 'status', accountChanged: true, credits: null, rateLimits: [] });
    emit(b, { type: 'status', accountGeneration: 0, credits: { text: 'late' } });
    emit(b, { type: 'cache_put', ...cache, accountGeneration: 0, value: 'late' });
    emit(b, { type: 'cache_get', ...cache, accountGeneration: 1, requestId: 'new' });
    expect(JSON.parse(b.written.at(-1)!)).toEqual({ type: 'cache_reply', requestId: 'new', hit: false });
    expect(h.parsedToMain()).toEqual(['a', 'b'].map(sid => ({ type: 'status', sid, credits: null, rateLimits: [] })));
    h.d.onMainLine(JSON.stringify({ type: 'send', sid: 'b', provider }));
    expect(JSON.parse(b.written.at(-1)!)).toMatchObject({ type: 'send', accountGeneration: 1 });
    emit(b, { type: 'status', accountGeneration: 1, credits: { text: 'current' } });
    expect(h.parsedToMain().slice(-2)).toEqual(['a', 'b'].map(sid => ({ type: 'status', sid, credits: { text: 'current' } })));
  });

  it('open_session spawns an exec proc with sid + cwd', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1', cwd: '/tmp/p' }));
    expect(h.spawnExec).toHaveBeenCalledTimes(1);
    expect(h.spawned[0]).toMatchObject({ sid: 's1', cwd: '/tmp/p' });
  });

  it('open_session forwards the per-session env to spawnExec, and re-applies it on reconnect', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1', cwd: '/w', env: { GH_TOKEN: 'abc' } }));
    expect(h.spawned[0].env).toEqual({ GH_TOKEN: 'abc' });
    // Exec crashes → reconnect must carry the SAME env (not lose the injection).
    h.spawned[0].hooks.onExit(1);
    expect(h.spawnExec).toHaveBeenCalledTimes(2);
    expect(h.spawned[1].env).toEqual({ GH_TOKEN: 'abc' });
  });

  it('open_session without env passes undefined (exec just inherits dispatcher env)', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    expect(h.spawned[0].env).toBeUndefined();
  });

  it('keeps the Antigravity launch mode and env scoped to each exec through reconnect', () => {
    const h = harness();
    const first = { PROJECT_MARKER: 'first' };
    const second = { PROJECT_MARKER: 'second' };
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 'a', cwd: '/a', provider: ANTIGRAVITY_PROVIDER, env: first }));
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 'b', cwd: '/b', provider: ANTIGRAVITY_PROVIDER, env: second }));
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 'c', cwd: '/c' }));
    h.spawned[0].hooks.onExit(1);
    expect(h.spawnExec).toHaveBeenNthCalledWith(1, 'a', '/a', expect.anything(), first, true);
    expect(h.spawnExec).toHaveBeenNthCalledWith(2, 'b', '/b', expect.anything(), second, true);
    expect(h.spawnExec).toHaveBeenNthCalledWith(3, 'c', '/c', expect.anything(), undefined, false);
    expect(h.spawnExec).toHaveBeenNthCalledWith(4, 'a', '/a', expect.anything(), first, true);
    expect(JSON.stringify(h.logs)).not.toContain('PROJECT_MARKER');
    expect(JSON.stringify(h.logs)).not.toContain('first');
    expect(JSON.stringify(h.logs)).not.toContain('second');
  });

  it('relays exec stdout lines to main RAW (exec already stamped sid)', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    const raw = '{"type":"message","sid":"s1","msgType":"reply","content":"hi"}';
    h.spawned[0].hooks.onLine(raw);
    expect(h.toMain).toContain(raw); // byte-identical, not re-serialized
  });

  it('routes a session message to the matching exec, forwarding the original line', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's2' }));
    const sendLine = JSON.stringify({ type: 'send', sid: 's2', prompt: 'go', cwd: '/x' });
    h.d.onMainLine(sendLine);
    expect(h.spawned[0].written).toHaveLength(0); // s1 untouched
    expect(h.spawned[1].written).toEqual([sendLine]); // s2 got it verbatim
  });

  it('drops a session message for an unknown sid (fail-loud log, nothing forwarded)', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'stop_task', sid: 'ghost', taskId: 't' }));
    expect(h.logs.some(([lvl]) => lvl === 'warn')).toBe(true);
    expect(h.toMain).toHaveLength(0);
  });

  it('close_session kills and forgets the exec proc', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    h.d.onMainLine(JSON.stringify({ type: 'close_session', sid: 's1' }));
    expect(h.spawned[0].killed).toBe(1);
    // a subsequent message for s1 is now unknown → dropped
    h.d.onMainLine(JSON.stringify({ type: 'send', sid: 's1', prompt: 'x' }));
    expect(h.spawned[0].written).toHaveLength(0);
  });

  it('ping → pong (dispatcher-level, no sid)', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'ping', seq: 7 }));
    expect(h.parsedToMain()).toContainEqual({ type: 'pong', seq: 7 });
  });

  it('get_memory_usage reports dispatcher self and fans out to every current exec', async () => {
    const sampleMemory = vi.fn(async () => ({
      type: MEMORY_WIRE_TYPE.USAGE,
      status: MEMORY_REPORT_STATUS.OK,
      sampledAt: '2026-08-05T00:00:00.000Z',
      rows: [{ pid: 10, ppid: 1, memoryKiB: 100, role: MEMORY_PROCESS_ROLE.DISPATCHER }],
    }));
    const h = harness({ sampleMemory });
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's2' }));

    h.d.onMainLine(JSON.stringify({ type: MEMORY_WIRE_TYPE.GET_USAGE }));
    await vi.waitFor(() => expect(sampleMemory).toHaveBeenCalledTimes(1));
    expect(h.parsedToMain()).toContainEqual(expect.objectContaining({
      type: MEMORY_WIRE_TYPE.USAGE,
      status: MEMORY_REPORT_STATUS.OK,
    }));
    for (const exec of h.spawned) {
      expect(exec.written.map((line) => JSON.parse(line))).toContainEqual({
        type: MEMORY_WIRE_TYPE.GET_USAGE,
      });
    }
  });

  it('logs a dispatcher memory delivery failure', async () => {
    const h = harness({
      sampleMemory: async () => ({
        type: MEMORY_WIRE_TYPE.USAGE,
        status: MEMORY_REPORT_STATUS.OK,
        sampledAt: '2026-08-05T00:00:00.000Z',
        rows: [],
      }),
      sendToMain: () => { throw new Error('stdout closed'); },
    });

    h.d.onMainLine(JSON.stringify({ type: MEMORY_WIRE_TYPE.GET_USAGE }));
    await vi.waitFor(() => expect(h.logs).toContainEqual([
      'error',
      'dispatcher memory report failed: Error: stdout closed',
    ]));
  });

  it('continues memory fan-out after one exec write fails', () => {
    const h = harness({ sampleMemory: async () => ({
      type: MEMORY_WIRE_TYPE.USAGE,
      status: MEMORY_REPORT_STATUS.OK,
      sampledAt: '2026-08-05T00:00:00.000Z',
      rows: [],
    }) });
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's2' }));
    h.spawned[0].writeError = new Error('stdin closed');

    expect(() => h.d.onMainLine(JSON.stringify({ type: MEMORY_WIRE_TYPE.GET_USAGE }))).not.toThrow();
    expect(h.spawned[1].written.map((line) => JSON.parse(line))).toContainEqual({
      type: MEMORY_WIRE_TYPE.GET_USAGE,
    });
    expect(h.logs).toContainEqual([
      'error',
      'memory request to exec s1 failed: Error: stdin closed',
    ]);
  });

  it('fires onMainPing on a main ping (idle-watchdog reset hook, F-a)', () => {
    const onMainPing = vi.fn();
    const h = harness({ onMainPing });
    h.d.onMainLine(JSON.stringify({ type: 'ping', seq: 1 }));
    expect(onMainPing).toHaveBeenCalledTimes(1);
  });

  it('on exec down: emits session_down FIRST (willReconnect:true), THEN reconnects', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1', cwd: '/w' }));
    expect(h.spawnExec).toHaveBeenCalledTimes(1);
    h.spawned[0].hooks.onExit(1);
    // session_down (error trigger) is emitted before the reconnect spawn.
    const down = h.parsedToMain().find((m) => m.type === 'session_down');
    expect(down).toMatchObject({ sid: 's1', reason: 'exited (code 1)', cause: 'exited', willReconnect: true });
    expect(h.spawnExec).toHaveBeenCalledTimes(2); // reconnected with the same cwd
    expect(h.spawned[1]).toMatchObject({ sid: 's1', cwd: '/w' });
  });

  it('gives up (willReconnect:false) when an exec down-loops past the backoff cap', () => {
    let t = 0;
    const h = harness({ now: () => t });
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    for (let i = 0; i < 6; i++) {
      h.spawned[h.spawned.length - 1].hooks.onExit(1); // fail the latest exec
      t += 100; // all within RECONNECT_WINDOW_MS
    }
    const downs = h.parsedToMain().filter((m) => m.type === 'session_down');
    expect(downs.filter((d) => d.willReconnect === true)).toHaveLength(5); // 5 reconnects
    expect(downs.at(-1)).toMatchObject({
      reason: 'exited (code 1); reconnect gave up', cause: 'reconnect_gave_up', willReconnect: false,
    });
  });

  it('ignores a STALE exec exit after a close→reopen replace (proc-identity guard) — regression', () => {
    // Reopen race: main sends close_session then open_session for the same sid. The
    // OLD exec's late exit must not be read as the NEW exec going down (which would
    // wrongly reconnect the healthy new exec).
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    const oldExec = h.spawned[0];
    h.d.onMainLine(JSON.stringify({ type: 'close_session', sid: 's1' })); // kill exec1
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));  // spawn exec2
    expect(h.spawnExec).toHaveBeenCalledTimes(2);
    h.toMain.length = 0;
    oldExec.hooks.onExit(0); // exec1's late exit — must be ignored
    expect(h.parsedToMain().some((m) => m.type === 'session_down')).toBe(false);
    expect(h.spawnExec).toHaveBeenCalledTimes(2); // exec2 NOT reconnected
  });

  it('rejects a STALE exec memory line after reconnect replaces its process handle', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    const oldExec = h.spawned[0];
    oldExec.hooks.onExit(1);
    expect(h.spawned).toHaveLength(2);
    h.toMain.length = 0;

    oldExec.hooks.onLine(JSON.stringify({
      type: MEMORY_WIRE_TYPE.USAGE,
      sid: 's1',
      status: MEMORY_REPORT_STATUS.OK,
      sampledAt: '2026-08-05T00:00:00.000Z',
      rows: [],
    }));

    expect(h.toMain).toHaveLength(0);
    expect(h.logs).toContainEqual(['warn', 'late line from replaced exec s1 — dropped']);
  });

  it('does NOT reconnect after an intentional close_session', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    h.d.onMainLine(JSON.stringify({ type: 'close_session', sid: 's1' }));
    // kill() fired; a stale exit for a closed sid must not reconnect.
    h.spawned[0].hooks.onExit(0);
    expect(h.spawnExec).toHaveBeenCalledTimes(1);
  });

  it('drops non-JSON lines from main', () => {
    const h = harness();
    h.d.onMainLine('not json');
    expect(h.logs.some(([lvl]) => lvl === 'warn')).toBe(true);
    expect(h.spawnExec).not.toHaveBeenCalled();
  });

  it('shutdown kills all exec procs', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's2' }));
    h.d.shutdown();
    expect(h.spawned[0].killed).toBe(1);
    expect(h.spawned[1].killed).toBe(1);
  });
});

describe('dispatcher inner heartbeat (hung-detection)', () => {
  it('tick pings every exec proc', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's2' }));
    h.d.tick();
    expect(h.spawned[0].written.some((l) => JSON.parse(l).type === 'ping')).toBe(true);
    expect(h.spawned[1].written.some((l) => JSON.parse(l).type === 'ping')).toBe(true);
  });

  it('consumes an exec pong — never relayed to main', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    h.spawned[0].hooks.onLine('{"type":"pong","seq":1,"sid":"s1"}');
    expect(h.toMain.some((l) => l.includes('pong'))).toBe(false);
  });

  it('force-kills an unresponsive exec after 3 pong-less ticks (→ reconnect via its exit)', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    h.d.tick(); h.d.tick(); h.d.tick();
    expect(h.spawned[0].forceKilled).toBe(1);
    // once only, even if more ticks pass while it hasn't exited yet
    h.d.tick();
    expect(h.spawned[0].forceKilled).toBe(1);
    // Even a pong already in transit cannot undo the force-kill diagnosis.
    h.spawned[0].hooks.onLine('{"type":"pong","seq":3,"sid":"s1"}');
    h.spawned[0].hooks.onExit(null);
    expect(h.parsedToMain()).toContainEqual({
      type: 'session_down', sid: 's1', reason: 'exited (code null)', cause: 'unresponsive', willReconnect: true,
    });
  });

  it.each([0, 1, 2])('warns on heartbeat recovery with %i missed pings', (missed) => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    for (let i = 0; i < missed; i++) h.d.tick();
    // Let the latest ping get an immediate answer at the heartbeat boundary.
    const exec = h.spawned[0];
    exec.onWrite = (line) => {
      const { seq } = JSON.parse(line);
      exec.hooks.onLine(JSON.stringify({ type: 'pong', seq, sid: 's1' }));
    };
    h.d.tick();
    h.d.tick(); // a regular round trip after recovery stays quiet
    expect(h.logs.filter(([level]) => level === 'warn')).toEqual(
      missed ? [['warn', `heartbeat_miss recovered: sid=s1 missed=${missed}`]] : [],
    );
  });

  it('a pong resets the miss counter — a responsive exec is never force-killed', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    h.d.tick(); h.d.tick(); // missed=2
    h.spawned[0].hooks.onLine('{"type":"pong","seq":2,"sid":"s1"}'); // → missed=0
    h.d.tick(); h.d.tick(); // missed=2 again, still < 3
    expect(h.spawned[0].forceKilled).toBe(0);
  });

  it('relays a normal exec line raw (only pong is peeked out)', () => {
    const h = harness();
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    const raw = '{"type":"message","sid":"s1","content":"hi"}';
    h.spawned[0].hooks.onLine(raw);
    expect(h.toMain).toContain(raw);
  });
});

describe('dispatcher cache side-channel (group E)', () => {
  it('services cache_get/cache_put on the side-channel, never relaying them to main', () => {
    const cache = createModelCache({ ttlMs: 10_000, now: () => 0 });
    const h = harness({ cache });
    h.d.onMainLine(JSON.stringify({ type: 'open_session', sid: 's1' }));
    const exec = h.spawned[0];

    // MISS → cache_reply hit:false, written back to the exec (not relayed to main)
    exec.hooks.onLine(JSON.stringify({ type: 'cache_get', sid: 's1', requestId: 'r1', key: 'models', provider: 'copilot' }));
    const reply1 = JSON.parse(exec.written.find((l) => l.includes('cache_reply'))!);
    expect(reply1).toMatchObject({ type: 'cache_reply', requestId: 'r1', hit: false });

    // PUT then GET → hit with the value
    exec.hooks.onLine(JSON.stringify({ type: 'cache_put', sid: 's1', key: 'models', provider: 'copilot', value: [{ id: 'gpt' }] }));
    exec.hooks.onLine(JSON.stringify({ type: 'cache_get', sid: 's1', requestId: 'r2', key: 'models', provider: 'copilot' }));
    const reply2 = JSON.parse([...exec.written].reverse().find((l) => l.includes('"requestId":"r2"'))!);
    expect(reply2).toMatchObject({ requestId: 'r2', hit: true, value: [{ id: 'gpt' }] });

    // never relayed to main
    expect(h.toMain.some((l) => l.includes('cache_'))).toBe(false);
  });
});
