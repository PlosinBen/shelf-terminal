import { METRICS_EXECUTION_ABORTED, METRICS_EXECUTION_ID } from '@shared/performance-metrics';
import type { SKILL_RELOAD } from '@shared/skill-reload';
import type { PermissionPromptConstraints } from '@shared/permission-controls';
import { SKILL_INVOCATION, type SkillInvocation, type SkillValidationRequest } from '@shared/skill-invocation';
import type { AgentDiff } from '@shared/agent-diff';
import type { AgentInitRecovery } from '@shared/agent-init-recovery';
import { CONFIG_CONTROL, PRE_DISPATCH_FAILURE, type ConfigControlUpdate } from '@shared/agent-config-control';
import { IDLE_TEARDOWN } from '@shared/agent-idle-teardown';
import { QUEUE_CANCEL, WORK_INTERRUPT, type QueueCancelResult, type WorkInterruptResult } from '@shared/agent-queue-cancel';
import { SHELF_MCP, type ShelfMcpStatus } from '@shared/shelf-mcp';
import { WORKTREE_PREFS_RPC, type WorktreePrefs, type WorktreePrefsContext, type WorktreePrefsOptions } from '@shared/worktree-agent-prefs';
import type { ACCOUNT_QUOTA_WIRE, QuotaDescription } from '@shared/account-quota';
import type { AgentStreamDiagnostic } from '@shared/agent-stream-diagnostics';
export type StatusSegmentSeverity = 'normal' | 'info' | 'warning' | 'critical';

export interface StatusSegment extends QuotaDescription {
  text: string;
  severity?: StatusSegmentSeverity;
}

/** Map utilization (0-1) to severity. Common UX threshold: 50% warning, 80% critical. */
export function severityFromUtilization(u: number): StatusSegmentSeverity {
  if (u >= 0.8) return 'critical';
  if (u >= 0.5) return 'warning';
  return 'normal';
}

/** Format a millisecond duration as "12d" / "3.2h" / "30m". Returns null if past. */
export function formatResetCountdown(resetsAtMs: number, now = Date.now()): string | null {
  const d = resetsAtMs - now;
  if (d <= 0) return null;
  if (d >= 86_400_000) return `${Math.round(d / 86_400_000)}d`;
  if (d >= 3_600_000) return `${(d / 3_600_000).toFixed(1)}h`;
  return `${Math.ceil(d / 60_000)}m`;
}

import type { AgentAttachment, AgentLoginPrompt, AgentPrefs, AgentProvider, AgentQueueItem, TaskEvent } from '@shared/types';
import type { PermissionControlCapabilities } from '@shared/permission-controls';
import type { ConfigEditKey } from '@shared/config-ack';
import type { MemoryUsageReport } from '@shared/process-memory';
import type { PersistedContext } from '../context-store';

/**
 * Renderer → provider response to a picker_request. Answers are index-aligned
 * with the request's `prompts[]`. Each answer is `string` for single-select /
 * free-text or `string[]` for multi-select (renderer narrows via
 * `Array.isArray`). `cancelled: true` is dispatched when the user dismisses
 * the picker (Cancel button, Esc) — provider should release any pending
 * resources and respond to the upstream agent in the appropriate cancel form.
 */
export type PickerResolvePayload =
  | { answers: Array<string | string[]> }
  | { cancelled: true };

/**
 * Envelope present on every outgoing message produced inside a execution. Lifecycle
 * messages (`ready`, `pong`, `capabilities`, `credential_*`) are emitted
 * outside any execution and intentionally omit `executionId`. Main side routes per-execution
 * events back to AsyncIterators by this id; lifecycle is
 * dispatched separately.
 */
export interface WireEnvelope {
  executionId?: string;
  [METRICS_EXECUTION_ID]?: string;
  /**
   * App/tab SESSION routing key — the dimension that lets one dispatcher
   * multiplex N tabs (dispatch-layering). DISTINCT from the payload `sessionId`
   * on `status` (which is the provider's SDK session id) and from the
   * context-store `sessionId` on inbound `send` — those stay provider/persistence
   * concerns; `sid` is purely the wire ROUTING key. Value = the same app session
   * key main mints per tab. In the 3-tier end state the dispatcher stamps this on
   * relayed exec→main events; today (pre-dispatcher) it rides as a forward-compat
   * seam and nothing consumes it yet.
   */
  sid?: string;
}

/** Top-level discriminator for canonical conversation messages in the timeline.
 *  Mirrors the renderer-side `AgentMessage` union MINUS `user` (renderer-only
 *  variant — providers never emit user messages). */
export type CanonicalMsgType =
  | 'reply' | 'note' | 'system' | 'error'
  | 'fold_text' | 'fold_code' | 'fold_markdown' | 'fold_diff';

/**
 * Outgoing wire message from agent-server to main. Each variant is a
 * concrete discriminated shape — no `[key: string]: unknown` escape hatch.
 * Adding a new wire event means adding a new variant here AND a matching
 * parse case in `src/main/agent/remote.ts`.
 */
export type OutgoingMessage = WireEnvelope & (
  | { type: typeof ACCOUNT_QUOTA_WIRE.COMPLETE; requestId: string }
  | ({ type: typeof CONFIG_CONTROL.RESPONSE } & ConfigControlUpdate)
  | { type: typeof IDLE_TEARDOWN.RESULT; requestId: string; safe: boolean }
  | { type: typeof CONFIG_CONTROL.RECONCILED; request: ConfigControlUpdate }
  // ── Lifecycle (no executionId) ────────────────────────────────────────────────
  | ({ type: typeof SKILL_INVOCATION.VALIDATE } & SkillValidationRequest)
  | { type: 'ready' }
  // pong echoes the heartbeat's `seq` so the client can correlate the ack to its
  // send-time and measure RTT on its own clock (see connection-health.ts).
  | { type: 'pong'; seq?: number }
  /**
   * Capabilities is dual-purpose: usually a one-shot RPC response carrying
   * `requestId` (matched in main's onResponse map), but providers may also
   * emit unsolicited session-scoped updates on model/mode/config change.
   * requestId optional to cover both; requestId-less, execution-less variants
   * are delivered through main's session event sink.
   */
  | ({ type: 'capabilities'; requestId?: string; error?: string; recovery?: AgentInitRecovery } & Partial<ProviderCapabilities> & {
      currentModel?: string;
      currentEffort?: string;
      currentPermissionMode?: string;
    })
  | { type: 'credential_stored'; requestId: string; ok: boolean; error?: string }
  | { type: typeof WORKTREE_PREFS_RPC.RESULT; requestId: string; options: WorktreePrefsOptions }
  | { type: 'credential_cleared'; requestId: string; ok: boolean; error?: string }
  /** RPC response: provider confirmed that the requested active execution stopped. */
  | { type: 'stop_result'; requestId: string; ok: boolean; error?: string }
  | ({ type: typeof QUEUE_CANCEL.RESPONSE; requestId: string; clientMsgId: string } & QueueCancelResult)
  | ({ type: typeof WORK_INTERRUPT.RESPONSE; requestId: string; clientMsgId: string } & (WorkInterruptResult | { error: string }))
  /** RPC response: full output of a background task (read from its remote
   *  output_file). One-shot, matched by requestId. See background-tasks#2. */
  | { type: 'task_output'; requestId: string; content?: string; error?: string }
  /** server→main request from an in-process bridge tool (app-level capabilities):
   *  the handler runs in main against client-owned resources (skills-store), and
   *  replies with `app_tool_result` matched by requestId. See
   *  .agent/features/app-level-capabilities.md. */
  | { type: 'app_tool'; requestId: string; op: string; args: Record<string, unknown> }
  /** Diagnostic log routed to main's @shared/logger (agent-server has no
   *  electron, so it can't write the log file itself). Level-filtered at main.
   *  agent-server keeps NO independent logging — everything but a fatal crash
   *  comes back this way. See src/agent-server/server-logger.ts. */
  | { type: 'log'; level: 'error' | 'warn' | 'info' | 'debug'; tag: string; msg: string }
  | MemoryUsageReport

  // ── Per-execution control / status (executionId expected) ──────────────────────────
  | {
      type: 'status';
      /** Execution state. OPTIONAL: an account-status refresh (credits) omits it so the
       *  renderer doesn't run execution-end/streaming side effects for a pure usage update. */
      state?: 'streaming' | 'idle';
      [METRICS_EXECUTION_ABORTED]?: true;
      [PRE_DISPATCH_FAILURE]?: string;
      model?: string;
      sessionId?: string;
      costUsd?: number;
      inputTokens?: number;
      outputTokens?: number;
      numTurns?: number;
      /** `null` explicitly clears usage from a replaced conversation session. */
      contextUsage?: StatusSegment | null;
      /** Transient provider text after the running indicator. Omit to retain, null to clear. */
      runningDetail?: string | null;
      rateLimits?: StatusSegment[];
      /** Account-level usage (e.g. copilot premium-request quota). Provider-agnostic
       *  segment; copilot fills it post-execution via `refreshAccountStatus`. */
      credits?: StatusSegment | null;
    } & import('@shared/account-quota').AccountQuotaEnvelope
  | { type: 'error'; error: string }
  /**
   * Server-initiated execution announcement. Carries a provider-minted `executionId`
   * (via WireEnvelope) that the main side registers BEFORE the execution's content
   * arrives — without registration the dispatcher drops the content as
   * "unknown execution". Used when a backgrounded task finishes and the SDK
   * auto-resumes the agent to write a real reply: that prose has no live execution,
   * so the provider opens one. See background-tasks#2.
   */
  | { type: 'execution_started' }
  | { type: 'auth_required'; provider: string }
  // ── Interactive device-flow login (NO executionId — session-level, like auth_required) ──
  // Emitted while an interactive `copilot login` runs. `auth_login_prompt`
  // carries the verification URL + user code parsed from the CLI so the LOCAL
  // Shelf can open the browser (essential for the remote case: the CLI runs on
  // the remote, the user's browser is local). `prefilledUri` is the same URL
  // with `?user_code=` appended so the user need not type the code.
  // `auth_login_done` reports the terminal outcome (exit 0 = ok). See
  // features copilot-device-login.
  | ({ type: 'auth_login_prompt' } & AgentLoginPrompt)
  | { type: 'auth_login_done'; provider: string; ok: boolean; cancelled?: boolean; error?: string }
  | { type: 'permission_request'; toolUseId: string; toolName: string; input: Record<string, unknown>; constraints?: PermissionPromptConstraints }
  /**
   * Multi-question interactive form. Provider asks renderer to display a
   * picker and resolve with index-aligned answers (or cancellation).
   *
   * First real producer: Claude's AskUserQuestion tool (intercepted via
   * canUseTool — see agent-ui#3). Copilot elicitation handler emits
   * this too. `id` is provider-minted (Claude uses toolUseID; Copilot
   * mints a uuid), echoed back via resolve_picker IPC.
   *
   * Each prompt is one question with N options. `multiSelect` toggles
   * checkbox vs radio. `inputType` opens a free-text input (the "Other"
   * affordance from AskUserQuestion); undefined disables free-text.
   */
  | {
      type: 'picker_request';
      id: string;
      prompts: Array<{
        question: string;
        header?: string;
        multiSelect: boolean;
        options: Array<{ label: string; description?: string; preview?: string }>;
        inputType?: 'text' | 'number' | 'integer';
        currentValue?: string | string[];
      }>;
    }
  /**
   * Internal: provider asks orchestrator to merge `patch` into the persisted
   * context for this session. Intercepted by `src/agent-server/index.ts` and NOT
   * forwarded to the main process — providers stay decoupled from disk I/O.
   */
  | { type: 'context_patch'; patch: Partial<PersistedContext> }

  // ── Send queue snapshot (NO executionId) ──────────────────────────────────────
  // Session-level, like task_event: agent-server owns the send queue (it
  // serializes executions) and emits the FULL ordered snapshot of in-flight client
  // sends on every change (enqueue / start-running / complete / cancel).
  // Routed via the session-level `onQueue` sink, never the per-execution lane —
  // wrapSendForExecution MUST NOT stamp a executionId on it. See message-queue-ownership.
  | { type: 'queue'; items: AgentQueueItem[] }

  // ── Background tasks (NO executionId) ─────────────────────────────────────────
  // Decoupled from busy-state: a backgrounded task keeps emitting after the
  // foreground execution goes idle. `wrapSendForExecution` MUST NOT stamp a executionId on
  // these (it's exempted) — otherwise the main-side dispatcher drops them as
  // "unknown execution" once the execution is deregistered. Routed via a session-level
  // `onTaskEvent` callback, never the per-execution AsyncIterator.
  // See background-tasks#2.
  | ({ type: 'task_event' } & TaskEvent)

  // ── Skill reload result (NO executionId) ──────────────────────────────────────
  // Session-level, like task_event/queue. Emitted by the agent-server
  // `reload_skills` handler via the BASE send after a provider re-scan — so it
  // never passes through `wrapSendForExecution` and is executionId-less by construction.
  // Main surfaces it as a system (ok) / error (!ok) line in the agent view.
  // See skills#4 / skill-reload feedback.
  | { type: typeof SKILL_RELOAD.RESULT; ok: boolean; error?: string }
  | { type: typeof SHELF_MCP.STATUS; status: ShelfMcpStatus }

  // ── Streaming (incremental reply/fold_text chunks) ───────────────────────
  // `msgId` ties each chunk to the eventual `type: 'message'` finalize event
  // with the same id. Renderer upserts by msgId — stream chunks append to a
  // placeholder entry that the finalize replaces.
  //
  // `streamType` is the renderer-side variant the finalize will land as:
  //   'text'     → reply (assistant markdown reply)
  //   'thinking' → fold_text (reasoning / Copilot thinking)
  // Wire vocabulary stays 'text'|'thinking' for backward-compatibility with
  // the existing stream-event handler; provider semantics map at finalize time.
  | { type: 'stream'; msgId: string; streamType: 'text' | 'thinking'; content: string; streamDiagnostic?: AgentStreamDiagnostic }

  // ── Plan side-channel ────────────────────────────────────────────────────
  // Plan is a STATE UPDATE ("current plan = X"), not a timeline entry. Top-
  // level `type: 'plan'` (no msgType envelope) — main forwards to renderer
  // over its own IPC channel; consumer is `agentTabStore.currentPlan`, never
  // the message timeline.
  | { type: 'plan'; content: string }

  // ── Canonical conversation messages ──────────────────────────────────────
  // Renderer-facing variants. Discriminated by `msgType`. Each variant only
  // carries fields it actually needs (see agent-ui#5
  // for design rationale).
  //
  // `msgId` is the upsert key in the renderer's message store. For fold_*
  // tool messages, providers typically use the SDK-provided toolUseId as
  // msgId so a pending → completed upsert flows naturally; permission_request
  // still pairs separately via its own toolUseId field.
  //
  // `user` is NOT a wire msgType — `user` messages are renderer-only, minted
  // when the user types into the input. Reflecting that on the wire keeps
  // the agent-server → renderer contract honest about provider authorship.
  // `parentToolUseId` (optional): links a message EMITTED BY A SUBAGENT to its
  // outer Agent/Task tool_use card (whose msgId === this value). Absent = top-level
  // (the main agent). The renderer nests these under the parent card instead of
  // showing them flat. Only the msgTypes a subagent emits carry it (reply + fold_*).
  | { type: 'message'; msgId: string; msgType: 'reply';   content: string; parentToolUseId?: string }
  | { type: 'message'; msgId: string; msgType: 'note';    content: string }
  | { type: 'message'; msgId: string; msgType: 'system';  content: string }
  | { type: 'message'; msgId: string; msgType: 'error';   content: string }
  | {
      type: 'message'; msgId: string; msgType: 'fold_text';
      label: string; subtitle?: string; errorMessage?: string;
      body?: { content: string; tone?: 'muted' }; parentToolUseId?: string;
    }
  | {
      type: 'message'; msgId: string; msgType: 'fold_code';
      label: string; subtitle?: string; errorMessage?: string;
      /** Separate copyable detail text; empty means description-only, absent preserves legacy subtitle details. */
      details?: string;
      execution?: import('@shared/agent-execution').AgentExecution;
      body?: { content: string }; parentToolUseId?: string;
    }
  | {
      type: 'message'; msgId: string; msgType: 'fold_markdown';
      label: string; subtitle?: string; errorMessage?: string;
      body?: { content: string }; parentToolUseId?: string;
    }
  | {
      type: 'message'; msgId: string; msgType: 'fold_diff';
      label: string; subtitle?: string; errorMessage?: string;
      body?: { diff: AgentDiff }; parentToolUseId?: string;
    }
);


export type SendFn = (msg: OutgoingMessage) => void;

export interface QueryInput {
  shellResults?: import('@shared/agent-shell').AgentShellResult[];
  bindWorkInterrupt?: import('../send-queue').BindWorkInterrupt;
  invocation?: SkillInvocation;
  /** Shelf-owned message stays intact; prompt is the provider's dispatch input. */
  inputMessage?: import('@shared/agent-input').AgentInputMessage;
  prompt: string;
  cwd: string;
  resume?: string;
  images?: string[];
  attachments?: AgentAttachment[];
  sessionId?: string;
  /**
   * Compatibility structured config execution. Status-bar changes use configure(). When set, the
   * provider applies it (set current value + emit capabilities + emit a
   * `system` divider) and returns WITHOUT running an SDK query — `prompt` is
   * empty for these executions. Converges UI config edits onto the same provider
   * path as a typed `/model` slash, so the divider + capabilities come back
   * identically regardless of entry point.
   */
  configEdit?: { key: ConfigEditKey; value: string };
  /**
   * Factory message ID projected into the existing queue correlation key.
   * Echoed back in the queue snapshot + used by the orchestrator to track
   * this send through its queue. See message-queue-ownership design.
   */
  clientMsgId?: string;
  /**
   * Pre-loaded persisted context for this session. Orchestrator hydrates this
   * from disk before calling `query()`; providers read whichever fields are
   * relevant to their SDK (e.g. `lastSdkSessionId` for Claude/Copilot resume).
   * Providers MUST NOT import `context-store` directly — emit `context_patch`
   * outgoing messages to update persistence.
   */
  restoreContext?: PersistedContext;
  /**
   * App-instance id. Names this app's projected skills dir at
   * `os.homedir()/.shelf/apps/<appId>/skills` — providers point their SDK at it
   * (Claude `plugins`, Copilot `skillDirectories`) when it exists. See #70.
   */
  appId?: string;
}

/**
 * A cycle-able option in the status bar (mode / effort).
 * Provider decides displayName + severity; renderer cycles by `value`.
 */
export interface CycleOption {
  description?: string;
  value: string;
  displayName: string;
  severity?: StatusSegmentSeverity;
}

/**
 * Central UX descriptors for permission modes and effort levels.
 * Provider's job is to declare which IDs it supports; displayName / severity
 * are app-wide concerns (consistency between providers, single point of truth).
 */
export const PERMISSION_MODES = {
  default:           { value: 'default',           displayName: 'ask' },
  acceptEdits:       { value: 'acceptEdits',       displayName: 'acceptEdits',       severity: 'warning' },
  bypassPermissions: { value: 'bypassPermissions', displayName: 'bypassPermissions', severity: 'critical' },
  plan:              { value: 'plan',              displayName: 'plan',              severity: 'info' },
} as const satisfies Record<string, CycleOption>;

export type PermissionModeId = keyof typeof PERMISSION_MODES;

export function pickPermissionModes(ids: PermissionModeId[]): CycleOption[] {
  return ids.map((id) => ({ ...PERMISSION_MODES[id] }));
}

/** Known effort levels. Unknown names (e.g. SDK introduces a new one) fall through identity. */
export const EFFORT_LEVELS: Record<string, CycleOption> = {
  low:    { value: 'low',    displayName: 'low' },
  medium: { value: 'medium', displayName: 'medium' },
  high:   { value: 'high',   displayName: 'high' },
  xhigh:  { value: 'xhigh',  displayName: 'xhigh',  severity: 'info' },
  max:    { value: 'max',    displayName: 'max',    severity: 'warning' },
};

export function pickEffortLevels(values: string[]): CycleOption[] {
  return values.map((v) => EFFORT_LEVELS[v] ? { ...EFFORT_LEVELS[v] } : { value: v, displayName: v });
}

export interface ProviderCapabilities {
  appSkillCommands?: import('@shared/skill-invocation').AppSkillCommandCapability;
  /** When present, only this explicit confirmed intent is persisted. Empty means display only. */
  confirmedPrefs?: Partial<import('@shared/types').AgentPrefs>;
  defaultedPrefs?: ConfigEditKey[];
  models: { value: string; displayName: string; effortLevels?: CycleOption[]; vision?: boolean }[];
  permissionModes: CycleOption[];
  permissionControl: PermissionControlCapabilities;
  effortLevels: CycleOption[];
  slashCommands: import('@shared/skill-invocation').ProviderSlashCommand[];
  currentModel?: string;
  currentEffort?: string;
  currentPermissionMode?: string;
  authMethod?: unknown;
  /**
   * Set true by a provider's gatherCapabilities when its tab-open auth probe
   * (e.g. Claude's ensureInit SDK init) determined the remote has no valid
   * credentials. Drives the renderer's AuthPane takeover. Undefined/false =
   * authed or unknown (we never block the pane on "unknown").
   */
  authRequired?: boolean;
}

/**
 * Cache-aside client a provider uses for its expensive model fetch (group E).
 * Backed by the per-host dispatcher's TTL cache over the exec side-channel;
 * `get` resolves a miss when there is no dispatcher. `value` is an opaque,
 * provider-private blob (the raw model list).
 */
export interface ModelCacheClient {
  get(key: string, provider: AgentProvider): Promise<{ hit: boolean; value?: unknown }>;
  put(key: string, provider: AgentProvider, value: unknown): void;
}

/**
 * A background task the provider spawned that MAY have escaped the process tree
 * (detached `setsid` shell), so the stdin-EOF teardown cascade can't reach it.
 * Enumerated by {@link ServerBackend.listReapableTasks} and killed via
 * {@link ServerBackend.stopTask} by the centralized reaper on any NORMAL
 * agent-server closure. See `connection-health#5`.
 */
export interface ReapableTask {
  /** Provider-native task id — hand back to `stopTask(id)`. */
  id: string;
  /** Only `'shell'` truly escapes the tree today; agent/subagent tasks are inline. */
  kind: 'shell' | 'agent';
  /** `'running'` = still alive (reap candidate); `'done'` = already terminal. */
  status: 'running' | 'done';
  /**
   * Reserved hint — NOT gated on in Phase 1 (any normal closure reaps ALL running
   * shell tasks; the session is ending for good). Left for a future finer policy.
   */
  longLived?: boolean;
  /**
   * OPTIONAL capability difference — a provider that exposes its detached pid MAY
   * set it (Copilot's `.pid` file), a provider that doesn't (Claude) omits it. The
   * live reaper does NOT branch on it (kill goes through `stopTask`); it exists for
   * the Phase-2 crash net that reads pids off disk cross-session.
   */
  pid?: number;
}

export interface ServerBackend {
  /** Runs only on a dedicated preparation executor. Never sends a work prompt. */
  queryPreferenceOptions?(context: WorktreePrefsContext, draft: WorktreePrefs, cache?: ModelCacheClient): Promise<WorktreePrefsOptions>;
  readCachedWorktreePrefs?(model: string | undefined, signal: AbortSignal): Promise<WorktreePrefsOptions>;
  configRequiresIdle?(key: ConfigEditKey): boolean;
  configure?(edit: { key: ConfigEditKey; value: string }, send: SendFn, signal?: AbortSignal): Promise<void>;
  query(input: QueryInput, send: SendFn): Promise<void>;
  stop(): Promise<void>;
  ensureConversation?(): Promise<void> | undefined;
  canHibernate?(): boolean;
  waitForConversation?(): Promise<void> | undefined;
  warmConversation?(controlSettled?: Promise<void>): void;
  onConfigurationReadback?(key: ConfigEditKey, reconcile: () => void): void;
  dispose(): void | Promise<void>;
  /**
   * Post-execution account-level status refresh (optional). exec.ts fires this
   * fire-and-forget AFTER a execution ends. Providers that expose ACCOUNT-scoped usage
   * NOT carried in the execution's status stream (copilot's premium-request quota, which
   * ACP `--acp` never emits) fetch it here and `send` a `status` with the segment.
   * Cache-aside via the per-host `cache` (shared across the host's sessions → one
   * fetch serves all). MUST be fail-quiet — never throw / block the next execution.
   */
  refreshAccountStatus?(cache: ModelCacheClient | undefined, send: SendFn, appId?: string): Promise<void>;
  /** Bind the process-level session sink for provider updates that may arrive
   * outside an execution (for example ACP mode/config notifications). */
  bindSessionSend?(send: SendFn): void;
  /**
   * `intent` carries the renderer's saved prefs (projectConfig.agentPrefs) so
   * providers that track session-level state (Copilot's currentPermissionMode,
   * currentModel, currentEffort closures) can seed them BEFORE building caps —
   * otherwise the first `currentPermissionMode` reported after a reconnect
   * always reflects the provider's hardcoded default instead of the user's
   * saved choice. Providers whose caps don't include `current*` (Claude) can
   * ignore intent; per-call pref hand-off via QueryInput is still authoritative.
   */
  gatherCapabilities?(
    cwd: string,
    sessionId?: string,
    intent?: AgentPrefs,
    /**
     * Per-host model cache (dispatch-layering group E). A provider whose caps
     * include an expensive network model fetch (Copilot's `listModels`) consults
     * this cache-aside: `get` on entry (hit → skip the fetch, use the cached
     * blob), `put` after a real fetch. Present only under a dispatcher; providers
     * with no network fetch (Claude) ignore it. The blob shape is provider-private.
     */
    cache?: ModelCacheClient,
    /**
     * App-instance id (`~/.shelf/apps/<appId>/…`). Threaded here — not just on
     * QueryInput — because config-home providers (copilot --acp) spawn their CLI
     * DURING gatherCapabilities and must set the per-app config-home env
     * (`COPILOT_HOME`) at spawn, before the first `send` carries appId. Providers
     * that inject per-session (claude/native copilot) ignore it. See the
     * copilot-acp feature note (spawn-timing).
     */
    appId?: string,
    /** Persisted provider context loaded by the orchestrator for capability-time
     * resume. Providers remain decoupled from context-store I/O. */
    restoreContext?: PersistedContext,
    /** Explicit Create selections require authoritative confirmation in the child cwd. */
    worktreePrefs?: WorktreePrefs,
    role?: import('@shared/agent-consultation').AgentSessionRole,
    restoreConversation?: boolean,
  ): Promise<ProviderCapabilities>;
  resolvePermission?(toolUseId: string, allow: boolean, message?: string, scope?: 'once' | 'session'): void;
  /**
   * Resolve a pending picker_request by id. `payload` carries index-aligned
   * answers (one per prompt, multi-select uses string[]) or `cancelled: true`
   * (user pressed Cancel / Esc, or the execution aborted). Provider's internal
   * Promise for that picker resolves with this.
   */
  resolvePicker?(id: string, payload: PickerResolvePayload): void;

  storeCredential?(key: string): Promise<void>;
  clearCredential?(): Promise<void>;
  /**
   * Start an interactive OAuth device-flow login (fire-and-forget). The provider
   * spawns its CLI's login command, forwards the parsed `auth_login_prompt`
   * (verification URL + user code) via `send` so the LOCAL Shelf can open the
   * browser, and emits `auth_login_done` when the login process exits. Only
   * providers with a CLI device flow implement it (Copilot); others omit it.
   * See features copilot-device-login.
   */
  startLogin?(cwd: string, send: SendFn): void;
  /** Cancel a running interactive login (kills the child). No-op if none. */
  cancelLogin?(): void;
  submitLoginCode?(attemptId: string, code: string): void;
  /**
   * Read the full output of a background task from its remote `output_file`
   * (captured at task_notification). Runs on the agent-server — i.e. ON the
   * remote — so main/renderer never touch the remote fs. Throws if the task
   * is unknown or the file is gone (remote may have GC'd it).
   */
  readTaskOutput?(taskId: string): Promise<string>;
  /**
   * Stop a running background task. Fire-and-forget — the provider asks its SDK
   * to stop the task; the resulting `task_notification` (status 'stopped') flows
   * back through the normal `task_event` lane to update the card. No-op for
   * providers without a stop-task API. See background-tasks#3.
   */
  stopTask?(taskId: string): Promise<void>;
  /**
   * Enumerate the provider's background tasks that a teardown should consider
   * reaping — the detached shell tasks that may have escaped the process tree.
   * Read-only snapshot; the centralized reaper (`src/agent-server/reaper.ts`) filters
   * to `status:'running'` and kills each via `stopTask(id)` on any NORMAL
   * agent-server closure. Omitted by providers with no background-task surface
   * (no-op → the reaper skips them). See `connection-health#5`.
   */
  listReapableTasks?(): Promise<ReapableTask[]>;
  /**
   * Drop any in-memory session state tied to `sessionId`. Called by the
   * orchestrator when persisted context is deleted (IPC `clear_context`),
   * so the provider doesn't keep using a `lastSdkSessionId` that no longer
   * exists on disk. Sync — providers should clear refs only, not perform I/O.
   */
  resetSession?(sessionId: string): void;
  /**
   * Re-scan the configured app-skill directory on the LIVE session so an
   * app-level skill edit takes effect WITHOUT re-init (no reconnect, no lost
   * conversation context). Triggered by main when skills change (after the
   * file has been projected/synced to the consumption path). Best-effort —
   * a provider whose SDK has no hot-reload API omits this; one that does wraps
   * the call so a reload failure logs and falls back to today's behaviour
   * (change picked up on next session init). Effective from the session's next
   * execution — an in-flight execution keeps its init-time skill snapshot. See DECISIONS.
   *
   * Returns the outcome so the agent-server can surface a `skills_reloaded` line:
   * `reloaded:false` = no live session (nothing re-scanned → no line); else
   * `ok`/`error` reflect the SDK reload. Omitting (void) is treated as no-op.
   */
  reloadSkills?(): Promise<SkillsReloadOutcome | void>;
  /** Take the execution queue's idle slot while refreshing this provider. */
  reloadSkillsRequiresIdle?: boolean;
  /**
   * Where THIS provider's CLI scans for app-level skills, for `appId` — e.g.
   * copilot --acp: `$COPILOT_HOME/skills`; codex-acp: `<root>/.agents/skills`.
   * The agent-server projects the canonical skill tree to this path (the provider
   * does NO filesystem work itself — see the provider-boundary principle). Return
   * undefined when the provider needs no projection (claude points `plugins` at
   * the canonical dir directly; native copilot uses `skillDirectories`) or there
   * is no app context.
   */
  skillTarget?(appId: string | undefined): string | undefined;
  /**
   * The config-home directory THIS provider's CLI reads (auth / config / sessions)
   * for `appId` — e.g. codex-acp: `$CODEX_HOME` = `~/.shelf/apps/<appId>/codex`. The
   * agent-server CREATES this dir before spawning the CLI (the provider does NO
   * filesystem work — provider-boundary principle), because some CLIs error if their
   * config-home doesn't pre-exist (codex). Declaration only, like {@link skillTarget}.
   * Return undefined when the CLI self-creates its home (copilot) or there is no app
   * context. See agent-providers#16.
   */
  configHome?(appId: string | undefined): string | undefined;
  /**
   * Tear down the live ACP connection (process + session) so the NEXT spawn re-reads
   * the config-home credentials. Called after a successful device-login: the login
   * writes to the SAME per-app config-home the running `--acp` process was spawned
   * with, but that process read its credentials at spawn (pre-login) and won't
   * re-read them mid-life — so a fresh respawn is required for the first post-login
   * execution to be authenticated. Stronger than `resetSession` (which keeps the stale
   * process), weaker than `dispose` (which retires the backend). Sync — drop refs
   * only. Omitted by providers with no long-lived process (claude/fake). See
   * agent-providers#11.
   */
  reconnect?(): void;
}

/** Result of a {@link ServerBackend.reloadSkills} call. */
export interface SkillsReloadOutcome {
  /** false = no live session to reload (no user-facing line is emitted). */
  reloaded: boolean;
  ok: boolean;
  error?: string;
}
