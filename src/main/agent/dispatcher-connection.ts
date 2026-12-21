import { WEB_DOWNLOAD } from '@shared/web-session';
import { BOARD_OP } from '@shared/agent-message-board';
import { isNotesTrashOperation } from '@shared/notes-trash';
import { isNotesOperation } from '@shared/markdown-note';
import { WORKTREE_MERGE as M } from '@shared/worktree-merge';
// Main-side owner of ONE per-host dispatcher process (dispatch-layering, group
// D3). Today main spawns a per-tab agent-server and wraps it (see remote.ts
// `wrapProcess`); with the dispatcher, main spawns ONE dispatcher per host and
// multiplexes N tabs over it. This module owns that shared process: the single
// per-host heartbeat + health, and the demux of the dispatcher's stdout BY `sid`
// to a per-session `SessionChannel`. Each SessionChannel implements the same
// `RemoteProcess` shape the per-tab path returns, so `createRemoteBackend` uses
// it as a drop-in (its query/stop/getCapabilities bodies are unchanged).
//
// Guarded by a flag in remote.ts (default off) so today's per-tab path is the
// untouched fallback until the dispatcher path is E2E-proven, then flipped.
import { log } from '@shared/logger';
import { channelLog } from '../channel-log';
import type { AgentProvider, Connection, ConnectionHealth } from '@shared/types';
import { parseExecDownCause, SESSION_DOWN } from '@shared/exec-lifecycle';
import { formatTabLogId } from '@shared/tab-id';
import type { AgentEvent } from './types';
import { ConnectionHealthTracker, DEFAULT_HEALTH_THRESHOLDS } from './connection-health';
import { createExecutionDispatcher, type PermissionHandler } from './execution-dispatcher';
import { buildWorktreeAppToolAuditEvent } from './app-tool-audit';
import type { AppToolContext, AppToolResult } from './app-tool';
import { SHELF_MCP } from '@shared/shelf-mcp';
import { isConsultationOperation } from '@shared/agent-consultation';
import { isDelegationOperation, isTaskOperation } from './delegation-runtime';
import { DELEGATION as D } from '@shared/agent-delegation';
import {
  MEMORY_PROCESS_ROLE,
  MEMORY_WIRE_TYPE,
  parseMemoryUsageReport,
  type MemoryUsageReport,
} from '@shared/process-memory';

/** The subset of a spawned child process this module drives (injectable for tests). */
export interface DispatcherProc {
  writeLine(line: string): void;
  onLine(cb: (line: string) => void): void;
  onExit(cb: (code: number | null) => void): void;
  kill(): void;
}

/** Per-session sinks — same set the per-tab path threads into its execution-dispatcher. */
export interface SessionSinks {
  downloadTarget?: AppToolContext['downloadTarget'];
  agentViewId?: string;
  agentTabId?: string;
  provider?: AgentProvider;
  consultationId?: string;
  onTaskEvent?: (ev: any) => void;
  onServerExecution?: (executionId: string, events: AsyncGenerator<AgentEvent>) => void;
  onHealth?: (health: ConnectionHealth) => void;
  onQueue?: (items: any[]) => void;
  onSkillsReloaded?: (ok: boolean, error?: string) => void;
  onSessionEvent?: (event: AgentEvent) => void;
  /** A stable channel can replace its exec; invalidate incarnation-bound init. */
  onExecDown?: () => void;
  onMemoryUsage?: (report: MemoryUsageReport) => void;
  projectId?: string;
}

/** The `RemoteProcess`-shaped handle a SessionChannel exposes to createRemoteBackend. */
export interface SessionChannel {
  sendLine(msg: object): void;
  registerSkillValidation(executionId: string, handler: (request: unknown) => void): () => void;
  registerExecution(executionId: string, permissionHandler: PermissionHandler, observeContent?: (event: AgentEvent) => void): AsyncGenerator<AgentEvent>;
  awaitReady(timeoutMs?: number): Promise<boolean>;
  onResponse(requestId: string, expectedType: string, handler: (payload: any) => void): () => void;
  kill(): void;
}

export interface DispatcherConnectionDeps {
  proc: DispatcherProc;
  connectionType: Connection['type'];
  /** Same parser the per-tab execution-dispatcher uses (injected to avoid a remote.ts cycle). */
  parseRemoteMessage: (msg: any) => AgentEvent | null;
  /** App-tool bridge handler (injected). */
  handleAppTool: (op: string, args: Record<string, unknown>, ctx: AppToolContext) => Promise<AppToolResult>;
  heartbeatIntervalMs?: number;
  /** Called when the last session closes → owner tears the connection down. */
  onEmpty?: () => void;
  /** Called when the dispatcher proc EXITS (crash / kill) → owner evicts this dead
   *  connection so the next connect spawns a fresh dispatcher. */
  onDown?: () => void;
  /** Host-level dispatcher report sink. */
  onMemoryUsage?: (report: MemoryUsageReport) => void;
}

export interface DispatcherConnection {
  /** Register a session and send `open_session`; returns its RemoteProcess-shaped
   *  channel. `env` = this project's canonical env map — the
   *  dispatcher is shared per-HOST, so per-PROJECT env can't ride its own process
   *  env; it travels in `open_session` and the dispatcher applies it to the
   *  per-session exec proc it spawns. */
  openSession(sid: string, cwd: string | undefined, sinks: SessionSinks, env?: Record<string, string>, provider?: AgentProvider): SessionChannel;
  /** Live session count (for ref-counted teardown). */
  size(): number;
  /** Request dispatcher self + current exec measurements (no response barrier). */
  requestMemoryUsage(): void;
  /** Kill the dispatcher proc + all sessions. */
  kill(): void;
}

interface ChannelState {
  downloadEpoch: number;
  sid: string;
  sinks: SessionSinks;
  dispatcher: ReturnType<typeof createExecutionDispatcher>;
  diagnostics: {
    sid: string;
    tabId?: string;
    provider: AgentProvider | 'unknown';
    connectionType: Connection['type'];
    role: typeof MEMORY_PROCESS_ROLE.EXEC;
  };
  lastActivityAt: number;
  downSince?: number;
}

export function createDispatcherConnection(deps: DispatcherConnectionDeps): DispatcherConnection {
  const channels = new Map<string, ChannelState>();
  const intervalMs = deps.heartbeatIntervalMs ?? DEFAULT_HEALTH_THRESHOLDS.intervalMs;
  let active = true;

  function writeToProc(msg: object, channel?: ChannelState): void {
    if (channel) channel.lastActivityAt = Date.now();
    deps.proc.writeLine(JSON.stringify(msg));
  }

  // ── One per-host heartbeat + health, broadcast to every session's onHealth ──
  const health = new ConnectionHealthTracker(Date.now());
  let lastHealthState = health.evaluate(Date.now()).state;
  let seq = 0;
  const timer = setInterval(() => {
    seq += 1;
    health.onSent(seq, Date.now());
    try {
      writeToProc({ type: 'ping', seq });
    } catch { /* stdin closed — evaluate() will surface dead */ }
    emitHealth();
  }, intervalMs);
  timer.unref?.();

  function emitHealth(): void {
    const h = health.evaluate(Date.now());
    if (h.state !== lastHealthState) {
      lastHealthState = h.state;
      // Dispatcher-level health is host-wide: every session on this host sees it.
      for (const ch of channels.values()) ch.sinks.onHealth?.(h);
    }
  }

  // ── Demux the dispatcher's stdout by sid ──
  deps.proc.onLine((line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: any;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      log.info('dispatcher-conn', `non-json line, dropping: ${trimmed.slice(0, 100)}`);
      return;
    }
    const type = parsed?.type;

    if (type === MEMORY_WIRE_TYPE.USAGE) {
      const sid = parsed.sid;
      if (sid === undefined) {
        if (!active) {
          log.warn('dispatcher-conn', 'late host memory report from inactive dispatcher — dropped');
          return;
        }
        try {
          const report = parseMemoryUsageReport(parsed);
          if (deps.onMemoryUsage) deps.onMemoryUsage(report);
          else log.error('dispatcher-conn', 'host memory report has no registered sink — dropped');
        } catch (error) {
          log.error('dispatcher-conn', `malformed host memory report — dropped: ${String(error)}`);
        }
        return;
      }

      if (typeof sid !== 'string') {
        log.error('dispatcher-conn', `memory report has invalid sid type=${typeof sid} — dropped`);
        return;
      }
      const ch = channels.get(sid);
      if (!ch || !active) {
        log.warn('dispatcher-conn', `late session memory report sid=${sid} — dropped`);
        return;
      }
      try {
        const report = parseMemoryUsageReport(parsed);
        if (ch.sinks.onMemoryUsage) ch.sinks.onMemoryUsage(report);
        else log.error('dispatcher-conn', `session memory report sid=${sid} has no registered sink — dropped`);
      } catch (error) {
        log.error('dispatcher-conn', `malformed session memory report sid=${sid} — dropped: ${String(error)}`);
      }
      return;
    }

    // Host-level heartbeat ack (no sid).
    if (type === 'pong') {
      if (typeof parsed.seq === 'number') health.onAck(parsed.seq, Date.now());
      emitHealth();
      return;
    }
    // Dispatcher process up (no sid) — distinct from an exec's sid-stamped ready.
    if (type === 'ready' && parsed.sid === undefined) {
      return; // dispatcher readiness is implicit; sessions await their own ready{sid}
    }
    // Diagnostic log from an exec — route centrally (logging needs no sid).
    if (type === 'log') {
      const raw = parsed.level;
      const level: 'error' | 'warn' | 'info' | 'debug' =
        raw === 'error' ? 'error' : raw === 'warn' ? 'warn' : raw === 'debug' ? 'debug' : 'info';
      const tag = typeof parsed.tag === 'string' ? parsed.tag : 'agent-server';
      const msg = typeof parsed.msg === 'string' ? parsed.msg : String(parsed.msg);
      // A named channel (wireLogger.channel) → its own file at main; keeps the
      // feature's stream out of the main log. See src/main/channel-log.ts.
      const channel = typeof parsed.channel === 'string' ? parsed.channel : undefined;
      if (channel) {
        channelLog(channel, level, tag, msg);
        return;
      }
      log[level](tag, msg);
      return;
    }

    const sid = parsed?.sid;
    if (typeof sid !== 'string') {
      log.info('dispatcher-conn', `line without sid, dropping type=${type}`);
      return;
    }
    const ch = channels.get(sid);
    if (!ch) {
      log.info('dispatcher-conn', `line for unknown sid ${sid}, dropping type=${type}`);
      return;
    }

    // The session's provider execution went down (crashed or unresponsive).
    if (type === SESSION_DOWN) {
      ch.downloadEpoch++;
      const now = Date.now();
      const willReconnect = parsed.willReconnect !== false;
      log.error('dispatcher-conn', 'exec_down', {
        ...ch.diagnostics,
        cause: parseExecDownCause(parsed.cause),
        willReconnect,
        hadInFlight: ch.dispatcher.hasInFlightExecution(),
        idleDurationMs: Math.max(0, now - ch.lastActivityAt),
      });
      ch.downSince = willReconnect ? (ch.downSince ?? now) : undefined;

      ch.sinks.onExecDown?.();
      const why = typeof parsed.reason === 'string' ? parsed.reason : 'process error';
      ch.dispatcher.failAllExecutions(`Session process ${why} — this execution was interrupted; the conversation resumes from the last message.`);
      // A terminal failure marks only this session dead. Reconnects leave host health intact.
      if (!willReconnect) ch.sinks.onHealth?.({ state: 'dead' } as ConnectionHealth);
      return;
    }

    ch.lastActivityAt = Date.now();
    if (type === 'ready' && ch.downSince !== undefined) {
      log.warn('dispatcher-conn', 'exec_reconnected', {
        ...ch.diagnostics,
        downtimeMs: Math.max(0, ch.lastActivityAt - ch.downSince),
      });
      ch.downSince = undefined;
    }

    // App-tool bridge — reply must carry sid so the dispatcher routes it back.
    if (type === 'app_tool') {
      const requestId = parsed.requestId;
      const op = typeof parsed.op === 'string' ? parsed.op : '';
      if (!active && op === SHELF_MCP.AUTHORIZE) {
        log.warn('dispatcher-conn', `authorization request from inactive connection sid=${sid} rejected`);
        return;
      }
      const args = (parsed.args && typeof parsed.args === 'object') ? parsed.args : {};
      const auditStarted = typeof requestId === 'string'
        ? buildWorktreeAppToolAuditEvent({ requestId, op, args })
        : null;
      if (auditStarted) ch.sinks.onSessionEvent?.(auditStarted);
      const epoch = ch.downloadEpoch;
      const resultPromise = !active && (isDelegationOperation(op) || isNotesTrashOperation(op) || op === M.OP)
        ? Promise.resolve({ ok: false, error: 'Inactive Agent channel' })
        : deps.handleAppTool(op, args, { projectId: ch.sinks.projectId, agentSessionId: sid,
          agentViewId: ch.sinks.agentViewId, agentTabId: ch.sinks.agentTabId,
          provider: ch.sinks.provider, consultationId: ch.sinks.consultationId,
          ...(op === WEB_DOWNLOAD.op ? {
            downloadTarget: ch.sinks.downloadTarget,
            isActive: () => active && channels.get(sid) === ch && epoch === ch.downloadEpoch,
          } : {}),
          ...(isConsultationOperation(op) || isNotesOperation(op) || isNotesTrashOperation(op) || op === M.OP || isTaskOperation(op) || op === D.OP.SEND || op === D.OP.RESULT || op === BOARD_OP.POST ? { isActive: () => active && channels.get(sid) === ch } : {}) });
      void resultPromise.then((result) => {
        if (typeof requestId === 'string') {
          const auditCompleted = buildWorktreeAppToolAuditEvent({ requestId, op, args, result });
          if (auditCompleted) ch.sinks.onSessionEvent?.(auditCompleted);
        }
        writeToProc({ type: 'app_tool_result', sid, requestId, ...result }, ch);
      });
      return;
    }

    // Everything else is a execution / session event → the sid's execution-dispatcher.
    ch.dispatcher.feed(parsed);
  });

  deps.proc.onExit((code) => {
    active = false;
    log.warn('dispatcher-conn', `dispatcher process exited code=${code} — host down until reconnect`);
    clearInterval(timer);
    for (const ch of channels.values()) {
      ch.sinks.onExecDown?.();
      ch.sinks.onHealth?.({ state: 'dead' } as ConnectionHealth);
      if (ch.sinks.consultationId) ch.dispatcher.failAllExecutions('Consultation dispatcher disconnected');
    }
    channels.clear();
    deps.onDown?.(); // owner evicts this dead conn → next connect spawns fresh
  });

  function openSession(sid: string, cwd: string | undefined, sinks: SessionSinks, env?: Record<string, string>, provider?: AgentProvider): SessionChannel {
    // Re-init of an already-open sid (a tab restarted / reconnected before its old
    // session's teardown fired — sids are per-project persistent, so the same project
    // reuses one). Close the STALE channel first so the dispatcher tears down the old
    // exec, then open fresh. Otherwise the dispatcher drops the duplicate open_session
    // ("already-open") → the restarted tab never readies, and the orphaned old channel's
    // later kill would close the NEW session's exec (Map<sid> collision → "Failed to
    // start agent-server"). The dispatcher processes close→open in order (kill old exec,
    // spawn fresh); the old exec's late exit is ignored via handleExecDown's proc guard.
    if (channels.has(sid)) {
      log.warn('dispatcher-conn', `openSession for already-open sid ${sid} — replacing (close old → open fresh)`);
      channels.delete(sid);
      writeToProc({ type: 'close_session', sid });
    }
    const dispatcher = createExecutionDispatcher(
      deps.parseRemoteMessage,
      sinks.onTaskEvent,
      sinks.onServerExecution,
      sinks.onQueue,
      sinks.onSkillsReloaded,
      sinks.onSessionEvent,
    );
    const state: ChannelState = {
      sid, sinks, dispatcher, downloadEpoch: 0,
      lastActivityAt: Date.now(),
      diagnostics: {
        sid,
        ...(sinks.agentTabId ? { tabId: formatTabLogId(sinks.agentTabId) } : {}),
        provider: provider ?? sinks.provider ?? 'unknown',
        connectionType: deps.connectionType,
        role: MEMORY_PROCESS_ROLE.EXEC,
      },
    };
    channels.set(sid, state);
    writeToProc({ type: 'open_session', sid, cwd, env, provider });
    // Seed this session's health immediately. The heartbeat only emits onHealth on
    // a CHANGE from 'healthy', so a fresh/reconnected connection would otherwise
    // never push a 'healthy' — leaving a tab that just RECONNECTED after a dispatcher
    // crash stuck on its stale 'dead' (red) status even though it's fine now. The
    // per-host tracker is optimistic-healthy at connect, so this clears the red.
    sinks.onHealth?.(health.evaluate(Date.now()));

    return {
      sendLine: (msg) => {
        if ((msg as { type?: string }).type === 'stop') state.downloadEpoch++;
        writeToProc({ ...msg, sid }, state);
      },
      registerExecution: dispatcher.registerExecution,
      registerSkillValidation: dispatcher.registerSkillValidation,
      awaitReady: dispatcher.awaitReady,
      onResponse: dispatcher.onResponse,
      kill: () => {
        // Identity guard: only close if THIS channel is still the current one for the
        // sid. An orphaned channel (replaced by a re-open) must not close the newer
        // session's exec.
        if (channels.get(sid) !== state) return;
        channels.delete(sid);
        if (sinks.consultationId) dispatcher.failAllExecutions('Consultation session closed');
        writeToProc({ type: 'close_session', sid });
        if (channels.size === 0) deps.onEmpty?.();
      },
    };
  }

  function kill(): void {
    active = false;
    clearInterval(timer);
    channels.clear();
    deps.proc.kill();
  }

  return {
    openSession,
    size: () => channels.size,
    requestMemoryUsage: () => writeToProc({ type: MEMORY_WIRE_TYPE.GET_USAGE }),
    kill,
  };
}
