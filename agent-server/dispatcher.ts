// Per-host dispatcher process (dispatch-layering, group D). A THIN broker between
// main and the per-session exec procs. It multiplexes main's N sids onto N exec
// procs and relays streams OPAQUELY: exec procs stamp their own `sid` on every
// outbound line (spawned with `--sid`), so the dispatcher line-forwards exec→main
// RAW — it never parses the hot token stream. It only parses the low-volume
// INBOUND control/session messages to route them by sid.
//
// Imports NO provider / SDK modules (those live in exec.ts, loaded only in the
// exec role) → this process stays thin. Built incrementally: D2 = relay +
// open/close_session (this file). D3 = main-side wiring. D4 = two-tier health +
// supervisor. See the feature note.
import * as readline from 'readline';
import { spawn } from 'child_process';
import { applyEnvMap } from '@shared/project-env';
import { ANTIGRAVITY } from '@shared/antigravity';
import { ANTIGRAVITY_PROVIDER, isAgentProvider, type AgentProvider } from '@shared/agent-providers';
import { ACCOUNT_QUOTA_TTL_MS, ACCOUNT_QUOTA_WIRE } from '@shared/account-quota';
import type { StatusSegment } from './providers/types';
import { createModelCache, type ModelCache } from './model-cache';
import { MEMORY_WIRE_TYPE, type MemoryUsageReport } from '@shared/process-memory';
import { sampleMemoryUsage, scheduleInitialMemoryReport } from './memory-report';
import { EXEC_DOWN_CAUSE, SESSION_DOWN } from '@shared/exec-lifecycle';

/** A spawned per-session exec proc, from the dispatcher's side. */
export interface ExecProc {
  /** Forward a raw line to the exec proc's stdin. */
  writeLine(line: string): void;
  /** Graceful teardown (stdin EOF → the exec self-exits, verified cascade). */
  kill(): void;
  /** Hard kill (SIGKILL) — an UNRESPONSIVE exec won't process stdin EOF, so the
   *  inner heartbeat force-kills it to trigger a reconnect. */
  forceKill(): void;
}

export interface DispatcherDeps {
  /** Spawn an exec proc for `sid`. `onLine` gets each exec stdout line (already
   *  sid-stamped → relayed raw); `onExit` fires when it exits. */
  spawnExec: (
    sid: string,
    cwd: string | undefined,
    hooks: { onLine: (line: string) => void; onExit: (code: number | null) => void },
    /** This session's project env map (from `open_session`) — applied to the exec
     *  child's env (PATH merges, Shelf-required vars stay last). Undefined/empty →
     *  the exec just inherits the dispatcher's env. */
    env?: Record<string, string>,
    antigravity?: boolean,
  ) => ExecProc;
  /** Write one raw line to main (the dispatcher's stdout). */
  sendToMain: (line: string) => void;
  log: (level: 'info' | 'warn' | 'error', msg: string) => void;
  /** Injectable clock (reconnect backoff window); defaults to Date.now. */
  now?: () => number;
  /** Per-host model/caps cache (group E). Serviced on the exec side-channel
   *  (cache_get/cache_put); absent → the side-channel no-ops (every exec fetches). */
  cache?: ModelCache;
  /** Called on each main heartbeat ping — runDispatcher resets its idle watchdog
   *  (ssh remote self-exit when main goes quiet). See F-a / connection-health#2. */
  onMainPing?: () => void;
  /** Dispatcher-owned measurement. Presence also enables its initial report. */
  sampleMemory?: () => Promise<MemoryUsageReport>;
}

/** Reconnect backoff: at most MAX reconnects within WINDOW before giving up. */
const MAX_RECONNECTS = 5;
const RECONNECT_WINDOW_MS = 10_000;
/** Inner heartbeat: an exec that misses this many consecutive pings is judged
 *  UNRESPONSIVE (force-killed → reconnected). */
const INNER_DEAD_MISSES = 3;

export interface Dispatcher {
  /** Handle one inbound line from main. */
  onMainLine(line: string): void;
  /** Inner heartbeat cycle: ping every exec + flag the hung ones. Called on a
   *  timer by runDispatcher; exposed so tests can drive it deterministically. */
  tick(): void;
  /** Tear down all exec procs (main disconnected / dispatcher shutting down). */
  shutdown(): void;
}

/**
 * Pure orchestration (deps injected → unit-testable without real child procs or
 * stdio). Control messages (`open_session`/`close_session`/`ping`) are serviced
 * here; every other message carries `sid` and is FORWARDED RAW to that sid's exec
 * proc. Exec→main stream traffic is relayed raw by the spawn hooks.
 */
export function createDispatcher(deps: DispatcherDeps): Dispatcher {
  // Per session: the current exec connection + its cwd (to reconnect) + inner-
  // heartbeat state + the timestamps of recent reconnects (backoff window).
  interface ExecEntry {
    proc: ExecProc;
    cwd: string | undefined;
    env: Record<string, string> | undefined;
    antigravity: boolean;
    provider?: AgentProvider;
    quotaReplayed?: boolean;
    capabilitiesGeneration?: number;
    reconnectAt: number[];
    missed: number;
    unresponsive: boolean;
  }
  const execs = new Map<string, ExecEntry>();
  const forceKilled = new WeakSet<ExecProc>();
  const now = deps.now ?? (() => Date.now());
  type Quota = { credits?: StatusSegment | null; rateLimits?: StatusSegment[] };
  interface Account {
    generation: number;
    refresh?: { proc: ExecProc; requestId: string };
    credits?: { value: Quota['credits']; at: number };
    rateLimits?: { value: Quota['rateLimits']; at: number };
  }
  const accounts = new Map<AgentProvider, Account>();
  let nextRefreshId = 0;

  function accountFor(provider: AgentProvider): Account {
    let account = accounts.get(provider);
    if (!account) {
      account = { generation: 0 };
      accounts.set(provider, account);
    }
    return account;
  }

  function releaseQuotaRefresh(entry: ExecEntry, requestId?: string): void {
    const account = entry.provider ? accounts.get(entry.provider) : undefined;
    if (account?.refresh?.proc !== entry.proc) return;
    if (requestId === undefined || account.refresh.requestId === requestId) delete account.refresh;
  }

  function sendQuota(sid: string, quota: Quota): void {
    deps.sendToMain(JSON.stringify({ type: 'status', sid, ...quota }));
  }

  function broadcastQuota(provider: AgentProvider, quota: Quota): void {
    for (const [sid, entry] of execs) {
      if (entry.provider === provider) sendQuota(sid, quota);
    }
  }

  function replayQuota(sid: string, account: Account): boolean {
    const time = now();
    const credits = account.credits && time - account.credits.at < ACCOUNT_QUOTA_TTL_MS ? account.credits.value ?? null : null;
    const rateLimits = account.rateLimits && time - account.rateLimits.at < ACCOUNT_QUOTA_TTL_MS ? account.rateLimits.value ?? [] : [];
    sendQuota(sid, { credits, rateLimits });
    return credits !== null || rateLimits.length > 0;
  }

  function emitMemoryReport(): void {
    if (!deps.sampleMemory) {
      deps.log('error', 'memory sample requested without a dispatcher sampler');
      return;
    }
    void deps.sampleMemory()
      .then((report) => deps.sendToMain(JSON.stringify(report)))
      .catch((error) => deps.log('error', `dispatcher memory report failed: ${String(error)}`));
  }

  const initialMemoryTimer = deps.sampleMemory
    ? scheduleInitialMemoryReport(emitMemoryReport)
    : undefined;

  /** Open an exec execution for `sid` and wire its relay + down-handling. `env` is
   *  this session's project env, re-applied on every (re)spawn so a reconnected
   *  exec keeps the same injected environment. */
  function startExec(sid: string, cwd: string | undefined, env: Record<string, string> | undefined, antigravity?: boolean): ExecProc {
    // eslint-disable-next-line prefer-const -- referenced (lazily) in the onExit closure
    let proc: ExecProc;
    proc = deps.spawnExec(sid, cwd, {
      onLine: (l) => handleExecLine(sid, l, proc),
      // Pass THIS proc so handleExecDown can ignore a stale exec's late exit after a
      // reconnect/replace (its sid now maps to a newer proc). See handleExecDown.
      onExit: (code) => handleExecDown(sid, `exited (code ${code})`, proc),
    }, env, antigravity);
    return proc;
  }

  /**
   * Exec stdout: relayed RAW to main, EXCEPT dispatcher-serviced messages we peek
   * out. The peek is a cheap substring pre-filter so ordinary stream tokens stay
   * parse-free (they don't contain the marker) — only rare candidates are parsed.
   * Today only the inner-heartbeat `pong` is serviced here (E adds cache_get/put).
   */
  function handleExecLine(sid: string, line: string, proc: ExecProc): void {
    const entry = execs.get(sid);
    if (entry?.proc !== proc) {
      deps.log('warn', `late line from replaced exec ${sid} — dropped`);
      return;
    }
    const provider = entry.provider;
    if (line.includes(`"type":"${ACCOUNT_QUOTA_WIRE.COMPLETE}"`)) {
      let msg: any;
      try { msg = JSON.parse(line); } catch { /* relay malformed lines through the existing path */ }
      if (msg?.type === ACCOUNT_QUOTA_WIRE.COMPLETE) {
        if (typeof msg.requestId === 'string') releaseQuotaRefresh(entry, msg.requestId);
        return;
      }
    }
    if (provider && (line.includes('"accountGeneration":') || line.includes('"accountChanged":true'))) {
      let msg: any;
      try { msg = JSON.parse(line); } catch { /* relay malformed lines through the existing path */ }
      if (msg?.type === 'status') {
        const { credits, rateLimits, accountChanged, accountGeneration, accountQuotaAt } = msg;
        const account = accountFor(provider);
        if (accountChanged === true) {
          account.generation++;
          delete account.refresh;
          delete account.credits;
          delete account.rateLimits;
          broadcastQuota(provider, { credits: null, rateLimits: [] });
          return;
        }
        if (accountGeneration !== undefined) {
          if (accountGeneration === account.generation) {
            const at = accountQuotaAt ?? now();
            if (now() - at >= ACCOUNT_QUOTA_TTL_MS) return;
            const quota: Quota = {};
            if (credits !== undefined && (!account.credits || at >= account.credits.at)) {
              account.credits = { value: credits, at };
              quota.credits = credits;
            }
            if (rateLimits !== undefined && (!account.rateLimits || at >= account.rateLimits.at)) {
              account.rateLimits = { value: rateLimits, at };
              quota.rateLimits = rateLimits;
            }
            if (Object.keys(quota).length > 0) broadcastQuota(provider, quota);
          }
          return;
        }
      }
    }
    if (line.includes('"type":"pong"')) {
      let p: any;
      try { p = JSON.parse(line); } catch { /* not really pong */ }
      if (p?.type === 'pong') {
        // The pong answers one outstanding ping. A normal round trip has one.
        const missed = entry.missed - 1;
        if (missed > 0 && !forceKilled.has(proc)) {
          deps.log('warn', `heartbeat_miss recovered: sid=${sid} missed=${missed}`);
        }
        entry.missed = 0;
        entry.unresponsive = false;
        return; // consume: the inner pong is dispatcher-internal, never relayed
      }
    }
    // Cache-aside side-channel (group E): serviced locally, never relayed to main.
    if (line.includes('"type":"cache_')) {
      let m: any;
      try { m = JSON.parse(line); } catch { /* not a cache message */ }
      if (m?.type === 'cache_get') {
        let value: unknown;
        if (m.accountGeneration === undefined) {
          value = deps.cache?.get(`${m.key}:${m.provider}`);
        } else if (provider === m.provider && provider && accountFor(provider).generation === m.accountGeneration) {
          const cached = deps.cache?.get(`quota:${m.key}:${provider}`) as { generation: number; value: unknown } | undefined;
          if (cached && cached.generation === m.accountGeneration) value = cached.value;
        }
        deps.log('info', `cache_get ${m.key}:${m.provider} → ${value !== undefined ? 'HIT' : 'MISS'}`);
        execs.get(sid)?.proc.writeLine(JSON.stringify({ type: 'cache_reply', requestId: m.requestId, hit: value !== undefined, value }));
        return;
      }
      if (m?.type === 'cache_put') {
        if (m.accountGeneration === undefined) {
          deps.cache?.put(`${m.key}:${m.provider}`, m.value);
        } else if (provider === m.provider && provider && accountFor(provider).generation === m.accountGeneration) {
          deps.cache?.put(`quota:${m.key}:${provider}`, { generation: m.accountGeneration, value: m.value });
        }
        deps.log('info', `cache_put ${m.key}:${m.provider} — stored`);
        return;
      }
    }
    deps.sendToMain(line); // relay raw (exec already stamped sid)
  }

  /**
   * The session's exec execution went DOWN (exited/crashed, or force-killed for
   * being unresponsive). There is no "respawn" in the worker-pool sense: the
   * dispatcher RECONNECTS the session to a fresh exec (which resumes the persisted
   * conversation via lastSdkSessionId). ORDER matters, per the intended UX:
   *   (1) FIRST emit session_down → main fails the in-flight turn LOUD (the user
   *       sees "this turn was interrupted"), then
   *   (2) open a fresh exec + update the mapping.
   * A reconnect storm (repeated immediate failures) gives up → disconnected.
   */
  function handleExecDown(sid: string, reason: string, proc: ExecProc): void {
    const entry = execs.get(sid);
    if (!entry) return; // already closed intentionally (close_session)
    // A stale exec's late exit: after a reconnect/replace this sid maps to a NEWER
    // proc. The old proc exiting must NOT be read as the current one going down
    // (that would wrongly reconnect the healthy new exec).
    if (entry.proc !== proc) return;
    releaseQuotaRefresh(entry);
    const t = now();
    entry.reconnectAt = entry.reconnectAt.filter((ts) => t - ts < RECONNECT_WINDOW_MS);
    if (entry.reconnectAt.length >= MAX_RECONNECTS) {
      execs.delete(sid);
      deps.log('error', `exec ${sid} down-looping (${MAX_RECONNECTS}/${RECONNECT_WINDOW_MS}ms) — giving up`);
      deps.sendToMain(JSON.stringify({
        type: SESSION_DOWN, sid, reason: `${reason}; reconnect gave up`,
        cause: EXEC_DOWN_CAUSE.RECONNECT_GAVE_UP, willReconnect: false,
      }));
      return;
    }
    // (1) tell main the execution is down FIRST (→ fail-loud turn interruption)…
    deps.log('warn', `exec ${sid} down: ${reason} — reconnecting (${entry.reconnectAt.length + 1}/${MAX_RECONNECTS} within ${RECONNECT_WINDOW_MS}ms)`);
    const cause = forceKilled.has(proc) ? EXEC_DOWN_CAUSE.UNRESPONSIVE : EXEC_DOWN_CAUSE.EXITED;
    deps.sendToMain(JSON.stringify({ type: SESSION_DOWN, sid, reason, cause, willReconnect: true }));
    // (2) …then reconnect: fresh exec + updated mapping.
    entry.reconnectAt.push(t);
    entry.missed = 0; entry.unresponsive = false;
    delete entry.capabilitiesGeneration;
    entry.proc = startExec(sid, entry.cwd, entry.env, entry.antigravity);
  }

  function onMainLine(line: string): void {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      deps.log('warn', 'dropping non-JSON line from main');
      return;
    }
    const type = msg?.type;
    const sid = msg?.sid;

    if (type === 'open_session') {
      if (typeof sid !== 'string') {
        deps.log('error', 'open_session without sid');
        return;
      }
      if (execs.has(sid)) {
        // A repeat open for a live sid is a benign race (main retried) — ignore.
        deps.log('warn', `open_session for already-open sid ${sid}`);
        return;
      }
      const cwd = typeof msg.cwd === 'string' ? msg.cwd : undefined;
      const env = msg.env && typeof msg.env === 'object' ? msg.env as Record<string, string> : undefined;
      const antigravity = msg.provider === ANTIGRAVITY_PROVIDER;
      const provider = isAgentProvider(msg.provider) ? msg.provider : undefined;
      execs.set(sid, { proc: startExec(sid, cwd, env, antigravity), cwd, env, antigravity, provider, reconnectAt: [], missed: 0, unresponsive: false });
      deps.log('info', `open_session ${sid} → spawned exec (cwd=${cwd ?? 'default'}${env ? `, +${Object.keys(env).length} env` : ''})`);
      return;
    }

    if (type === 'close_session') {
      if (typeof sid !== 'string') return;
      const entry = execs.get(sid);
      if (entry) {
        execs.delete(sid); // delete BEFORE kill so handleExecDown sees no entry → no reconnect
        releaseQuotaRefresh(entry);
        entry.proc.kill();
        deps.log('info', `close_session ${sid} → killed exec`);
      }
      return;
    }

    if (type === 'ping') {
      // Host-level heartbeat (dispatcher-owned; no sid). Reset the idle watchdog
      // (main is alive) + pong.
      deps.onMainPing?.();
      deps.sendToMain(JSON.stringify({ type: 'pong', seq: msg.seq }));
      return;
    }

    if (type === MEMORY_WIRE_TYPE.GET_USAGE) {
      emitMemoryReport();
      const command = JSON.stringify({ type: MEMORY_WIRE_TYPE.GET_USAGE });
      for (const [execSid, entry] of execs) {
        try {
          entry.proc.writeLine(command);
        } catch (error) {
          deps.log('error', `memory request to exec ${execSid} failed: ${String(error)}`);
        }
      }
      return;
    }

    // Any other message is session-scoped → forward RAW to its exec proc.
    if (typeof sid !== 'string') {
      deps.log('warn', `inbound ${type} without sid — dropped`);
      return;
    }
    const entry = execs.get(sid);
    if (!entry) {
      deps.log('warn', `inbound ${type} for unknown sid ${sid} — dropped`);
      return;
    }
    if (type === ACCOUNT_QUOTA_WIRE.REFRESH) {
      if (!entry.provider || msg.provider !== entry.provider) return;
      const account = accountFor(entry.provider);
      if (entry.capabilitiesGeneration !== account.generation) return;
      if (replayQuota(sid, account)) return;
      if (account.refresh) return;
      const requestId = String(++nextRefreshId);
      account.refresh = { proc: entry.proc, requestId };
      try {
        entry.proc.writeLine(JSON.stringify({ ...msg, requestId, accountGeneration: account.generation }));
      } catch {
        delete account.refresh;
        deps.log('warn', `Account quota refresh could not reach exec ${sid}`);
      }
      return;
    }
    if (entry.provider && msg.provider === entry.provider && (type === 'send' || type === 'get_capabilities')) {
      const account = accountFor(entry.provider);
      if (type === 'get_capabilities') entry.capabilitiesGeneration = account.generation;
      if (!entry.quotaReplayed) {
        entry.quotaReplayed = true;
        replayQuota(sid, account);
      }
      entry.proc.writeLine(JSON.stringify({ ...msg, accountGeneration: account.generation }));
      return;
    }
    entry.proc.writeLine(line); // exec ignores the extra sid; reads its own fields
  }

  // Inner heartbeat: ping every exec; one that misses INNER_DEAD_MISSES consecutive
  // pings is UNRESPONSIVE (alive but event-loop-blocked — the post-sleep/netdrop
  // wedge the outer heartbeat can't see, since the dispatcher itself still pongs
  // main). "No response" is a down just like "gone": force-kill it → its exit
  // routes through handleExecDown → fail-loud + reconnect. force-kill (not graceful
  // kill) because a wedged exec won't process a stdin EOF.
  let tickSeq = 0;
  function tick(): void {
    tickSeq += 1;
    for (const [sid, entry] of execs) {
      entry.missed += 1;
      try { entry.proc.writeLine(JSON.stringify({ type: 'ping', seq: tickSeq })); } catch { /* stdin closed */ }
      if (entry.missed >= INNER_DEAD_MISSES && !entry.unresponsive) {
        entry.unresponsive = true;
        forceKilled.add(entry.proc);
        deps.log('warn', `exec ${sid} unresponsive (missed ${entry.missed} inner-pings) — force-killing → reconnect`);
        entry.proc.forceKill();
      }
    }
  }

  function shutdown(): void {
    if (initialMemoryTimer) clearTimeout(initialMemoryTimer);
    for (const entry of execs.values()) entry.proc.kill();
    execs.clear();
  }

  return { onMainLine, tick, shutdown };
}

/** Boot entry: wire the real stdin/stdout + child_process spawn and run. */
export function runDispatcher(): void {
  // Idle-shutdown watchdog (ssh only — main passes --idle-shutdown-min=N; the
  // remote host isn't fate-shared, so a wedged/gone main must not leave the
  // dispatcher + its exec procs burning resources). The exec role no longer arms
  // this (#8) — the dispatcher owns it. See connection-health#2.
  const idleArg = process.argv.find((a) => a.startsWith('--idle-shutdown-min='));
  const IDLE_MS = idleArg ? Math.max(0, Number(idleArg.split('=')[1]) || 0) * 60_000 : 0;
  let watchdog: NodeJS.Timeout | undefined;
  let innerTimer: NodeJS.Timeout | undefined;
  let dispatcher: Dispatcher;
  function resetWatchdog(): void {
    if (!IDLE_MS) return;
    if (watchdog) clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      process.stderr.write(`[dispatcher] idle-shutdown: no ping for ${IDLE_MS / 60_000}min — self-exiting\n`);
      if (innerTimer) clearInterval(innerTimer);
      dispatcher.shutdown();
      process.exit(0);
    }, IDLE_MS);
    watchdog.unref?.();
  }

  dispatcher = createDispatcher({
    spawnExec: (sid, cwd, hooks, env, antigravity) => {
      // Same node + same bundle, exec role, told its sid. Inherits our env — the
      // shell/initScript setup already ran when main spawned THIS dispatcher — with
      // the per-project env map (open_session) merged on top (PATH merges against
      // the target's own PATH). Antigravity keeps that map separate until agy
      // launch so the executor retains its host HOME and process environment.
      // ELECTRON_RUN_AS_NODE is set EXPLICITLY LAST (not
      // left to inheritance, and never overridable by project env): when the
      // dispatcher runs on Electron's embedded Node, process.execPath is the app
      // binary, and without this flag the exec child would boot a second Electron
      // window instead of running as plain Node. This bundle can't import the
      // main-process spawnLocalNode helper, so the flag is inlined here.
      const child = spawn(process.execPath, [process.argv[1], '--role=exec', `--sid=${sid}`], {
        cwd: cwd || process.cwd(),
        stdio: ['pipe', 'pipe', 'pipe'],
        env: applyEnvMap(process.env, antigravity ? {} : env ?? {}, {
          ELECTRON_RUN_AS_NODE: '1',
          ...(antigravity ? { [ANTIGRAVITY.projectEnvKey]: JSON.stringify(env ?? {}) } : {}),
        }),
      });
      const out = readline.createInterface({ input: child.stdout!, terminal: false });
      out.on('line', hooks.onLine);
      // Surface exec stderr on our own stderr (main captures the dispatcher's).
      child.stderr?.on('data', (d) => process.stderr.write(d));
      child.on('exit', (code) => hooks.onExit(code));
      return {
        writeLine: (line) => child.stdin?.write(line + '\n'),
        kill: () => child.stdin?.end(),
        forceKill: () => child.kill('SIGKILL'),
      };
    },
    sendToMain: (line) => process.stdout.write(line + '\n'),
    log: (level, msg) => process.stderr.write(`[dispatcher] ${level}: ${msg}\n`),
    // Per-host model cache. Coarse TTL (default 30min; env override for tests) —
    // provider-specific scope can also be part of the key (see model-cache.ts).
    cache: createModelCache({ ttlMs: Number(process.env.SHELF_MODEL_CACHE_TTL_MS) || 1_800_000 }),
    onMainPing: resetWatchdog,
    sampleMemory: () => sampleMemoryUsage({ kind: 'dispatcher' }),
  });

  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line) => dispatcher.onMainLine(line));

  // Inner heartbeat timer (dispatcher→exec hung-detection). Env override for E2E.
  const innerMs = Number(process.env.SHELF_INNER_PING_MS) || 15_000;
  innerTimer = setInterval(() => dispatcher.tick(), innerMs);
  innerTimer.unref?.();
  resetWatchdog(); // arm from boot — if main never pings, it's already gone

  rl.on('close', () => {
    // Main's write-end closed → tear down all exec procs (their stdin EOF cascades
    // to their CLIs) and exit. F adds the normal-closure reap + lease handling.
    clearInterval(innerTimer);
    dispatcher.shutdown();
    process.exit(0);
  });

  // Announce the dispatcher process is up (no sid = dispatcher-level, vs an exec's
  // sid-stamped `ready` which signals a specific session is ready).
  process.stdout.write(JSON.stringify({ type: 'ready' }) + '\n');
}
