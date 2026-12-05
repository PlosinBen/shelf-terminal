import type { AgentDiff } from '@shared/agent-diff';
import type { AgentInitRecovery } from './agent-init-recovery';
import type { AgentInputAttachmentKind, AgentInputMessage } from './agent-input';

// ── Agent types ──

// AgentProvider is DERIVED from the single-source provider registry (label + deploy
// binary per provider). Re-exported here so the many `@shared/types` importers keep
// working. To add a provider: edit shared/agent-providers.ts (+ its backend factory).
import {
  AGENT_CUSTOM_MODEL_PROVIDERS,
  AGENT_PROVIDERS,
  type AgentCustomModelProvider,
  type AgentProvider,
} from './agent-providers';
export type { AgentProvider };
export const TAB_TYPES = ['terminal', 'agent', 'web'] as const;
export type TabType = typeof TAB_TYPES[number];

export type AuthMethod =
  | { kind: 'api-key'; envVar: string; setupUrl?: string; placeholder?: string }
  | { kind: 'oauth'; instructions: Array<{ label: string; command?: string }> }
  | {
      kind: 'sdk-managed';
      instructions: Array<{ label: string; command?: string }>;
      /** Explicit command launched in a visible project terminal after user consent. */
      loginCommand: string;
    }
  | { kind: 'none' };

export interface AgentPrefs {
  model?: string;
  effort?: string;
  permissionMode?: string;
  nativeMode?: string;
  nativePermission?: string;
  nativeApproval?: string;
}

/**
 * An attachment uploaded to the target host for an agent execution. `path` is the
 * canonical / absolute path readable by the agent-server/provider process;
 * `displayPath` is the basename or cwd-relative short-form for chip rendering.
 */
export interface AgentAttachment {
  kind: AgentInputAttachmentKind;
  path: string;
  displayPath: string;
  name: string;
  mimeType?: string;
  size?: number;
}

export interface AgentImageAttachment extends AgentAttachment {
  kind: 'image';
  mimeType: string;
}

/**
 * A file attachment shown on a user message. Kept as the renderer history
 * shape; backend send payloads use AgentAttachment.
 */
export interface AgentFile {
  path: string;
  displayPath: string;
}

/**
 * Universal upsert key for the renderer's message store. Provider mints it
 * (see `agent-server/providers/*` for `mintMsgId()`). Stream chunks and
 * their finalize message share one msgId so the renderer accumulates them
 * into a single timeline entry.
 *
 * `streaming?` flag indicates an entry is still receiving delta chunks
 * (only set on `reply` / `fold_text` — other variants never stream). UI
 * uses it to render the blinking cursor at the end of body content and
 * to suppress promotion to "completed" rendering until a finalize lands.
 */
type WithMsgId = {
  msgId: string;
  streaming?: boolean;
  /**
   * Set when this message was emitted BY A SUBAGENT (Task/Agent tool). Its value
   * is the outer Agent tool_use's msgId. The renderer nests the message UNDER
   * that card instead of showing it flat in the main list. Absent = top-level
   * (the main agent). Only reply + fold_* actually carry it. See subagent-display.
   */
  parentToolUseId?: string;
};

/**
 * Shared header shape for all `fold_*` variants. Provider supplies the full
 * subtitle string (no upstream truncation); renderer handles CSS-level
 * ellipsis + `title={subtitle}` tooltip on hover.
 *
 * `errorMessage`: when present, the card is treated as failed — renderer
 * shows a red banner outside the collapsible body. fold_code opens on its first
 * failure per mount, then permits manual collapse; other folds force-expand.
 * `body` may be undefined (pure failure) or present (failed with
 * partial output — e.g. Bash exit 1 with stderr text).
 */
export interface FoldBase {
  label: string;
  subtitle?: string;
  errorMessage?: string;
  /** Optional operation outcome; currently emitted/rendered on fold_code only. */
  execution?: import('./agent-execution').AgentExecution;
}

/**
 * Canonical agent message types — single source of truth shared across
 * agent-server (provider translation), main (IPC bridge), and renderer (UI).
 * Discriminated union: each variant carries exactly the fields it needs.
 *
 * Naming is purely rendering-oriented (no provider semantics leak in):
 *   - `reply`: assistant's primary markdown reply (streams).
 *   - `note`: one-line dim italic inline note (Copilot report_intent etc).
 *     Renderer renders the leading `▸` marker — provider sends pure content.
 *   - `system`: framework / SDK-level inline notification.
 *   - `error`: inline red error (provider-business layer errors).
 *   - `fold_text`: collapsible block, body is plain wrapped text (reasoning,
 *     prose output). Streams. body.tone='muted' renders dim.
 *   - `fold_code`: collapsible block, monospace `<pre>` body (shell stdout,
 *     file contents). Markdown intentionally NOT parsed.
 *   - `fold_markdown`: collapsible block, body is rendered markdown
 *     (slash command output, MCP rich text, anything wanting ```fence```).
 *   - `fold_diff`: collapsible block, side-by-side diff body.
 *   - `user`: user-typed message (NEVER emitted by providers — renderer-only).
 *
 * `plan` is NOT in this union — it's transported via its own AgentEvent /
 * IPC channel and lands in `agentTabStore.currentPlan`, not the timeline.
 *
 * See agent-ui#5 for design rationale.
 */
export type AgentMessage = WithMsgId & (
  | { type: 'reply';   content: string }
  | { type: 'note';    content: string }
  | { type: 'system';  content: string }
  | { type: 'error';   content: string }
  | (FoldBase & { type: 'fold_text';     body?: { content: string; tone?: 'muted' } })
  // details: undefined uses legacy subtitle-as-details; '' keeps description in header only.
  | (FoldBase & { type: 'fold_code'; details?: string; body?: { content: string } })
  | (FoldBase & { type: 'fold_markdown'; body?: { content: string } })
  | (FoldBase & { type: 'fold_diff';     body?: { diff: AgentDiff } })
  | { type: 'user';    content: string; images?: string[]; files?: AgentFile[]; inputMessage?: AgentInputMessage }
);

export type AgentMessageType = AgentMessage['type'];

/**
 * Backend lifecycle hint sent from main to renderer right after `agent:init`.
 * Renderer uses it to show a "Starting agent…" spinner and a retry path when
 * spawn / capability load fails (e.g. agent-server bundle missing, node not
 * on PATH, deploy step errors over SSH).
 */
/**
 * Sub-phase of the `starting` state, refining the spinner text during a
 * (sometimes slow) remote tab-open: 'deploying' (first-run runtime copy,
 * ~200MB), 'connecting' (spawn + await-ready), 'checking-auth' (the SDK init
 * auth probe). Undefined → generic "Starting agent…".
 */
export const AGENT_STOP_RECOVERY_PHASE = 'recovering';
export type AgentInitPhase = 'deploying' | 'connecting' | 'checking-auth' | typeof AGENT_STOP_RECOVERY_PHASE;

export type AgentInitStatus =
  | { state: 'starting'; phase?: AgentInitPhase }
  | { state: 'ready' }
  | { state: 'failed'; reason: string; recovery?: AgentInitRecovery; phase?: typeof AGENT_STOP_RECOVERY_PHASE };

/**
 * Transient verification details for an interactive provider login.
 * AgentLoginResult reports the terminal outcome separately.
 */
export interface AgentLoginPrompt {
  provider: string;
  /** An interactive CLI is waiting for the authorization code from the browser. */
  manualAttemptId?: string;
  /** GitHub device-activation page, e.g. `https://github.com/login/device`. */
  verificationUri: string;
  /** One-time user code, e.g. `1E5E-903B`. */
  userCode: string;
  /** Browser destination, prefilled when the provider supplies a device code. */
  prefilledUri: string;
}

export interface AgentLoginResult {
  provider: string;
  ok: boolean;
  cancelled?: boolean;
  error?: string;
}

/**
 * Per-agent-server connection health, derived from the heartbeat round-trip
 * (see agent feature `skills-workflows` §5.9). `healthy → slow → unstable →
 * dead` is a degradation gradient; the renderer carries the steady state in the
 * project status icon and flashes a row tint on any worsening transition.
 * RTT is client-clock only (no cross-end clock comparison).
 */
export type ConnectionHealthState = 'healthy' | 'slow' | 'unstable' | 'dead';

export interface ConnectionHealth {
  state: ConnectionHealthState;
  /** Latest round-trip time in ms (client clock). Absent before the first ack. */
  rttMs?: number;
  /** Time since the last ack in ms — for the tooltip. */
  lastAckAgoMs?: number;
}

export type AgentDisplayMode = 'collapsed' | 'expanded';

/**
 * Per-fold-type display preference key. 1:1 mapping with the `fold_*` variants
 * of `AgentMessage` — no separate mapping layer. `reply` / `note` / `system` /
 * `error` / `user` always render (no setting); failed fold cards
 * (`errorMessage` set) override these defaults. fold_code opens on its first
 * failure per mount, then respects manual collapse; other folds force-expand.
 */
export type AgentDisplayKey =
  | 'fold_text'      // default collapsed (reasoning, prose)
  | 'fold_code'      // default collapsed (raw output, monospace, no markdown)
  | 'fold_markdown'  // default expanded (markdown structure)
  | 'fold_diff';     // default expanded (file diff)

export const AGENT_DISPLAY_KEYS: { key: AgentDisplayKey; label: string; hint?: string }[] = [
  { key: 'fold_text',     label: 'Plain Text',
    hint: 'Wrapped text content (reasoning, prose output). Default collapsed.' },
  { key: 'fold_code',     label: 'Raw Output',
    hint: 'Monospace text with preserved whitespace, no markdown parsing (shell output, file contents). Default collapsed.' },
  { key: 'fold_markdown', label: 'Markdown',
    hint: 'Rendered markdown — lists, tables, code fences (```json / ```ts), links. Default expanded.' },
  { key: 'fold_diff',     label: 'File Diff',
    hint: 'Side-by-side diff (file edits). Default expanded.' },
];

/**
 * Per-fold-key default display mode — the SINGLE source of truth shared by the
 * renderer (AgentMessage's render fallback) and the Settings panel (dropdown
 * fallback value). These MUST match: a hardcoded mismatch previously made the
 * Settings dropdown show "Collapsed" for Markdown while messages actually
 * rendered expanded, because each side fell back to a different default.
 */
export const DEFAULT_AGENT_DISPLAY: Record<AgentDisplayKey, AgentDisplayMode> = {
  fold_text: 'collapsed',
  fold_code: 'collapsed',
  fold_markdown: 'expanded',
  fold_diff: 'expanded',
};

// ── Connection types ──

export type LocalConnection = { type: 'local' };
export type SSHTarget = { host: string; port?: number; user?: string; identityFile?: string };
export type SSHConnection = SSHTarget & {
  type: 'ssh';
  /**
   * Idle-shutdown boundary (minutes): if the remote agent-server gets no `ping`
   * for this long (app closed / laptop slept), it self-exits to free remote
   * resources — the host is NOT fate-shared with the client (unlike local/
   * docker/wsl, which suspend together, so the watchdog is ssh-only). `0` =
   * always keep alive; absent → default 5min (applied in remote.ts). See
   * connection-health#2.
   */
  idleShutdownMinutes?: number;
};
export type WSLConnection = { type: 'wsl'; distro: string };
export type DockerConnection = { type: 'docker'; container: string };
export type Connection = LocalConnection | SSHConnection | WSLConnection | DockerConnection;

// ── Project domain primitives ──

interface BaseTabTemplate {
  name: string;
  color?: string;
}

export interface TerminalTabTemplate extends BaseTabTemplate {
  /** Absent remains the canonical serialized terminal representation. */
  kind?: 'terminal';
  cmd?: string;
}

export interface WebTabTemplate extends BaseTabTemplate {
  kind: 'web';
  url?: string;
}

export interface AgentTabTemplate extends BaseTabTemplate {
  kind: 'agent';
  /** Opaque persisted id; runtime validates it against the live registry. */
  provider: string;
  /** Stable Shelf conversation identity; omitted only for a new editor/create draft. */
  sessionId?: string;
}

export type TabTemplate = TerminalTabTemplate | WebTabTemplate | AgentTabTemplate;

export interface QuickCommand {
  label: string;
  command: string;
  target: 'current' | string; // 'current' = active tab, or tab name
}

// ── IPC payloads: Renderer → Main ──

export interface PtySpawnPayload {
  projectId: string;
  tabId: string;
  cwd: string;
  connection: Connection;
  initScript?: string;
  tabCmd?: string;
  size?: PtyDimensions;
}

export interface PtyInputPayload {
  tabId: string;
  data: string;
}

export interface PtyDimensions {
  cols: number;
  rows: number;
}

export interface PtyResizePayload extends PtyDimensions {
  tabId: string;
}

export interface PtyKillPayload {
  tabId: string;
}

// ── IPC payloads: Main → Renderer ──

export interface PtyDataPayload {
  tabId: string;
  data: string;
}

export interface PtyExitPayload {
  tabId: string;
  exitCode: number;
}

export const PTY_INIT_PRESENTATION_PHASE = {
  initializing: 'initializing',
  initScript: 'init-script',
  ready: 'ready',
  failed: 'failed',
} as const;

export type PtyInitPresentationPhase = typeof PTY_INIT_PRESENTATION_PHASE[
  keyof typeof PTY_INIT_PRESENTATION_PHASE
];

export interface PtyInitPhasePayload {
  tabId: string;
  phase: PtyInitPresentationPhase;
}

// ── App settings (persisted) ──

export const FOCUS_WORKSPACE_CONTROLS_ACTION = 'focusWorkspaceControls' as const;
export const TOGGLE_CONNECTED_FILTER_ACTION = 'toggleConnectedFilter' as const;

export type KeybindingAction =
  | 'toggleProjectList'
  | 'newProject'
  | 'removeProject'
  | 'newTab'
  | 'prevProject'
  | 'nextProject'
  | 'prevTab'
  | 'nextTab'
  | 'openSettings'
  | 'search'
  | 'toggleSplitRight'
  | 'openCommandPicker'
  | 'toggleDevTools'
  | 'toggleNotes'
  | 'togglePm'
  | 'toggleSkills'
  | 'toggleMcp'
  | 'toggleBackup'
  | 'toggleAutopilot'
  | typeof FOCUS_WORKSPACE_CONTROLS_ACTION
  | 'quickNote'
  | typeof TOGGLE_CONNECTED_FILTER_ACTION;

export type KeybindingConfig = Record<KeybindingAction, string>;

export type LogLevel = 'off' | 'error' | 'warn' | 'info' | 'debug';

export interface AppSettings {
  workerDefaults?: Partial<Record<AgentProvider, Pick<AgentPrefs, "model" | "effort">>> & {
    codex?: Pick<AgentPrefs, "model" | "effort"> & {
      nativePermission?: ReturnType<typeof import('./codex-worker-permission').codexWorkerPermission>;
    };
  };
  fontSize: number;
  fontFamily: string;
  interfaceFontFamily: string;
  themeName: string;
  scrollback: number;
  defaultMaxTabs: number;
  maxProjectWindows?: number;
  keybindings: KeybindingConfig;
  logLevel: LogLevel;
  showMemoryUsage: boolean;
  maxUploadSizeMB: number;
  defaultLocalPath?: string;
  unicode11?: boolean;
  pmProvider?: PmProviderConfig;
  telegram?: TelegramConfig;
  /** Persisted PM Active (telegram listener) on/off intent. Restored at launch
   *  (start if true + telegram configured). Toggled via PM_SET_ACTIVE, and
   *  auto-set false when the listener stops on a fatal/conflict error. */
  pmActive?: boolean;
  agentDisplay?: Partial<Record<AgentDisplayKey, AgentDisplayMode>>;
  commandPreviewLines?: number;
  /** Space between agent messages in CSS pixels, including nested messages. */
  agentMessageGap?: number;
  /** Max UI messages kept in memory per agent tab. Controls render perf
   *  (and indirectly React reconciliation cost). IDB no longer has a
   *  separate cap — history is unbounded on disk and we load only the
   *  latest `inMemoryMax` rows on tab open. */
  agentInMemoryMaxMessages: number;
  /** How long (ms) to coalesce dirty writes before flushing to IDB.
   *  Lower = less data lost on crash, higher = fewer IDB transactions. */
  agentHistorySaveThrottleMs: number;
  /** Minutes an agent tab may sit idle before its agent-server exec + provider
   *  CLI are torn down to reclaim memory; the next message transparently
   *  respawns + resumes the same session. `0` disables (opt-in). Only applies
   *  to fate-shared transports (local/docker/wsl) — ssh has its own idle
   *  shutdown. See claude-idle-teardown. */
  worktreeStartupEnabled?: boolean;
  worktreeStartupText?: string;
  agentIdleTeardownMinutes: number;
  providerModels?: Partial<Record<PmProviderType | AgentCustomModelProvider, ProviderModel[]>>;
  /** Persisted width (px) of the left project sidebar. Restored at launch;
   *  clamped to a usable range when applied. */
  sidebarWidth?: number;
}


// ── FolderPicker ──

export interface FolderListResult {
  path: string;
  entries: string[];
  error?: string;
}

// ── File upload (paste/drag) ──

export type FileUploadResult =
  | { ok: true; remotePath: string }
  | { ok: false; reason: string };

export type FileClearResult =
  | { ok: true; removed: number }
  | { ok: false; reason: string };

// ── Git / Worktree ──

export interface GitBranchInfo {
  name: string;
  current: boolean;
  worktreePath?: string;
}

export interface WorktreeAddResult {
  ok: boolean;
  path?: string;
  /**
   * The parent worktree's checked-out branch at the moment the worktree was cut —
   * captured atomically alongside creation and stored as the sub-project's
   * `baseBranch` (the fixed ff merge-back target for `finish`).
   */
  baseBranch?: string;
  error?: string;
}

export interface WorktreeRemoveResult {
  ok: boolean;
  error?: string;
}

export interface MigrateNoteResult {
  ok: boolean;
  /** true = a note was actually moved; false = none was bound (degenerate). */
  migrated?: boolean;
  error?: string;
}

/** Which user-initiated worktree close the sidebar menu triggered (#lifecycle). */
export type WorktreeCloseKind = 'finish' | 'abandon';

/** renderer→main result of the lock + ff-only merge-back step. */
export interface FinishMergeBackResult {
  outcome: import('./worktree-merge').WorktreeMergeOutcome;
  error?: string;
}

export interface DeleteBranchResult {
  ok: boolean;
  error?: string;
}

/** Adaptive Abandon-warning input: is the feature branch merged into the target,
 *  and how many commits would a force-delete discard. */
export interface BranchMergedInfo {
  merged: boolean;
  aheadCount: number;
}

/**
 * A feature note discovered under a project's configured feature-note directory.
 * Surfaced in the worktree create dialog's note-picker so the user picks which
 * note seeds the new worktree. `path` is relative to the base cwd
 * (connection-agnostic, feeds `migrateNote` directly).
 */
export interface FeatureNoteInfo {
  /** Path relative to the base repo cwd, e.g. `notes/features/foo.md`. */
  path: string;
  /** Frontmatter `title`, if present (else the picker falls back to the filename). */
  title?: string;
  /** Frontmatter `status` (e.g. in-progress / pending / cancelled), shown in the
   *  picker as info — NOT a filter. The user picks; the app doesn't gatekeep. */
  status?: string;
}

export type FeatureNoteListResult =
  | { ok: true; notes: FeatureNoteInfo[] }
  | { ok: false; error: string };

// ── PM Agent ──

export type PmProviderType = 'openai' | 'gemini' | 'ollama';

export interface ProviderModel {
  id: string;
  /** Optional — dynamically-discovered models (e.g. ollama) don't carry this.
   *  Renderer should render `(<N>K)` only when present. */
  contextWindow?: number;
  reasoning?: boolean;
}

/**
 * Background task render primitive. Provider-agnostic by design — claude maps
 * its SDK task_* system messages into this, copilot maps its TaskInfo into the
 * same shape, and the renderer only ever sees this (never SDK / provider
 * vocabulary). See background-tasks#2.
 *
 * `type` keeps a small fixed vocabulary across providers; unknown source types
 * collapse to 'unknown' rather than leaking provider strings.
 */
export interface NormalizedTask {
  id: string;
  type: 'shell' | 'subagent' | 'monitor' | 'workflow' | 'agent' | 'unknown';
  /** Human-readable description (SDK `description` / TaskInfo.description). */
  label: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'stopped';
  /** Shell command, when the task is a shell. */
  command?: string;
  /** Latest progress / result summary line. */
  summary?: string;
  /** Terminal flag — true once the task reached a completed/failed/stopped end. */
  done: boolean;
  error?: string;
}

export type TaskEventKind = 'started' | 'updated' | 'progress' | 'done' | 'snapshot';

/**
 * One background-task update. Routed OUTSIDE the per-execution lane (no executionId) so a
 * backgrounded task never gets dropped when the foreground execution goes idle.
 *
 * - `task` present for started/updated/progress/done (the single task affected)
 * - `tasks` present for `snapshot` (authoritative full list, e.g. claude's
 *   `result.background_tasks[]`) — used to reconcile drift from incremental events
 */
export interface TaskEvent {
  kind: TaskEventKind;
  task?: NormalizedTask;
  tasks?: NormalizedTask[];
}

/**
 * One entry in the server-owned send queue snapshot. The queue lives in
 * agent-server (the execution plane serializes executions); it emits the full
 * ordered snapshot of in-flight client sends on every change, and the renderer
 * mirrors it (optimistic chips reconciled against this authoritative list).
 *
 * - `clientMsgId`: factory-created message ID projected into the existing queue key.
 * - `state`: 'queued' = waiting its execution (render as a chip); 'running' = the
 *   execution agent-server is actively processing (renderer promotes it from chip to
 *   a real timeline user bubble). An id that leaves the snapshot without ever
 *   appearing as 'running' was cancelled. See message-queue-ownership design.
 */
export interface AgentQueueItem {
  clientMsgId: string;
  state: 'queued' | 'running';
}

export interface PmProviderMeta {
  id: PmProviderType;
  label: string;
  baseURL?: string;
  defaultModel: string;
  models: ProviderModel[];
  /** When true, SettingsPanel calls `pm.listModels(baseURL)` and merges the
   *  result with user-defined custom entries. See pm-agent#10. */
  dynamicModelList?: boolean;
}

export const PM_PROVIDERS: PmProviderMeta[] = [
  {
    id: 'openai', label: 'OpenAI', defaultModel: 'gpt-4o',
    models: [
      { id: 'gpt-4o', contextWindow: 128000 },
      { id: 'gpt-4o-mini', contextWindow: 128000 },
      { id: 'gpt-4.1', contextWindow: 1047576 },
      { id: 'gpt-4.1-mini', contextWindow: 1047576 },
      { id: 'gpt-4.1-nano', contextWindow: 1047576 },
      { id: 'o3', contextWindow: 200000, reasoning: true },
      { id: 'o4-mini', contextWindow: 200000, reasoning: true },
    ],
  },
  {
    id: 'gemini', label: 'Gemini', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', defaultModel: 'gemini-2.5-flash',
    models: [
      { id: 'gemini-2.5-flash', contextWindow: 1048576, reasoning: true },
      { id: 'gemini-2.5-pro', contextWindow: 1048576, reasoning: true },
      { id: 'gemini-2.0-flash', contextWindow: 1048576 },
    ],
  },
  {
    id: 'ollama', label: 'Ollama (local)', baseURL: 'http://localhost:11434/v1', defaultModel: 'qwen3:8b',
    models: [],
    dynamicModelList: true,
  },
];

/**
 * Agent providers that accept user-defined custom models. Copilot is excluded —
 * its SDK validates model IDs against GitHub's API and would reject custom entries.
 * See agent-server/providers/copilot.ts gatherCapabilities.
 */
export const AGENT_PROVIDER_REGISTRY: {
  id: AgentCustomModelProvider;
  label: string;
  models: ProviderModel[];
}[] = AGENT_CUSTOM_MODEL_PROVIDERS.map((id) => ({
  id,
  label: AGENT_PROVIDERS[id].label,
  models: [],
}));

export function getModelsForProvider(providerType: PmProviderType, custom?: Partial<Record<PmProviderType, ProviderModel[]>>): ProviderModel[] {
  const defaults = PM_PROVIDERS.find((p) => p.id === providerType)?.models ?? [];
  const overrides = custom?.[providerType];
  if (!overrides || overrides.length === 0) return defaults;
  const merged = [...defaults];
  for (const o of overrides) {
    const idx = merged.findIndex((m) => m.id === o.id);
    if (idx >= 0) merged[idx] = o;
    else merged.push(o);
  }
  return merged;
}

export interface PmProviderConfig {
  provider: PmProviderType;
  apiKey: string;
  model: string;
  /** Optional override of the provider's default baseURL. Used by ollama
   *  (remote server) and any self-hosted OpenAI-compatible endpoint.
   *  See pm-agent#10. */
  baseURL?: string;
}

/** IPC `pm:listModels` response. `unreachable` = connection refused / DNS fail;
 *  `timeout` = server didn't respond in time; `parse_error` = response shape
 *  not OpenAI-compatible (e.g. wrong URL pointed at a non-OpenAI server). */
export type PmListModelsResult =
  | { ok: true; models: ProviderModel[] }
  | { ok: false; error: 'unreachable' | 'timeout' | 'parse_error' };

export type TabInferredState =
  | 'idle_shell'
  | 'cli_running'
  | 'cli_waiting_input'
  | 'cli_waiting_permission'
  | 'cli_error'
  | 'cli_done';

export interface TabScanResult {
  projectId: string;
  projectName: string;
  tabId: string;
  tabName: string;
  lastLines: string;
  inferredState: TabInferredState;
}

export interface PmToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: string;
}

export interface PmMessage {
  role: 'user' | 'assistant' | 'error';
  content: string;
  toolCalls?: PmToolCall[];
  timestamp: number;
}

export interface PmStreamChunk {
  type: 'text' | 'tool_start' | 'tool_result' | 'done' | 'error' | 'escalation';
  text?: string;
  toolCall?: PmToolCall;
  error?: string;
  escalation?: PmEscalation;
}

export interface PmEscalation {
  tabId: string;
  projectName: string;
  tabName: string;
  reason: string;
  scrollbackSnippet: string;
  action: 'approve' | 'deny' | 'dismiss';
}

// ── Telegram ──

export interface TelegramConfig {
  botToken: string;
  chatId: string;
}

// ── Auto-updater ──

export type UpdateStatus =
  | { state: 'idle' | 'checking' | 'latest' | 'check-failed' }
  | { state: 'available'; version: string }
  | { state: 'downloading'; version: string; percent: number; transferred: number; total: number }
  | { state: 'downloaded'; version: string };
