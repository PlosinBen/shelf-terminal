import { randomUUID } from 'node:crypto';
import { EXECUTION_STATE } from '@shared/agent-execution';
import type { AgentInputMessage } from '@shared/agent-input';
import { CODEX_PROVIDER, type AgentProvider } from '@shared/agent-providers';
import type { MetricsFilter } from '@shared/performance-metrics';
import type { ConnectionHealthState } from '@shared/types';
import type { AgentEvent, AgentSessionState } from './types';

export const AGENT_WAKE_LOG_TAG = 'agent-wake';
const CHECKPOINTS_MS = [30_000, 60_000];
const MAX_SNAPSHOT_ROWS = 100;

interface WakeSession {
  tabId: string;
  sessionId: string;
  provider: AgentProvider;
  metrics: { role: MetricsFilter['role'] };
  state: AgentSessionState;
  wakeConnectionHealth?: ConnectionHealthState;
  execDown?: boolean;
  disconnecting?: boolean;
  queueBusy: boolean;
  stopping?: Promise<boolean>;
  pendingPermissions: ReadonlyMap<string, unknown>;
}

function progressKind(event: AgentEvent) {
  if (event.type === 'stream') {
    if (!event.payload.content.length) return;
    return event.payload.type === 'thinking' ? 'thinking-delta' : 'text-delta';
  }
  if (event.type === 'plan') return 'plan';
  if (event.type !== 'message') return;
  const message = event.payload;
  switch (message.type) {
    case 'reply': return 'reply';
    case 'note': return 'note';
    case 'fold_text':
    case 'fold_code':
    case 'fold_markdown':
    case 'fold_diff':
      return message.errorMessage ? 'fold-error' : message.body ? 'fold-content' : 'fold-open';
    default: return;
  }
}

interface WakeTurn {
  session: WakeSession;
  turnId: string;
  executionId?: string;
  messageId?: string;
  source: AgentInputMessage['source']['kind'] | 'server' | 'control';
  phase: 'preparing' | 'submitted' | 'ended';
  status?: string;
  retry?: 'reported' | 'cleared';
  lastProgress?: { kind: string; at: number };
  progressCount: number;
  milestones: Set<string>;
}

function identity(turn: WakeTurn) {
  const { session, turnId, executionId, messageId, source } = turn;
  return { tabId: session.tabId, sessionId: session.sessionId, provider: session.provider, role: session.metrics.role, turnId, executionId, messageId, source };
}

export function createAgentWakeDiagnostics(
  write: (event: string, fields: object) => void,
  currentSession: (tabId: string) => WakeSession | undefined,
  now = Date.now,
) {
  const active = new Set<WakeTurn>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let sleep: { id: string; at: number; turns: WakeTurn[] } | undefined;
  let disposed = false;

  function emit(event: string, fields: object) {
    if (!disposed) write(event, fields);
  }

  function begin(session: WakeSession, message?: AgentInputMessage, serverExecutionId?: string): WakeTurn {
    const turn: WakeTurn = {
      session,
      turnId: randomUUID(),
      executionId: serverExecutionId,
      messageId: message && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(message.msgId) ? message.msgId : undefined,
      source: message?.source.kind ?? (serverExecutionId ? 'server' : 'control'),
      phase: serverExecutionId ? 'submitted' : 'preparing',
      progressCount: 0,
      milestones: new Set(),
    };
    if (!disposed) active.add(turn);
    if (serverExecutionId) emit('server-started', identity(turn));
    return turn;
  }

  function milestone(turn: WakeTurn, event: string) {
    if (turn.milestones.has(event)) return;
    turn.milestones.add(event);
    emit(event, identity(turn));
  }

  function observe(turn: WakeTurn, event: AgentEvent) {
    if (turn.phase === 'ended' || disposed) return;
    const kind = progressKind(event);
    if (kind) {
      turn.lastProgress = { kind, at: now() };
      turn.progressCount++;
      if (event.type === 'message' && event.payload.type === 'fold_code' && event.payload.execution) {
        const state = event.payload.execution.state;
        if (Object.values(EXECUTION_STATE).includes(state)) milestone(turn, `tool-${state}`);
      } else if (kind.startsWith('fold-')) {
        milestone(turn, kind);
      }
    }
    if (event.type === 'status') {
      const { state, runningDetail }: { state?: string; runningDetail?: string | null } = event.payload;
      if (state === 'streaming' || state === 'waiting_permission' || state === 'idle' || state === 'error' || state === 'done') {
        turn.status = state;
      }
      if (turn.session.provider === CODEX_PROVIDER && typeof runningDetail === 'string' &&
          /^(?:Rate limited · retrying|Retrying request)(?: \(\d{1,3}\/\d{1,3}\))?$/.test(runningDetail)) {
        turn.retry = 'reported';
        milestone(turn, 'provider-retry-reported');
      } else if (turn.retry === 'reported' && runningDetail === null) {
        turn.retry = 'cleared';
        milestone(turn, 'provider-retry-indicator-cleared');
      }
    }
    if (event.type === 'picker_request') milestone(turn, 'picker-requested');
    if (event.type === 'error' || (event.type === 'message' && event.payload.type === 'error')) {
      milestone(turn, 'execution-error-observed');
    }
  }

  function snapshot(turn: WakeTurn, at: number, baseline?: number) {
    const session = currentSession(turn.session.tabId);
    const view = session === turn.session ? 'same' : session ? 'replaced' : 'missing';
    const current = view === 'same' ? session : undefined;
    return {
      ...identity(turn), view, phase: turn.phase, executionStatus: turn.status ?? 'unknown',
      sessionState: current?.state, executorDownReported: current?.execDown ?? 'unknown',
      connectionHealth: current?.wakeConnectionHealth ?? 'unknown', disconnecting: current?.disconnecting,
      queueBusy: current?.queueBusy, stopping: current ? !!current.stopping : undefined,
      pendingPermissions: current?.pendingPermissions.size,
      retry: turn.retry ?? 'unknown', lastProgress: turn.lastProgress,
      lastProgressAgeMs: turn.lastProgress && Math.max(0, at - turn.lastProgress.at),
      progressSinceResume: baseline === undefined ? undefined : turn.progressCount > baseline,
    };
  }

  function clearTimers() {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  }

  function activeTurns() {
    return [...active].filter(turn => currentSession(turn.session.tabId) === turn.session);
  }

  function suspend() {
    if (disposed || sleep) return;
    clearTimers();
    const turns = activeTurns();
    const at = now();
    sleep = { id: randomUUID(), at, turns: turns.slice(0, MAX_SNAPSHOT_ROWS) };
    emit('suspend', { cycleId: sleep.id, activeCount: turns.length, active: sleep.turns.map(turn => snapshot(turn, at)) });
  }

  function resume() {
    if (disposed) return;
    clearTimers();
    const suspended = sleep;
    sleep = undefined;
    const at = now();
    const cycleId = suspended?.id ?? randomUUID();
    const turns = activeTurns();
    const original = suspended?.turns ?? turns.slice(0, MAX_SNAPSHOT_ROWS);
    const baseline = original.map(turn => ({ turn, count: turn.progressCount }));
    emit('resume', {
      cycleId, sleepMs: suspended ? Math.max(0, at - suspended.at) : null,
      activeCount: turns.length, active: turns.slice(0, MAX_SNAPSHOT_ROWS).map(turn => snapshot(turn, at)),
      original: suspended?.turns.map(turn => snapshot(turn, at)),
    });
    if (!baseline.length) return;
    for (const delayMs of CHECKPOINTS_MS) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        const sampledAt = now();
        emit('checkpoint', {
          cycleId, delayMs, elapsedMs: Math.max(0, sampledAt - at),
          original: baseline.map(({ turn, count }) => snapshot(turn, sampledAt, count)),
        });
      }, delayMs);
      timer.unref();
      timers.add(timer);
    }
  }

  return {
    begin, observe, milestone, suspend, resume,
    submitted(turn: WakeTurn) {
      turn.phase = 'submitted';
      emit('submitted', identity(turn));
    },
    end(turn: WakeTurn, outcome: 'drained' | 'failed' | 'aborted') {
      turn.phase = 'ended';
      active.delete(turn);
      emit('execution-ended', { ...snapshot(turn, now()), outcome });
    },
    stop(session: WakeSession, showFeedback: boolean) {
      const stopId = randomUUID();
      const turns = activeTurns().filter(turn => turn.session === session);
      const fields = {
        tabId: session.tabId, sessionId: session.sessionId, stopId,
        origin: showFeedback ? 'manual-stop' : 'renderer-stop-without-feedback',
        activeCount: turns.length, active: turns.slice(0, MAX_SNAPSHOT_ROWS).map(identity),
      };
      emit('stop-requested', fields);
      return (confirmed: boolean) => emit('stop-result', { ...fields, confirmed });
    },
    idle(session: WakeSession) {
      emit('session-idle', { tabId: session.tabId, sessionId: session.sessionId });
    },
    dispose() {
      disposed = true;
      sleep = undefined;
      clearTimers();
      active.clear();
    },
  };
}
